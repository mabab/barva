use std::io::{BufRead, Write};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use uno::card::*;
use uno::game::*;
use uno::knowledge::Knowledge;
use uno::policy::{self, Vector, Weights, DEFAULT_WEIGHTS, NW};
use uno::protocol;
use uno::rng::Rng;
use uno::search::{self, Config, View};

#[derive(Clone, Copy)]
enum Agent {
    Random,
    Greedy,
    Heur(Weights),
    Mc(Config),
}

fn act(a: &Agent, s: &State, k: &Knowledge, rng: &mut Rng) -> Move {
    match a {
        Agent::Random => {
            let mut v = Vec::new();
            s.legal_moves(&mut v);
            v[rng.below(v.len())]
        }
        // The usual naive bot: dump the most expensive playable card.
        Agent::Greedy => {
            let mut v = Vec::new();
            s.legal_moves(&mut v);
            let h = &s.hands[s.turn];
            v.iter()
                .copied()
                .max_by_key(|m| match *m {
                    Move::Play { card, color } => 100 + points(card) as i32 * 20 + h.by_color[color as usize] as i32,
                    Move::Pass => 1,
                    Move::Draw => 0,
                })
                .unwrap()
        }
        Agent::Heur(w) => policy::choose(s, w, rng, 0.0),
        Agent::Mc(c) => {
            let view = View::from_state(s, *k);
            search::best_move(&view, c, rng.next()).unwrap()
        }
    }
}

fn play_round(agents: &[Agent], rules: Rules, seed: u64, first: usize) -> State {
    let mut s = State::deal(agents.len(), rules, seed, first);
    let mut k = Knowledge::default();
    let mut rng = Rng::new(seed ^ 0xA5A5_5A5A);
    let mut steps = 0;
    while s.winner.is_none() {
        let m = act(&agents[s.turn], &s, &k, &mut rng);
        debug_assert!(s.is_legal(m));
        let before = s;
        s.apply(m);
        k.observe(&before, m, &s);
        steps += 1;
        if steps > 3000 {
            s.finish_blocked();
        }
    }
    s
}

struct Result_ {
    games: usize,
    wins: usize,
    gained: f64,
    lost: f64,
}

/// `a` takes one seat, `b` all the others; deals are replayed with `a` in every seat.
fn arena(a: Agent, b: Agent, np: usize, games: usize, threads: usize, seed: u64) -> Result_ {
    let next = AtomicUsize::new(0);
    let parts: Vec<Result_> = std::thread::scope(|sc| {
        let hs: Vec<_> = (0..threads)
            .map(|_| {
                sc.spawn(|| {
                    let mut r = Result_ { games: 0, wins: 0, gained: 0.0, lost: 0.0 };
                    loop {
                        let g = next.fetch_add(1, Ordering::Relaxed);
                        if g >= games {
                            break r;
                        }
                        let seat = g % np;
                        let mut ag = vec![b; np];
                        ag[seat] = a;
                        let deal = g / np;
                        let s = play_round(&ag, Rules::default(), Rng::new(seed + deal as u64).next(), deal % np);
                        r.games += 1;
                        if s.winner == Some(seat) {
                            r.wins += 1;
                            r.gained += s.score() as f64;
                        } else {
                            r.lost += s.score() as f64;
                        }
                    }
                })
            })
            .collect();
        hs.into_iter().map(|h| h.join().unwrap()).collect()
    });
    parts.into_iter().fold(Result_ { games: 0, wins: 0, gained: 0.0, lost: 0.0 }, |mut t, r| {
        t.games += r.games;
        t.wins += r.wins;
        t.gained += r.gained;
        t.lost += r.lost;
        t
    })
}

/// Cross-entropy search over one weight set (heads-up or multiplayer) against itself
/// and against the set it started from.
fn tune(table: usize, gens: usize, games: usize, threads: usize, out: &str, start_w: Weights) {
    let mut mean: Vector = *start_w.get(table);
    let mut sd: Vector = [0.0; NW];
    for i in 0..NW {
        sd[i] = mean[i].abs() * 0.2 + 0.8;
    }
    let with = |v: &Vector| Weights { two: *v, many: *v };
    // (players, fixed rival?, share of games)
    let mix: &[(usize, bool, f64)] = if table == 2 {
        &[(2, false, 0.6), (2, true, 0.4)]
    } else {
        &[(3, false, 0.2), (4, false, 0.3), (4, true, 0.3), (6, false, 0.2)]
    };
    let mut rng = Rng::new(7 + table as u64);
    let pop = 112;
    let elite = 20;
    for gen in 0..gens {
        let t0 = Instant::now();
        let cands: Vec<Vector> = (0..pop)
            .map(|_| {
                let mut w = mean;
                for i in 0..NW {
                    w[i] += sd[i] * rng.normal();
                }
                w
            })
            .collect();
        let rival = with(&mean);
        let fit = |w: &Vector| {
            // Excess win rate over a fair share, on deals common to all candidates.
            let mut f = 0.0;
            for (j, &(np, fixed, share)) in mix.iter().enumerate() {
                let n = (games as f64 * share) as usize;
                let opp = if fixed { start_w } else { rival };
                let seed = 1000 + (gen * 10 + j) as u64 * 1_000_000;
                let r = arena(Agent::Heur(with(w)), Agent::Heur(opp), np, n, 1, seed);
                f += share * (r.wins as f64 / r.games as f64 * np as f64 - 1.0);
            }
            f
        };
        let next = AtomicUsize::new(0);
        let mut scored: Vec<(f64, usize)> = std::thread::scope(|sc| {
            let hs: Vec<_> = (0..threads)
                .map(|_| {
                    sc.spawn(|| {
                        let mut out = Vec::new();
                        loop {
                            let i = next.fetch_add(1, Ordering::Relaxed);
                            if i >= pop {
                                break out;
                            }
                            out.push((fit(&cands[i]), i));
                        }
                    })
                })
                .collect();
            hs.into_iter().flat_map(|h| h.join().unwrap()).collect()
        });
        scored.sort_by(|a, b| b.0.total_cmp(&a.0));
        for i in 0..NW {
            let m: f64 = scored[..elite].iter().map(|x| cands[x.1][i]).sum::<f64>() / elite as f64;
            let v: f64 = scored[..elite].iter().map(|x| (cands[x.1][i] - m).powi(2)).sum::<f64>() / elite as f64;
            mean[i] = m;
            sd[i] = v.sqrt().max(0.25 * (1.0 - gen as f64 / gens as f64) + 0.02);
        }
        let text: Vec<String> = mean.iter().map(|x| format!("{x:.3}")).collect();
        std::fs::write(out, text.join(" ")).expect("cannot write weights");
        println!("gen {gen} best {:.4} elite {:.4} {:.1}s", scored[0].0, scored[elite - 1].0, t0.elapsed().as_secs_f64());
    }
}

fn read_vector(path: &str) -> Vector {
    let text = std::fs::read_to_string(path).expect("cannot read weights");
    let v: Vec<f64> = text.split_whitespace().map(|x| x.parse().expect("bad weight")).collect();
    v.try_into().expect("wrong number of weights")
}

/// The built-in weights, with either set replaced from `--w2 FILE` / `--wn FILE`.
fn weights(args: &Args) -> Weights {
    let mut w = DEFAULT_WEIGHTS;
    if let Some(p) = args.get("--w2") {
        w.two = read_vector(p);
    }
    if let Some(p) = args.get("--wn") {
        w.many = read_vector(p);
    }
    w
}

struct Args(Vec<String>);

impl Args {
    fn get(&self, key: &str) -> Option<&str> {
        self.0.iter().position(|a| a == key).and_then(|i| self.0.get(i + 1)).map(String::as_str)
    }
    fn num<T: std::str::FromStr>(&self, key: &str, default: T) -> T {
        self.get(key).and_then(|v| v.parse().ok()).unwrap_or(default)
    }
}

fn config(args: &Args, default_threads: usize) -> Config {
    let mut c = Config::default();
    c.time = Duration::from_millis(args.num("--time-ms", 300u64));
    c.max_worlds = args.num("--worlds", 0);
    c.threads = args.num("--threads", default_threads);
    c.noise = args.num("--noise", c.noise);
    c.score_weight = args.num("--score-weight", c.score_weight);
    c.prior_weight = args.num("--prior", c.prior_weight);
    c.weights = weights(args);
    c.infer = !args.0.iter().any(|a| a == "--no-infer");
    c
}

fn agent(name: &str, cfg: Config) -> Agent {
    match name {
        "random" => Agent::Random,
        "greedy" => Agent::Greedy,
        "heur" => Agent::Heur(cfg.weights),
        "heur0" => Agent::Heur(DEFAULT_WEIGHTS),
        _ => Agent::Mc(cfg),
    }
}

/// A terminal game: you in seat 0 against the engine.
fn play(args: &Args, cfg: Config) {
    let np: usize = args.num("--players", 2).clamp(2, MAXP);
    let seed = args.num("--seed", Instant::now().elapsed().as_nanos() as u64 ^ std::process::id() as u64);
    let mut s = State::deal(np, Rules::default(), seed, 0);
    let mut k = Knowledge::default();
    let mut rng = Rng::new(seed);
    let stdin = std::io::stdin();
    while s.winner.is_none() {
        let p = s.turn;
        let m = if p == 0 {
            let sizes: Vec<String> = (1..np).map(|q| format!("p{q}:{}", s.hands[q].n)).collect();
            println!("\ntop {} colour {}   opponents {}", name(s.top), color_name(s.color), sizes.join(" "));
            let hand: Vec<String> = s.hands[0].cards().into_iter().map(name).collect();
            println!("your hand: {}", hand.join(" "));
            let mut legal = Vec::new();
            s.legal_moves(&mut legal);
            let labels: Vec<String> = legal
                .iter()
                .enumerate()
                .map(|(i, m)| match *m {
                    Move::Draw => format!("[{i}] draw"),
                    Move::Pass => format!("[{i}] keep"),
                    Move::Play { card, color } if is_wild(card) => {
                        format!("[{i}] {}>{}", name(card), color_name(color))
                    }
                    Move::Play { card, .. } => format!("[{i}] {}", name(card)),
                })
                .collect();
            println!("{}", labels.join("  "));
            let mut line = String::new();
            if stdin.lock().read_line(&mut line).unwrap_or(0) == 0 {
                return;
            }
            match line.trim().parse::<usize>().ok().and_then(|i| legal.get(i).copied()) {
                Some(m) => m,
                None => continue,
            }
        } else {
            let m = act(&Agent::Mc(cfg), &s, &k, &mut rng);
            match m {
                Move::Draw => println!("p{p} draws"),
                Move::Pass => println!("p{p} keeps the card"),
                Move::Play { card, color } => println!("p{p} plays {} ({})", name(card), color_name(color)),
            }
            m
        };
        let before = s;
        s.apply(m);
        k.observe(&before, m, &s);
    }
    println!("player {} wins the round, {} points", s.winner.unwrap(), s.score());
}

fn main() {
    let args = Args(std::env::args().skip(1).collect());
    let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1);
    let seed = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(1);
    match args.0.first().map(String::as_str) {
        Some("serve") => {
            let cfg = config(&args, cores);
            let mut out = std::io::stdout().lock();
            for (i, line) in std::io::stdin().lock().lines().enumerate() {
                let Ok(line) = line else { break };
                if line.trim().is_empty() {
                    continue;
                }
                let reply = protocol::respond(&line, &cfg, seed.wrapping_add(i as u64));
                if writeln!(out, "{reply}").and_then(|_| out.flush()).is_err() {
                    break;
                }
            }
        }
        Some("move") => {
            let text = std::io::read_to_string(std::io::stdin()).expect("cannot read stdin");
            println!("{}", protocol::respond(&text, &config(&args, cores), seed));
        }
        Some("arena") => {
            let cfg = config(&args, 1);
            let a = agent(args.get("--a").unwrap_or("mc"), cfg);
            let mut bcfg = cfg;
            bcfg.max_worlds = args.num("--b-worlds", cfg.max_worlds);
            bcfg.noise = args.num("--b-noise", cfg.noise);
            bcfg.infer &= !args.0.iter().any(|a| a == "--b-no-infer");
            let b = agent(args.get("--b").unwrap_or("heur"), bcfg);
            let np: usize = args.num("--players", 2);
            let games = args.num("--games", 1000);
            let t0 = Instant::now();
            let r = arena(a, b, np, games, args.num("--jobs", cores), args.num("--seed", 1));
            let p = r.wins as f64 / r.games as f64;
            println!(
                "players {np} games {} win {:.2}% +-{:.2} (fair {:.2}%) points per round won {:.1} conceded {:.1} [{:.1}s]",
                r.games,
                p * 100.0,
                196.0 * (p * (1.0 - p) / r.games as f64).sqrt(),
                100.0 / np as f64,
                r.gained / r.games as f64,
                r.lost / r.games as f64,
                t0.elapsed().as_secs_f64()
            );
        }
        Some("tune") => {
            let table: usize = args.num("--players", 2);
            tune(
                if table == 2 { 2 } else { 4 },
                args.num("--gens", 60),
                args.num("--games", 60000),
                args.num("--threads", cores),
                args.get("--out").unwrap_or("weights.txt"),
                weights(&args),
            );
        }
        Some("play") => play(&args, config(&args, cores)),
        Some("ui") => {
            let port = args.num("--port", 8737u16);
            let host = args.num("--host", std::net::IpAddr::from([127, 0, 0, 1]));
            if let Err(e) = uno::server::run(host, port, args.get("--ui-dir").map(Into::into)) {
                eprintln!("cannot start the server on port {port}: {e}");
                std::process::exit(1);
            }
        }
        _ => println!("usage: uno ui|serve|move|play|arena|tune  (see README.md)"),
    }
}
