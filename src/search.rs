//! Determinized Monte Carlo: sample hidden hands, try every candidate move on the same
//! sampled worlds (common random numbers), drop moves that are clearly worse.

use std::time::{Duration, Instant};

use crate::card::*;
use crate::game::*;
use crate::knowledge::Knowledge;
use crate::policy::{self, Weights};
use crate::rng::Rng;

#[derive(Clone, Copy)]
pub struct Config {
    pub time: Duration,
    /// Upper bound on sampled worlds; 0 means no bound.
    pub max_worlds: u32,
    pub threads: usize,
    pub weights: Weights,
    /// Chance of a random play inside playouts.
    pub noise: f64,
    /// How much round points matter next to winning (0 = only winning).
    pub score_weight: f64,
    /// Heuristic tie-breaker added to each move's Monte Carlo value.
    pub prior_weight: f64,
    /// Use what opponents' draws and plays reveal about their hands.
    pub infer: bool,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            time: Duration::from_millis(300),
            max_worlds: 0,
            threads: 1,
            weights: policy::DEFAULT_WEIGHTS,
            noise: 0.05,
            score_weight: 0.3,
            prior_weight: 0.006,
            infer: true,
        }
    }
}

/// A decision point as seen by the player to move.
#[derive(Clone)]
pub struct View {
    /// Public state; only the mover's hand and the discard pile are meaningful cards.
    pub state: State,
    pub sizes: [u8; MAXP],
    pub knowledge: Knowledge,
    /// Cards the mover cannot see (other hands and the draw pile).
    pub unseen: Vec<Card>,
}

impl View {
    /// Strips everything the player to move may not see from a full state.
    pub fn from_state(full: &State, knowledge: Knowledge) -> View {
        let me = full.turn;
        let mut state = *full;
        let mut sizes = [0u8; MAXP];
        let mut unseen = Vec::with_capacity(DECK);
        unseen.extend_from_slice(full.deck.as_slice());
        for p in 0..full.np {
            sizes[p] = full.hands[p].n;
            if p != me {
                unseen.extend(full.hands[p].cards());
                state.hands[p] = Hand::EMPTY;
            }
        }
        unseen.sort_unstable();
        state.deck = Pile::EMPTY;
        View { state, sizes, knowledge, unseen }
    }
}

#[derive(Clone, Debug)]
pub struct MoveStat {
    pub mv: Move,
    pub value: f64,
    pub win_rate: f64,
    pub samples: u32,
}

#[derive(Clone, Copy, Default)]
struct Acc {
    n: u32,
    sum: f64,
    wins: u32,
}

fn playout(mut s: State, me: usize, cfg: &Config, mut rng: Rng) -> (f64, bool) {
    let mut steps = 0;
    while s.winner.is_none() {
        let m = policy::choose(&s, &cfg.weights, &mut rng, cfg.noise);
        s.apply(m);
        steps += 1;
        if steps > 600 {
            s.finish_blocked();
        }
    }
    if s.winner == Some(me) {
        (1.0 + cfg.score_weight * (s.score().min(500) as f64 / 250.0), true)
    } else {
        (-cfg.score_weight * (s.hands[me].points().min(250) as f64 / 250.0), false)
    }
}

/// Candidate moves at the root, identical cards merged.
fn candidates(view: &View) -> Vec<Move> {
    let mut moves = Vec::new();
    view.state.legal_moves(&mut moves);
    moves
}

/// Ranks the legal moves, best first.
pub fn analyse(view: &View, cfg: &Config, seed: u64) -> Vec<MoveStat> {
    let moves = candidates(view);
    let me = view.state.turn;
    let priors: Vec<f64> = {
        let mut probe = view.state;
        for p in 0..probe.np {
            if p != me {
                probe.void[p] = view.knowledge.void_mask(p);
                probe.hands[p].n = view.sizes[p];
            }
        }
        let count = policy::Count::new(&probe);
        moves.iter().map(|&m| policy::score_move(&probe, m, cfg.weights.get(probe.np), &count)).collect()
    };
    let stat = |i: usize, a: Acc| MoveStat {
        mv: moves[i],
        value: if a.n > 0 { a.sum / a.n as f64 } else { 0.0 },
        win_rate: if a.n > 0 { a.wins as f64 / a.n as f64 } else { 0.0 },
        samples: a.n,
    };
    let winning = moves.iter().position(|&m| matches!(m, Move::Play { .. }) && view.state.hands[me].n == 1);
    if moves.len() <= 1 || winning.is_some() {
        let i = winning.unwrap_or(0);
        return if moves.is_empty() {
            vec![]
        } else {
            vec![MoveStat { mv: moves[i], value: 0.0, win_rate: 0.0, samples: 0 }]
        };
    }

    let start = Instant::now();
    let knowledge = if cfg.infer { view.knowledge } else { Knowledge::default() };
    let threads = cfg.threads.max(1);
    let per_thread_worlds = if cfg.max_worlds == 0 { u32::MAX } else { (cfg.max_worlds / threads as u32).max(1) };

    let run = |t: usize| -> Vec<Acc> {
        let mut rng = Rng::new(seed ^ (t as u64 + 1).wrapping_mul(0xD1B5_4A32_D192_ED03));
        let k = moves.len();
        let mut acc = vec![Acc::default(); k];
        let mut alive: Vec<usize> = (0..k).collect();
        // Paired differences against the current leader decide eliminations.
        let mut vals = vec![0.0; k];
        let mut hist: Vec<Vec<f64>> = Vec::new();
        let mut worlds = 0;
        while worlds < per_thread_worlds {
            if worlds % 16 == 0 && worlds > 0 && start.elapsed() >= cfg.time {
                break;
            }
            let world = knowledge.sample(&view.state, me, &view.sizes, &view.unseen, &mut rng);
            let play_seed = Rng::new(rng.next());
            for &i in &alive {
                let mut s = world;
                s.apply(moves[i]);
                let (v, won) = playout(s, me, cfg, play_seed);
                vals[i] = v;
                acc[i].n += 1;
                acc[i].sum += v;
                acc[i].wins += won as u32;
            }
            worlds += 1;
            hist.push(vals.clone());
            if worlds >= 200 && worlds % 100 == 0 && alive.len() > 1 {
                let lead = *alive
                    .iter()
                    .max_by(|&&a, &&b| acc[a].sum.total_cmp(&acc[b].sum))
                    .unwrap();
                alive.retain(|&i| {
                    if i == lead {
                        return true;
                    }
                    let n = hist.len() as f64;
                    let (mut m, mut q) = (0.0, 0.0);
                    for row in &hist {
                        let d = row[lead] - row[i];
                        m += d;
                        q += d * d;
                    }
                    m /= n;
                    let var = (q / n - m * m).max(1e-9);
                    m < 2.6 * (var / n).sqrt()
                });
                if alive.len() == 1 {
                    break;
                }
            }
        }
        acc
    };

    let results: Vec<Vec<Acc>> = if threads == 1 {
        vec![run(0)]
    } else {
        std::thread::scope(|sc| {
            let run = &run;
            let hs: Vec<_> = (0..threads).map(|t| sc.spawn(move || run(t))).collect();
            hs.into_iter().map(|h| h.join().unwrap()).collect()
        })
    };

    let mut total = vec![Acc::default(); moves.len()];
    for r in results {
        for (t, a) in total.iter_mut().zip(r) {
            t.n += a.n;
            t.sum += a.sum;
            t.wins += a.wins;
        }
    }
    let most = total.iter().map(|a| a.n).max().unwrap_or(0);
    let mut out: Vec<(f64, MoveStat)> = (0..moves.len())
        .map(|i| {
            let s = stat(i, total[i]);
            // Eliminated moves rank below the survivors.
            let survivor = s.samples * 2 >= most;
            let key = s.value + cfg.prior_weight * priors[i].clamp(-20.0, 20.0) + if survivor { 10.0 } else { 0.0 };
            (key, s)
        })
        .collect();
    out.sort_by(|a, b| b.0.total_cmp(&a.0));
    out.into_iter().map(|x| x.1).collect()
}

pub fn best_move(view: &View, cfg: &Config, seed: u64) -> Option<Move> {
    analyse(view, cfg, seed).first().map(|s| s.mv)
}
