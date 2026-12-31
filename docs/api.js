// What the table asks for, and who answers: the engine in this browser, or the one in the
// browser of whoever opened the room.

import { serveRoom, visitRoom } from './peer.js';

// The one-file build (single.mjs) brings its own worker.
const worker = globalThis.barvaWorker?.() ?? new Worker(new URL('worker.js', import.meta.url), { type: 'module' });
const waiting = new Map();
let next = 0;

worker.onmessage = ({ data: { id, response, failure } }) => {
  const entry = waiting.get(id);
  waiting.delete(id);
  if (failure) entry?.reject(new Error(failure));
  else entry?.resolve(response);
};
worker.onerror = (event) => {
  waiting.forEach(({ reject }) => reject(new Error(event.message || 'the engine could not start')));
  waiting.clear();
};

/** Asks the engine here; `remote` marks a guest's request, which may only use the room. */
function local(request, remote = false) {
  const id = ++next;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    worker.postMessage({ id, request, remote });
  });
}

/** The room served from this tab, if any. */
let hosted = null;
/** The link to somebody else's room, if any. */
let visit = null;

async function visiting(code) {
  if (visit?.code !== code || (await visit.link.catch(() => null))?.closed !== false) {
    visit?.link.then((link) => link.close(), () => {});
    visit = { code, link: visitRoom(code) };
  }
  return visit.link;
}

async function open(body) {
  const room = await local({ path: 'room/create', ...body });
  if (room.error) return room;
  hosted?.server.close();
  hosted = null;
  const server = await serveRoom(room.code, (request) =>
    local(request, true).catch(() => ({ error: 'the game is not running' })));
  hosted = { code: room.code, server };
  return { ...room, hosted: true };
}

async function ask(path, body) {
  if (path === 'room/create') return open(body);
  const request = { path, ...body };
  if (!path.startsWith('room/') || hosted?.code === body.code) return local(request);
  const link = await visiting(body.code);
  const data = await link.ask(request);
  if (path === 'room/leave') {
    link.close();
    visit = null;
  }
  return data;
}

export async function api(path, body) {
  const data = await ask(path, body);
  if (data.error) throw new Error(data.error);
  return data;
}
