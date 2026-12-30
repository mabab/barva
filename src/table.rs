//! One match at the table: any seat may be a person or a bot. Every change is reported
//! as a list of events the UI can animate, so the rules live only here.

use std::time::Duration;

use crate::card::*;
use crate::game::*;
use crate::knowledge::Knowledge;
use crate::policy::{self, DEFAULT_WEIGHTS};
use crate::rng::Rng;
use crate::search::{self, Config, View};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Level {
    /// Plays the heuristic but slips often.
    Easy,
    /// The tuned heuristic.
    Medium,
    /// Monte Carlo search.
    Hard,
}

impl Level {
    pub fn parse(s: &str) -> Level {
        match s {
            "easy" => Level::Easy,
            "medium" => Level::Medium,
            _ => Level::Hard,
        }
    }

    /// How likely a bot notices that you forgot to call your last card.
    fn catch_chance(self) -> f64 {
        match self {
            Level::Easy => 0.35,
            Level::Medium => 0.7,
            Level::Hard => 1.0,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Event {
    Deal { dealer: usize },
    Play { p: usize, card: Card, color: u8 },
    /// `cards` is filled only for seats held by people; each viewer is sent only their own.
    Draw { p: usize, n: usize, cards: Vec<Card>, penalty: bool },
    Pass { p: usize },
    Skip { p: usize },
    Reverse { dir: i8 },
    Reshuffle,
    Call { p: usize },
    Caught { p: usize, by: usize },
    Win { p: usize, points: u32 },
}

pub struct Table {
    pub state: State,
    pub knowledge: Knowledge,
    pub level: Level,
    pub think: Duration,
    pub threads: usize,
    pub scores: Vec<u32>,
    /// Match ends when somebody reaches this; 0 plays single rounds.
    pub target: u32,
    pub round: u32,
    dealer: usize,
    rng: Rng,
    /// Which seats are played by people.
    pub humans: [bool; MAXP],
    /// Who said "last card" for their coming play.
    called: [bool; MAXP],
    /// Somebody went down to one card without calling; others may still catch it.
    pub uncalled: Option<usize>,
    /// The round opened on a wild and a person starts, so the colour is theirs to name.
    pub choose_color: bool,
}

impl Table {
    /// One person in seat 0 against bots.
    pub fn new(players: usize, level: Level, target: u32, seed: u64) -> (Table, Vec<Event>) {
        Table::with_humans(players, &[0], level, target, seed)
    }

    pub fn with_humans(players: usize, people: &[usize], level: Level, target: u32, seed: u64) -> (Table, Vec<Event>) {
        let mut humans = [false; MAXP];
        people.iter().for_each(|&p| humans[p] = true);
        let np = players.clamp(2, 4);
        let mut rng = Rng::new(seed);
        let dealer = rng.below(np);
        let mut t = Table {
            state: State::empty(np, Rules::default(), 0),
            knowledge: Knowledge::default(),
            level,
            think: Duration::from_millis(450),
            threads: std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1),
            scores: vec![0; np],
            target,
            round: 0,
            dealer,
            rng,
            humans,
            called: [false; MAXP],
            uncalled: None,
            choose_color: false,
        };
        let ev = t.deal();
        (t, ev)
    }

    pub fn match_winner(&self) -> Option<usize> {
        if self.state.winner.is_none() {
            return None;
        }
        if self.target == 0 {
            return self.state.winner;
        }
        (0..self.state.np).filter(|&p| self.scores[p] >= self.target).max_by_key(|&p| self.scores[p])
    }

    fn deal(&mut self) -> Vec<Event> {
        let np = self.state.np;
        let first = (self.dealer + 1) % np;
        self.state = State::deal(np, Rules::default(), self.rng.next(), first);
        self.knowledge = Knowledge::default();
        self.called = [false; MAXP];
        self.uncalled = None;
        self.round += 1;
        let mut ev = vec![Event::Deal { dealer: self.dealer }];
        self.choose_color = self.state.top == WILD && self.humans[self.state.turn];
        let s = &self.state;
        match rank(s.top) {
            SKIP => ev.push(Event::Skip { p: first }),
            REVERSE => ev.push(Event::Reverse { dir: s.dir }),
            DRAW2 => ev.push(Event::Skip { p: first }),
            _ => {}
        }
        ev
    }

    /// Starts the next round (or a fresh match once it is over).
    pub fn next_round(&mut self) -> Result<Vec<Event>, &'static str> {
        if self.state.winner.is_none() {
            return Err("the round is still going");
        }
        if self.match_winner().is_some() && self.target != 0 {
            self.scores.iter_mut().for_each(|s| *s = 0);
            self.round = 0;
        }
        self.dealer = (self.dealer + 1) % self.state.np;
        Ok(self.deal())
    }

    /// Applies a legal move of the player to act and describes what happened.
    fn perform(&mut self, m: Move) -> Vec<Event> {
        let before = self.state;
        let p = before.turn;
        self.state.apply(m);
        self.knowledge.observe(&before, m, &self.state);
        let s = &self.state;
        let mut ev = Vec::new();

        // Cards that entered hands, and whether the pile had to be rebuilt for them.
        let mut gained = [0usize; MAXP];
        for q in 0..s.np {
            let played = matches!(m, Move::Play { .. }) && q == p;
            gained[q] = (s.hands[q].n as usize + played as usize).saturating_sub(before.hands[q].n as usize);
        }
        let total: usize = gained.iter().sum();
        // A play puts one card on the discard pile before anybody draws.
        let available = before.deck.n;
        let reshuffled = total > available;
        let fresh = |q: usize| -> Vec<Card> {
            (0..NCARD as u8)
                .flat_map(|c| {
                    let now = s.hands[q].cnt[c as usize] as usize;
                    let mut had = before.hands[q].cnt[c as usize] as usize;
                    if q == p && matches!(m, Move::Play { card, .. } if card == c) {
                        had = had.saturating_sub(1);
                    }
                    std::iter::repeat(c).take(now.saturating_sub(had))
                })
                .collect()
        };

        match m {
            Move::Play { card, color } => ev.push(Event::Play { p, card, color }),
            Move::Pass => ev.push(Event::Pass { p }),
            // Nothing left anywhere to draw: the turn just moves on.
            Move::Draw if total == 0 => ev.push(Event::Pass { p }),
            Move::Draw => {}
        }
        if reshuffled {
            ev.push(Event::Reshuffle);
        }
        for q in 0..s.np {
            if gained[q] > 0 {
                let cards = if self.humans[q] { fresh(q) } else { Vec::new() };
                ev.push(Event::Draw { p: q, n: gained[q], cards, penalty: q != p });
            }
        }
        if let Move::Play { card, .. } = m {
            let r = rank(card);
            if card == WILD4 || (card < WILD && (r == SKIP || r == DRAW2 || (r == REVERSE && s.np == 2))) {
                ev.push(Event::Skip { p: before.next_of(p, 1) });
            }
            if card < WILD && r == REVERSE && s.np > 2 {
                ev.push(Event::Reverse { dir: s.dir });
            }
            if s.winner.is_none() && s.hands[p].n == 1 {
                if !self.humans[p] || self.called[p] {
                    ev.push(Event::Call { p });
                } else {
                    self.uncalled = Some(p);
                }
            }
        }
        if !matches!(m, Move::Draw) {
            self.called[p] = false;
        }
        if let Some(w) = s.winner {
            let points = s.score();
            self.scores[w] += points;
            self.uncalled = None;
            ev.push(Event::Win { p: w, points });
        }
        ev
    }

    /// A person says their last card is coming (or has just come) out.
    pub fn call(&mut self, seat: usize) -> Result<Vec<Event>, &'static str> {
        if self.state.winner.is_some() {
            return Err("the round is over");
        }
        if self.uncalled == Some(seat) {
            self.uncalled = None;
            return Ok(vec![Event::Call { p: seat }]);
        }
        if self.state.turn == seat && self.state.hands[seat].n == 2 {
            self.called[seat] = true;
            return Ok(Vec::new());
        }
        Err("nothing to call")
    }

    /// Seat `by` points out that somebody else forgot to call.
    pub fn catch(&mut self, by: usize) -> Result<Vec<Event>, &'static str> {
        match self.uncalled {
            Some(p) if p != by && self.state.winner.is_none() => {
                self.uncalled = None;
                Ok(self.penalise(p, by))
            }
            _ => Err("nobody to catch"),
        }
    }

    /// Two cards for a forgotten call.
    fn penalise(&mut self, p: usize, by: usize) -> Vec<Event> {
        let before = self.state.hands[p];
        let reshuffled = self.state.deck.n < 2;
        self.state.give(p, 2);
        let cards: Vec<Card> = (0..NCARD as u8)
            .flat_map(|c| {
                let n = self.state.hands[p].cnt[c as usize] - before.cnt[c as usize];
                std::iter::repeat(c).take(n as usize)
            })
            .collect();
        self.knowledge.on_cards_received(p, cards.len() as u16);
        let mut ev = vec![Event::Caught { p, by }];
        if reshuffled {
            ev.push(Event::Reshuffle);
        }
        let n = cards.len();
        let cards = if self.humans[p] { cards } else { Vec::new() };
        ev.push(Event::Draw { p, n, cards, penalty: true });
        ev
    }

    pub fn name_color(&mut self, seat: usize, color: u8) -> Result<Vec<Event>, &'static str> {
        if !self.choose_color || self.state.turn != seat || color > 3 {
            return Err("no colour to name");
        }
        self.choose_color = false;
        self.state.color = color;
        Ok(Vec::new())
    }

    /// A move by the person in `seat`.
    pub fn act(&mut self, seat: usize, m: Move) -> Result<Vec<Event>, &'static str> {
        if self.state.turn != seat || self.state.winner.is_some() {
            return Err("not your turn");
        }
        if self.choose_color {
            return Err("name a colour first");
        }
        if !self.state.is_legal(m) {
            return Err("illegal move");
        }
        // The next action closes the window in which a missed call could be punished.
        self.uncalled = None;
        Ok(self.perform(m))
    }

    /// The person in `seat` has left; a bot takes over the cards.
    pub fn make_bot(&mut self, seat: usize) {
        self.humans[seat] = false;
        if self.state.turn == seat {
            self.choose_color = false;
        }
    }

    /// True while some bot could still notice a forgotten call.
    pub fn bot_can_catch(&self) -> bool {
        self.uncalled.is_some_and(|p| (0..self.state.np).any(|q| q != p && !self.humans[q]))
    }

    fn bot_move(&mut self) -> Move {
        let s = &self.state;
        match self.level {
            Level::Easy => policy::choose(s, &DEFAULT_WEIGHTS, &mut self.rng, 0.45),
            Level::Medium => policy::choose(s, &DEFAULT_WEIGHTS, &mut self.rng, 0.0),
            Level::Hard => {
                let view = View::from_state(s, self.knowledge);
                let cfg = Config { time: self.think, threads: self.threads, ..Config::default() };
                search::best_move(&view, &cfg, self.rng.next()).unwrap_or(Move::Draw)
            }
        }
    }

    /// A bot may catch a forgotten call, then the bot whose turn it is makes one move.
    pub fn step(&mut self) -> Result<Vec<Event>, &'static str> {
        if self.state.winner.is_some() {
            return Err("the round is over");
        }
        if self.bot_can_catch() {
            let p = self.uncalled.take().unwrap();
            if self.rng.unit() < self.level.catch_chance() {
                let bots: Vec<usize> = (0..self.state.np).filter(|&q| q != p && !self.humans[q]).collect();
                let by = bots[self.rng.below(bots.len())];
                return Ok(self.penalise(p, by));
            }
            // Nobody noticed, and it is a person's turn: the window simply closes.
            if self.humans[self.state.turn] {
                return Ok(Vec::new());
            }
        }
        if self.humans[self.state.turn] {
            return Err("it is your turn");
        }
        let m = self.bot_move();
        Ok(self.perform(m))
    }

    /// Moves for a person who is away, so the others are not left waiting.
    pub fn autoplay(&mut self) -> Result<Vec<Event>, &'static str> {
        if self.state.winner.is_some() {
            return Err("the round is over");
        }
        self.choose_color = false;
        self.uncalled = None;
        let m = self.bot_move();
        let p = self.state.turn;
        self.called[p] = true;
        Ok(self.perform(m))
    }

    /// What the engine would do in the human's place, with the alternatives.
    pub fn hint(&mut self) -> Result<Vec<search::MoveStat>, &'static str> {
        if self.state.turn != 0 || self.state.winner.is_some() {
            return Err("not your turn");
        }
        let view = View::from_state(&self.state, self.knowledge);
        let cfg = Config { time: Duration::from_millis(700), threads: self.threads, ..Config::default() };
        Ok(search::analyse(&view, &cfg, self.rng.next()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Plays whole matches and checks that the events account for every card that moved.
    #[test]
    fn events_account_for_every_hand() {
        for seed in 0..300u64 {
            let np = 2 + (seed % 3) as usize;
            let (mut t, _) = Table::new(np, Level::Easy, 200, seed);
            let mut rng = Rng::new(seed);
            let mut rounds = 0;
            let mut steps = 0;
            while rounds < 3 {
                let before: Vec<usize> = (0..np).map(|p| t.state.hands[p].n as usize).collect();
                let ev = if t.state.winner.is_some() {
                    rounds += 1;
                    t.next_round().unwrap();
                    continue;
                } else if t.choose_color {
                    t.name_color(0, 1).unwrap()
                } else if t.state.turn == 0 {
                    let mut legal = Vec::new();
                    t.state.legal_moves(&mut legal);
                    if t.state.hands[0].n == 2 && rng.below(2) == 0 {
                        t.call(0).unwrap();
                    }
                    t.act(0, legal[rng.below(legal.len())]).unwrap()
                } else {
                    t.step().unwrap()
                };
                let mut now = before.clone();
                for e in &ev {
                    match e {
                        Event::Play { p, .. } => now[*p] -= 1,
                        Event::Draw { p, n, cards, .. } => {
                            now[*p] += *n;
                            if *p == 0 {
                                assert_eq!(cards.len(), *n, "seed {seed}");
                            }
                        }
                        _ => {}
                    }
                }
                for p in 0..np {
                    assert_eq!(now[p], t.state.hands[p].n as usize, "seed {seed} seat {p} {ev:?}");
                }
                steps += 1;
                assert!(steps < 20_000, "seed {seed} stuck");
            }
        }
    }

    #[test]
    fn a_forgotten_call_never_leaves_the_table_stuck() {
        // Two players: after a Skip the turn stays with the same person.
        let (mut t, _) = Table::new(2, Level::Easy, 0, 1);
        t.choose_color = false;
        t.state.turn = 0;
        for _ in 0..40 {
            t.uncalled = Some(0);
            let ev = t.step().expect("closing the window is not an error");
            if ev.is_empty() {
                assert_eq!(t.uncalled, None);
            }
        }
    }

    /// Whole matches with several people: nobody's cards are lost, hands stay in step.
    #[test]
    fn several_people_can_finish_matches() {
        for seed in 0..200u64 {
            let np = 2 + (seed % 3) as usize;
            let people: Vec<usize> = (0..np).filter(|&p| p == 0 || (seed >> p) & 1 == 0).collect();
            let (mut t, _) = Table::with_humans(np, &people, Level::Easy, 200, seed);
            let mut rng = Rng::new(seed);
            let mut rounds = 0;
            let mut steps = 0;
            while rounds < 3 {
                let turn = t.state.turn;
                if t.state.winner.is_some() {
                    rounds += 1;
                    t.next_round().unwrap();
                } else if let Some(p) = t.uncalled.filter(|_| rng.below(2) == 0) {
                    let by = (p + 1) % np;
                    let had = t.state.hands[p].n;
                    t.catch(by).unwrap();
                    assert_eq!(t.state.hands[p].n, had + 2);
                } else if t.humans[turn] && t.choose_color {
                    t.name_color(turn, 2).unwrap();
                } else if t.humans[turn] {
                    let mut legal = Vec::new();
                    t.state.legal_moves(&mut legal);
                    if rng.below(8) == 0 {
                        t.autoplay().unwrap();
                    } else {
                        t.act(turn, legal[rng.below(legal.len())]).unwrap();
                    }
                } else {
                    t.step().unwrap();
                }
                steps += 1;
                assert!(steps < 30_000, "seed {seed} stuck");
            }
        }
    }
}
