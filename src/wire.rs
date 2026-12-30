//! JSON sent to the table UI. Everything is told from one viewer's chair: their seat is
//! numbered 0 and only their own cards are included.

use crate::card::*;
use crate::game::{Move, State};
use crate::table::{Event, Table};

pub fn quote(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

pub fn move_json(m: Move) -> String {
    match m {
        Move::Draw => r#""action":"draw""#.into(),
        Move::Pass => r#""action":"pass""#.into(),
        Move::Play { card, color } => {
            format!(r#""action":"play","card":"{}","color":"{}""#, name(card), color_name(color))
        }
    }
}

fn cards_json(cards: &[Card]) -> String {
    let v: Vec<String> = cards.iter().map(|&c| format!("\"{}\"", name(c))).collect();
    format!("[{}]", v.join(","))
}

fn list<T: ToString>(v: impl Iterator<Item = T>) -> String {
    format!("[{}]", v.map(|x| x.to_string()).collect::<Vec<_>>().join(","))
}

pub fn events_json(events: &[Event], np: usize, me: usize) -> String {
    let seat = |p: usize| (p + np - me) % np;
    list(events.iter().map(|e| match e {
        Event::Deal { dealer } => format!(r#"{{"type":"deal","dealer":{}}}"#, seat(*dealer)),
        Event::Play { p, card, color } => format!(
            r#"{{"type":"play","p":{},"card":"{}","color":"{}"}}"#,
            seat(*p),
            name(*card),
            color_name(*color)
        ),
        Event::Draw { p, n, cards, penalty } => {
            let shown = if *p == me { cards_json(cards) } else { "[]".into() };
            format!(r#"{{"type":"draw","p":{},"n":{n},"cards":{shown},"penalty":{penalty}}}"#, seat(*p))
        }
        Event::Pass { p } => format!(r#"{{"type":"pass","p":{}}}"#, seat(*p)),
        Event::Skip { p } => format!(r#"{{"type":"skip","p":{}}}"#, seat(*p)),
        Event::Reverse { dir } => format!(r#"{{"type":"reverse","dir":{dir}}}"#),
        Event::Reshuffle => r#"{"type":"reshuffle"}"#.into(),
        Event::Call { p } => format!(r#"{{"type":"call","p":{}}}"#, seat(*p)),
        Event::Caught { p, by } => format!(r#"{{"type":"caught","p":{},"by":{}}}"#, seat(*p), seat(*by)),
        Event::Win { p, points } => format!(r#"{{"type":"win","p":{},"points":{points}}}"#, seat(*p)),
    }))
}

/// `names` are by table seat; without them the UI uses its own names for the bots.
pub fn state_json(t: &Table, me: usize, names: Option<&[String]>) -> String {
    let s: &State = &t.state;
    let np = s.np;
    let seat = |p: usize| (p + np - me) % np;
    let around = || (0..np).map(move |i| (me + i) % np);
    let yours = s.turn == me && s.winner.is_none() && !t.choose_color;
    let mut legal = Vec::new();
    if yours {
        s.legal_moves(&mut legal);
    }
    let legal = list(legal.iter().map(|&m| format!("{{{}}}", move_json(m))));
    // Hands are shown only when the round is over.
    let reveal = match s.winner {
        Some(_) => list(around().map(|p| cards_json(&s.hands[p].cards()))),
        None => "null".into(),
    };
    let opt = |v: Option<usize>| v.map_or("null".into(), |x: usize| x.to_string());
    let extra = match names {
        Some(n) => format!(
            r#","names":{},"bots":{}"#,
            list(around().map(|p| quote(&n[p]))),
            list(around().map(|p| !t.humans[p]))
        ),
        None => String::new(),
    };
    format!(
        r#"{{"players":{np},"counts":{},"scores":{},"hand":{},"top":"{}","color":"{}","turn":{},"dir":{},"drawn":{},"legal":{legal},"winner":{},"match_winner":{},"target":{},"round":{},"deck":{},"discard":{},"uncalled":{},"catchable":{},"choose_color":{},"reveal":{reveal}{extra}}}"#,
        list(around().map(|p| s.hands[p].n)),
        list(around().map(|p| t.scores[p])),
        cards_json(&s.hands[me].cards()),
        name(s.top),
        color_name(s.color),
        seat(s.turn),
        s.dir,
        match s.drawn {
            Some(d) if s.turn == me => format!("\"{}\"", name(d)),
            _ => "null".into(),
        },
        opt(s.winner.map(seat)),
        opt(t.match_winner().map(seat)),
        t.target,
        t.round,
        s.deck.n,
        s.discard.n + 1,
        t.uncalled == Some(me),
        opt(t.uncalled.filter(|&p| p != me).map(seat)),
        t.choose_color && s.turn == me,
    )
}
