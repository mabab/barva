//! JSON request in, JSON decision out. See README.md for the fields.

use std::time::Duration;

use crate::card::*;
use crate::game::*;
use crate::json::{self, Value};
use crate::knowledge::Knowledge;
use crate::search::{self, Config, View};

fn card(v: &Value) -> Result<Card, String> {
    let s = v.str().ok_or("card must be a string")?;
    parse(s).ok_or_else(|| format!("unknown card '{s}'"))
}

fn player(v: Option<&Value>, np: usize, what: &str) -> Result<usize, String> {
    let n = v.and_then(Value::num).ok_or_else(|| format!("missing {what}"))?;
    if n < 0.0 || n.fract() != 0.0 || n as usize >= np {
        return Err(format!("{what} out of range"));
    }
    Ok(n as usize)
}

struct Event {
    p: usize,
    play: Option<(Card, u8)>,
    draw: u16,
    penalty: bool,
    color: Option<u8>,
}

fn replay(events: &[Value], sizes: &[u8; MAXP], np: usize) -> Result<Knowledge, String> {
    let mut list = Vec::new();
    for e in events {
        if e.get("reshuffle").is_some() {
            continue;
        }
        let p = player(e.get("player"), np, "history player")?;
        let color = e.get("color").and_then(Value::str).and_then(parse_color);
        let play = match e.get("play") {
            Some(c) => {
                let c = card(c)?;
                let col = if is_wild(c) { color.unwrap_or(NOCOLOR) } else { crate::card::color(c) };
                Some((c, col))
            }
            None => None,
        };
        let draw = e.get("draw").and_then(Value::num).unwrap_or(0.0).clamp(0.0, DECK as f64) as u16;
        let penalty = e.get("penalty").and_then(Value::bool).unwrap_or(draw >= 2);
        list.push(Event { p, play, draw, penalty, color });
    }
    // Hand size right after each event, reconstructed backwards from the current sizes.
    let mut now: [i32; MAXP] = [0; MAXP];
    for p in 0..np {
        now[p] = sizes[p] as i32;
    }
    let mut after = vec![0u16; list.len()];
    for (i, e) in list.iter().enumerate().rev() {
        after[i] = now[e.p].clamp(0, DECK as i32) as u16;
        now[e.p] += e.play.is_some() as i32 - e.draw as i32;
    }
    let mut k = Knowledge::default();
    let mut current: Option<u8> = None;
    for (i, e) in list.iter().enumerate() {
        if let Some((c, col)) = e.play {
            k.on_play(e.p, c, col, after[i]);
            current = (col < 4).then_some(col);
        } else if e.draw > 0 {
            if e.penalty {
                k.on_cards_received(e.p, e.draw);
            } else {
                k.on_turn_draw(e.p, e.color.or(current).unwrap_or(NOCOLOR));
            }
        }
    }
    Ok(k)
}

/// Turns a request into the decision point it describes.
pub fn view_from(req: &Value) -> Result<View, String> {
    let players = req.get("players").and_then(Value::arr).ok_or("missing players (hand sizes by seat)")?;
    let np = players.len();
    if !(2..=MAXP).contains(&np) {
        return Err("players must list 2 to 10 hand sizes".into());
    }
    let me = player(req.get("me"), np, "me")?;
    let mut rules = Rules::default();
    if let Some(r) = req.get("rules") {
        let flag = |k: &str, d: bool| r.get(k).and_then(Value::bool).unwrap_or(d);
        rules = Rules {
            wd4_restricted: flag("wd4_restricted", rules.wd4_restricted),
            voluntary_draw: flag("voluntary_draw", rules.voluntary_draw),
            play_drawn: flag("play_drawn", rules.play_drawn),
        };
    }
    let mut s = State::empty(np, rules, 0);
    for c in req.get("hand").and_then(Value::arr).ok_or("missing hand")? {
        s.hands[me].add(card(c)?);
        if s.hands[me].n as usize > DECK {
            return Err("hand is too large".into());
        }
    }
    if s.hands[me].n == 0 {
        return Err("hand is empty".into());
    }
    let mut sizes = [0u8; MAXP];
    for (i, v) in players.iter().enumerate() {
        let n = v.num().ok_or("players must be numbers")?;
        sizes[i] = n.clamp(0.0, DECK as f64) as u8;
    }
    sizes[me] = s.hands[me].n;
    s.top = card(req.get("top").ok_or("missing top")?)?;
    s.color = match req.get("color").and_then(Value::str) {
        Some(c) => parse_color(c).ok_or("unknown color")?,
        None if !is_wild(s.top) => crate::card::color(s.top),
        None => return Err("color is required when the top card is wild".into()),
    };
    s.turn = me;
    s.dir = if req.get("direction").and_then(Value::num).unwrap_or(1.0) < 0.0 { -1 } else { 1 };
    if let Some(d) = req.get("drawn") {
        let d = card(d)?;
        if s.hands[me].cnt[d as usize] == 0 {
            return Err("drawn card is not in hand".into());
        }
        s.drawn = Some(d);
    }
    if let Some(d) = req.get("discard").and_then(Value::arr) {
        for c in d {
            s.discard.push(card(c)?);
        }
    }

    if s.hands[me].n as usize + s.discard.n + 1 > DECK {
        return Err("hand and discard hold more cards than the deck".into());
    }

    let mut left = full_deck_counts();
    let mut take = |c: Card| left[c as usize] = left[c as usize].saturating_sub(1);
    s.hands[me].cards().into_iter().for_each(&mut take);
    s.discard.as_slice().iter().copied().for_each(&mut take);
    take(s.top);
    let mut unseen: Vec<Card> =
        (0..NCARD as u8).flat_map(|c| std::iter::repeat(c).take(left[c as usize] as usize)).collect();
    // Without the discard list, or with several decks, the counts may not add up.
    let hidden: usize = (0..np).filter(|&p| p != me).map(|p| sizes[p] as usize).sum();
    while unseen.len() < hidden {
        unseen.extend((0..NCARD as u8).flat_map(|c| std::iter::repeat(c).take(copies(c) as usize)));
    }

    let knowledge = match req.get("history").and_then(Value::arr) {
        Some(h) => replay(h, &sizes, np)?,
        None => Knowledge::default(),
    };
    Ok(View { state: s, sizes, knowledge, unseen })
}

pub fn describe(view: &View, m: Move) -> String {
    let me = view.state.turn;
    match m {
        Move::Draw => r#""action":"draw""#.into(),
        Move::Pass => r#""action":"pass""#.into(),
        Move::Play { card, color } => format!(
            r#""action":"play","card":"{}","color":"{}","uno":{}"#,
            name(card),
            color_name(color),
            view.state.hands[me].n == 2
        ),
    }
}

/// Answers one request. Errors come back as `{"error": ...}`, never as a panic or silence.
pub fn respond(line: &str, cfg: &Config, seed: u64) -> String {
    let answer = || -> Result<String, String> {
        let req = json::parse(line)?;
        let view = view_from(&req)?;
        let mut cfg = *cfg;
        if let Some(ms) = req.get("time_ms").and_then(Value::num) {
            cfg.time = Duration::from_millis(ms.clamp(1.0, 60_000.0) as u64);
        }
        let stats = search::analyse(&view, &cfg, seed);
        let best = stats.first().ok_or("no legal move")?;
        Ok(format!(
            r#"{{{},"win_rate":{:.3},"samples":{}}}"#,
            describe(&view, best.mv),
            best.win_rate,
            best.samples
        ))
    };
    answer().unwrap_or_else(|e| {
        let e: String = e.chars().filter(|c| !c.is_control()).take(200).collect();
        format!(r#"{{"error":"{}"}}"#, e.replace('\\', "\\\\").replace('"', "\\\""))
    })
}
