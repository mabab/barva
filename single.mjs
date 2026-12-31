// Packs the game into one self-contained dist/index.html, for hosts that serve a page in a CSP
// sandbox (an opaque origin, where a page may not fetch its own files) or behind a password in
// the address, which every file request would have to repeat.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const root = new URL('.', import.meta.url);
const read = (name) => readFileSync(new URL(`docs/${name}`, root), 'utf8');

function cut(text, what, instead = '') {
  const out = text.replace(what, () => instead);
  if (out === text) throw new Error(`not found: ${what}`);
  return out;
}

// Modules travel as data: URLs named by an import map.
const modules = ['app', 'api', 'art', 'scene', 'sound', 'layout', 'room', 'peer', 'post'];
const imports = Object.fromEntries(modules.map((name) => {
  const source = read(`${name}.js`).replace(/from '\.\/([\w-]+)\.js'/g, "from 'barva/$1'");
  return [`barva/${name}`, `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`];
}));

// The worker is one classic script with the engine inside it.
const wasm = readFileSync(new URL('docs/barva.wasm', root)).toString('base64');
const worker = [
  `globalThis.BARVA_WASM = Uint8Array.from(atob('${wasm}'), (c) => c.charCodeAt(0));`,
  cut(read('engine.js'), 'export async function', 'async function'),
  cut(read('worker.js'), "import { loadEngine } from './engine.js';"),
].join('\n');

const map = JSON.stringify({ imports });
const main = `
const source = ${JSON.stringify(worker).replaceAll('<', '\\u003c')};
globalThis.barvaWorker = () => new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })));
await import('barva/app');
`;
const hash = (text) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;
const csp = [
  "default-src 'none'",
  `script-src ${hash(map)} ${hash(main)} data: blob: 'wasm-unsafe-eval'`,
  'worker-src blob:',
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'connect-src wss://broker.emqx.io:8084 wss://broker.hivemq.com:8884',
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

let page = read('index.html');
page = cut(page, /<meta http-equiv="Content-Security-Policy" content="[^"]*">/,
  `<meta http-equiv="Content-Security-Policy" content="${csp}">`);
page = cut(page, '<link rel="stylesheet" href="style.css">', `<style>\n${read('style.css')}</style>`);
page = cut(page, '<script type="module" src="app.js"></script>',
  `<script type="importmap">${map}</script>\n  <script type="module">${main}</script>`);

mkdirSync(new URL('dist/', root), { recursive: true });
writeFileSync(new URL('dist/index.html', root), page);
console.log(`dist/index.html: ${Math.round(page.length / 1024)} KB`);
