// Where everything sits on the table, for each shape of window. Distances are table units
// (one card is 1 wide); x runs to the right, z towards you.
const around = (half, far, near, handX) => [
  [-half, 0, 0], [half, 0, 0], [0, 0.5, far], [0, 0.55, near], [-handX, 0.8, near - 0.65], [handX, 0.8, near - 0.65],
];

const WIDE = {
  name: 'wide',
  table: { centre: [0, 0.7], half: [8.9, 6.55], corner: 5.0 },
  ring: [8.45, 5.95],
  elevation: 58,
  at: [0, 0, 0.3],
  points: around(8.3, -5.45, 5.35, 4.6),
  piles: { deck: -1.55, discard: 1.15, z: 0, s: 1.34, mat: 1.75, arrows: [3.8, 2.45] },
  hand: { y: 0.88, z: 4.28, s: 1.2, span: 7.4, spacing: 0.86, rowsFrom: Infinity, banner: 2.08 },
  me: [-5.6, 0.3, 4.5],
  seats(p, np) {
    if (np === 2) return { x: 0, z: -3.6, yaw: Math.PI, plate: [0, 0, -5.55], span: 3.3, s: 0.88 };
    if (np === 3) {
      const side = p === 1 ? -1 : 1;
      return { x: side * 4.7, z: -2.6, yaw: side * Math.PI * 0.72, plate: [side * 6.4, 0, -4.05], span: 3.3, s: 0.88 };
    }
    if (p === 2) return { x: 0, z: -3.65, yaw: Math.PI, plate: [0, 0, -5.6], span: 3.3, s: 0.88 };
    const side = p === 1 ? -1 : 1;
    return { x: side * 6.35, z: -0.3, yaw: (side * Math.PI) / 2, plate: [side * 6.35, 0, -3.15], span: 3.3, s: 0.88 };
  },
};

// Windows that are nearly square: the same table with the side seats pulled in.
const SQUARE = {
  ...WIDE,
  name: 'square',
  points: around(6.4, -5.45, 5.35, 4.0),
  hand: { ...WIDE.hand, s: 1.12, span: 6.6 },
  me: [-5.3, 0.3, 4.5],
  seats(p, np) {
    const seat = WIDE.seats(p, np);
    if (np > 2 && seat.x !== 0) {
      const side = Math.sign(seat.x);
      return { ...seat, x: side * 4.6, plate: [side * 4.6, 0, seat.plate[2]] };
    }
    return seat;
  },
};

// A phone held sideways: very little height, so the cards get bigger and the table hugs them.
const SHORT = {
  ...WIDE,
  name: 'short',
  elevation: 55,
  points: around(8.3, -4.9, 5.25, 4.6),
  hand: { ...WIDE.hand, z: 3.92, s: 1.46, span: 9.2, spacing: 1.02, banner: 2.4 },
  piles: { ...WIDE.piles, s: 1.26, mat: 1.62 },
  me: [-6.3, 0.3, 4.0],
  // Too little height for a name above a fan, so names sit beside them.
  seats(p, np) {
    const seat = WIDE.seats(p, np);
    const side = Math.sign(seat.x);
    if (np === 3) return { ...seat, plate: [side * 7.0, 0, -2.0] };
    if (side === 0) return { ...seat, plate: [4.1, 0, -4.1] };
    return { ...seat, plate: [side * 6.8, 0, -3.3] };
  },
};

// A phone or tablet held upright: a long table, rivals along the far end, a big hand near you.
const TALL = {
  name: 'tall',
  table: { centre: [0, -0.7], half: [4.55, 8.7], corner: 3.4 },
  ring: [4.2, 8.3],
  elevation: 66,
  at: [0, 0, -0.6],
  points: around(4.15, -8.0, 6.5, 3.5),
  piles: { deck: -1.3, discard: 1.05, z: -0.5, s: 1.3, mat: 1.55, arrows: [3.3, 2.5] },
  hand: { y: 0.9, z: 4.75, s: 1.6, span: 5.5, spacing: 1.2, rowsFrom: 10, banner: 2.15 },
  me: [-2.75, 0.3, 2.3],
  seats(p, np) {
    if (np === 2) return { x: 0, z: -5.7, yaw: Math.PI, plate: [0, 0, -7.35], span: 3.0, s: 0.9 };
    const side = p === 1 ? -1 : 1;
    if (np === 3) return { x: side * 2.2, z: -5.5, yaw: side * Math.PI * 0.86, plate: [side * 2.3, 0, -7.25], span: 2.0, s: 0.82 };
    if (p === 2) return { x: 0, z: -6.1, yaw: Math.PI, plate: [0, 0, -7.7], span: 2.4, s: 0.82 };
    return { x: side * 3.3, z: -2.7, yaw: (side * Math.PI) / 2, plate: [side * 2.85, 0, -5.0], span: 2.5, s: 0.82 };
  },
};

export function layoutFor(width, height) {
  const aspect = width / height;
  if (aspect < 0.85) return TALL;
  if (height <= 500) return SHORT;
  return aspect < 1.25 ? SQUARE : WIDE;
}
