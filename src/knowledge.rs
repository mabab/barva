//! What one player knows: their own view of the table plus inferences about hidden hands.

use crate::card::*;
use crate::game::*;
use crate::rng::Rng;

const NONE: u16 = u16::MAX;

#[derive(Clone, Copy)]
pub struct Seen {
    /// `fresh[c] = k`: the player could not follow colour c, and drew k cards since.
    /// Only those k cards can be of colour c.
    pub fresh: [u16; 4],
    /// Colour the player last picked with a wild; they probably hold some.
    pub likes: Option<u8>,
}

impl Default for Seen {
    fn default() -> Self {
        Seen { fresh: [NONE; 4], likes: None }
    }
}

#[derive(Clone, Copy, Default)]
pub struct Knowledge {
    pub seen: [Seen; MAXP],
}

impl Knowledge {
    /// The player drew on their own turn while `color` was in force.
    pub fn on_turn_draw(&mut self, p: usize, color: u8) {
        if color < 4 {
            self.seen[p].fresh[color as usize] = 0;
        }
        self.on_cards_received(p, 1);
    }

    pub fn on_cards_received(&mut self, p: usize, k: u16) {
        for f in self.seen[p].fresh.iter_mut() {
            if *f != NONE {
                *f = f.saturating_add(k);
            }
        }
    }

    /// `left` is the hand size after the play.
    pub fn on_play(&mut self, p: usize, card: Card, chosen: u8, left: u16) {
        let s = &mut self.seen[p];
        for c in 0..4u8 {
            let f = &mut s.fresh[c as usize];
            if *f == NONE {
                continue;
            }
            if color(card) == c {
                if *f == 0 {
                    *f = NONE;
                } else {
                    *f -= 1;
                }
            }
            if *f != NONE {
                *f = (*f).min(left);
            }
        }
        if is_wild(card) {
            s.likes = (chosen < 4).then_some(chosen);
        } else if s.likes == Some(color(card)) {
            s.likes = None;
        }
    }

    /// Updates the public inferences after `m` turned `before` into `after`.
    pub fn observe(&mut self, before: &State, m: Move, after: &State) {
        let p = before.turn;
        match m {
            Move::Draw => self.on_turn_draw(p, before.color),
            Move::Play { card, color } => self.on_play(p, card, color, after.hands[p].n as u16),
            Move::Pass => {}
        }
        for q in 0..before.np {
            if q != p && after.hands[q].n > before.hands[q].n {
                self.on_cards_received(q, (after.hands[q].n - before.hands[q].n) as u16);
            }
        }
    }

    pub fn void_mask(&self, p: usize) -> u8 {
        (0..4).fold(0, |m, c| if self.seen[p].fresh[c] == 0 { m | 1 << c } else { m })
    }

    /// Builds a full state consistent with what `me` knows. `view` holds `me`'s real
    /// hand, the public piles and the hand sizes of the others in `sizes`.
    pub fn sample(&self, view: &State, me: usize, sizes: &[u8; MAXP], unseen: &[Card], rng: &mut Rng) -> State {
        let mut s = *view;
        s.rng = Rng::new(rng.next());
        let mut pool = [0 as Card; DECK];
        let mut n = unseen.len().min(DECK);
        pool[..n].copy_from_slice(&unseen[..n]);
        for i in (1..n).rev() {
            pool.swap(i, rng.below(i + 1));
        }
        for d in 1..s.np {
            let p = (me + d) % s.np;
            s.hands[p] = Hand::EMPTY;
            s.void[p] = self.void_mask(p);
            let seen = self.seen[p];
            let size = sizes[p] as usize;
            let mut likes = seen.likes.filter(|_| rng.unit() < 0.75);
            // Oldest slots first: they carry the most restrictions.
            for slot in (0..size).rev() {
                if n == 0 {
                    break;
                }
                let mut forbidden = 0u8;
                for c in 0..4 {
                    if seen.fresh[c] != NONE && slot >= seen.fresh[c] as usize && rng.unit() < 0.97 {
                        forbidden |= 1 << c;
                    }
                }
                let ok = |c: Card| color(c) >= 4 || forbidden >> color(c) & 1 == 0;
                let mut pick = None;
                if let Some(l) = likes {
                    if forbidden >> l & 1 == 0 {
                        pick = (0..n).rev().find(|&i| color(pool[i]) == l);
                        likes = None;
                    }
                }
                if pick.is_none() {
                    // Holding a wild after drawing is unlikely but not impossible.
                    let avoid_wild = forbidden != 0 && rng.unit() < 0.6;
                    pick = (0..n).rev().find(|&i| ok(pool[i]) && !(avoid_wild && is_wild(pool[i])));
                }
                let i = pick.unwrap_or(n - 1);
                s.hands[p].add(pool[i]);
                n -= 1;
                pool[i] = pool[n];
            }
        }
        rng.shuffle(&mut pool[..n]);
        s.deck = Pile::EMPTY;
        s.deck.c[..n].copy_from_slice(&pool[..n]);
        s.deck.n = n;
        s
    }
}
