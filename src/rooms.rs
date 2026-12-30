//! Multiplayer rooms. A room lives in memory: people join by code, bots fill the empty
//! seats, and every change is kept as a short log that each player reads from their chair.
//! Bots move when somebody asks for news, so there are no background threads.

use std::collections::{HashMap, VecDeque};
use std::io::Read;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::card::*;
use crate::game::Move;
use crate::json::Value;
use crate::table::{Event, Level, Table};
use crate::wire::{events_json, quote, state_json};

const MAX_ROOMS: usize = 200;
const IDLE: Duration = Duration::from_secs(30 * 60);
/// A player who has not asked for news this long is played for.
const AWAY: Duration = Duration::from_secs(30);
const KEPT: usize = 64;
const MOVE_PAUSE: Duration = Duration::from_millis(1400);
/// Long enough for the cards to be dealt on screen.
const DEAL_PAUSE: Duration = Duration::from_millis(7000);
/// How long a forgotten call stays unnoticed by the bots.
const CATCH_PAUSE: Duration = Duration::from_millis(3000);
const BOT_NAMES: [&str; 4] = ["Тарас", "Марічка", "Остап", "Соломія"];

struct Member {
    name: String,
    token: String,
    seen: Instant,
}

struct Frame {
    seq: u64,
    /// One rendering per seat; empty for seats without a person.
    views: Vec<String>,
}

struct Room {
    code: String,
    seats: Vec<Option<Member>>,
    level: Level,
    target: u32,
    table: Option<Table>,
    seq: u64,
    log: VecDeque<Frame>,
    moved: Instant,
    pause: Duration,
    touched: Instant,
}

#[derive(Default)]
pub struct Rooms {
    map: Mutex<HashMap<String, Arc<Mutex<Room>>>>,
}

pub fn random_u64() -> u64 {
    let mut b = [0u8; 8];
    std::fs::File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(&mut b))
        .expect("no source of randomness");
    u64::from_le_bytes(b)
}

fn new_code() -> String {
    const LETTERS: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let mut r = random_u64();
    (0..6)
        .map(|_| {
            let c = LETTERS[(r % 32) as usize] as char;
            r /= 32;
            c
        })
        .collect()
}

/// Characters that take no space or turn the text around, so a name could pass for another.
fn invisible(c: char) -> bool {
    matches!(c, '\u{ad}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}')
}

fn clean_name(raw: &str) -> String {
    let visible: String = raw.chars().filter(|&c| !c.is_control() && !invisible(c)).collect();
    let name: String = visible.trim().chars().take(14).collect();
    if name.is_empty() {
        "Гість".into()
    } else {
        name
    }
}

impl Room {
    fn names(&self) -> Vec<String> {
        self.seats
            .iter()
            .enumerate()
            .map(|(i, m)| m.as_ref().map_or_else(|| BOT_NAMES[i].to_string(), |m| m.name.clone()))
            .collect()
    }

    /// The first person still here runs the room.
    fn host(&self) -> Option<usize> {
        let present = |i: &usize| self.seats[*i].as_ref().is_some_and(|m| m.seen.elapsed() < AWAY);
        let all = 0..self.seats.len();
        all.clone().find(present).or_else(|| all.clone().find(|&i| self.seats[i].is_some()))
    }

    fn view(&self, table: &Table, seq: u64, events: &[Event], seat: usize, snapshot: bool) -> String {
        format!(
            r#"{{"seq":{seq},"snapshot":{snapshot},"events":{},"state":{}}}"#,
            events_json(events, table.state.np, seat),
            state_json(table, seat, Some(&self.names()))
        )
    }

    fn record(&mut self, events: Vec<Event>) {
        self.seq += 1;
        let Some(table) = &self.table else { return };
        let views = (0..self.seats.len())
            .map(|i| match self.seats[i] {
                Some(_) => self.view(table, self.seq, &events, i, false),
                None => String::new(),
            })
            .collect();
        self.log.push_back(Frame { seq: self.seq, views });
        while self.log.len() > KEPT {
            self.log.pop_front();
        }
        self.moved = Instant::now();
        self.pause = if events.iter().any(|e| matches!(e, Event::Deal { .. })) { DEAL_PAUSE } else { MOVE_PAUSE };
    }

    /// Makes at most one move for whoever is not going to make it themselves.
    fn advance(&mut self) {
        let waited = self.moved.elapsed();
        let Some(table) = &mut self.table else { return };
        if table.state.winner.is_some() {
            return;
        }
        let turn = table.state.turn;
        let person = table.humans[turn];
        let result = if table.uncalled.is_some() && waited < CATCH_PAUSE {
            if person {
                self.away_move(turn, waited)
            } else {
                None
            }
        } else if table.bot_can_catch() || (!person && waited >= self.pause) {
            table.step().ok()
        } else if person {
            self.away_move(turn, waited)
        } else {
            None
        };
        if let Some(events) = result {
            self.record(events);
        }
    }

    fn away_move(&mut self, turn: usize, waited: Duration) -> Option<Vec<Event>> {
        let away = self.seats[turn].as_ref().is_none_or(|m| m.seen.elapsed() > AWAY);
        if away && waited >= self.pause {
            self.table.as_mut()?.autoplay().ok()
        } else {
            None
        }
    }

    fn start(&mut self) -> Result<(), &'static str> {
        if self.table.is_some() {
            return Err("the game has already started");
        }
        let people: Vec<usize> = (0..self.seats.len()).filter(|&i| self.seats[i].is_some()).collect();
        // The seed comes from the system so that nobody can guess the deck.
        let (mut table, events) = Table::with_humans(self.seats.len(), &people, self.level, self.target, random_u64());
        table.threads = table.threads.min(2);
        self.table = Some(table);
        self.record(events);
        Ok(())
    }

    fn act(&mut self, seat: usize, req: &Value) -> Result<(), &'static str> {
        let text = |k: &str| req.get(k).and_then(Value::str).unwrap_or("");
        let host = self.host();
        let table = self.table.as_mut().ok_or("the game has not started")?;
        let action = text("action");
        let events = match action {
            "draw" => table.act(seat, Move::Draw)?,
            "pass" => table.act(seat, Move::Pass)?,
            "call" => table.call(seat)?,
            "catch" => table.catch(seat)?,
            "color" => table.name_color(seat, parse_color(text("color")).ok_or("unknown colour")?)?,
            "play" => {
                let card = parse(text("card")).ok_or("unknown card")?;
                let chosen = if is_wild(card) { parse_color(text("color")).ok_or("pick a colour")? } else { color(card) };
                table.act(seat, Move::Play { card, color: chosen })?
            }
            "next" => {
                // Somebody else may have dealt already.
                if table.state.winner.is_none() {
                    return Ok(());
                }
                if host != Some(seat) {
                    return Err("only the host deals");
                }
                table.next_round()?
            }
            _ => return Err("unknown action"),
        };
        // Announcing the last card ahead of time changes nothing anyone can see yet.
        if !(action == "call" && events.is_empty()) {
            self.record(events);
        }
        Ok(())
    }

    fn news(&self, seat: usize, since: u64, resume: bool) -> String {
        let host = self.host();
        let members: Vec<String> = self.seats.iter().map(|m| m.as_ref().map_or("null".into(), |m| quote(&m.name))).collect();
        let frames = match &self.table {
            None => Vec::new(),
            Some(table) => {
                let missed = self.log.front().is_some_and(|f| f.seq > since.saturating_add(1));
                if resume || missed {
                    vec![self.view(table, self.seq, &[], seat, true)]
                } else {
                    self.log.iter().filter(|f| f.seq > since).map(|f| f.views[seat].clone()).collect()
                }
            }
        };
        format!(
            r#"{{"code":"{}","seat":{seat},"host":{},"host_name":{},"started":{},"members":[{}],"seq":{},"frames":[{}]}}"#,
            self.code,
            host == Some(seat),
            quote(&host.and_then(|h| self.seats[h].as_ref()).map_or_else(String::new, |m| m.name.clone())),
            self.table.is_some(),
            members.join(","),
            self.seq,
            frames.join(",")
        )
    }
}

impl Rooms {
    fn find(&self, code: &str) -> Result<Arc<Mutex<Room>>, &'static str> {
        self.map.lock().unwrap_or_else(|e| e.into_inner()).get(code).cloned().ok_or("unknown room")
    }

    fn create(&self, req: &Value) -> Result<String, &'static str> {
        // The parser accepts "nan", which `clamp` would let through.
        let number = |k: &str| req.get(k).and_then(Value::num).filter(|n| n.is_finite());
        let size = number("players").unwrap_or(4.0).clamp(2.0, 4.0) as usize;
        let target = number("target").unwrap_or(200.0).clamp(0.0, 10_000.0) as u32;
        let level = Level::parse(req.get("level").and_then(Value::str).unwrap_or(""));
        let token = format!("{:016x}{:016x}", random_u64(), random_u64());
        let mut map = self.map.lock().unwrap_or_else(|e| e.into_inner());
        map.retain(|_, r| r.try_lock().map_or(true, |r| r.touched.elapsed() < IDLE));
        if map.len() >= MAX_ROOMS {
            return Err("the server is full");
        }
        let mut code = new_code();
        while map.contains_key(&code) {
            code = new_code();
        }
        let mut seats: Vec<Option<Member>> = (0..size).map(|_| None).collect();
        let mut name = clean_name(req.get("name").and_then(Value::str).unwrap_or(""));
        if BOT_NAMES.iter().any(|b| b.to_lowercase() == name.to_lowercase()) {
            name = format!("{name} 1");
        }
        seats[0] = Some(Member {
            name,
            token: token.clone(),
            seen: Instant::now(),
        });
        let room = Room {
            code: code.clone(),
            seats,
            level,
            target,
            table: None,
            seq: 0,
            log: VecDeque::new(),
            moved: Instant::now(),
            pause: MOVE_PAUSE,
            touched: Instant::now(),
        };
        map.insert(code.clone(), Arc::new(Mutex::new(room)));
        Ok(format!(r#"{{"code":"{code}","token":"{token}"}}"#))
    }

    pub fn api(&self, path: &str, req: &Value) -> Result<String, &'static str> {
        if path == "/api/room/create" {
            return self.create(req);
        }
        let text = |k: &str| req.get(k).and_then(Value::str).unwrap_or("");
        let code = text("code").to_uppercase();
        let shared = self.find(&code)?;
        // A panic in an earlier request must not wedge the room.
        let mut room = shared.lock().unwrap_or_else(|e| e.into_inner());

        if path == "/api/room/join" {
            if room.table.is_some() {
                return Err("the game has already started");
            }
            let free = room.seats.iter().position(Option::is_none).ok_or("the room is full")?;
            let mut name = clean_name(text("name"));
            let lower = name.to_lowercase();
            let taken = room.seats.iter().flatten().map(|m| m.name.as_str()).chain(BOT_NAMES);
            if taken.into_iter().any(|other| other.to_lowercase() == lower) {
                name = format!("{name} {}", free + 1);
            }
            let token = format!("{:016x}{:016x}", random_u64(), random_u64());
            room.seats[free] = Some(Member { name, token: token.clone(), seen: Instant::now() });
            room.touched = Instant::now();
            return Ok(format!(r#"{{"code":"{code}","token":"{token}"}}"#));
        }

        let token = text("token");
        let seat = room
            .seats
            .iter()
            .position(|m| m.as_ref().is_some_and(|m| m.token == token))
            .ok_or("not in this room")?;
        room.touched = Instant::now();
        if let Some(m) = &mut room.seats[seat] {
            m.seen = Instant::now();
        }
        match path {
            "/api/room/poll" => {
                room.advance();
                let since = req.get("since").and_then(Value::num).unwrap_or(0.0) as u64;
                Ok(room.news(seat, since, req.get("resume").and_then(Value::bool).unwrap_or(false)))
            }
            "/api/room/start" => {
                if room.host() != Some(seat) {
                    return Err("only the host starts");
                }
                room.start()?;
                Ok(r#"{"ok":true}"#.into())
            }
            "/api/room/act" => {
                room.act(seat, req)?;
                Ok(r#"{"ok":true}"#.into())
            }
            "/api/room/leave" => {
                room.seats[seat] = None;
                if room.seats.iter().all(Option::is_none) {
                    drop(room);
                    self.map.lock().unwrap_or_else(|e| e.into_inner()).remove(&code);
                } else if let Some(table) = &mut room.table {
                    table.make_bot(seat);
                    room.record(Vec::new());
                }
                Ok(r#"{"ok":true}"#.into())
            }
            _ => Err("unknown endpoint"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::parse as json;

    fn call(rooms: &Rooms, path: &str, body: &str) -> Result<Value, &'static str> {
        rooms.api(path, &json(body).unwrap()).map(|s| json(&s).expect("valid JSON"))
    }

    fn text(v: &Value, k: &str) -> String {
        v.get(k).and_then(Value::str).unwrap().to_string()
    }

    #[test]
    fn each_player_sees_only_their_own_cards() {
        let rooms = Rooms::default();
        let a = call(&rooms, "/api/room/create", r#"{"name":"A \"quoted\" \\ name","players":3}"#).unwrap();
        let code = text(&a, "code");
        let b = call(&rooms, "/api/room/join", &format!(r#"{{"code":"{code}","name":"B"}}"#)).unwrap();
        let auth = |t: &Value| format!(r#"{{"code":"{code}","token":"{}""#, text(t, "token"));

        assert_eq!(call(&rooms, "/api/room/start", &format!("{}}}", auth(&b))).err(), Some("only the host starts"));
        call(&rooms, "/api/room/start", &format!("{}}}", auth(&a))).unwrap();
        assert_eq!(
            call(&rooms, "/api/room/join", &format!(r#"{{"code":"{code}","name":"C"}}"#)).err(),
            Some("the game has already started")
        );
        assert_eq!(
            call(&rooms, "/api/room/poll", &format!(r#"{{"code":"{code}","token":"nonsense"}}"#)).err(),
            Some("not in this room")
        );

        let views: Vec<Value> = [&a, &b]
            .iter()
            .map(|t| call(&rooms, "/api/room/poll", &format!("{},\"since\":0}}", auth(t))).unwrap())
            .collect();
        for v in &views {
            let frame = &v.get("frames").and_then(Value::arr).unwrap()[0];
            let state = frame.get("state").unwrap();
            assert_eq!(state.get("hand").and_then(Value::arr).unwrap().len() as f64, state.get("counts").and_then(Value::arr).unwrap()[0].num().unwrap());
            assert!(state.get("reveal").is_none(), "hands stay hidden during a round");
        }
        // Seat 1 sees the first player as their last neighbour.
        let names = |v: &Value| {
            let s = v.get("frames").and_then(Value::arr).unwrap()[0].get("state").unwrap().clone();
            s.get("names").and_then(Value::arr).unwrap().iter().map(|n| n.str().unwrap().to_string()).collect::<Vec<_>>()
        };
        assert_eq!(names(&views[0])[1], "B");
        assert_eq!(names(&views[1])[0], "B");
        assert_eq!(names(&views[1])[2], names(&views[0])[0]);
    }

    #[test]
    fn odd_numbers_do_not_break_a_room() {
        let rooms = Rooms::default();
        for n in ["nan", "inf", "-inf", "-3", "1e300"] {
            call(&rooms, "/api/room/create", &format!(r#"{{"players":{n},"target":{n}}}"#)).expect(n);
        }
    }

    #[test]
    fn names_cannot_pass_for_others() {
        assert_eq!(clean_name("\u{202e}Оля\u{200b}"), "Оля");
        let rooms = Rooms::default();
        let a = call(&rooms, "/api/room/create", r#"{"name":"остап","players":3}"#).unwrap();
        let code = text(&a, "code");
        call(&rooms, "/api/room/join", &format!(r#"{{"code":"{code}","name":"ОСТАП 1"}}"#)).unwrap();
        let news = call(&rooms, "/api/room/poll", &format!(r#"{{"code":"{code}","token":"{}","since":1e300}}"#, text(&a, "token"))).unwrap();
        let members: Vec<&str> = news.get("members").and_then(Value::arr).unwrap().iter().filter_map(Value::str).collect();
        assert_eq!(members, ["остап 1", "ОСТАП 1 2"]);
    }

    #[test]
    fn leaving_hands_the_seat_to_a_bot_and_empties_the_room() {
        let rooms = Rooms::default();
        let a = call(&rooms, "/api/room/create", r#"{"name":"A","players":2}"#).unwrap();
        let code = text(&a, "code");
        let b = call(&rooms, "/api/room/join", &format!(r#"{{"code":"{code}","name":"B"}}"#)).unwrap();
        let auth = |t: &Value| format!(r#"{{"code":"{code}","token":"{}"}}"#, text(t, "token"));
        assert_eq!(call(&rooms, "/api/room/join", &format!(r#"{{"code":"{code}"}}"#)).err(), Some("the room is full"));
        call(&rooms, "/api/room/start", &auth(&a)).unwrap();
        call(&rooms, "/api/room/leave", &auth(&b)).unwrap();
        let news = call(&rooms, "/api/room/poll", &auth(&a)).unwrap();
        let last = news.get("frames").and_then(Value::arr).unwrap().last().unwrap().clone();
        let bots = last.get("state").unwrap().get("bots").and_then(Value::arr).unwrap().to_vec();
        assert_eq!(bots[1].bool(), Some(true));
        call(&rooms, "/api/room/leave", &auth(&a)).unwrap();
        assert_eq!(call(&rooms, "/api/room/poll", &auth(&a)).err(), Some("unknown room"));
    }
}
