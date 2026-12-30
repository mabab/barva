// All artwork is drawn here on canvases: the deck, the table and the avatars.
// Original designs built on Ukrainian embroidery motifs.

export const SUITS = {
  R: { name: 'Калина', main: '#b4232c', deep: '#7a0f1c', light: '#e2545a' },
  Y: { name: 'Соняшник', main: '#e8a20c', deep: '#9a5d00', light: '#ffc63d' },
  G: { name: 'Явір', main: '#23774a', deep: '#0f4a2c', light: '#4aa470' },
  B: { name: 'Хвиля', main: '#1d5c9e', deep: '#0d3562', light: '#4a8ccc' },
};
export const COLORS = ['R', 'Y', 'G', 'B'];
const CREAM = '#f6eedc';
const INK = '#1b1a2e';
const NUMERAL_FONT = "'Bodoni 72', 'Bodoni Moda', Didot, Georgia, serif";

export const ALL_FACES = [
  ...COLORS.flatMap((c) => ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'S', 'V', '+2'].map((r) => c + r)),
  'W', 'W+4', 'BACK',
];

export const CELL_W = 400;
export const CELL_H = 580;
export const ATLAS_COLS = 10;
export const ATLAS_ROWS = 6;

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.roundRect(x, y, w, h, r);
}

// Deterministic noise so that reloading draws the same deck.
function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------- suit glyphs, drawn in a box of radius 1 ---------- */

const GLYPHS = {
  // A cluster of guelder-rose berries under two leaves.
  R(g) {
    g.save();
    for (const side of [-1, 1]) {
      g.beginPath();
      g.moveTo(0, -0.34);
      g.bezierCurveTo(side * 0.22, -0.98, side * 0.82, -1.02, side * 1.0, -0.7);
      g.bezierCurveTo(side * 0.78, -0.3, side * 0.36, -0.2, 0, -0.34);
      g.fill();
    }
    for (const [x, y] of [[-0.56, 0.02], [0, -0.1], [0.56, 0.02], [-0.3, 0.45], [0.3, 0.45], [0, 0.87]]) {
      g.beginPath();
      g.arc(x, y, 0.27, 0, Math.PI * 2);
      g.fill();
    }
    g.restore();
  },
  Y(g) {
    for (let i = 0; i < 12; i++) {
      g.save();
      g.rotate((i / 12) * Math.PI * 2);
      g.beginPath();
      g.moveTo(0, -0.48);
      g.quadraticCurveTo(0.24, -0.74, 0, -1.02);
      g.quadraticCurveTo(-0.24, -0.74, 0, -0.48);
      g.fill();
      g.restore();
    }
    g.beginPath();
    g.arc(0, 0, 0.42, 0, Math.PI * 2);
    g.fill();
  },
  G(g) {
    const p = [
      [0, -1.04], [0.2, -0.62], [0.48, -0.74], [0.4, -0.24], [0.98, -0.44], [0.84, -0.06], [1.02, 0.06],
      [0.56, 0.42], [0.64, 0.66], [0.1, 0.56], [0.09, 1.04], [-0.09, 1.04], [-0.1, 0.56], [-0.64, 0.66],
      [-0.56, 0.42], [-1.02, 0.06], [-0.84, -0.06], [-0.98, -0.44], [-0.4, -0.24], [-0.48, -0.74], [-0.2, -0.62],
    ];
    g.beginPath();
    p.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.closePath();
    g.fill();
  },
  B(g) {
    g.save();
    g.strokeStyle = g.fillStyle;
    g.lineWidth = 0.27;
    g.lineCap = 'round';
    for (const y of [0.18, 0.7]) {
      g.beginPath();
      g.moveTo(-0.9, y);
      g.bezierCurveTo(-0.5, y - 0.4, -0.3, y - 0.4, 0, y);
      g.bezierCurveTo(0.3, y + 0.4, 0.5, y + 0.4, 0.9, y);
      g.stroke();
    }
    g.beginPath();
    g.moveTo(0, -1.02);
    g.bezierCurveTo(0.2, -0.72, 0.4, -0.55, 0.4, -0.34);
    g.arc(0, -0.34, 0.4, 0, Math.PI);
    g.bezierCurveTo(-0.4, -0.55, -0.2, -0.72, 0, -1.02);
    g.fill();
    g.restore();
  },
};

export function drawGlyph(g, color, x, y, r, fill) {
  g.save();
  g.translate(x, y);
  g.scale(r, r);
  g.fillStyle = fill;
  GLYPHS[color](g);
  g.restore();
}

/* ---------- embroidery ---------- */

// One motif of the border band: a stitched diamond with a heart of its own.
const MOTIF = [
  '...#...',
  '..#.#..',
  '.#.#.#.',
  '#.###.#',
  '.#.#.#.',
  '..#.#..',
  '...#...',
];

function stitch(g, x, y, s, colour) {
  g.strokeStyle = colour;
  g.lineWidth = s * 0.36;
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(x + s * 0.18, y + s * 0.18);
  g.lineTo(x + s * 0.82, y + s * 0.82);
  g.moveTo(x + s * 0.82, y + s * 0.18);
  g.lineTo(x + s * 0.18, y + s * 0.82);
  g.stroke();
}

// Whole motifs only, centred on cx, alternating two threads, with a knot between each pair.
function band(g, cx, y, count, cell, first, second) {
  const step = 9 * cell;
  const left = cx - (count * step - 2 * cell) / 2;
  for (let m = 0; m < count; m++) {
    const colour = m % 2 ? second : first;
    MOTIF.forEach((line, row) => {
      [...line].forEach((ch, col) => {
        if (ch === '#') stitch(g, left + m * step + col * cell, y + row * cell, cell, colour);
      });
    });
    if (m < count - 1) stitch(g, left + m * step + 7.5 * cell - cell / 2, y + 3 * cell, cell, second);
  }
}

// The eight-pointed star of traditional embroidery: eight rhombi stitched on a square grid.
function star(g, cx, cy, cell, side, colours) {
  const reach = side * (1 + Math.SQRT1_2);
  const n = Math.ceil(reach);
  for (let j = -n; j < n; j++) {
    for (let i = -n; i < n; i++) {
      const x = i + 0.5;
      const y = j + 0.5;
      const angle = (Math.atan2(y, x) + Math.PI * 2) % (Math.PI * 2);
      const k = Math.floor(angle / (Math.PI / 4));
      // Coordinates along the two edges of the rhombus of this eighth.
      const a0 = (k * Math.PI) / 4;
      const a1 = a0 + Math.PI / 4;
      const det = Math.cos(a0) * Math.sin(a1) - Math.sin(a0) * Math.cos(a1);
      const u = (x * Math.sin(a1) - y * Math.cos(a1)) / det;
      const v = (y * Math.cos(a0) - x * Math.sin(a0)) / det;
      if (u > side || v > side) continue;
      // A bare thread of cloth separates neighbouring rhombi.
      if ((u < 0.55 || v < 0.55) && u + v > 2.2) continue;
      const outer = u > side * 0.56 && v > side * 0.56;
      stitch(g, cx + i * cell, cy + j * cell, cell, colours[(k + (outer ? 1 : 0)) % 2]);
    }
  }
}

/* ---------- card faces ---------- */

// Thread and paper: a faint linen weave over the printed card.
function linen(g, w, h, seed) {
  const rnd = random(seed);
  g.save();
  g.globalCompositeOperation = 'source-atop';
  for (let y = 0; y < h; y += 3) {
    g.fillStyle = `rgba(255,255,255,${0.015 + rnd() * 0.03})`;
    g.fillRect(0, y, w, 1);
  }
  for (let x = 0; x < w; x += 3) {
    g.fillStyle = `rgba(0,0,0,${0.008 + rnd() * 0.024})`;
    g.fillRect(x, 0, 1, h);
  }
  for (let i = 0; i < 2600; i++) {
    g.fillStyle = rnd() < 0.5 ? 'rgba(90,60,30,0.05)' : 'rgba(255,255,255,0.07)';
    g.fillRect(rnd() * w, rnd() * h, 1.5, 1.5);
  }
  g.restore();
}

function paper(g) {
  g.fillStyle = CREAM;
  g.fillRect(0, 0, CELL_W, CELL_H);
}

function field(g, fill) {
  roundRect(g, 22, 22, CELL_W - 44, CELL_H - 44, 26);
  g.fillStyle = fill;
  g.fill();
}

function fieldShade(g, light, main, deep) {
  const grad = g.createRadialGradient(CELL_W * 0.4, CELL_H * 0.34, 20, CELL_W * 0.5, CELL_H * 0.5, CELL_H * 0.68);
  grad.addColorStop(0, light);
  grad.addColorStop(0.45, main);
  grad.addColorStop(1, deep);
  return grad;
}

function diamondPath(g, cx, cy, rx, ry) {
  g.beginPath();
  g.moveTo(cx, cy - ry);
  g.lineTo(cx + rx, cy);
  g.lineTo(cx, cy + ry);
  g.lineTo(cx - rx, cy);
  g.closePath();
}

// The pale medallion the big symbol sits on.
function medallion(g, accent) {
  const cx = CELL_W / 2;
  const cy = CELL_H / 2;
  g.save();
  g.shadowColor = 'rgba(20,10,0,0.35)';
  g.shadowBlur = 18;
  g.shadowOffsetY = 7;
  diamondPath(g, cx, cy, 160, 196);
  g.fillStyle = CREAM;
  g.fill();
  g.restore();
  diamondPath(g, cx, cy, 143, 175);
  g.strokeStyle = accent;
  g.lineWidth = 4;
  g.stroke();
  // Little stitched diamonds at the four tips.
  for (const [x, y] of [[cx, cy - 154], [cx, cy + 154], [cx - 124, cy], [cx + 124, cy]]) {
    diamondPath(g, x, y, 7, 7);
    g.fillStyle = accent;
    g.fill();
  }
}

function outlinedText(g, text, x, y, size, fill, edge, edgeWidth, maxWidth) {
  g.font = `bold ${size}px ${NUMERAL_FONT}`;
  g.textAlign = 'center';
  g.textBaseline = 'alphabetic';
  const m = g.measureText(text);
  const width = m.width;
  // Centre on the inked box rather than the font's line box.
  const dy = (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
  const dx = (m.actualBoundingBoxLeft - m.actualBoundingBoxRight) / 2;
  g.save();
  g.translate(x, y);
  if (maxWidth && width > maxWidth) g.scale(maxWidth / width, 1);
  g.lineJoin = 'round';
  if (edge) {
    g.strokeStyle = edge;
    g.lineWidth = edgeWidth;
    g.strokeText(text, dx, dy);
  }
  g.fillStyle = fill;
  g.fillText(text, dx, dy);
  g.restore();
}

function skipIcon(g, x, y, r, fill, width) {
  g.save();
  g.strokeStyle = fill;
  g.lineWidth = width;
  g.lineCap = 'round';
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.moveTo(x - r * 0.7, y + r * 0.7);
  g.lineTo(x + r * 0.7, y - r * 0.7);
  g.stroke();
  g.restore();
}

// Two arrows chasing each other around a circle.
function reverseIcon(g, x, y, r, fill, width) {
  g.save();
  g.translate(x, y);
  g.strokeStyle = fill;
  g.fillStyle = fill;
  g.lineWidth = width;
  for (let k = 0; k < 2; k++) {
    g.save();
    g.rotate(k * Math.PI);
    g.beginPath();
    g.arc(0, 0, r, Math.PI * 1.08, Math.PI * 1.74);
    g.stroke();
    const a = Math.PI * 1.74;
    g.translate(Math.cos(a) * r, Math.sin(a) * r);
    g.rotate(a + Math.PI / 2);
    g.beginPath();
    g.moveTo(width * 1.55, 0);
    g.lineTo(-width * 0.25, -width * 1.3);
    g.lineTo(-width * 0.25, width * 1.3);
    g.closePath();
    g.fill();
    g.restore();
  }
  g.restore();
}

// Four petals, one per suit: the wild symbol.
export function rosette(g, x, y, r, gap, withGlyphs) {
  const order = ['R', 'Y', 'G', 'B'];
  order.forEach((c, i) => {
    g.save();
    g.translate(x, y);
    g.rotate((i * Math.PI) / 2);
    g.beginPath();
    g.moveTo(0, -gap);
    g.bezierCurveTo(r * 0.55, -r * 0.3, r * 0.62, -r * 0.86, 0, -r);
    g.bezierCurveTo(-r * 0.62, -r * 0.86, -r * 0.55, -r * 0.3, 0, -gap);
    g.fillStyle = SUITS[c].main;
    g.fill();
    if (withGlyphs) {
      g.translate(0, -r * 0.6);
      g.rotate((-i * Math.PI) / 2);
      drawGlyph(g, c, 0, 0, r * 0.19, CREAM);
    }
    g.restore();
  });
}

function corner(g, face, colour, label, icon) {
  // Index in the top-left corner and, turned around, in the bottom-right.
  for (const turn of [0, Math.PI]) {
    g.save();
    g.translate(CELL_W / 2, CELL_H / 2);
    g.rotate(turn);
    g.translate(-CELL_W / 2, -CELL_H / 2);
    const x = 70;
    const y = 86;
    const four = icon === 'rosette' && label;
    if (icon === 'skip') skipIcon(g, x, y, 27, CREAM, 10);
    else if (icon === 'reverse') reverseIcon(g, x, y, 27, CREAM, 10);
    else if (four) outlinedText(g, label, x, y, 74, CREAM, 'rgba(0,0,0,0.5)', 8, 90);
    else if (icon === 'rosette') {
      g.beginPath();
      g.arc(x, y, 36, 0, Math.PI * 2);
      g.fillStyle = CREAM;
      g.fill();
      rosette(g, x, y, 31, 3, false);
    } else {
      outlinedText(g, label, x, y, label.length > 1 ? 66 : 92, CREAM, 'rgba(0,0,0,0.28)', 7, 78);
    }
    if (colour) drawGlyph(g, colour, x, y + 78, 25, CREAM);
    else if (four) {
      g.beginPath();
      g.arc(x, y + 76, 28, 0, Math.PI * 2);
      g.fillStyle = CREAM;
      g.fill();
      rosette(g, x, y + 76, 24, 3, false);
    }
    if (label === '6' || label === '9') {
      g.fillStyle = CREAM;
      g.fillRect(x - 20, y + 40, 40, 7);
    }
    g.restore();
  }
}

function drawFace(g, face) {
  paper(g);
  if (face === 'W' || face === 'W+4') {
    field(g, fieldShade(g, '#3b3a63', '#232244', '#121126'));
    const cx = CELL_W / 2;
    const cy = CELL_H / 2;
    g.save();
    g.shadowColor = 'rgba(0,0,0,0.5)';
    g.shadowBlur = 22;
    g.shadowOffsetY = 8;
    g.beginPath();
    g.arc(cx, cy, 156, 0, Math.PI * 2);
    g.fillStyle = CREAM;
    g.fill();
    g.restore();
    rosette(g, cx, cy, 143, 13, true);
    g.beginPath();
    g.arc(cx, cy, face === 'W+4' ? 50 : 17, 0, Math.PI * 2);
    g.fillStyle = face === 'W+4' ? INK : CREAM;
    g.fill();
    if (face === 'W+4') outlinedText(g, '+4', cx, cy, 64, CREAM, null, 0, 80);
    band(g, CELL_W * 0.6, 40, 3, 7, CREAM, '#e2545a');
    band(g, CELL_W * 0.4, CELL_H - 89, 3, 7, CREAM, '#e2545a');
    corner(g, face, null, face === 'W+4' ? '+4' : '', 'rosette');
  } else {
    const colour = face[0];
    const rank = face.slice(1);
    const suit = SUITS[colour];
    field(g, fieldShade(g, suit.light, suit.main, suit.deep));
    band(g, CELL_W * 0.6, 40, 3, 7, 'rgba(246,238,220,0.92)', 'rgba(246,238,220,0.55)');
    band(g, CELL_W * 0.4, CELL_H - 89, 3, 7, 'rgba(246,238,220,0.92)', 'rgba(246,238,220,0.55)');
    const ink = colour === 'Y' ? '#c07c00' : suit.main;
    medallion(g, ink);
    const cx = CELL_W / 2;
    const cy = CELL_H / 2;
    drawGlyph(g, colour, cx, cy - 112, 22, ink);
    drawGlyph(g, colour, cx, cy + 112, 22, ink);
    if (rank === 'S') {
      skipIcon(g, cx, cy, 64, ink, 24);
      corner(g, face, colour, '', 'skip');
    } else if (rank === 'V') {
      reverseIcon(g, cx, cy, 62, ink, 24);
      corner(g, face, colour, '', 'reverse');
    } else {
      outlinedText(g, rank, cx, cy, rank === '+2' ? 140 : 196, ink, suit.deep, 3, 180);
      // Six and nine get a stitch underneath so they cannot be confused.
      if (rank === '6' || rank === '9') {
        g.fillStyle = ink;
        g.fillRect(cx - 34, cy + 76, 68, 9);
      }
      corner(g, face, colour, rank, null);
    }
  }
  linen(g, CELL_W, CELL_H, face.length * 977 + face.charCodeAt(0) * 31 + face.charCodeAt(face.length - 1));
}

function drawBack(g) {
  paper(g);
  field(g, fieldShade(g, '#34406e', '#1f2750', '#111631'));
  g.save();
  roundRect(g, 22, 22, CELL_W - 44, CELL_H - 44, 26);
  g.clip();
  // Scattered stitches of a lattice behind the star.
  for (let y = 30; y < CELL_H - 30; y += 32) {
    for (let x = 36; x < CELL_W - 36; x += 32) {
      const shift = ((y - 30) / 32) % 2 ? 16 : 0;
      stitch(g, x + shift - 4, y - 4, 9, 'rgba(246,238,220,0.13)');
    }
  }
  g.restore();
  g.strokeStyle = 'rgba(246,238,220,0.75)';
  g.lineWidth = 3;
  roundRect(g, 40, 40, CELL_W - 80, CELL_H - 80, 16);
  g.stroke();
  const cx = CELL_W / 2;
  const cy = CELL_H / 2;
  diamondPath(g, cx, cy, 168, 196);
  g.fillStyle = '#131938';
  g.fill();
  g.strokeStyle = '#c23b3b';
  g.lineWidth = 5;
  g.stroke();
  diamondPath(g, cx, cy, 150, 175);
  g.strokeStyle = 'rgba(246,238,220,0.55)';
  g.lineWidth = 2;
  g.stroke();
  star(g, cx, cy, 8.4, 7.6, ['#d9444a', CREAM]);
  band(g, cx, 58, 5, 6, '#d9444a', CREAM);
  band(g, cx, CELL_H - 100, 5, 6, '#d9444a', CREAM);
  linen(g, CELL_W, CELL_H, 4242);
}

export function drawCard(face) {
  const c = canvas(CELL_W, CELL_H);
  const g = c.getContext('2d');
  if (face === 'BACK') drawBack(g);
  else drawFace(g, face);
  return c;
}

export async function buildAtlas() {
  await document.fonts.ready;
  const atlas = canvas(CELL_W * ATLAS_COLS, CELL_H * ATLAS_ROWS);
  const g = atlas.getContext('2d');
  const cells = {};
  ALL_FACES.forEach((face, i) => {
    const x = (i % ATLAS_COLS) * CELL_W;
    const y = Math.floor(i / ATLAS_COLS) * CELL_H;
    g.drawImage(drawCard(face), x, y);
    // Inset by half a texel so neighbouring cards never bleed in.
    cells[face] = [(x + 1) / atlas.width, (y + 1) / atlas.height, (CELL_W - 2) / atlas.width, (CELL_H - 2) / atlas.height];
  });
  return { canvas: atlas, cells };
}

/* ---------- table ---------- */

export const TABLE_HALF_W = 14;
export const TABLE_HALF_H = 10;

// Felt top with an embroidered ring, painted once. Covers the table rectangle.
export function buildFelt(outer) {
  const w = 2800;
  const h = 2000;
  const c = canvas(w, h);
  const g = c.getContext('2d');
  const unit = w / (TABLE_HALF_W * 2);
  g.fillStyle = '#155549';
  g.fillRect(0, 0, w, h);
  const rnd = random(7);
  // Mottling of the cloth, large soft patches then short fibres.
  for (let i = 0; i < 700; i++) {
    const x = rnd() * w;
    const y = rnd() * h;
    const r = 30 + rnd() * 130;
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    const tone = rnd() < 0.5 ? '0,0,0' : '150,230,200';
    grad.addColorStop(0, `rgba(${tone},0.035)`);
    grad.addColorStop(1, `rgba(${tone},0)`);
    g.fillStyle = grad;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  g.lineWidth = 1.3;
  for (let i = 0; i < 60000; i++) {
    const x = rnd() * w;
    const y = rnd() * h;
    const a = rnd() * Math.PI * 2;
    const len = 3 + rnd() * 6;
    g.strokeStyle = rnd() < 0.55 ? 'rgba(4,30,24,0.12)' : 'rgba(150,220,190,0.06)';
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
    g.stroke();
  }
  // Embroidered border ring in gold thread.
  const cx = w / 2;
  const cy = h / 2;
  const ring = (rx, ry, width, style) => {
    g.strokeStyle = style;
    g.lineWidth = width;
    g.beginPath();
    g.ellipse(cx, cy, rx * unit, ry * unit, 0, 0, Math.PI * 2);
    g.stroke();
  };
  const [rx, rz] = outer;
  ring(rx, rz, 5, 'rgba(226,190,120,0.34)');
  ring(rx - 0.55, rz - 0.55, 5, 'rgba(226,190,120,0.34)');
  const mx = rx - 0.275;
  const mz = rz - 0.275;
  const count = Math.round((Math.PI * (mx + mz)) / 0.23 / 5) * 5;
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2;
    const x = cx + Math.cos(a) * mx * unit;
    const y = cy + Math.sin(a) * mz * unit;
    g.save();
    g.translate(x, y);
    g.rotate(Math.atan2(Math.cos(a) * mz, -Math.sin(a) * mx));
    const big = i % 5 === 0;
    const s = big ? 12 : 7;
    const colour = big ? 'rgba(214,92,82,0.62)' : 'rgba(226,190,120,0.42)';
    stitch(g, -s, -s, s * 2, colour);
    if (big) {
      stitch(g, -s / 2, -s * 2.3, s, 'rgba(226,190,120,0.45)');
      stitch(g, -s / 2, s * 1.3, s, 'rgba(226,190,120,0.45)');
    }
    g.restore();
  }
  return c;
}

/* ---------- the colour in play ---------- */

export const MAT_CELL = 512;

// One round embroidered mat for each colour, side by side. A linen band carries the colour on any
// cloth, and the medallion on the near side names it by shape.
export function buildMats() {
  const c = canvas(MAT_CELL * COLORS.length, MAT_CELL);
  const g = c.getContext('2d');
  COLORS.forEach((code, i) => {
    const suit = SUITS[code];
    const cx = i * MAT_CELL + MAT_CELL / 2;
    const cy = MAT_CELL / 2;
    const R = MAT_CELL / 2;
    const disc = (x, y, r, fill) => {
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.fillStyle = fill;
      g.fill();
    };
    const circle = (x, y, r, width, style) => {
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.strokeStyle = style;
      g.lineWidth = width;
      g.stroke();
    };
    disc(cx, cy, R * 0.74, 'rgba(0, 20, 14, 0.2)');
    circle(cx, cy, R * 0.83, R * 0.19, '#efe4c9');
    circle(cx, cy, R * 0.745, R * 0.028, suit.main);
    circle(cx, cy, R * 0.915, R * 0.028, suit.main);
    const count = 52;
    for (let k = 0; k < count; k++) {
      const a = (k / count) * Math.PI * 2;
      g.save();
      g.translate(cx + Math.cos(a) * R * 0.83, cy + Math.sin(a) * R * 0.83);
      g.rotate(a);
      const size = k % 4 === 0 ? 26 : 16;
      stitch(g, -size / 2, -size / 2, size, suit.main);
      g.restore();
    }
    const my = cy + R * 0.8;
    disc(cx, my, R * 0.19, '#efe4c9');
    circle(cx, my, R * 0.175, R * 0.026, suit.main);
    drawGlyph(g, code, cx, my, R * 0.125, suit.main);
  });
  return c;
}

/* ---------- avatars ---------- */

// Each opponent wears one motif in a stitched medallion.
export function avatar(color, size = 96) {
  const c = canvas(size, size);
  const g = c.getContext('2d');
  const r = size / 2;
  const grad = g.createRadialGradient(r * 0.7, r * 0.6, 2, r, r, r);
  grad.addColorStop(0, SUITS[color].light);
  grad.addColorStop(1, SUITS[color].deep);
  g.fillStyle = grad;
  g.beginPath();
  g.arc(r, r, r - 2, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = CREAM;
  g.lineWidth = 2;
  g.setLineDash([4, 5]);
  g.beginPath();
  g.arc(r, r, r - 9, 0, Math.PI * 2);
  g.stroke();
  drawGlyph(g, color, r, r, r * 0.48, CREAM);
  return c.toDataURL();
}

export function glyphIcon(color, size = 64) {
  const c = canvas(size, size);
  const g = c.getContext('2d');
  drawGlyph(g, color, size / 2, size / 2, size * 0.45, CREAM);
  return c.toDataURL();
}
