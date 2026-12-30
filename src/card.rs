//! Card ids: `color * 13 + rank` for the 52 coloured faces, then WILD and WILD4.
//! Colours are R=0, Y=1, G=2, B=3. Ranks 0-9 are numbers, then SKIP, REVERSE, DRAW2.

pub type Card = u8;

pub const NCARD: usize = 54;
pub const DECK: usize = 108;
pub const WILD: Card = 52;
pub const WILD4: Card = 53;
pub const NOCOLOR: u8 = 4;
pub const SKIP: u8 = 10;
pub const REVERSE: u8 = 11;
pub const DRAW2: u8 = 12;

const COLOR_CHARS: [char; 4] = ['R', 'Y', 'G', 'B'];

#[inline]
pub fn color(c: Card) -> u8 {
    if c >= WILD {
        NOCOLOR
    } else {
        c / 13
    }
}

/// Rank of a coloured card; wilds get ranks 13 and 14 so they never match by rank.
#[inline]
pub fn rank(c: Card) -> u8 {
    if c >= WILD {
        13 + (c - WILD)
    } else {
        c % 13
    }
}

#[inline]
pub fn is_wild(c: Card) -> bool {
    c >= WILD
}

#[inline]
pub fn points(c: Card) -> u32 {
    if c >= WILD {
        50
    } else if c % 13 >= SKIP {
        20
    } else {
        (c % 13) as u32
    }
}

pub fn copies(c: Card) -> u8 {
    if c >= WILD {
        4
    } else if c % 13 == 0 {
        1
    } else {
        2
    }
}

pub fn color_name(col: u8) -> char {
    COLOR_CHARS.get(col as usize).copied().unwrap_or('-')
}

pub fn parse_color(s: &str) -> Option<u8> {
    match s.trim().to_ascii_uppercase().as_str() {
        "R" | "RED" => Some(0),
        "Y" | "YELLOW" => Some(1),
        "G" | "GREEN" => Some(2),
        "B" | "BLUE" => Some(3),
        _ => None,
    }
}

pub fn name(c: Card) -> String {
    match c {
        WILD => "W".into(),
        WILD4 => "W+4".into(),
        _ => {
            let r = match c % 13 {
                SKIP => "S".to_string(),
                REVERSE => "V".to_string(),
                DRAW2 => "+2".to_string(),
                n => n.to_string(),
            };
            format!("{}{}", color_name(c / 13), r)
        }
    }
}

pub fn parse(s: &str) -> Option<Card> {
    let u = s.trim().to_ascii_uppercase();
    match u.as_str() {
        "W" | "WILD" => return Some(WILD),
        "W+4" | "W4" | "WD4" | "+4" | "WILD4" => return Some(WILD4),
        _ => {}
    }
    let col = parse_color(u.get(0..1)?)?;
    let r = match u.get(1..)? {
        "S" | "SKIP" => SKIP,
        "V" | "REV" | "REVERSE" => REVERSE,
        "+2" | "D2" | "D" | "DRAW2" => DRAW2,
        n => n.parse::<u8>().ok().filter(|&n| n <= 9)?,
    };
    Some(col * 13 + r)
}

pub fn full_deck_counts() -> [u8; NCARD] {
    let mut d = [0u8; NCARD];
    for (c, n) in d.iter_mut().enumerate() {
        *n = copies(c as Card);
    }
    d
}
