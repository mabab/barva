//! Game state and rules. `State` is a flat `Copy` value so playouts can clone it freely.

use crate::card::*;
use crate::rng::Rng;

pub const MAXP: usize = 10;

#[derive(Clone, Copy, Debug)]
pub struct Rules {
    /// Wild Draw Four is legal only with no card of the current colour.
    pub wd4_restricted: bool,
    /// A player may draw although a card in hand is playable.
    pub voluntary_draw: bool,
    /// After drawing, a playable drawn card may be played at once.
    pub play_drawn: bool,
}

impl Default for Rules {
    fn default() -> Self {
        Rules { wd4_restricted: true, voluntary_draw: true, play_drawn: true }
    }
}

#[derive(Clone, Copy)]
pub struct Hand {
    pub cnt: [u8; NCARD],
    pub n: u8,
    pub by_color: [u8; 5],
}

impl Hand {
    pub const EMPTY: Hand = Hand { cnt: [0; NCARD], n: 0, by_color: [0; 5] };

    #[inline]
    pub fn add(&mut self, c: Card) {
        self.cnt[c as usize] += 1;
        self.n += 1;
        self.by_color[color(c) as usize] += 1;
    }

    #[inline]
    pub fn remove(&mut self, c: Card) {
        debug_assert!(self.cnt[c as usize] > 0);
        self.cnt[c as usize] -= 1;
        self.n -= 1;
        self.by_color[color(c) as usize] -= 1;
    }

    pub fn points(&self) -> u32 {
        (0..NCARD).map(|c| self.cnt[c] as u32 * points(c as Card)).sum()
    }

    pub fn cards(&self) -> Vec<Card> {
        (0..NCARD as u8).flat_map(|c| std::iter::repeat(c).take(self.cnt[c as usize] as usize)).collect()
    }
}

#[derive(Clone, Copy)]
pub struct Pile {
    pub c: [Card; DECK],
    pub n: usize,
}

impl Pile {
    pub const EMPTY: Pile = Pile { c: [0; DECK], n: 0 };

    #[inline]
    pub fn push(&mut self, c: Card) {
        if self.n < DECK {
            self.c[self.n] = c;
            self.n += 1;
        }
    }

    #[inline]
    pub fn pop(&mut self) -> Option<Card> {
        if self.n == 0 {
            None
        } else {
            self.n -= 1;
            Some(self.c[self.n])
        }
    }

    pub fn as_slice(&self) -> &[Card] {
        &self.c[..self.n]
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Move {
    /// `color` is the colour in force afterwards (the chosen one for wilds).
    Play { card: Card, color: u8 },
    Draw,
    /// Keep the card just drawn.
    Pass,
}

#[derive(Clone, Copy)]
pub struct State {
    pub np: usize,
    pub hands: [Hand; MAXP],
    pub deck: Pile,
    /// Discarded cards under the top card.
    pub discard: Pile,
    pub top: Card,
    pub color: u8,
    pub turn: usize,
    pub dir: i8,
    /// Set while the current player decides what to do with a drawn card.
    pub drawn: Option<Card>,
    pub winner: Option<usize>,
    /// Public hint per player: bit `c` set when they drew instead of following colour `c`.
    pub void: [u8; MAXP],
    pub stalls: u8,
    pub rules: Rules,
    pub rng: Rng,
}

impl State {
    pub fn empty(np: usize, rules: Rules, seed: u64) -> State {
        State {
            np,
            hands: [Hand::EMPTY; MAXP],
            deck: Pile::EMPTY,
            discard: Pile::EMPTY,
            top: 0,
            color: 0,
            turn: 0,
            dir: 1,
            drawn: None,
            winner: None,
            void: [0; MAXP],
            stalls: 0,
            rules,
            rng: Rng::new(seed),
        }
    }

    /// Deals a new round; `first` is the player left of the dealer.
    pub fn deal(np: usize, rules: Rules, seed: u64, first: usize) -> State {
        let mut s = State::empty(np, rules, seed);
        for c in 0..NCARD as u8 {
            for _ in 0..copies(c) {
                s.deck.push(c);
            }
        }
        let mut rng = s.rng;
        rng.shuffle(&mut s.deck.c[..s.deck.n]);
        for _ in 0..7 {
            for p in 0..np {
                let c = s.deck.pop().unwrap();
                s.hands[p].add(c);
            }
        }
        let mut top = s.deck.pop().unwrap();
        while top == WILD4 {
            let at = rng.below(s.deck.n);
            std::mem::swap(&mut top, &mut s.deck.c[at]);
        }
        s.rng = rng;
        s.top = top;
        s.turn = first % np;
        if top == WILD {
            let h = &s.hands[s.turn];
            s.color = (0..4u8).max_by_key(|&c| h.by_color[c as usize]).unwrap();
        } else {
            s.color = color(top);
            match rank(top) {
                SKIP => s.turn = s.next_of(s.turn, 1),
                REVERSE => {
                    s.dir = -1;
                    // The dealer (player before `first`) starts.
                    s.turn = (first + np - 1) % np;
                }
                DRAW2 => {
                    let p = s.turn;
                    s.give(p, 2);
                    s.turn = s.next_of(p, 1);
                }
                _ => {}
            }
        }
        s
    }

    #[inline]
    pub fn next_of(&self, p: usize, steps: usize) -> usize {
        let np = self.np as isize;
        (p as isize + self.dir as isize * steps as isize).rem_euclid(np) as usize
    }

    #[inline]
    pub fn matches(&self, c: Card) -> bool {
        if c >= WILD {
            true
        } else {
            c / 13 == self.color || (self.top < WILD && c % 13 == self.top % 13)
        }
    }

    #[inline]
    pub fn playable(&self, p: usize, c: Card) -> bool {
        if c == WILD4 && self.rules.wd4_restricted && self.hands[p].by_color[self.color as usize] > 0 {
            return false;
        }
        self.matches(c)
    }

    pub fn legal_moves(&self, out: &mut Vec<Move>) {
        out.clear();
        if self.winner.is_some() {
            return;
        }
        let p = self.turn;
        let push = |c: Card, out: &mut Vec<Move>| {
            if is_wild(c) {
                for col in 0..4 {
                    out.push(Move::Play { card: c, color: col });
                }
            } else {
                out.push(Move::Play { card: c, color: color(c) });
            }
        };
        if let Some(d) = self.drawn {
            if self.playable(p, d) {
                push(d, out);
            }
            out.push(Move::Pass);
            return;
        }
        let h = &self.hands[p];
        for c in 0..NCARD as u8 {
            if h.cnt[c as usize] > 0 && self.playable(p, c) {
                push(c, out);
            }
        }
        if out.is_empty() || self.rules.voluntary_draw {
            out.push(Move::Draw);
        }
    }

    pub fn is_legal(&self, m: Move) -> bool {
        let mut v = Vec::new();
        self.legal_moves(&mut v);
        v.contains(&m)
    }

    fn reshuffle(&mut self) {
        std::mem::swap(&mut self.deck, &mut self.discard);
        self.discard.n = 0;
        let mut rng = self.rng;
        rng.shuffle(&mut self.deck.c[..self.deck.n]);
        self.rng = rng;
    }

    fn draw_one(&mut self) -> Option<Card> {
        if self.deck.n == 0 {
            self.reshuffle();
        }
        self.deck.pop()
    }

    /// Makes a player draw `k` cards outside their turn.
    pub fn give(&mut self, p: usize, k: usize) {
        for _ in 0..k {
            match self.draw_one() {
                Some(c) => self.hands[p].add(c),
                None => break,
            }
        }
        self.void[p] = 0;
    }

    pub fn apply(&mut self, m: Move) {
        let p = self.turn;
        match m {
            Move::Draw => {
                let had_follow = self.hands[p].by_color[self.color as usize] > 0;
                if !had_follow {
                    self.void[p] |= 1 << self.color;
                }
                match self.draw_one() {
                    Some(c) => {
                        self.stalls = 0;
                        self.hands[p].add(c);
                        if self.rules.play_drawn && self.playable(p, c) {
                            self.drawn = Some(c);
                        } else {
                            self.turn = self.next_of(p, 1);
                        }
                    }
                    None => {
                        self.stalls += 1;
                        self.turn = self.next_of(p, 1);
                        if self.stalls as usize >= self.np * 2 {
                            self.finish_blocked();
                        }
                    }
                }
            }
            Move::Pass => {
                self.drawn = None;
                self.turn = self.next_of(p, 1);
            }
            Move::Play { card, color: col } => {
                self.stalls = 0;
                self.drawn = None;
                self.hands[p].remove(card);
                self.discard.push(self.top);
                self.top = card;
                self.color = col;
                let mut step = 1;
                if card == WILD4 {
                    let q = self.next_of(p, 1);
                    self.give(q, 4);
                    step = 2;
                } else if card < WILD {
                    match card % 13 {
                        SKIP => step = 2,
                        REVERSE => {
                            self.dir = -self.dir;
                            if self.np == 2 {
                                step = 2;
                            }
                        }
                        DRAW2 => {
                            let q = self.next_of(p, 1);
                            self.give(q, 2);
                            step = 2;
                        }
                        _ => {}
                    }
                }
                if self.hands[p].n == 0 {
                    self.winner = Some(p);
                }
                self.turn = self.next_of(p, step);
            }
        }
    }

    /// Nobody can move and nothing is left to draw: the cheapest hand takes the round.
    pub fn finish_blocked(&mut self) {
        self.winner = (0..self.np).min_by_key(|&p| (self.hands[p].points(), self.hands[p].n));
    }

    /// Round score for the winner: the value of all other hands.
    pub fn score(&self) -> u32 {
        match self.winner {
            Some(w) => (0..self.np).filter(|&p| p != w).map(|p| self.hands[p].points()).sum(),
            None => 0,
        }
    }
}
