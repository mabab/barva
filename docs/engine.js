// Loads the game engine (Blood compiled to WebAssembly) and speaks JSON with it.
// The same file runs in the page's worker and in the tests under Node.

const ANSWER_ROOM = 1 << 20;

export async function loadEngine(wasm, { now = () => performance.now(), random = secureRandom } = {}) {
  const imports = { env: { barva_now: () => BigInt(Math.floor(now())) } };
  const module = wasm instanceof WebAssembly.Module ? wasm : await WebAssembly.compile(wasm);
  const { exports } = await WebAssembly.instantiate(module, imports);
  exports.__wasm_call_ctors?.();
  const app = exports.barva_new();
  const out = exports.blood_alloc(ANSWER_ROOM, 16) >>> 0;
  if (!app || !out) throw new Error('the engine could not start');
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  /** One request in, one answer out. `remote` marks a request from another player's browser. */
  function call(request, remote = false) {
    const bytes = encoder.encode(JSON.stringify(request));
    const at = exports.blood_alloc(bytes.length, 16) >>> 0;
    if (!at) throw new Error('the engine is out of memory');
    new Uint8Array(exports.memory.buffer, at, bytes.length).set(bytes);
    const [seed, secret] = random();
    const length = exports.barva_call(app, BigInt(Math.floor(now())), seed, secret, remote ? 1 : 0, at, bytes.length, out, ANSWER_ROOM);
    exports.blood_free(at, bytes.length);
    if (!length) throw new Error('the engine gave no answer');
    return JSON.parse(decoder.decode(new Uint8Array(exports.memory.buffer, out, length)));
  }
  call.memoryBytes = () => exports.memory.buffer.byteLength;
  return call;
}

function secureRandom() {
  return crypto.getRandomValues(new BigUint64Array(2));
}
