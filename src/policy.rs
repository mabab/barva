//! Linear move heuristic. It sees only what the player to move may legally know.
//! The weights are tuned by self-play (`uno tune`).

use crate::card::*;
use crate::game::*;
use crate::rng::Rng;

/// Features per move.
pub const NF: usize = 28;
/// A base weight per feature, then an adjustment applied once any opponent is down to 3 cards.
pub const NW: usize = 2 * NF;
pub type Vector = [f64; NW];

/// Separate sets for heads-up and for bigger tables, which play quite differently.
#[derive(Clone, Copy)]
pub struct Weights {
    pub two: Vector,
    pub many: Vector,
}

impl Weights {
    #[inline]
    pub fn get(&self, np: usize) -> &Vector {
        if np == 2 {
            &self.two
        } else {
            &self.many
        }
    }
}

/// Order: points shed, colour share, colour count, wild, wild4, action, attack/quiet while next is
/// short, next/other void, keeps turn, wild on short hand, colour change, duplicate rank, last of
/// colour, voluntary draw, reverse, pass, next lacks colour, wild4 on short, draw2, skip, follow-up
/// share, wild on long hand, colours left, shed when someone short, short and lacks, draw when short.
const HEADS_UP: Vector = [
    -1.432, 1.655, -1.012, -9.288, -0.579, 1.639, 23.282,
    -1.583, 4.577, 3.775, 2.435, -0.734, 0.68, -7.567,
    2.941, -17.143, 2.563, -13.597, 2.292, 6.133, 1.717,
    1.644, 2.05, 0.422, -2.337, 0.549, 2.697, -0.26,
    0.545, -0.913, 1.285, 0.271, 8.641, 0.74, 1.353,
    0.534, 3.228, -1.133, 1.218, 0.632, -0.139, -1.678,
    4.558, -3.34, 0.087, 0.434, 0.757, 0.544, 1.716,
    0.402, -2.84, 0.78, 0.345, -0.066, 0.498, -2.247,
];

const MULTI: Vector = [
    -1.764, 1.573, -0.57, -11.454, -2.181, 1.471, 14.846,
    -1.985, 4.224, 5.441, 1.381, 2.477, 0.178, -0.043,
    -0.776, -15.49, 3.965, -5.929, 0.457, 1.422, 2.134,
    1.783, 3.512, -1.591, 0.656, 0.584, 1.207, -1.881,
    0.122, 0.087, -1.036, 0.851, 0.122, -0.056, -1.1,
    -0.068, -0.141, -0.107, -0.808, 0.046, 1.41, -1.287,
    0.37, -0.133, 0.134, -0.501, -0.304, 0.043, -0.259,
    -0.242, 1.384, 0.043, 0.362, -0.306, 1.153, 0.153,
];

pub const DEFAULT_WEIGHTS: Weights = Weights { two: HEADS_UP, many: MULTI };

/// Card counting: what the player to move cannot see, by colour.
pub struct Count {
    share: [f64; 4],
}

impl Count {
    pub fn new(s: &State) -> Count {
        let mut left = [25i32; 5];
        left[4] = 8;
        for &c in s.discard.as_slice() {
            left[color(c) as usize] -= 1;
        }
        left[color(s.top) as usize] -= 1;
        for (l, &n) in left.iter_mut().zip(&s.hands[s.turn].by_color) {
            *l = (*l - n as i32).max(0);
        }
        let total = left.iter().sum::<i32>().max(1) as f64;
        Count { share: [0, 1, 2, 3].map(|c| left[c] as f64 / total) }
    }
}

/// Value of the move for the player to move; higher is better.
pub fn score_move(s: &State, m: Move, w: &Vector, count: &Count) -> f64 {
    let p = s.turn;
    let late = (0..s.np).any(|q| q != p && s.hands[q].n <= 3);
    let weigh = |f: &[f64; NF]| {
        let mut v = 0.0;
        for i in 0..NF {
            v += w[i] * f[i];
        }
        if late {
            for i in 0..NF {
                v += w[NF + i] * f[i];
            }
        }
        v
    };
    let mut f = [0.0; NF];
    let (card, col) = match m {
        Move::Draw => {
            f[15] = 1.0;
            f[27] = (s.hands[p].n <= 3) as u8 as f64;
            return weigh(&f);
        }
        Move::Pass => {
            f[17] = 1.0;
            return weigh(&f);
        }
        Move::Play { card, color } => (card, color),
    };
    let h = &s.hands[p];
    if h.n == 1 {
        return 1e9;
    }
    let np = s.np;
    let next = s.next_of(p, 1);
    let next_short = s.hands[next].n <= 2;
    let rest = (h.n - 1) as f64;
    let mut in_color = h.by_color[col as usize];
    if card < WILD {
        in_color -= 1;
    }
    let r = rank(card);
    let attack = card == WILD4 || r == DRAW2 || r == SKIP || (r == REVERSE && np == 2);

    f[0] = points(card) as f64 / 10.0;
    f[1] += in_color as f64 / rest;
    f[2] += (in_color as f64).min(4.0);
    if is_wild(card) {
        f[3] += 1.0;
        if card == WILD4 {
            f[4] += 1.0;
        }
        if h.n <= 3 {
            f[11] += 1.0;
        }
    } else if r >= SKIP {
        f[5] += 1.0;
    }
    if next_short {
        f[if attack { 6 } else { 7 }] = 1.0;
        if col != s.color {
            f[12] += 1.0;
        }
    }
    if !(attack && (r == SKIP || r == DRAW2 || card == WILD4)) && (s.void[next] >> col) & 1 == 1 {
        f[8] += 1.0;
    }
    for q in 0..np {
        if q != p && q != next && (s.void[q] >> col) & 1 == 1 {
            f[9] += 1.0 / (np - 2).max(1) as f64;
        }
    }
    if attack && np == 2 && in_color > 0 {
        f[10] += 1.0;
    }
    if card < WILD {
        let dup = (0..4u8).any(|c| c != col && h.cnt[(c * 13 + r) as usize] > 0);
        if dup {
            f[13] += 1.0;
        }
        if in_color == 0 {
            f[14] += 1.0;
        }
    }
    let skips_next = card == WILD4 || (card < WILD && (r == SKIP || r == DRAW2));
    if !skips_next {
        let mut lacks = 1.0 - count.share[col as usize];
        if (s.void[next] >> col) & 1 == 1 {
            lacks = 1.0;
        }
        let lacks = lacks.powi(s.hands[next].n.min(20) as i32);
        f[18] += lacks * 2.0;
        if next_short {
            f[26] += lacks * 4.0;
        }
    }
    if card == WILD4 && next_short {
        f[19] += 1.0;
    }
    if card < WILD && r == DRAW2 {
        f[20] += 1.0;
    }
    if card < WILD && r == SKIP {
        f[21] += 1.0;
    }
    let mut follow = h.by_color[4] as f64 + in_color as f64;
    if is_wild(card) {
        follow -= 1.0;
    } else {
        for c in 0..4u8 {
            if c != col {
                follow += h.cnt[(c * 13 + r) as usize] as f64;
            }
        }
    }
    f[22] += follow / rest * 2.0;
    if is_wild(card) {
        f[23] += (h.n as f64 / 7.0).min(2.0);
    }
    let mut colours = 0;
    for c in 0..4 {
        let own = (card < WILD && c == col as usize) as u8;
        colours += (h.by_color[c] > own) as u8;
    }
    f[24] += colours as f64;
    if (0..np).any(|q| q != p && s.hands[q].n <= 2) {
        f[25] += points(card) as f64 / 10.0;
    }
    if r == REVERSE && np > 2 {
        let prev = s.next_of(p, np - 1);
        f[16] += ((s.hands[prev].n as f64 - s.hands[next].n as f64) / 4.0).clamp(-1.0, 1.0);
    }
    weigh(&f)
}

/// Highest scoring legal move. `noise` is the probability of a random play instead.
/// Allocation free: this is the inner loop of the search.
pub fn choose(s: &State, weights: &Weights, rng: &mut Rng, noise: f64) -> Move {
    let w = weights.get(s.np);
    let p = s.turn;
    let mut best = Move::Draw;
    let mut best_v = f64::NEG_INFINITY;
    let random = noise > 0.0 && rng.unit() < noise;
    let count = Count::new(s);
    let mut consider = |m: Move, rng: &mut Rng| {
        let v = if random { rng.unit() } else { score_move(s, m, w, &count) + rng.unit() * 1e-3 };
        if v > best_v {
            best_v = v;
            best = m;
        }
    };
    let mut play = |c: Card, rng: &mut Rng| {
        if is_wild(c) {
            // Only colours we hold are worth naming; any colour if we hold none.
            let by = s.hands[p].by_color;
            let none = by[..4].iter().all(|&n| n == 0);
            for col in 0..4u8 {
                if none || by[col as usize] > 0 {
                    consider(Move::Play { card: c, color: col }, rng);
                }
            }
        } else {
            consider(Move::Play { card: c, color: color(c) }, rng);
        }
    };
    if let Some(d) = s.drawn {
        play(d, rng);
        consider(Move::Pass, rng);
        return best;
    }
    let h = &s.hands[p];
    let mut any = false;
    for c in 0..NCARD as u8 {
        if h.cnt[c as usize] > 0 && s.playable(p, c) {
            any = true;
            play(c, rng);
        }
    }
    if !any {
        return Move::Draw;
    }
    if s.rules.voluntary_draw && !random {
        consider(Move::Draw, rng);
    }
    best
}
