// Direct browser-to-browser links (WebRTC). The one who opened the room answers requests;
// guests ask. Long answers travel in pieces, because channels limit a message's size.

import { openBox, roomSecrets } from './post.js';

const RTC = { iceServers: [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }] };
const PIECE = 16000;
const LONGEST_REQUEST = 2000;
const MOST_PIECES = 64;
const MOST_PEERS = 12;
/** A guest that has not connected by then gives up its place. */
const CONNECT_TIME = 20000;
/** Requests one guest may have waiting; a table needs two or three. */
const MOST_PENDING = 4;
/** Unsent answers beyond this mean the guest is not reading them. */
const MOST_BUFFERED = 1 << 20;

const within = (promise, time, message) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(message)), time))]);

/** Waits until the addresses are collected, but not for a slow one. */
const gathered = (pc) =>
  new Promise((resolve) => {
    const done = () => pc.iceGatheringState === 'complete' && resolve();
    pc.addEventListener('icegatheringstatechange', done);
    setTimeout(resolve, 2500);
    done();
  });

/** Serves a room: `answer(request)` is called for everything a guest asks. */
export async function serveRoom(code, answer) {
  const { topic, seal, open } = await roomSecrets(code);
  const peers = new Map();
  // Every guest connects under a new name, so a name seen before is a replay.
  const spent = new Set();

  const serve = (channel) => {
    let pending = 0;
    channel.onmessage = async ({ data }) => {
      if (typeof data !== 'string' || data.length > LONGEST_REQUEST) return;
      if (pending >= MOST_PENDING || channel.bufferedAmount > MOST_BUFFERED) return;
      let message;
      try {
        message = JSON.parse(data);
      } catch {
        return;
      }
      if (!message || typeof message.request !== 'object') return;
      pending++;
      const whole = JSON.stringify(await answer(message.request).finally(() => pending--));
      if (channel.readyState !== 'open') return;
      const of = Math.ceil(whole.length / PIECE);
      for (let part = 0; part < of; part++) {
        channel.send(JSON.stringify({ id: message.id, part, of, data: whole.slice(part * PIECE, (part + 1) * PIECE) }));
      }
    };
  };

  const greet = async (offer) => {
    const from = offer.from;
    const known = peers.get(from);
    if (known) {
      if (known.reply) box.send(`${topic}/${from}`, known.reply);
      return;
    }
    if (spent.has(from) || peers.size >= MOST_PEERS) return;
    spent.add(from);
    const pc = new RTCPeerConnection(RTC);
    const peer = { pc, reply: null };
    peers.set(from, peer);
    const forget = () => {
      pc.close();
      peers.delete(from);
    };
    setTimeout(() => pc.connectionState !== 'connected' && forget(), CONNECT_TIME);
    pc.ondatachannel = ({ channel }) => serve(channel);
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') forget();
    };
    try {
      await pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
      await pc.setLocalDescription();
      await gathered(pc);
      peer.reply = await seal({ type: 'answer', sdp: pc.localDescription.sdp });
      box.send(`${topic}/${from}`, peer.reply);
    } catch (error) {
      console.warn('could not greet a guest', error);
      forget();
    }
  };

  const box = await openBox(`${topic}/host`, async (bytes) => {
    const message = await open(bytes);
    if (message?.type === 'offer' && /^[0-9a-f]{16}$/.test(message.from) && typeof message.sdp === 'string') greet(message);
  });

  return {
    close() {
      box.close();
      peers.forEach(({ pc }) => pc.close());
      peers.clear();
    },
  };
}

/** Connects to whoever serves the room with this code. */
export async function visitRoom(code) {
  const { topic, seal, open } = await roomSecrets(code);
  const from = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const pc = new RTCPeerConnection(RTC);
  const channel = pc.createDataChannel('barva');
  let box = null;
  let again = null;

  try {
    let answered;
    const reply = new Promise((resolve) => (answered = resolve));
    box = await openBox(`${topic}/${from}`, async (bytes) => {
      const message = await open(bytes);
      if (message?.type === 'answer' && typeof message.sdp === 'string') answered(message.sdp);
    });
    await pc.setLocalDescription();
    await gathered(pc);
    const offer = await seal({ type: 'offer', from, sdp: pc.localDescription.sdp });
    const ask = () => box.send(`${topic}/host`, offer);
    ask();
    again = setInterval(ask, 1500);
    const sdp = await within(reply, 12000, 'unknown room');
    clearInterval(again);
    const opened = new Promise((resolve) => (channel.onopen = resolve));
    await pc.setRemoteDescription({ type: 'answer', sdp });
    await within(opened, 12000, 'no direct connection');
  } catch (error) {
    pc.close();
    throw error;
  } finally {
    clearInterval(again);
    box?.close();
  }

  const waiting = new Map();
  let next = 0;
  let closed = false;
  const drop = () => {
    closed = true;
    waiting.forEach(({ reject }) => reject(new Error('host is unreachable')));
    waiting.clear();
    pc.close();
  };
  channel.onclose = drop;
  pc.onconnectionstatechange = () => pc.connectionState === 'failed' && drop();
  // The other side is somebody else's browser: nothing it sends is taken on trust.
  channel.onmessage = ({ data }) => {
    let entry;
    let id;
    try {
      const message = JSON.parse(data);
      ({ id } = message);
      entry = waiting.get(id);
      const { part, of, data: piece } = message;
      const fits = Number.isInteger(part) && Number.isInteger(of) && part >= 0 && part < of && of <= MOST_PIECES;
      if (!entry || !fits || typeof piece !== 'string' || piece.length > PIECE || entry.pieces[part] !== undefined) return;
      entry.pieces[part] = piece;
      if (++entry.got < of) return;
      waiting.delete(id);
      entry.resolve(JSON.parse(entry.pieces.join('')));
    } catch {
      waiting.delete(id);
      entry?.reject(new Error('host is unreachable'));
    }
  };

  return {
    get closed() {
      return closed;
    },
    close: drop,
    ask(request) {
      if (closed || channel.readyState !== 'open') return Promise.reject(new Error('host is unreachable'));
      const id = ++next;
      const answer = new Promise((resolve, reject) => waiting.set(id, { resolve, reject, pieces: [], got: 0 }));
      channel.send(JSON.stringify({ id, request }));
      return within(answer, 8000, 'host is unreachable').finally(() => waiting.delete(id));
    },
  };
}
