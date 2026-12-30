use std::time::Duration;

use uno::card::*;
use uno::game::*;
use uno::knowledge::Knowledge;
use uno::protocol;
use uno::rng::Rng;
use uno::search::{Config, View};

fn c(s: &str) -> Card {
    parse(s).unwrap()
}

/// A table with the given hands, `top` face up and player 0 to move.
fn table(hands: &[&[&str]], top: &str) -> State {
    let mut s = State::empty(hands.len(), Rules::default(), 1);
    for (p, h) in hands.iter().enumerate() {
        for card in h.iter() {
            s.hands[p].add(c(card));
        }
    }
    s.top = c(top);
    s.color = color(s.top);
    for _ in 0..20 {
        s.deck.push(c("B1"));
    }
    s
}

fn play(s: &mut State, card: &str) {
    let card = c(card);
    let col = if is_wild(card) { 0 } else { color(card) };
    let m = Move::Play { card, color: col };
    assert!(s.is_legal(m), "illegal {}", name(card));
    s.apply(m);
}

#[test]
fn deck_has_108_cards_and_names_round_trip() {
    assert_eq!((0..NCARD as u8).map(|x| copies(x) as usize).sum::<usize>(), DECK);
    for x in 0..NCARD as u8 {
        assert_eq!(parse(&name(x)), Some(x));
    }
}

#[test]
fn matching_is_by_colour_rank_or_wild() {
    let s = table(&[&["R5", "G7", "B2", "W"], &["R1"]], "R7");
    assert!(s.playable(0, c("R5")) && s.playable(0, c("G7")) && s.playable(0, c("W")));
    assert!(!s.playable(0, c("B2")));
}

#[test]
fn wild_draw_four_needs_no_card_of_the_colour() {
    let s = table(&[&["R5", "W+4"], &["R1"]], "R7");
    assert!(!s.playable(0, WILD4));
    let s = table(&[&["G7", "W+4"], &["R1"]], "R7");
    assert!(s.playable(0, WILD4));
}

#[test]
fn skip_reverse_and_draws() {
    let mut s = table(&[&["RS", "R1"], &["R2"], &["R3"]], "R7");
    play(&mut s, "RS");
    assert_eq!(s.turn, 2);

    let mut s = table(&[&["RV", "R1"], &["R2"], &["R3"]], "R7");
    play(&mut s, "RV");
    assert_eq!((s.turn, s.dir), (2, -1));

    let mut s = table(&[&["RV", "R1"], &["R2"]], "R7");
    play(&mut s, "RV");
    assert_eq!(s.turn, 0, "reverse acts as skip with two players");

    let mut s = table(&[&["R+2", "R1"], &["R2"], &["R3"]], "R7");
    play(&mut s, "R+2");
    assert_eq!((s.turn, s.hands[1].n), (2, 3));

    let mut s = table(&[&["W+4", "G1"], &["R2"], &["R3"]], "R7");
    play(&mut s, "W+4");
    assert_eq!((s.turn, s.hands[1].n, s.color), (2, 5, 0));
}

#[test]
fn a_final_draw_two_counts_towards_the_score() {
    let mut s = table(&[&["R+2"], &["R2"]], "R7");
    play(&mut s, "R+2");
    assert_eq!(s.winner, Some(0));
    assert_eq!(s.score(), 2 + 1 + 1);
}

#[test]
fn drawn_card_may_be_played_or_kept() {
    let mut s = table(&[&["G5"], &["R2"]], "R7");
    s.deck.push(c("R9"));
    s.apply(Move::Draw);
    let mut moves = Vec::new();
    s.legal_moves(&mut moves);
    assert_eq!(moves, vec![Move::Play { card: c("R9"), color: 0 }, Move::Pass]);
    s.apply(Move::Pass);
    assert_eq!(s.turn, 1);
}

#[test]
fn random_games_keep_all_108_cards_and_finish() {
    for seed in 0..400u64 {
        let np = 2 + (seed % 9) as usize;
        let mut s = State::deal(np, Rules::default(), seed, seed as usize);
        let mut rng = Rng::new(seed);
        let mut moves = Vec::new();
        for _ in 0..20_000 {
            let held: usize = (0..np).map(|p| s.hands[p].n as usize).sum();
            assert_eq!(held + s.deck.n + s.discard.n + 1, DECK);
            if s.winner.is_some() {
                break;
            }
            s.legal_moves(&mut moves);
            s.apply(moves[rng.below(moves.len())]);
        }
        assert!(s.winner.is_some(), "seed {seed} did not finish");
    }
}

#[test]
fn sampled_worlds_match_what_is_known() {
    let full = State::deal(4, Rules::default(), 5, 0);
    let mut k = Knowledge::default();
    k.on_turn_draw((full.turn + 1) % 4, 0);
    let v = View::from_state(&full, k);
    let mut rng = Rng::new(9);
    for _ in 0..500 {
        let w = k.sample(&v.state, full.turn, &v.sizes, &v.unseen, &mut rng);
        for p in 0..4 {
            assert_eq!(w.hands[p].n, full.hands[p].n);
        }
        assert_eq!(w.hands[full.turn].cnt, full.hands[full.turn].cnt);
        let held: usize = (0..4).map(|p| w.hands[p].n as usize).sum();
        assert_eq!(held + w.deck.n + w.discard.n + 1, DECK);
    }
}

fn quick() -> Config {
    Config { time: Duration::from_millis(50), ..Config::default() }
}

#[test]
fn protocol_answers_with_a_legal_move() {
    let r = protocol::respond(r#"{"hand":["R5","B2"],"top":"R7","players":[2,7],"me":0}"#, &quick(), 1);
    assert!(r.contains(r#""action":"play","card":"R5""#) || r.contains(r#""action":"draw""#), "{r}");
    let r = protocol::respond(r#"{"hand":["W+4"],"top":"R7","players":[1,7],"me":0}"#, &quick(), 1);
    assert!(r.contains(r#""card":"W+4""#), "{r}");
}

#[test]
fn protocol_reports_bad_input_instead_of_crashing() {
    for bad in [
        "",
        "{",
        "[]",
        r#"{"hand":["R5"]}"#,
        r#"{"hand":["ZZ"],"top":"R7","players":[1,7],"me":0}"#,
        r#"{"hand":["R5"],"top":"W","players":[1,7],"me":0}"#,
        r#"{"hand":["R5"],"top":"R7","players":[1,7],"me":5}"#,
        r#"{"hand":[],"top":"R7","players":[0,7],"me":0}"#,
        r#"{"hand":["R5"],"top":"R7","players":[1,7],"me":0,"history":[{"player":9}]}"#,
        r#"{"hand":["é5"],"top":"R7","players":[1,7],"me":0}"#,
    ] {
        let r = protocol::respond(bad, &quick(), 1);
        assert!(r.starts_with(r#"{"error""#), "{bad} -> {r}");
    }
    let deep = "[".repeat(100_000);
    assert!(protocol::respond(&deep, &quick(), 1).starts_with(r#"{"error""#));
}

#[test]
fn protocol_handles_full_table_and_history() {
    let req = r#"{"hand":["R5","G5","W"],"top":"R7","players":[3,100,100,7,7,7,7,7,7,7],"me":0,
        "history":[{"player":1,"draw":1,"color":"R"},{"player":2,"play":"R7"},{"player":3,"draw":2}]}"#;
    let r = protocol::respond(req, &quick(), 1);
    assert!(r.contains(r#""action""#), "{r}");
}

/// Plays whole rounds where every decision goes through the JSON interface, history included.
#[test]
fn whole_rounds_through_the_protocol_stay_legal() {
    let cfg = Config { max_worlds: 40, time: Duration::from_secs(5), ..Config::default() };
    for seed in 0..36u64 {
        let np = 2 + (seed % 9) as usize;
        let mut s = State::deal(np, Rules::default(), seed, seed as usize);
        let mut history: Vec<String> = Vec::new();
        let mut steps = 0;
        while s.winner.is_none() {
            let me = s.turn;
            let list = |cards: &[Card]| cards.iter().map(|&x| format!("\"{}\"", name(x))).collect::<Vec<_>>().join(",");
            let sizes: Vec<String> = (0..np).map(|p| s.hands[p].n.to_string()).collect();
            let drawn = s.drawn.map(|d| format!(r#","drawn":"{}""#, name(d))).unwrap_or_default();
            let req = format!(
                r#"{{"hand":[{}],"top":"{}","color":"{}","players":[{}],"me":{me},"direction":{},"discard":[{}],"history":[{}]{drawn}}}"#,
                list(&s.hands[me].cards()),
                name(s.top),
                color_name(s.color),
                sizes.join(","),
                s.dir,
                list(s.discard.as_slice()),
                history.join(",")
            );
            let reply = uno::json::parse(&protocol::respond(&req, &cfg, seed + steps)).unwrap();
            let field = |k: &str| reply.get(k).and_then(|v| v.str()).map(str::to_string);
            let m = match field("action").unwrap_or_else(|| panic!("{reply:?} for {req}")).as_str() {
                "draw" => Move::Draw,
                "pass" => Move::Pass,
                _ => Move::Play {
                    card: c(&field("card").unwrap()),
                    color: parse_color(&field("color").unwrap()).unwrap(),
                },
            };
            assert!(s.is_legal(m), "illegal {m:?} for {req}");
            let before = s;
            s.apply(m);
            match m {
                Move::Draw => history.push(format!(r#"{{"player":{me},"draw":1,"color":"{}"}}"#, color_name(before.color))),
                Move::Play { card, color } => history.push(format!(
                    r#"{{"player":{me},"play":"{}","color":"{}"}}"#,
                    name(card),
                    color_name(color)
                )),
                Move::Pass => {}
            }
            for q in 0..np {
                if q != me && s.hands[q].n > before.hands[q].n {
                    let k = s.hands[q].n - before.hands[q].n;
                    history.push(format!(r#"{{"player":{q},"draw":{k},"penalty":true}}"#));
                }
            }
            steps += 1;
            assert!(steps < 3000, "seed {seed} did not finish");
        }
    }
}
