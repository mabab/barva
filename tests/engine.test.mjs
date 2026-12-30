// Run with `node --test tests/` after ./build.sh. Everything goes through the same JSON
// doors the page uses.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { loadEngine } from '../docs/engine.js';

const wasm = await WebAssembly.compile(fs.readFileSync(new URL('../docs/barva.wasm', import.meta.url)));

/** An engine with a clock the test winds by hand. */
async function engine() {
  const clock = { now: 1_000_000 };
  let n = 1n;
  const call = await loadEngine(wasm, { now: () => clock.now, random: () => [n++ * 0x9e3779b97f4a7c15n, n++ * 0xbf58476d1ce4e5b9n] });
  return { call, clock };
}

/** Deterministic choices for the person in the test. */
function chooser(seed) {
  let state = seed + 1;
  return (n) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return (state >>> 8) % n;
  };
}

const POINTS = (card) => (card[0] === 'W' ? 50 : ['S', 'V', '+2'].includes(card.slice(1)) ? 20 : Number(card.slice(1)));

test('whole matches keep every card accounted for', async () => {
  const { call } = await engine();
  for (let seed = 0; seed < 60; seed++) {
    const pick = chooser(seed);
    let { game, state } = call({ path: 'new', players: 2 + (seed % 3), level: seed % 2 ? 'easy' : 'medium', target: 200, seed });
    for (let steps = 0, rounds = 0; rounds < 3; steps++) {
      assert.ok(steps < 3000, `seed ${seed} is stuck`);
      let answer;
      if (state.winner !== null) {
        const left = state.reveal.flatMap((hand, p) => (p === state.winner ? [] : hand));
        assert.equal(state.reveal[state.winner].length, 0);
        assert.ok(left.reduce((sum, c) => sum + POINTS(c), 0) <= state.scores[state.winner]);
        rounds++;
        answer = call({ path: 'next', game });
      } else if (state.choose_color) {
        answer = call({ path: 'act', game, action: 'color', color: 'RYGB'[pick(4)] });
      } else if (state.turn === 0 && !(state.uncalled && pick(3) === 0)) {
        assert.ok(state.legal.length > 0);
        answer = call({ path: 'act', game, ...state.legal[pick(state.legal.length)] });
      } else if (state.uncalled && pick(2)) {
        answer = call({ path: 'act', game, action: 'call' });
      } else {
        answer = call({ path: 'step', game });
      }
      assert.equal(answer.error, undefined, `seed ${seed}`);
      state = answer.state;
      const held = state.counts.reduce((a, b) => a + b, 0);
      assert.equal(held + state.deck + state.discard, 108, `seed ${seed}`);
      assert.equal(state.hand.length, state.counts[0]);
    }
  }
});

test('a wild draw four is offered only without a card of the colour', async () => {
  const { call } = await engine();
  let checked = 0;
  for (let seed = 0; seed < 400; seed++) {
    const { state } = call({ path: 'new', players: 2, level: 'medium', seed });
    if (state.turn !== 0 || state.choose_color || !state.hand.includes('W+4')) continue;
    const follows = state.hand.some((c) => c[0] === state.color);
    assert.equal(state.legal.some((m) => m.card === 'W+4'), !follows, `seed ${seed}`);
    checked++;
  }
  assert.ok(checked > 10);
});

test('the same deal and sample count give the same advice', async () => {
  const advice = async () => {
    const { call } = await engine();
    for (let seed = 0; ; seed++) {
      const { game, state } = call({ path: 'new', players: 3, level: 'medium', seed });
      if (state.turn === 0 && !state.choose_color && state.legal.length > 2) return call({ path: 'hint', game, worlds: 300 });
    }
  };
  const first = await advice();
  assert.ok(first.moves[0].samples > 0);
  assert.deepEqual(await advice(), first);
});

/** Two people in a room of three; the creator speaks locally, the guest over the network. */
async function room() {
  const { call, clock } = await engine();
  const host = call({ path: 'room/create', name: 'Оля', players: 3, level: 'medium', target: 200 });
  assert.match(host.code, /^[A-HJ-NP-Z2-9]{12}$/);
  const guest = call({ path: 'room/join', code: host.code, name: 'Петро' }, true);
  const as = (who, remote) => (path, body = {}) => call({ path, code: who.code, token: who.token, ...body }, remote);
  return { call, clock, host: as(host, false), guest: as(guest, true), code: host.code };
}

test('each player sees only their own cards', async () => {
  const r = await room();
  assert.equal(r.guest('room/start').error, 'only the host starts');
  r.host('room/start');
  const views = [r.host('room/poll', { since: 0 }), r.guest('room/poll', { since: 0 })];
  const [a, b] = views.map((v) => v.frames[0].state);
  assert.equal(a.hand.length, a.counts[0]);
  assert.equal(b.hand.length, b.counts[0]);
  assert.equal(a.reveal, null);
  assert.notDeepEqual(a.hand, b.hand);
  assert.deepEqual([a.names[1], b.names[0], b.names[2]], ['Петро', 'Петро', 'Оля']);
});

test('a guest may only use the room', async () => {
  const r = await room();
  for (const path of ['new', 'step', 'act', 'hint', 'state', 'next', 'room/create', 'anything']) {
    assert.equal(r.call({ path, code: r.code }, true).error, 'unknown endpoint', path);
  }
  assert.equal(r.call({ path: 'room/poll', code: r.code, token: 'guess' }, true).error, 'not in this room');
  assert.equal(r.call({ path: 'room/poll', code: 'ZZZZZZ' }, true).error, 'unknown room');
});

test('names cannot pass for others, and the room has a limit', async () => {
  const { call } = await engine();
  const { code, token } = call({ path: 'room/create', name: 'остап', players: 3 });
  call({ path: 'room/join', code, name: '‮ОСТАП 1​' }, true);
  assert.deepEqual(call({ path: 'room/poll', code, token, since: 1e300 }).members, ['остап 1', 'ОСТАП 1 2', null]);
  call({ path: 'room/join', code, name: '' }, true);
  assert.equal(call({ path: 'room/join', code, name: 'x' }, true).error, 'the room is full');
});

test('a player who went quiet is played for, and one who leaves becomes a bot', async () => {
  const r = await room();
  r.host('room/start');
  let since = 0;
  const poll = () => {
    const news = r.host('room/poll', { since });
    since = news.seq;
    return news;
  };
  let state = poll().frames.at(-1).state;
  let moved = 0;
  // Only the host asks for news; after half a minute the guest's chair plays itself.
  for (let i = 0; i < 400 && state.winner === null; i++) {
    r.clock.now += 1500;
    for (const frame of poll().frames) state = frame.state;
    if (state.turn === 0 && state.winner === null) {
      r.host('room/act', state.choose_color ? { action: 'color', color: 'R' } : state.legal[0]);
    }
    if (state.turn === 1) moved++;
  }
  assert.notEqual(state.winner, null, 'the round finished without the guest');
  assert.ok(moved > 0);
  assert.equal(r.guest('room/leave').ok, true);
  assert.deepEqual(poll().frames.at(-1).state.bots, [false, true, true]);
});

test('broken requests are refused, not fatal', async () => {
  const { call } = await engine();
  assert.equal(call({ path: 'new', players: 'many' }).error, 'bad request');
  assert.equal(call({ path: 'room/join', code: 7 }, true).error !== undefined, true);
  assert.equal(call(null, true).error !== undefined, true);
  assert.equal(call({ path: 'new', players: -5, target: 1e99 }).state.players, 2);
});

test('memory does not grow without bound', async () => {
  const { call } = await engine();
  const host = call({ path: 'room/create', name: 'a', players: 4 });
  const auth = { code: host.code, token: host.token };
  call({ path: 'room/start', ...auth });
  const play = (rounds) => {
    for (let i = 0; i < rounds; i++) {
      call({ path: 'room/poll', ...auth, since: 0, resume: i % 2 === 0 });
      // Sample counts, not the clock, bound the search: the test's clock stands still.
      const { game, state } = call({ path: 'new', players: 4, level: 'medium', seed: i });
      if (state.turn === 0 && !state.choose_color) call({ path: 'hint', game, worlds: 300 });
    }
  };
  play(100);
  const settled = call.memoryBytes();
  play(600);
  assert.ok(call.memoryBytes() <= settled + (1 << 20), `${settled} -> ${call.memoryBytes()}`);
});
