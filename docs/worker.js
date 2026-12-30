// The engine lives here, so a long think never stalls the table's animation.
import { loadEngine } from './engine.js';

const wasm = fetch(new URL('barva.wasm', import.meta.url))
  .then((res) => {
    if (!res.ok) throw new Error(`barva.wasm: HTTP ${res.status}`);
    return res.arrayBuffer();
  })
  .then((bytes) => WebAssembly.compile(bytes));
const start = () => wasm.then((module) => loadEngine(module));
let engine = start();

onmessage = async ({ data: { id, request, remote } }) => {
  try {
    const call = await engine;
    postMessage({ id, response: call(request, remote) });
  } catch (error) {
    // A module that has trapped refuses further calls. Start a fresh one; its games are gone.
    engine = start();
    postMessage({ id, failure: String(error.message ?? error) });
  }
};
