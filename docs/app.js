import { buildAtlas, buildFelt, buildMats, avatar, glyphIcon, SUITS, COLORS, TABLE_HALF_W, TABLE_HALF_H } from './art.js';
import { Scene, CARD_T, pose } from './scene.js';
import * as sound from './sound.js';
import { layoutFor } from './layout.js';
import { RoomLink, remembered, forget } from './room.js';
import { api } from './api.js';

const params = new URLSearchParams(location.search);
// ?manual hands the clock to a test harness so single frames can be captured.
const manual = params.has('manual');
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const speed = reduced ? 0.25 : 1;
const ms = (v) => v * speed;

const $ = (id) => document.getElementById(id);
const canvas = $('table');

const CODE_LENGTH = 12;
/** What was typed or pasted, without spaces and dashes. */
function tidyCode(text) {
  return text.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, CODE_LENGTH);
}
/** In groups of four, easier to read out. */
function shownCode(code) {
  return code.match(/.{1,4}/g)?.join('-') ?? '';
}

const BOTS = [null, { name: 'Марічка', motif: 'R' }, { name: 'Остап', motif: 'B' }, { name: 'Соломія', motif: 'G' }];
const LEVEL_NOTES = {
  easy: 'Грає за чуттям і часто помиляється.',
  medium: 'Ходить швидко, наперед не рахує.',
  hard: 'Перебирає тисячі розкладів перед кожним ходом.',
};
const ACTION_NAMES = { S: 'Пропуск', V: 'Розворот', '+2': '+2' };
const RGB = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

let scene;
let layout = layoutFor(innerWidth, innerHeight);
let state = null;
let game = 0;
// Card objects by place. Together they are the physical deck.
let deck = [];
let discard = [];
let hands = [];
let busy = true;
let epoch = 0;
let hovered = null;
let cursor = -1;
let hinted = null;
let pendingWild = null;
let armed = false;
// Set while playing in a room with other people.
let net = null;
// The room code travels after '#', which browsers never send to the web server.
const invitedCode = () => tidyCode(new URLSearchParams(location.hash.slice(1)).get('room') ?? '');
let mode = invitedCode() ? 'join' : 'solo';
let settings = { players: 4, level: 'hard', target: 200 };

/* ---------- layout ---------- */

// Deterministic scatter for pile cards, so a pile does not shimmer when re-laid.
const jitter = (i, k) => {
  const v = Math.sin((i + 1) * 12.9898 + k * 78.233) * 43758.5453;
  return (v - Math.floor(v)) * 2 - 1;
};

const deckPose = (i) =>
  pose({
    x: layout.piles.deck + jitter(i, 1) * 0.012, y: CARD_T * (i + 0.5), z: layout.piles.z + jitter(i, 2) * 0.012,
    yaw: -0.09 + jitter(i, 3) * 0.012, flip: Math.PI, s: layout.piles.s * 0.97,
  });
const discardPose = (i) =>
  pose({
    x: layout.piles.discard + jitter(i, 4) * 0.13, y: CARD_T * (i + 0.5), z: layout.piles.z + jitter(i, 5) * 0.11,
    yaw: jitter(i, 6) * 0.19, s: layout.piles.s,
  });

const HAND_TILT = 0.6;

function humanPose(i, n, lift = 0, shift = 0, front = false) {
  const h = layout.hand;
  // A big hand on an upright screen goes into two rows.
  const back = n >= h.rowsFrom ? Math.ceil(n / 2) : 0;
  const inBack = i < back;
  const count = back ? (inBack ? back : n - back) : n;
  const k = back && !inBack ? i - back : i;
  const spacing = count > 1 ? Math.min(h.spacing, h.span / (count - 1)) : 0;
  const u = (k - (count - 1) / 2) * spacing + shift;
  const fan = Math.min(0.055, 0.42 / Math.max(1, count - 1));
  const angle = (k - (count - 1) / 2) * fan;
  const drop = Math.min(0.55, u * u * 0.022);
  const up = [0, Math.sin(HAND_TILT), -Math.cos(HAND_TILT)];
  const normal = [0, Math.cos(HAND_TILT), Math.sin(HAND_TILT)];
  const rise = -drop + lift + (inBack ? 1.35 : 0);
  // Depth order is fan order; only a focused card may come in front of its neighbours.
  const out = 0.014 * i + (front ? lift * 0.5 : 0);
  return pose({
    x: u,
    y: h.y + up[1] * rise + normal[1] * out,
    z: h.z + up[2] * rise + normal[2] * out,
    pitch: HAND_TILT,
    spin: -angle,
    s: h.s,
  });
}

// Where each opponent sits: the middle of the fan and the way they face.
const seat = (p, np) => layout.seats(p, np);

function opponentPose(p, i, n, np) {
  const s = seat(p, np);
  const spacing = n > 1 ? Math.min(0.5, s.span / (n - 1)) : 0;
  const u = (i - (n - 1) / 2) * spacing;
  const fan = Math.min(0.13, 1.2 / Math.max(1, n - 1));
  const angle = (i - (n - 1) / 2) * fan;
  const back = Math.min(0.7, u * u * 0.17);
  const c = Math.cos(s.yaw);
  const sn = Math.sin(s.yaw);
  return pose({
    x: s.x + c * u + sn * back,
    y: 0.05 + i * 0.009,
    z: s.z - sn * u + c * back,
    yaw: s.yaw,
    spin: -angle,
    flip: Math.PI,
    s: s.s,
  });
}

function revealPose(p, i, n, np) {
  const q = opponentPose(p, i, n, np);
  // Face up, turned to read from your side of the table.
  return pose({ ...q, flip: 0, yaw: q.yaw - Math.sign(q.yaw) * Math.PI });
}

const order = (c) => (c === 'W' ? 100 : c === 'W+4' ? 101 : COLORS.indexOf(c[0]) * 20 + ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'S', 'V', '+2'].indexOf(c.slice(1)));

function sortHand() {
  hands[0]?.sort((a, b) => order(a.face) - order(b.face));
}

const nameOf = (p) => (p === 0 ? 'Ви' : state?.names?.[p] ?? BOTS[p].name);
const myTurn = () => state && state.turn === 0 && state.winner === null && !state.choose_color;
const legalPlay = (face) => state.legal.some((m) => m.action === 'play' && m.card === face);
const canDraw = () => myTurn() && state.legal.some((m) => m.action === 'draw');

// Which single card object stands for the freshly drawn card.
function drawnCard() {
  if (!state?.drawn) return null;
  return [...hands[0]].reverse().find((c) => c.face === state.drawn) ?? null;
}

/** Sends every card to where it belongs. */
function relayout() {
  if (!scene) return;
  deck.forEach((c, i) => {
    if (!c.flying) c.place(deckPose(i));
    c.order = i;
    c.shadow = i === 0;
    c.contact = 0;
    c.glowGoal = 0;
    c.dimGoal = 0;
  });
  discard.forEach((c, i) => {
    if (!c.flying) c.place(discardPose(i));
    c.order = 200 + i;
    c.shadow = i === 0 || i === discard.length - 1;
    c.contact = i > 0 ? 0.6 : 0;
    c.glowGoal = 0;
    c.dimGoal = 0;
  });
  const np = hands.length;
  const interactive = myTurn() && !busy;
  const fresh = drawnCard();
  hands.forEach((hand, p) => {
    hand.forEach((c, i) => {
      c.order = 400 + p * 130 + i;
      c.shadow = true;
      c.contact = i > 0 ? 1 : 0;
      if (p === 0) {
        const playable = interactive && legalPlay(c.face) && (!state.drawn || c === fresh);
        const focus = c === hovered || (cursor === i && interactive);
        const lift = focus ? 0.42 : c === fresh || c === hinted || c === pendingWild ? 0.32 : playable ? 0.17 : 0;
        // Neighbours make room around the card being looked at.
        let shift = 0;
        const h = hand.indexOf(hovered);
        if (h >= 0 && i !== h && hand.length > 8) shift = Math.sign(i - h) * 0.22;
        if (!c.flying) c.place(humanPose(i, hand.length, lift, shift, focus || c === pendingWild));
        c.glowGoal = playable ? (focus || c === hinted || c === fresh ? 1 : 0.62) : 0;
        c.dimGoal = interactive && !playable && c !== pendingWild ? 0.72 : 0;
        c.stiffness = focus ? 420 : 210;
      } else {
        if (!c.flying) c.place(state?.winner !== null && state?.reveal ? revealPose(p, i, hand.length, np) : opponentPose(p, i, hand.length, np));
        c.glowGoal = 0;
        c.dimGoal = 0;
      }
    });
  });
}

/* ---------- HUD ---------- */

const plates = [];

function buildPlates(np) {
  $('plates').replaceChildren();
  plates.length = 0;
  for (let p = 0; p < np; p++) {
    const el = document.createElement('div');
    el.className = 'plate';
    const img = document.createElement('img');
    img.alt = '';
    img.src = avatar(p === 0 ? 'Y' : BOTS[p].motif);
    const who = document.createElement('div');
    who.className = 'who';
    who.innerHTML = '<span class="name"></span><span class="info"></span>';
    who.firstChild.textContent = nameOf(p);
    const dots = document.createElement('span');
    dots.className = 'dots';
    dots.innerHTML = '<i></i><i></i><i></i>';
    const face = document.createElement('span');
    face.className = 'face';
    const count = document.createElement('b');
    count.className = 'count';
    face.append(img, count);
    el.append(face, who, dots);
    $('plates').append(el);
    plates.push(el);
  }
  placePlates();
}

function placePlates() {
  if (!scene?.viewProj) return;
  plates.forEach((el, p) => {
    let x;
    let y;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    if (p === 0) {
      const [mx, my, mz] = layout.me;
      const h = layout.hand;
      const n = hands[0]?.length ?? 0;
      if (layout.name === 'tall') {
        // Out of the way of the second row.
        [x, y] = scene.project(mx, my, n >= h.rowsFrom ? mz - 1.1 : mz);
      } else {
        const reach = Math.min(h.span, h.spacing * Math.max(0, n - 1)) / 2 + h.s / 2;
        [x, y] = scene.project(Math.max(mx, -reach - 1.25), my, mz);
      }
      x = Math.max(16 + w / 2, x);
      y = Math.min(y, innerHeight - (layout.name === 'short' ? 92 : layout.name === 'wide' ? 128 : 170));
    } else {
      [x, y] = scene.project(...seat(p, plates.length).plate);
    }
    x = Math.min(innerWidth - w / 2 - 8, Math.max(w / 2 + 8, x));
    // Names only need to duck under the title and the toolbar where they would actually meet them.
    const corner = x - w / 2 < 280 || x + w / 2 > innerWidth - 160;
    y = Math.min(innerHeight - h / 2 - 8, Math.max(h / 2 + (corner ? (layout.name === 'short' ? 40 : 62) : 8), y));
    el.style.transform = `translate(${Math.round(x - w / 2)}px, ${Math.round(y - h / 2)}px)`;
  });
}

const plural = (n, one, few, many) => {
  const a = n % 10;
  const b = n % 100;
  return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many;
};
const cardsText = (n) => `${n} ${plural(n, 'карта', 'карти', 'карт')}`;

// Just above your hand, where the eyes are.
function placeBanner() {
  if (!scene?.viewProj) return;
  const rows = (hands[0]?.length ?? 0) >= layout.hand.rowsFrom;
  const [x, y] = scene.project(0, 0.2, layout.hand.z - layout.hand.banner - (rows ? 1.65 : 0));
  $('turn-banner').style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px) translate(-50%, -50%)`;
}

function updateHud() {
  if (!state) return;
  $('meta').textContent = state.target ? `Раунд ${state.round} · до ${state.target}` : 'Один раунд';
  placePlates();
  plates.forEach((el, p) => {
    const n = hands[p]?.length ?? state.counts[p];
    el.querySelector('.name').textContent = nameOf(p);
    el.querySelector('.count').textContent = n;
    el.querySelector('.info').textContent = state.target ? `${state.scores[p]} оч.` : cardsText(n);
    el.setAttribute('aria-label', `${nameOf(p)}: ${cardsText(n)}`);
    el.classList.toggle('active', state.winner === null && state.turn === p);
    el.classList.toggle('few', n > 0 && n <= 2);
  });
  const turnText = state.winner !== null ? '' : state.choose_color ? 'Назвіть колір' : state.turn === 0
    ? state.drawn ? 'Зіграйте взяту карту або лишіть її' : state.legal.some((m) => m.action === 'play') ? 'Ваш хід' : 'Немає чим ходити — візьміть карту'
    : `Ходить ${nameOf(state.turn)}`;
  const banner = $('turn-banner');
  banner.textContent = turnText;
  banner.classList.toggle('mine', state.turn === 0 && state.winner === null);
  placeBanner();

  const mine = myTurn() && !busy;
  $('btn-draw').hidden = !(mine && canDraw());
  $('btn-pass').hidden = !(mine && state.drawn);
  $('btn-hint').disabled = !mine;
  $('btn-hint').hidden = !!net;
  $('btn-catch').hidden = !(net && state.catchable !== null && state.winner === null);
  const call = $('btn-call');
  const two = mine && hands[0].length === 2 && state.legal.some((m) => m.action === 'play');
  call.hidden = !(two || state.uncalled);
  call.classList.toggle('armed', armed && !state.uncalled);
  call.querySelector('span').textContent = armed && !state.uncalled ? 'Одна ✓' : 'Одна!';
  if (!state.uncalled) call.classList.remove('urgent');
}

function showColour(code, burst) {
  const suit = SUITS[code];
  if (!suit) return;
  scene.setColour(RGB(suit.light), burst, COLORS.indexOf(code));
  $('colour-chip').hidden = false;
  $('colour-icon').src = glyphIcon(code);
  $('colour-name').textContent = suit.name;
  $('colour-chip').style.setProperty('--chip', suit.main);
}

function announce(text) {
  $('live').textContent = text;
}

function bubble(p, text, tone = '#2a1f33') {
  const el = document.createElement('div');
  el.className = 'bubble';
  el.textContent = text;
  el.style.setProperty('--tone', tone);
  const np = hands.length;
  const at = p === 0 ? [0, 0.4, layout.hand.z - layout.hand.banner] : [seat(p, np).x * 0.86, 0.6, seat(p, np).z * 0.86 + 0.2];
  const [x, y] = scene.project(...at);
  el.style.left = `${Math.min(innerWidth - 90, Math.max(90, x))}px`;
  // A second shout from the same seat stacks above the first instead of covering it.
  const stacked = $('bubbles').querySelectorAll(`[data-seat="${p}"]`).length;
  el.dataset.seat = p;
  el.style.top = `${Math.max(90, y) - stacked * 52}px`;
  $('bubbles').append(el);
  scene.after(1400).then(() => el.remove());
  announce(`${nameOf(p)}: ${text}`);
}

let toastToken = 0;
function toast(text) {
  const el = $('toast');
  el.textContent = text;
  el.hidden = true;
  // Between the far seat and the piles, clear of the shouts near your hand.
  el.style.top = `${scene.project(0, 0.5, layout.piles.z - 2.1)[1]}px`;
  void el.offsetWidth;
  el.hidden = false;
  const mine = ++toastToken;
  scene.after(2400).then(() => {
    if (mine === toastToken) el.hidden = true;
  });
}

/* ---------- animation of events ---------- */

function takeFromDeck() {
  return deck.pop() ?? scene.add('BACK', deckPose(0));
}

// The pile is cut into two piles lying on the cloth, which then fall back together.
async function riffle() {
  const half = Math.floor(deck.length / 2);
  const side = (i) => (i < half ? -1 : 1);
  const level = (i) => (i < half ? i : i - half);
  await Promise.all(deck.map((c, i) => {
    const goal = deckPose(level(i));
    goal.x += side(i) * 0.8;
    goal.yaw += side(i) * 0.12;
    c.shadow = level(i) === 0;
    return scene.fly(c, goal, { dur: ms(300), arc: 0.12 });
  }));
  await scene.after(ms(90));
  // Alternate from the two piles, bottom first.
  const mixed = [];
  for (let k = 0; k < deck.length - half; k++) {
    if (k < half) mixed.push(deck[k]);
    mixed.push(deck[half + k]);
  }
  deck = mixed;
  await Promise.all(deck.map((c, i) => {
    c.order = i;
    return scene.fly(c, deckPose(i), { delay: ms(i * 3.2), dur: ms(190), arc: 0.22 });
  }));
  relayout();
  await scene.after(ms(140));
}

async function animateDeal(ev) {
  const np = state.players;
  // Gather a fresh pile.
  scene.clear();
  deck = Array.from({ length: 108 }, (_, i) => scene.add('BACK', deckPose(i)));
  discard = [];
  hands = Array.from({ length: np }, () => []);
  buildPlates(np);
  relayout();
  scene.colourAlphaGoal = 0;
  scene.dirAlphaGoal = 0;
  $('colour-chip').hidden = true;
  sound.play('shuffle');
  await riffle();

  const counts = [...state.counts];
  const mine = [...state.hand];
  const flights = [];
  const most = Math.max(...counts);
  let delay = 0;
  for (let round = 0; round < most; round++) {
    for (let k = 1; k <= np; k++) {
      const p = (ev.dealer + k) % np;
      if (round >= counts[p]) continue;
      const card = takeFromDeck();
      if (p === 0) card.face = mine[round];
      hands[p].push(card);
      const i = hands[p].length - 1;
      card.order = 400 + p * 130 + i;
      const goal = p === 0 ? { ...humanPose(i, counts[p]), flip: 0 } : opponentPose(p, i, counts[p], np);
      flights.push(scene.fly(card, goal, {
        delay, dur: ms(380), arc: 1.0, ease: 'throw',
        done: () => {
          const badge = plates[p]?.querySelector('.count');
          if (badge) badge.textContent = Math.max(Number(badge.textContent), i + 1);
        },
        // Until it leaves the pile a card casts no shadow of its own.
        onStart: () => {
          card.shadow = true;
          card.contact = i > 0 ? 1 : 0;
          if (k % 2) sound.play('slide');
        },
      }));
      delay += ms(np === 2 ? 85 : 55);
    }
  }
  await Promise.all(flights);
  await scene.after(ms(180));

  const first = takeFromDeck();
  first.face = state.top;
  discard.push(first);
  first.order = 200;
  first.shadow = true;
  sound.play('slide');
  await scene.fly(first, discardPose(0), { dur: ms(520), arc: 0.9 });
  sound.play('place');
  sortHand();
  scene.dir = state.dir;
  scene.dirAlphaGoal = np > 2 ? 0.8 : 0.45;
  showColour(state.color, true);
  relayout();
  await scene.after(ms(250));
}

async function animatePlay(ev) {
  const hand = hands[ev.p];
  let index = hand.findIndex((c) => c.face === ev.card);
  if (ev.p !== 0) index = Math.floor(Math.random() * hand.length);
  if (index < 0) index = hand.length - 1;
  const [card] = hand.splice(index, 1);
  card.face = ev.card;
  discard.push(card);
  card.order = 900;
  card.shadow = true;
  card.contact = 0;
  card.glowGoal = 0;
  card.dimGoal = 0;
  relayout();
  sound.play('slide');
  const wild = ev.card[0] === 'W';
  const big = ev.card.endsWith('+2') || ev.card === 'W+4';
  await scene.fly(card, discardPose(discard.length - 1), {
    dur: ms(big || wild ? 560 : 430), arc: big || wild ? 1.9 : 1.1,
  });
  sound.play('place');
  // Keep only what can be seen of the discard pile.
  relayout();
  showColour(ev.color, wild);
  if (wild) {
    scene.confetti(0.85, 0, [RGB(SUITS[ev.color].light), RGB(SUITS[ev.color].main), [0.96, 0.93, 0.86]], 34);
    bubble(ev.p, SUITS[ev.color].name, SUITS[ev.color].main);
  }
  const who = nameOf(ev.p);
  announce(`${who}: ${describeCard(ev.card)}`);
  await scene.after(ms(wild ? 420 : 150));
}

function describeCard(face) {
  if (face === 'W') return 'чотири пелюстки';
  if (face === 'W+4') return 'плюс чотири';
  const rank = face.slice(1);
  return `${SUITS[face[0]].name}, ${ACTION_NAMES[rank] ?? rank}`;
}

async function animateDraw(ev) {
  const np = hands.length;
  if (ev.penalty) {
    bubble(ev.p, `+${ev.n}`, '#9d1822');
    sound.play('penalty');
  }
  const flights = [];
  const total = hands[ev.p].length + ev.n;
  for (let k = 0; k < ev.n; k++) {
    const card = takeFromDeck();
    if (ev.p === 0) card.face = ev.cards[k];
    hands[ev.p].push(card);
    const i = hands[ev.p].length - 1;
    card.order = 1000 + k;
    const goal = ev.p === 0 ? humanPose(i, total, 0.3) : opponentPose(ev.p, i, total, np);
    flights.push(scene.fly(card, goal, {
      delay: ms(k * 150), dur: ms(470), arc: 1.3,
      onStart: () => {
        card.shadow = true;
        sound.play('slide');
      },
    }));
  }
  relayout();
  // relayout() treats them as hand cards already; they are still on the pile.
  hands[ev.p].slice(total - ev.n).forEach((c) => {
    if (!c.flight?.started) {
      c.shadow = false;
      c.contact = 0;
    }
  });
  await Promise.all(flights);
  if (ev.p === 0) {
    await scene.after(ms(160));
    sortHand();
  }
  relayout();
  await scene.after(ms(120));
}

async function animateReshuffle() {
  toast('Колода скінчилася — тасуємо скид');
  sound.play('shuffle');
  const top = discard.pop();
  const rest = discard.splice(0);
  discard = [top];
  const flights = [];
  rest.forEach((card, i) => {
    deck.push(card);
    card.order = deck.length;
    // A few shadows are enough; one for every card in the air would turn the cloth black.
    card.shadow = i % 9 === 0;
    flights.push(scene.fly(card, deckPose(deck.length - 1), { delay: ms(i * 9), dur: ms(420), arc: 0.9 }));
  });
  relayout();
  await Promise.all(flights);
  deck.forEach((c) => (c.face = 'BACK'));
  sound.play('shuffle');
  await scene.after(ms(250));
}

async function animateWin(ev) {
  if (state.reveal) {
    // Turn the other hands over so the points can be checked.
    hands.forEach((hand, p) => {
      if (p === 0) return;
      const faces = [...state.reveal[p]].sort((a, b) => order(a) - order(b));
      hand.forEach((c, i) => (c.face = faces[i] ?? c.face));
      hand.forEach((c, i) => scene.fly(c, revealPose(p, i, hand.length, hands.length), { delay: ms(i * 45), dur: ms(420), arc: 0.35 }));
    });
  }
  sound.play(ev.p === 0 ? 'win' : 'lose');
  bubble(ev.p, ev.p === 0 ? 'Перемога!' : 'Без карт!', ev.p === 0 ? '#1f6b43' : '#2a1f33');
  const at = ev.p === 0 ? [0, 2.8] : [seat(ev.p, hands.length).x, seat(ev.p, hands.length).z];
  scene.confetti(at[0], at[1], COLORS.map((c) => RGB(SUITS[c].light)), ev.p === 0 ? 180 : 70);
  await scene.after(ms(1500));
}

async function animate(events) {
  for (const ev of events) {
    if (ev.type === 'deal') await animateDeal(ev);
    else if (ev.type === 'play') await animatePlay(ev);
    else if (ev.type === 'draw') await animateDraw(ev);
    else if (ev.type === 'reshuffle') await animateReshuffle();
    else if (ev.type === 'skip') {
      bubble(ev.p, 'Пропуск', '#6b3f10');
      sound.play('skip');
      await scene.after(ms(520));
    } else if (ev.type === 'reverse') {
      scene.dir = ev.dir;
      scene.spinBoost = 1.3;
      bubble(0, 'Розворот', '#1d4a7a');
      sound.play('reverse');
      await scene.after(ms(560));
    } else if (ev.type === 'pass') {
      bubble(ev.p, 'Пас');
      await scene.after(ms(380));
    } else if (ev.type === 'call') {
      bubble(ev.p, 'Одна!', '#b4232c');
      sound.play('call');
      await scene.after(ms(560));
    } else if (ev.type === 'caught') {
      bubble(ev.p, 'Не сказали «Одна!»', '#9d1822');
      toast(
        ev.p === 0 ? `${nameOf(ev.by)} помічає: ви не сказали «Одна!». Берете дві карти.`
          : ev.by === 0 ? `Ви піймали: ${nameOf(ev.p)} бере дві карти.`
            : `${nameOf(ev.by)} помічає, що ${nameOf(ev.p)} мовчить: плюс дві карти.`,
      );
      await scene.after(ms(700));
    } else if (ev.type === 'win') await animateWin(ev);
    updateHud();
  }
}

/** Puts right anything the animations may have left out of step with the engine. */
function reconcile() {
  const want = [...state.hand].sort();
  const have = hands[0].map((c) => c.face).sort();
  if (want.join() !== have.join()) {
    const faces = [...state.hand];
    while (hands[0].length > faces.length) scene.remove(hands[0].pop());
    while (hands[0].length < faces.length) hands[0].push(takeFromDeck());
    hands[0].forEach((c, i) => (c.face = faces[i]));
    sortHand();
  }
  for (let p = 1; p < state.players; p++) {
    while (hands[p].length > state.counts[p]) scene.remove(hands[p].pop());
    while (hands[p].length < state.counts[p]) hands[p].push(takeFromDeck());
  }
  while (deck.length > state.deck) scene.remove(deck.shift());
  while (deck.length < state.deck) deck.unshift(scene.add('BACK', deckPose(0)));
  while (discard.length > state.discard) scene.remove(discard.shift());
}

/* ---------- talking to the engine ---------- */

async function apply(data, mine) {
  state = data.state;
  game = data.game;
  await animate(data.events);
  if (mine !== epoch) return;
  reconcile();
  relayout();
  updateHud();
}

function fail(error) {
  console.error(error);
  if (String(error.message).includes('unknown game')) {
    toast('Гру втрачено — почніть нову.');
    openMenu(false);
    return;
  }
  toast(ERRORS[error.message] ?? (navigator.onLine === false ? 'Немає інтернету.' : `Помилка: ${error.message}`));
}

// Lets the others play until it is your turn again.
async function drive(mine) {
  while (mine === epoch && state.winner === null && !state.choose_color && (state.turn !== 0 || state.uncalled)) {
    if (state.uncalled) {
      // A moment to say it before anyone notices.
      const call = $('btn-call');
      call.hidden = false;
      call.style.setProperty('--window', '2.6s');
      call.classList.add('urgent');
      const until = scene.now + 2600;
      while (state.uncalled && scene.now < until && mine === epoch) await scene.after(80);
      if (mine !== epoch) return;
    }
    const bot = state.turn;
    plates[bot]?.classList.toggle('thinking', bot !== 0);
    const began = scene.now;
    const data = await api('step', { game });
    if (mine !== epoch) return;
    // Never faster than a person could follow.
    const rest = ms(620) - (scene.now - began);
    if (rest > 0) await scene.after(rest);
    plates[bot]?.classList.remove('thinking');
    await apply(data, mine);
  }
}

async function finishTurn(mine) {
  await drive(mine);
  if (mine !== epoch) return;
  busy = false;
  relayout();
  updateHud();
  if (state.winner !== null) showResult();
  else if (state.choose_color) askColour('Ви починаєте: який колір?', null);
  else if (state.turn === 0) sound.play('turn');
}

/** Runs one of your requests and everything that follows from it. */
async function act(path, body) {
  if (busy) return;
  busy = true;
  const mine = epoch;
  hovered = null;
  cursor = -1;
  hinted = null;
  $('hint').hidden = true;
  canvas.classList.remove('pointing');
  relayout();
  updateHud();
  if (net) {
    // The result arrives with the room's news.
    try {
      await net.send('act', body);
      if (body.action !== 'draw') armed = false;
      net.kick();
    } catch (error) {
      if (mine !== epoch) return;
      busy = false;
      fail(error);
      relayout();
      updateHud();
    }
    return;
  }
  try {
    await apply(await api(path, { game, ...body }), mine);
    if (mine !== epoch) return;
    if (body.action !== 'draw') armed = false;
    await finishTurn(mine);
  } catch (error) {
    if (mine !== epoch) return;
    busy = false;
    fail(error);
    relayout();
    updateHud();
  }
}

async function newGame() {
  leaveRoom();
  const mine = ++epoch;
  busy = true;
  armed = false;
  hovered = null;
  hinted = null;
  cursor = -1;
  $('menu').hidden = true;
  $('result').hidden = true;
  $('hint').hidden = true;
  $('picker').hidden = true;
  $('hud').hidden = false;
  scene.timers = [];
  try {
    const body = { ...settings };
    if (params.has('seed')) body.seed = Number(params.get('seed'));
    await apply(await api('new', body), mine);
    if (mine !== epoch) return;
    await finishTurn(mine);
  } catch (error) {
    fail(error);
    openMenu(false);
  }
}

async function nextRound() {
  if (net) {
    net.send('act', { action: 'next' }).then(() => net?.kick(), fail);
    return;
  }
  const mine = epoch;
  $('result').hidden = true;
  busy = true;
  armed = false;
  try {
    await apply(await api('next', { game }), mine);
    if (mine !== epoch) return;
    await finishTurn(mine);
  } catch (error) {
    fail(error);
    openMenu(false);
  }
}

/* ---------- your moves ---------- */

function whyNot(face) {
  if (state.drawn && face !== state.drawn) return 'Зараз можна зіграти лише взяту карту або лишити її.';
  if (face === 'W+4') return `«+4» можна лише коли в руці немає кольору «${SUITS[state.color].name}».`;
  const top = state.top;
  const extra = top[0] === 'W' ? '' : ` або ${ACTION_NAMES[top.slice(1)] ? `знак «${ACTION_NAMES[top.slice(1)]}»` : `цифра ${top.slice(1)}`}`;
  return `Не підходить: потрібен колір «${SUITS[state.color].name}»${extra}.`;
}

function choose(card) {
  if (busy || !myTurn()) return;
  if (!legalPlay(card.face) || (state.drawn && card.face !== state.drawn)) {
    sound.play('deny');
    toast(whyNot(card.face));
    // A small shake of the head.
    card.vel.x += 3.2;
    return;
  }
  if (card.face[0] === 'W') askColour('Який колір?', card);
  else playCard(card.face);
}

function playCard(face, color) {
  // The chosen object should be the one that flies.
  act('act', { action: 'play', card: face, color });
}

function askColour(title, card) {
  pendingWild = card;
  const picker = $('picker');
  picker.querySelector('p').textContent = title;
  $('picker-cancel').hidden = !card;
  const held = {};
  for (const c of hands[0]) if (c !== card && c.face[0] !== 'W') held[c.face[0]] = (held[c.face[0]] ?? 0) + 1;
  picker.querySelectorAll('[data-color]').forEach((b) => {
    b.querySelector('small').textContent = held[b.dataset.color] ? `у вас ${held[b.dataset.color]}` : 'немає';
  });
  picker.hidden = false;
  scene.colourAlphaGoal = 0;
  relayout();
  picker.querySelector('[data-color]').focus();
}

function pickColour(code) {
  const card = pendingWild;
  pendingWild = null;
  $('picker').hidden = true;
  scene.colourAlphaGoal = 1;
  if (card) playCard(card.face, code);
  else act('act', { action: 'color', color: code });
}

function cancelColour() {
  if (!pendingWild) return;
  pendingWild = null;
  $('picker').hidden = true;
  scene.colourAlphaGoal = 1;
  relayout();
}

const say = (body) => (net ? net.send('act', body) : api('act', { game, ...body }));

function catchOne() {
  if (!net || state?.catchable === null) return;
  $('btn-catch').hidden = true;
  // Somebody may have been quicker; that is not worth a message.
  net.send('act', { action: 'catch' }).then(() => net?.kick(), () => {});
}

async function callOne() {
  if (!state) return;
  if (state.uncalled) {
    state.uncalled = false;
    $('btn-call').hidden = true;
    sound.play('call');
    bubble(0, 'Одна!', '#b4232c');
    try {
      await say({ action: 'call' });
    } catch (error) {
      fail(error);
    }
    return;
  }
  if (busy || !myTurn() || hands[0].length !== 2 || armed) return;
  armed = true;
  sound.play('call');
  bubble(0, 'Одна!', '#b4232c');
  updateHud();
  try {
    await say({ action: 'call' });
  } catch (error) {
    fail(error);
  }
}

async function askHint() {
  if (net || busy || !myTurn()) return;
  const panel = $('hint');
  if (!panel.hidden) {
    panel.hidden = true;
    hinted = null;
    relayout();
    return;
  }
  panel.hidden = false;
  panel.innerHTML = '<h3>Рушій думає…</h3>';
  const mine = epoch;
  const turn = state;
  try {
    const { moves } = await api('hint', { game });
    if (mine !== epoch || turn !== state || panel.hidden) return;
    const label = (m) => {
      if (m.action === 'draw') return 'Взяти карту';
      if (m.action === 'pass') return 'Лишити карту';
      const wild = m.card[0] === 'W';
      return wild ? `${m.card === 'W+4' ? '+4' : 'Пелюстки'} → ${SUITS[m.color].name}` : describeCard(m.card);
    };
    const sampled = moves.length > 1 && moves[0].samples > 0;
    const rates = moves.slice(0, 4).map((m) => m.win);
    const close = Math.max(...rates) - Math.min(...rates) < 0.04;
    const title = !sampled ? 'Єдиний хід' : close ? 'Ходи майже рівні' : 'Порада';
    const note = sampled
      ? '<p>Відсоток: ваш шанс виграти раунд. Порядок порад враховує ще й очки.</p>'
      : '';
    panel.innerHTML = `<h3>${title}</h3><ol></ol>${note}`;
    const list = panel.querySelector('ol');
    moves.slice(0, 4).forEach((m, i) => {
      const li = document.createElement('li');
      if (i === 0) li.className = 'best';
      const name = document.createElement('span');
      name.textContent = label(m);
      li.append(name);
      if (sampled) {
        const pct = document.createElement('b');
        pct.textContent = `${Math.round(m.win * 100)}%`;
        const bar = document.createElement('i');
        bar.style.setProperty('--w', `${Math.round(m.win * 100)}%`);
        li.append(pct, bar);
      }
      list.append(li);
    });
    const best = moves[0];
    hinted = best?.action === 'play' ? hands[0].find((c) => c.face === best.card) ?? null : null;
    relayout();
  } catch (error) {
    panel.hidden = true;
    fail(error);
  }
}

/* ---------- result and menu ---------- */

function showResult() {
  const winner = state.winner;
  const match = state.match_winner;
  const finished = state.target > 0 && match !== null;
  const left = (p) => (state.reveal?.[p] ?? []).reduce((sum, c) => sum + (c[0] === 'W' ? 50 : ['S', 'V', '+2'].includes(c.slice(1)) ? 20 : Number(c.slice(1))), 0);
  const gained = state.counts.reduce((sum, _, p) => sum + (p === winner ? 0 : left(p)), 0);
  $('result-title').textContent = finished ? (match === 0 ? 'Партія ваша!' : `${nameOf(match)} виграє партію`) : winner === 0 ? 'Раунд ваш!' : `${nameOf(winner)} виграє раунд`;
  const points = `${gained} ${plural(gained, 'очко', 'очки', 'очок')}`;
  $('result-sub').textContent = winner === 0 ? `Ви отримуєте ${points} за карти суперників.` : `${nameOf(winner)} отримує ${points} за карти суперників.`;
  const rows = state.counts.map((_, p) => p).sort((a, b) => state.scores[b] - state.scores[a] || state.counts[a] - state.counts[b]);
  $('result-rows').replaceChildren(
    ...rows.map((p) => {
      const tr = document.createElement('tr');
      if (p === winner) tr.className = 'winner';
      for (const text of [nameOf(p), p === winner ? '—' : `${cardsText(state.counts[p])} · ${left(p)} оч.`, String(state.scores[p])]) {
        const td = document.createElement('td');
        td.textContent = text;
        tr.append(td);
      }
      return tr;
    }),
  );
  $('btn-next').textContent = finished ? 'Нова партія' : state.target ? 'Наступний раунд' : 'Ще раунд';
  $('btn-next').dataset.label = $('btn-next').textContent;
  $('btn-next').disabled = false;
  $('btn-leave').textContent = net ? 'Вийти з кімнати' : 'Змінити налаштування';
  if (net) showWhoDeals();
  $('result').hidden = false;
  $('btn-next').focus();
}

function openMenu(canResume) {
  $('menu').hidden = false;
  $('btn-resume').hidden = !canResume;
  $('btn-start').textContent = canResume ? 'Почати заново' : 'Роздати карти';
  drawMenu();
}

// What the menu offers depends on where you are: alone, in a room, or invited to one.
function drawMenu() {
  const inRoom = !!net;
  const friends = mode !== 'solo';
  $('mode').hidden = inRoom || mode === 'join';
  $('mode').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
  $('invited').hidden = inRoom || mode !== 'join';
  $('invited').textContent = `Вас запрошено в кімнату ${shownCode(tidyCode($('code').value))}`;
  $('name-field').hidden = inRoom || !friends;
  $('setup').hidden = inRoom || mode === 'join';
  $('btn-start').hidden = inRoom || friends;
  $('btn-create').hidden = inRoom || mode !== 'friends';
  $('join-row').hidden = inRoom || !friends;
  $('code').hidden = mode === 'join';
  $('btn-join').classList.toggle('primary', mode === 'join');
  $('btn-own').hidden = inRoom || mode !== 'join';
  $('btn-quit').hidden = !inRoom;
}

/* ---------- playing with others ---------- */

const ERRORS = {
  'unknown room': 'Такої кімнати вже немає.',
  'not in this room': 'Вас більше немає в цій кімнаті.',
  'the room is full': 'У кімнаті вже немає вільних місць.',
  'the game has already started': 'Ця гра вже почалася.',
  'no signal': 'Не вдалося знайти посередника для з’єднання. Перевірте інтернет і спробуйте ще раз.',
  'no direct connection': 'Браузери не змогли з’єднатися напряму. Таке буває в мобільних і корпоративних мережах.',
  'host is unreachable': 'Немає зв’язку з тим, хто створив кімнату.',
};

const roomLink = (code) => {
  const url = new URL(location.href);
  url.hash = code ? `room=${code}` : '';
  return url;
};

function myName() {
  const name = $('name').value.trim();
  try {
    localStorage.setItem('barva.name', name);
  } catch {
    // Typed again next time.
  }
  return name;
}

/** Runs a room request once at a time, showing that the browsers are still finding each other. */
async function reach(button, work) {
  const buttons = [$('btn-create'), $('btn-join')];
  if (buttons.some((b) => b.disabled)) return;
  const label = button.textContent;
  buttons.forEach((b) => (b.disabled = true));
  button.textContent = 'З’єднуємо…';
  try {
    enterRoom(await work());
  } catch (error) {
    fail(error);
  } finally {
    buttons.forEach((b) => (b.disabled = false));
    button.textContent = label;
  }
}

function createRoom() {
  return reach($('btn-create'), () =>
    api('room/create', { name: myName(), players: settings.players, level: settings.level, target: settings.target }));
}

async function joinRoom() {
  const code = tidyCode($('code').value);
  if (code.length !== CODE_LENGTH) {
    toast('Код кімнати складається з дванадцяти знаків.');
    return;
  }
  await reach($('btn-join'), () => api('room/join', { code, name: myName() }));
}

function enterRoom(seat, resume = false) {
  leaveRoom();
  clearTable();
  history.replaceState(null, '', roomLink(seat.code));
  const link = new RoomLink(api, seat, {
    onNews: (news) => net === link && onNews(news),
    onGone: (error) => {
      if (net !== link) return;
      net = null;
      backToMenu();
      fail(error);
    },
    onTrouble: (error) => fail(error),
  }, resume);
  net = link;
  net.started = false;
  net.hosted = Boolean(seat.hosted);
  net.friends = 0;
}

/** Leaves the room for good, if in one. */
function leaveRoom() {
  if (!net) return;
  const link = net;
  net = null;
  link.close();
  link.send('leave').catch(() => {});
  forget();
  history.replaceState(null, '', roomLink(null));
  $('lobby').hidden = true;
}

// Stops whatever the table is showing and goes back to the still life.
function clearTable() {
  epoch++;
  busy = true;
  state = null;
  armed = false;
  hovered = null;
  hinted = null;
  pendingWild = null;
  cursor = -1;
  scene.timers = [];
  for (const id of ['result', 'hint', 'picker', 'hud', 'toast']) $(id).hidden = true;
  $('bubbles').replaceChildren();
  $('plates').replaceChildren();
  plates.length = 0;
  $('colour-chip').hidden = true;
  showColourRingIdle();
  stillLife();
}

function backToMenu() {
  history.replaceState(null, '', roomLink(null));
  $('lobby').hidden = true;
  mode = mode === 'join' ? 'friends' : mode;
  clearTable();
  openMenu(false);
}

function quitRoom() {
  leaveRoom();
  backToMenu();
}

function onNews(news) {
  net.host = news.host;
  net.friends = news.members.filter((name) => name !== null).length - 1;
  net.hostName = news.host_name;
  if (!news.started) {
    showLobby(news);
    return;
  }
  if (!net.started) {
    net.started = true;
    $('menu').hidden = true;
    $('lobby').hidden = true;
    $('hud').hidden = false;
  }
  showWhoDeals();
  drain();
}

function showLobby(news) {
  $('menu').hidden = true;
  $('lobby').hidden = false;
  $('lobby-title').textContent = `Кімната\n${shownCode(news.code)}`;
  const rows = news.members.map((name, i) => {
    const li = document.createElement('li');
    li.textContent = name ?? 'вільне місце';
    if (name === null) li.className = 'free';
    else if (i === news.seat) li.append(Object.assign(document.createElement('small'), { textContent: 'це ви' }));
    return li;
  });
  $('lobby-seats').replaceChildren(...rows);
  $('invite').value = roomLink(news.code).href;
  $('local-note').hidden = !['127.0.0.1', 'localhost'].includes(location.hostname);
  $('btn-deal').hidden = !news.host;
  $('waiting').hidden = news.host;
  $('keep-open').hidden = !net.hosted;
  $('waiting').textContent = `Чекаємо, поки ${news.host_name} почне гру.`;
}

function showWhoDeals() {
  const button = $('btn-next');
  if (!net || !button.dataset.label) return;
  button.disabled = !net.host;
  button.textContent = net.host ? button.dataset.label : `Роздає ${net.hostName}`;
}

/** Builds the table as it stands, without animation: after a reload or a long absence. */
function restore(next) {
  state = next;
  scene.clear();
  deck = Array.from({ length: state.deck }, (_, i) => scene.add('BACK', deckPose(i)));
  const under = ['R1', 'Y5', 'G7', 'B3'];
  discard = Array.from({ length: state.discard }, (_, i) => scene.add(i === state.discard - 1 ? state.top : under[i % 4], discardPose(i)));
  hands = Array.from({ length: state.players }, (_, p) =>
    Array.from({ length: state.counts[p] }, (_, i) => scene.add(p === 0 ? state.hand[i] : 'BACK', p === 0 ? humanPose(i, state.counts[p]) : opponentPose(p, i, state.counts[p], state.players))));
  sortHand();
  buildPlates(state.players);
  scene.dir = state.dir;
  scene.dirAlphaGoal = state.players > 2 ? 0.8 : 0.45;
  showColour(state.color, false);
  relayout();
  updateHud();
}

// Shows the room's news one move at a time.
async function drain() {
  const link = net;
  if (!link || link.draining || !link.frames.length) return;
  link.draining = true;
  const mine = epoch;
  const mineStill = () => net === link && mine === epoch;
  try {
    while (mineStill() && link.frames.length) {
      // Far behind (a hidden tab): jump to the present instead of replaying it all.
      const skip = link.frames.length > 12;
      const frame = skip ? link.frames.pop() : link.frames.shift();
      if (skip) link.frames.length = 0;
      const before = state;
      busy = true;
      if (frame.events.some((e) => e.type === 'deal')) {
        armed = false;
        pendingWild = null;
        $('result').hidden = true;
        $('picker').hidden = true;
        scene.colourAlphaGoal = 1;
      }
      plates.forEach((el) => el.classList.remove('thinking'));
      if (skip || frame.snapshot) restore(frame.state);
      else await apply(frame, mine);
      if (!mineStill()) return;
      if (!link.frames.length) settle(before);
    }
  } catch (error) {
    fail(error);
  } finally {
    link.draining = false;
  }
}

// The table has caught up with the room: hand over to whoever acts next.
function settle(before) {
  busy = false;
  if (state.turn !== 0) armed = false;
  if ((state.turn !== 0 || state.winner !== null) && !$('picker').hidden) {
    pendingWild = null;
    $('picker').hidden = true;
    scene.colourAlphaGoal = 1;
  }
  relayout();
  updateHud();
  if (state.winner !== null) {
    if ($('result').hidden) showResult();
    return;
  }
  $('result').hidden = true;
  if (state.bots?.[state.turn]) plates[state.turn]?.classList.add('thinking');
  if (state.uncalled && !before?.uncalled) {
    const call = $('btn-call');
    call.style.setProperty('--window', '3s');
    call.classList.add('urgent');
  }
  if (state.choose_color && $('picker').hidden) askColour('Ви починаєте: який колір?', null);
  else if (state.turn === 0 && before?.turn !== 0) sound.play('turn');
}

/* ---------- input ---------- */

const inside = (quad, x, y) => {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = quad[i];
    const [bx, by] = quad[(i + 1) % 4];
    const cross = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    if (cross !== 0) {
      if (sign && Math.sign(cross) !== sign) return false;
      sign = Math.sign(cross);
    }
  }
  return true;
};

// Hit testing uses resting places, so a card that lifts cannot slip out from under the pointer.
function cardAt(x, y) {
  const hand = hands[0] ?? [];
  if (hovered && hand.includes(hovered) && inside(scene.quad(hovered.goal), x, y)) {
    // Stay on it unless the pointer is over a card lying above it.
    const i = hand.indexOf(hovered);
    for (let k = hand.length - 1; k > i; k--) if (inside(scene.quad(humanPose(k, hand.length)), x, y)) return hand[k];
    return hovered;
  }
  for (let i = hand.length - 1; i >= 0; i--) if (inside(scene.quad(humanPose(i, hand.length)), x, y)) return hand[i];
  return null;
}

const overDeck = (x, y) => deck.length > 0 && inside(scene.quad(deckPose(deck.length - 1)), x, y);

function onMove(e) {
  if (!state || !scene) return;
  const card = busy ? null : cardAt(e.clientX, e.clientY);
  if (card !== hovered) {
    hovered = card;
    cursor = -1;
    if (card && e.pointerType === 'mouse') sound.play('hover');
    relayout();
  }
  canvas.classList.toggle('pointing', !busy && myTurn() && (!!card || (canDraw() && overDeck(e.clientX, e.clientY))));
}

function onDown(e) {
  if (!state || busy || e.button > 0) return;
  const card = cardAt(e.clientX, e.clientY);
  if (card) {
    // On touch the first tap lifts a card and the second plays it.
    if (e.pointerType === 'touch' && hovered !== card) {
      hovered = card;
      relayout();
      return;
    }
    choose(card);
  } else if (overDeck(e.clientX, e.clientY) && canDraw()) {
    act('act', { action: 'draw' });
  } else if (hovered) {
    hovered = null;
    relayout();
  }
}

function onKey(e) {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target instanceof HTMLInputElement) return;
  if (!$('lobby').hidden) return;
  const key = e.code;
  if (key === 'Escape') {
    if (!$('help').hidden) $('help').hidden = true;
    else if (!$('picker').hidden) cancelColour();
    else if (!$('menu').hidden && !$('btn-resume').hidden) $('menu').hidden = true;
    else if (!$('hint').hidden) askHint();
    return;
  }
  if (key === 'KeyM') return toggleSound();
  if (!$('menu').hidden || !$('help').hidden || !$('result').hidden) return;
  if (!$('picker').hidden) {
    const i = ['Digit1', 'Digit2', 'Digit3', 'Digit4'].indexOf(key);
    if (i >= 0) pickColour(COLORS[i]);
    return;
  }
  if (key === 'KeyU') return callOne();
  if (key === 'KeyC') return catchOne();
  if (busy || !state) return;
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    e.preventDefault();
    const n = hands[0].length;
    const step = key === 'ArrowLeft' ? -1 : 1;
    cursor = cursor < 0 ? (step > 0 ? 0 : n - 1) : (cursor + step + n) % n;
    hovered = null;
    relayout();
    announce(describeCard(hands[0][cursor].face));
  } else if ((key === 'Enter' || key === 'Space') && cursor >= 0 && document.activeElement === document.body) {
    e.preventDefault();
    choose(hands[0][cursor]);
  } else if (key === 'KeyD' && canDraw()) act('act', { action: 'draw' });
  else if (key === 'KeyP' && state.drawn) act('act', { action: 'pass' });
  else if (key === 'KeyH') askHint();
}

function toggleSound() {
  sound.setMuted(!sound.isMuted());
  $('btn-sound').classList.toggle('muted', sound.isMuted());
}

function wire() {
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointerleave', (e) => {
    // A finger "leaves" as soon as it lifts; the card it raised must stay up for the second tap.
    if (e.pointerType !== 'touch' && hovered) {
      hovered = null;
      relayout();
    }
  });
  addEventListener('keydown', onKey);
  // Closing this tab would end the game for everyone who joined it.
  addEventListener('beforeunload', (e) => net?.hosted && net.friends > 0 && e.preventDefault());
  addEventListener('resize', resize);
  $('btn-draw').onclick = () => act('act', { action: 'draw' });
  $('btn-pass').onclick = () => act('act', { action: 'pass' });
  $('btn-call').onclick = callOne;
  $('btn-hint').onclick = askHint;
  $('btn-sound').onclick = toggleSound;
  $('btn-sound').classList.toggle('muted', sound.isMuted());
  $('btn-help').onclick = () => ($('help').hidden = false);
  $('btn-help-close').onclick = () => ($('help').hidden = true);
  $('btn-menu').onclick = () => openMenu(state !== null);
  $('btn-resume').onclick = () => ($('menu').hidden = true);
  $('btn-start').onclick = () => newGame();
  $('btn-next').onclick = () => nextRound();
  $('btn-leave').onclick = () => {
    if (net) return quitRoom();
    $('result').hidden = true;
    openMenu(false);
  };
  $('btn-catch').onclick = catchOne;
  // The page's security policy allows no inline handlers.
  document.querySelector('.menu').addEventListener('submit', (e) => e.preventDefault());
  $('btn-create').onclick = createRoom;
  $('btn-join').onclick = joinRoom;
  $('btn-quit').onclick = quitRoom;
  $('btn-lobby-leave').onclick = quitRoom;
  $('btn-own').onclick = () => {
    mode = 'friends';
    $('code').value = '';
    history.replaceState(null, '', roomLink(null));
    drawMenu();
  };
  $('btn-deal').onclick = () => net?.send('start').then(() => net?.kick(), fail);
  $('btn-copy').onclick = async () => {
    const field = $('invite');
    field.select();
    // Plain http on a local network has no clipboard API, and a sandboxed page may be refused it.
    const copied = (await navigator.clipboard?.writeText(field.value).then(() => true, () => false))
      || document.execCommand('copy');
    $('btn-copy').textContent = copied ? 'Скопійовано' : 'Виділено';
  };
  $('mode').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    mode = b.dataset.mode;
    drawMenu();
  });
  $('name').addEventListener('keydown', (e) => e.key === 'Enter' && (mode === 'join' ? joinRoom() : createRoom()));
  $('code').addEventListener('keydown', (e) => e.key === 'Enter' && joinRoom());
  $('picker-cancel').onclick = cancelColour;
  $('picker').addEventListener('click', (e) => e.target === $('picker') && cancelColour());
  $('picker').querySelectorAll('[data-color]').forEach((b) => {
    const code = b.dataset.color;
    b.style.setProperty('--tone', SUITS[code].main);
    b.innerHTML = `<img alt="" src="${glyphIcon(code, 92)}"><span>${SUITS[code].name}</span><small></small>`;
    b.onclick = () => pickColour(code);
  });
  document.querySelectorAll('.segmented[data-name]').forEach((group) => {
    const name = group.dataset.name;
    group.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      group.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
      settings[name] = name === 'level' ? b.dataset.value : Number(b.dataset.value);
      if (name === 'level') $('level-note').textContent = LEVEL_NOTES[b.dataset.value];
      saveSettings();
    });
    group.querySelectorAll('button').forEach((x) => x.classList.toggle('on', String(settings[name]) === x.dataset.value));
  });
  $('level-note').textContent = LEVEL_NOTES[settings.level];
}

function saveSettings() {
  try {
    localStorage.setItem('barva.settings', JSON.stringify(settings));
  } catch {
    // Not remembered, that is all.
  }
}

function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem('barva.settings') ?? '{}');
    if ([2, 3, 4].includes(saved.players)) settings.players = saved.players;
    if (saved.level in LEVEL_NOTES) settings.level = saved.level;
    if ([0, 200, 500].includes(saved.target)) settings.target = saved.target;
  } catch {
    // Defaults will do.
  }
  if (params.has('players')) settings.players = Number(params.get('players'));
  if (params.has('level')) settings.level = params.get('level');
  if (params.has('target')) settings.target = Number(params.get('target'));
}

/* ---------- start ---------- */

// Behind the menu: a deck and two small hands laid out to show what the game looks like.
function stillLife() {
  scene.clear();
  deck = Array.from({ length: 40 }, (_, i) => scene.add('BACK', deckPose(i)));
  discard = [];
  hands = [];
  const tall = layout.name === 'tall';
  const fan = (faces, x, z, turn, s) => {
    faces.forEach((face, i) => {
      const t = i - (faces.length - 1) / 2;
      const c = Math.cos(turn);
      const sn = Math.sin(turn);
      const along = t * 0.62;
      const sag = t * t * 0.075;
      const card = scene.add(face, pose({
        x: x + c * along + sn * sag, y: 0.02 + i * 0.012, z: z - sn * along + c * sag, yaw: turn, spin: -t * 0.14, s,
      }));
      card.order = 500 + i;
      card.contact = 1;
    });
  };
  // Fans only where the menu leaves room for them; cut-off stubs look like a mistake.
  if (tall) fan(['B3', 'R0', 'W+4', 'Y4', 'G9'], 0, 6.75, 0, 1.3);
  else if (layout.name === 'wide') {
    fan(['R7', 'YS', 'W', 'G+2', 'BV'], -5.0, 1.2, 0.3, 1.35);
    fan(['B3', 'R0', 'W+4', 'Y4', 'G9'], 5.0, 1.2, -0.3, 1.35);
  }
  relayout();
}

function applyLayout() {
  const next = layoutFor(innerWidth, innerHeight);
  const changed = next !== layout;
  layout = next;
  document.body.dataset.layout = layout.name;
  const { deck: dx, discard: ax, z, mat, arrows } = layout.piles;
  scene.markCentre = [(dx + ax) / 2, z];
  scene.matAt = [ax, z];
  scene.matSize = mat;
  scene.arrows = arrows;
  if (changed) scene.setLayout(layout, buildFelt(layout.ring));
  if (changed && !state) stillLife();
}

function resize() {
  applyLayout();
  scene.resize(innerWidth, innerHeight, Math.min(2, devicePixelRatio || 1));
  relayout();
  placePlates();
  placeBanner();
}

let last = 0;
function frame(time) {
  const dt = Math.min(50, last ? time - last : 16);
  last = time;
  scene.step(dt);
  scene.render();
  requestAnimationFrame(frame);
}

async function start() {
  loadSettings();
  const atlas = await buildAtlas();
  scene = new Scene(canvas, atlas, buildFelt(layout.ring), [TABLE_HALF_W, TABLE_HALF_H], layout, buildMats());
  scene.surfaceUnder = (x, z) => {
    const { piles } = layout;
    if (Math.hypot(x - piles.deck, z - piles.z) < 1.2) return deck.length * CARD_T;
    if (Math.hypot(x - piles.discard, z - piles.z) < 1.2) return discard.length * CARD_T;
    return 0;
  };
  wire();
  resize();
  stillLife();
  showColourRingIdle();
  if (manual) {
    window.barva = {
      step(total, slice = 1000 / 60) {
        for (let t = 0; t < total - 1e-6; t += slice) scene.step(slice);
        scene.render();
        return { busy, flying: scene.busy, now: scene.now };
      },
      get state() {
        return state;
      },
      get busy() {
        return busy;
      },
      get counts() {
        return { deck: deck.length, discard: discard.length, hands: hands.map((h) => h.length), cards: scene.cards.size };
      },
      // Screen position of the middle of each of your cards, for clicking.
      handPoints() {
        return (hands[0] ?? []).map((c, i) => {
          const q = scene.quad(humanPose(i, hands[0].length));
          // A point near the top-left corner stays uncovered by the next card.
          return { face: c.face, x: q[0][0] * 0.72 + q[2][0] * 0.02 + q[1][0] * 0.1 + q[3][0] * 0.16, y: q[0][1] * 0.72 + q[2][1] * 0.02 + q[1][1] * 0.1 + q[3][1] * 0.16 };
        });
      },
      deckPoint() {
        const q = scene.quad(deckPose(deck.length - 1));
        return { x: (q[0][0] + q[2][0]) / 2, y: (q[0][1] + q[2][1]) / 2 };
      },
      scene,
      // Lets a harness look at the rare reshuffle without playing until the deck runs out.
      reshuffle: () => void animateReshuffle(),
    };
    scene.render();
  } else {
    requestAnimationFrame(frame);
  }
  try {
    $('name').value = localStorage.getItem('barva.name') ?? '';
  } catch {
    // No name remembered.
  }
  const invited = invitedCode();
  const seat = remembered();
  $('code').value = shownCode(invited);
  // An invite link pasted into this very tab changes only the part after '#'.
  addEventListener('hashchange', () => location.reload());
  if (!invited) mode = 'solo';
  openMenu(false);
  // A reload goes back to the same chair.
  if (seat && seat.code === invited && seat.hosted) {
    // The room lived in this tab, so the reload closed it.
    forget();
    history.replaceState(null, '', roomLink(null));
    toast('Сторінку перезавантажено, тож вашу кімнату закрито. Створіть нову.');
  } else if (seat && seat.code === invited) enterRoom(seat, true);
  else if (params.has('autostart')) newGame();
  document.documentElement.dataset.ready = '1';
}

function showColourRingIdle() {
  scene.dirAlphaGoal = 0;
  scene.colourAlphaGoal = 0;
}

start().catch((error) => {
  console.error(error);
  $('menu').hidden = true;
  $('fatal-text').textContent = String(error.message ?? error);
  $('fatal').hidden = false;
});
