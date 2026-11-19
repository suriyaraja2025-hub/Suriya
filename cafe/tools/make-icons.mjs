// Generates the Cafe Duty PWA icons (a plate with a check mark) as real PNG files, with no dependencies beyond
// Node's built-in zlib. Run: node tools/make-icons.mjs
//
// Shapes are drawn from signed distance fields and supersampled, which gives
// clean antialiased edges without pulling in a canvas library.

import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'icons');
mkdirSync(OUT, { recursive: true });

/* ---------- PNG encoding ---------- */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePNG(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 6;   // colour type: RGBA
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ---------- signed distance fields (normalised 0..1 space) ---------- */

const sdRoundRect = (px, py, cx, cy, hw, hh, r) => {
  const qx = Math.abs(px - cx) - (hw - r);
  const qy = Math.abs(py - cy) - (hh - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
};

const sdSegment = (px, py, ax, ay, bx, by, r) => {
  const pax = px - ax, pay = py - ay, bax = bx - ax, bay = by - ay;
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay)));
  return Math.hypot(pax - bax * h, pay - bay * h) - r;
};

const BLUE = [15, 118, 110];   // teal, so it is easy to tell apart from Watch Log
const WHITE = [255, 255, 255];

function render(size, { fullBleed }) {
  const SS = 3;                       // supersampling factor
  const rgba = Buffer.alloc(size * size * 4);
  const inset = fullBleed ? 0 : 0.035;
  const contentScale = fullBleed ? 0.78 : 1;   // maskable safe zone
  const px = 1 / size;

  // Checkmark and the two log rules, in normalised coordinates, centred.
  const c = 0.5;
  const pt = (x, y) => [c + (x - c) * contentScale, c + (y - c) * contentScale];
  const [ax, ay] = pt(0.360, 0.505);
  const [bx, by] = pt(0.460, 0.610);
  const [dx, dy] = pt(0.650, 0.395);
  const strokeR = 0.048 * contentScale;

  // Plate rim: a ring around the check mark.
  const ringR = 0.34 * contentScale;
  const ringW = 0.03 * contentScale;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let bgA = 0, fgA = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const u = (x + (sx + 0.5) / SS) / size;
          const v = (y + (sy + 0.5) / SS) / size;

          const dBg = fullBleed
            ? -1
            : sdRoundRect(u, v, 0.5, 0.5, 0.5 - inset, 0.5 - inset, 0.225);

          let dFg = Math.min(
            sdSegment(u, v, ax, ay, bx, by, strokeR),
            sdSegment(u, v, bx, by, dx, dy, strokeR),
          );
          dFg = Math.min(dFg, Math.abs(Math.hypot(u - c, v - c) - ringR) - ringW);

          const cover = d => Math.max(0, Math.min(1, 0.5 - d / (px * 1.5)));
          bgA += fullBleed ? 1 : cover(dBg);
          fgA += cover(dFg);
        }
      }
      const n = SS * SS;
      bgA /= n; fgA /= n;

      const a = Math.max(bgA, fgA);
      const i = (y * size + x) * 4;
      if (a <= 0) { rgba[i + 3] = 0; continue; }
      // Foreground over background, background over transparency.
      const mix = (ch) => {
        const bg = BLUE[ch] * bgA;
        const fg = WHITE[ch] * fgA;
        return Math.round((fg + bg * (1 - fgA)) / a);
      };
      rgba[i] = mix(0);
      rgba[i + 1] = mix(1);
      rgba[i + 2] = mix(2);
      rgba[i + 3] = Math.round(a * 255);
    }
  }
  return encodePNG(size, size, rgba);
}

const files = [
  ['icon-192.png', 192, { fullBleed: false }],
  ['icon-512.png', 512, { fullBleed: false }],
  ['icon-maskable-512.png', 512, { fullBleed: true }],
  ['apple-touch-icon.png', 180, { fullBleed: true }],
];

for (const [name, size, opts] of files) {
  const buf = render(size, opts);
  writeFileSync(join(OUT, name), buf);
  console.log(`${name}  ${size}x${size}  ${buf.length} bytes`);
}
