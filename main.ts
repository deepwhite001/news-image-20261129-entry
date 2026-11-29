// SPDX-License-Identifier: MIT
// news-image-20261129: one image summing up the world news of
// Sunday 29 November 2026. Hand-drawn with a tiny built-in PNG
// encoder and a hand-written 5x7 bitmap font. Node 22 stdlib only,
// no network, no external files, fully deterministic output.
import * as fs from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";

const W = 1024;
const H = 1024;

// ---------- palette ----------
const NAVY = [0x13, 0x2a, 0x44];
const GOLD = [0xe8, 0xb8, 0x4b];
const PAPER = [0xf6, 0xf1, 0xe7];
const WHITE = [0xff, 0xff, 0xff];
const INK = [0x1f, 0x29, 0x37];
const MUTED = [0x5b, 0x64, 0x72];
const RED = [0xb3, 0x26, 0x1e];
const CELL_BORDER = [0xd9, 0xd2, 0xc0];

type RGB = [number, number, number];

function tint(c: RGB, f: number): RGB {
  // mix colour c toward white by factor f (0..1)
  return [
    Math.round(c[0] + (255 - c[0]) * f),
    Math.round(c[1] + (255 - c[1]) * f),
    Math.round(c[2] + (255 - c[2]) * f),
  ];
}

// ---------- canvas ----------
class Canvas {
  buf: Buffer;
  constructor() {
    this.buf = Buffer.alloc(W * H * 3);
  }
  set(x: number, y: number, c: RGB): void {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const i = (y * W + x) * 3;
    this.buf[i] = c[0];
    this.buf[i + 1] = c[1];
    this.buf[i + 2] = c[2];
  }
  fillRect(x: number, y: number, w: number, h: number, c: RGB): void {
    const x0 = Math.max(0, x);
    const y0 = Math.max(0, y);
    const x1 = Math.min(W, x + w);
    const y1 = Math.min(H, y + h);
    for (let yy = y0; yy < y1; yy++) {
      for (let xx = x0; xx < x1; xx++) {
        const i = (yy * W + xx) * 3;
        this.buf[i] = c[0];
        this.buf[i + 1] = c[1];
        this.buf[i + 2] = c[2];
      }
    }
  }
  strokeRect(x: number, y: number, w: number, h: number, c: RGB): void {
    this.fillRect(x, y, w, 1, c);
    this.fillRect(x, y + h - 1, w, 1, c);
    this.fillRect(x, y, 1, h, c);
    this.fillRect(x + w - 1, y, 1, h, c);
  }
  line(x0: number, y0: number, x1: number, y1: number, c: RGB): void {
    let dx = Math.abs(x1 - x0);
    let dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    let x = x0;
    let y = y0;
    for (;;) {
      this.set(x, y, c);
      if (x === x1 && y === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) {
        err += dy;
        x += sx;
      }
      if (e2 <= dx) {
        err += dx;
        y += sy;
      }
    }
  }
  thickLine(x0: number, y0: number, x1: number, y1: number, c: RGB, t: number): void {
    for (let o = -Math.floor(t / 2); o <= Math.floor(t / 2); o++) {
      this.line(x0 + o, y0, x1 + o, y1, c);
      this.line(x0, y0 + o, x1, y1 + o, c);
    }
  }
  fillCircle(cx: number, cy: number, r: number, c: RGB): void {
    for (let dy = -r; dy <= r; dy++) {
      const dx = Math.floor(Math.sqrt(r * r - dy * dy));
      for (let xx = cx - dx; xx <= cx + dx; xx++) this.set(xx, cy + dy, c);
    }
  }
  circle(cx: number, cy: number, r: number, c: RGB): void {
    for (let a = 0; a < 360; a += 2) {
      const rad = (a * Math.PI) / 180;
      this.set(Math.round(cx + r * Math.cos(rad)), Math.round(cy + r * Math.sin(rad)), c);
    }
  }
  fillTriangle(x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, c: RGB): void {
    // Scanline fill: only edges whose y-range contains the scanline
    // contribute an intersection (extrapolating beyond an edge's range
    // would widen the triangle past its vertices).
    const pts: [number, number][] = [
      [x0, y0],
      [x1, y1],
      [x2, y2],
    ];
    const minY = Math.max(0, Math.min(y0, y1, y2));
    const maxY = Math.min(H - 1, Math.max(y0, y1, y2));
    for (let y = minY; y <= maxY; y++) {
      const xs: number[] = [];
      for (let e = 0; e < 3; e++) {
        const [ax, ay] = pts[e];
        const [bx, by] = pts[(e + 1) % 3];
        if (ay === by) continue; // horizontal edge: no crossing
        if (y < Math.min(ay, by) || y > Math.max(ay, by)) continue;
        xs.push(ax + ((bx - ax) * (y - ay)) / (by - ay));
      }
      if (xs.length < 2) continue;
      const lo = Math.max(0, Math.floor(Math.min(...xs)));
      const hi = Math.min(W - 1, Math.ceil(Math.max(...xs)));
      for (let x = lo; x <= hi; x++) this.set(x, y, c);
    }
  }
}

// ---------- CRC32 (PNG chunks) ----------
const CRC_TABLE: number[] = (() => {
  const t: number[] = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t.push(c >>> 0);
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "ascii"), data])), 8 + data.length);
  return out;
}

function encodePNG(cv: Canvas): Buffer {
  const raw = Buffer.alloc(H * (1 + W * 3));
  for (let y = 0; y < H; y++) {
    raw[y * (1 + W * 3)] = 0; // filter: none
    cv.buf.copy(raw, y * (1 + W * 3) + 1, y * W * 3, (y + 1) * W * 3);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---------- 5x7 bitmap font (hand-written, uppercase + digits + punctuation) ----------
// Each glyph: 7 rows, each row a 5-bit number, bit 4 = leftmost column.
const FONT: Record<string, number[]> = {
  A: [14, 17, 17, 31, 17, 17, 17],
  B: [30, 17, 17, 30, 17, 17, 30],
  C: [14, 17, 16, 16, 16, 17, 14],
  D: [30, 17, 17, 17, 17, 17, 30],
  E: [31, 16, 16, 30, 16, 16, 31],
  F: [31, 16, 16, 30, 16, 16, 16],
  G: [14, 17, 16, 23, 17, 17, 15],
  H: [17, 17, 17, 31, 17, 17, 17],
  I: [14, 4, 4, 4, 4, 4, 14],
  J: [7, 2, 2, 2, 2, 18, 12],
  K: [17, 18, 20, 24, 20, 18, 17],
  L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17],
  N: [17, 25, 21, 19, 17, 17, 17],
  O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16],
  Q: [14, 17, 17, 17, 21, 18, 13],
  R: [30, 17, 17, 30, 20, 18, 17],
  S: [15, 16, 16, 14, 1, 1, 30],
  T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14],
  V: [17, 17, 17, 17, 17, 10, 4],
  W: [17, 17, 17, 21, 21, 21, 10],
  X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 10, 4, 4, 4, 4],
  Z: [31, 1, 2, 4, 8, 16, 31],
  "0": [14, 17, 19, 21, 25, 17, 14],
  "1": [4, 12, 4, 4, 4, 4, 14],
  "2": [14, 17, 1, 6, 8, 16, 31],
  "3": [31, 2, 4, 2, 1, 17, 14],
  "4": [2, 6, 10, 18, 31, 2, 2],
  "5": [31, 16, 30, 1, 1, 17, 14],
  "6": [6, 8, 16, 30, 17, 17, 14],
  "7": [31, 1, 2, 4, 8, 8, 8],
  "8": [14, 17, 17, 14, 17, 17, 14],
  "9": [14, 17, 17, 15, 1, 2, 12],
  " ": [0, 0, 0, 0, 0, 0, 0],
  ".": [0, 0, 0, 0, 0, 12, 12],
  ",": [0, 0, 0, 0, 12, 4, 8],
  ":": [0, 12, 12, 0, 12, 12, 0],
  ";": [0, 12, 12, 0, 12, 4, 8],
  "!": [4, 4, 4, 4, 4, 0, 4],
  "?": [14, 17, 1, 6, 4, 0, 4],
  "'": [4, 4, 8, 0, 0, 0, 0],
  '"': [10, 10, 10, 0, 0, 0, 0],
  "(": [2, 4, 8, 8, 8, 4, 2],
  ")": [8, 4, 2, 2, 2, 4, 8],
  "-": [0, 0, 0, 14, 0, 0, 0],
  "/": [1, 2, 2, 4, 8, 8, 16],
  $: [4, 15, 20, 14, 5, 30, 4],
  "%": [25, 26, 2, 4, 8, 11, 19],
  "&": [12, 18, 20, 8, 21, 18, 13],
  "+": [0, 4, 4, 31, 4, 4, 0],
  "=": [0, 0, 31, 0, 31, 0, 0],
  "*": [0, 21, 14, 31, 14, 21, 0],
  "#": [10, 10, 31, 10, 31, 10, 10],
  "·": [0, 0, 12, 12, 0, 0, 0],
};

function textWidth(s: string, scale: number): number {
  if (s.length === 0) return 0;
  return s.length * 6 * scale - scale;
}

function drawText(cv: Canvas, s: string, x: number, y: number, scale: number, c: RGB): void {
  const up = s.toUpperCase();
  for (let i = 0; i < up.length; i++) {
    const g = FONT[up[i]] || FONT[" "];
    const gx = x + i * 6 * scale;
    for (let r = 0; r < 7; r++) {
      const row = g[r];
      for (let col = 0; col < 5; col++) {
        if ((row >> (4 - col)) & 1) {
          cv.fillRect(gx + col * scale, y + r * scale, scale, scale, c);
        }
      }
    }
  }
}

function drawTextCentered(cv: Canvas, s: string, cx: number, y: number, scale: number, c: RGB): void {
  drawText(cv, s, cx - Math.floor(textWidth(s, scale) / 2), y, scale, c);
}

// ---------- icons (simple line drawings inside an 84x84 box) ----------
type IconKind = "ballot" | "flag" | "blast" | "tanker" | "plane" | "bag";

function drawIcon(cv: Canvas, kind: IconKind, bx: number, by: number, c: RGB): void {
  if (kind === "ballot") {
    // ballot box with a paper slip and a check mark
    cv.fillRect(bx + 34, by + 8, 18, 22, WHITE);
    cv.strokeRect(bx + 34, by + 8, 18, 22, INK);
    cv.thickLine(bx + 38, by + 20, bx + 42, by + 24, c, 3);
    cv.thickLine(bx + 42, by + 24, bx + 49, by + 13, c, 3);
    cv.fillRect(bx + 10, by + 34, 64, 8, INK);
    cv.fillRect(bx + 34, by + 34, 16, 3, PAPER);
    cv.fillRect(bx + 14, by + 42, 56, 32, c);
    cv.strokeRect(bx + 14, by + 42, 56, 32, INK);
    cv.fillRect(bx + 14, by + 42, 56, 5, tint(c, 0.35));
  } else if (kind === "flag") {
    // Spanish flag on a pole
    cv.thickLine(bx + 10, by + 6, bx + 10, by + 78, INK, 3);
    cv.fillCircle(bx + 10, by + 5, 3, GOLD);
    cv.fillRect(bx + 13, by + 10, 60, 13, RED);
    cv.fillRect(bx + 13, by + 23, 60, 14, GOLD);
    cv.fillRect(bx + 13, by + 37, 60, 13, RED);
    cv.strokeRect(bx + 13, by + 10, 60, 40, INK);
    cv.fillRect(bx + 13, by + 62, 60, 4, MUTED);
  } else if (kind === "blast") {
    // explosion starburst
    for (let k = 0; k < 8; k++) {
      const a = (k * Math.PI) / 4;
      const x1 = Math.round(bx + 42 + 34 * Math.cos(a));
      const y1 = Math.round(by + 42 + 34 * Math.sin(a));
      cv.thickLine(bx + 42, by + 42, x1, y1, c, 3);
      cv.fillCircle(x1, y1, 3, c);
    }
    cv.fillCircle(bx + 42, by + 42, 12, GOLD);
    cv.fillCircle(bx + 42, by + 42, 7, c);
    cv.fillCircle(bx + 14, by + 66, 5, MUTED);
    cv.fillCircle(bx + 70, by + 68, 4, MUTED);
  } else if (kind === "tanker") {
    // oil tanker on waves
    cv.fillRect(bx + 16, by + 26, 14, 16, INK);
    cv.fillRect(bx + 34, by + 26, 14, 16, c);
    cv.fillRect(bx + 52, by + 26, 14, 16, INK);
    cv.thickLine(bx + 60, by + 26, bx + 60, by + 14, INK, 3);
    cv.fillRect(bx + 8, by + 42, 68, 16, c);
    cv.fillTriangle(bx + 76, by + 42, bx + 76, by + 58, bx + 84, by + 58, c);
    cv.strokeRect(bx + 8, by + 42, 68, 16, INK);
    cv.fillRect(bx + 8, by + 42, 68, 4, tint(c, 0.35));
    cv.thickLine(bx + 10, by + 66, bx + 30, by + 66, c, 3);
    cv.thickLine(bx + 36, by + 70, bx + 56, by + 70, c, 3);
    cv.thickLine(bx + 60, by + 66, bx + 78, by + 66, c, 3);
  } else if (kind === "plane") {
    // jet seen from the side
    cv.fillTriangle(bx + 12, by + 38, bx + 22, by + 38, bx + 12, by + 22, c);
    cv.fillRect(bx + 10, by + 38, 54, 10, c);
    cv.fillTriangle(bx + 64, by + 38, bx + 64, by + 48, bx + 80, by + 43, c);
    cv.fillTriangle(bx + 32, by + 48, bx + 46, by + 48, bx + 34, by + 68, c);
    cv.fillRect(bx + 52, by + 40, 6, 6, WHITE);
    cv.fillRect(bx + 42, by + 40, 6, 6, WHITE);
    cv.fillCircle(bx + 16, by + 70, 4, MUTED);
    cv.fillCircle(bx + 30, by + 74, 3, MUTED);
    cv.fillCircle(bx + 62, by + 72, 4, MUTED);
  } else {
    // shopping bag with a dollar sign
    cv.thickLine(bx + 32, by + 30, bx + 32, by + 16, INK, 3);
    cv.thickLine(bx + 32, by + 16, bx + 52, by + 16, INK, 3);
    cv.thickLine(bx + 52, by + 16, bx + 52, by + 30, INK, 3);
    cv.fillRect(bx + 18, by + 30, 48, 44, c);
    cv.strokeRect(bx + 18, by + 30, 48, 44, INK);
    cv.fillRect(bx + 18, by + 30, 48, 5, tint(c, 0.35));
    drawText(cv, "$", bx + 42 - Math.floor(textWidth("$", 4) / 2), by + 42, 4, WHITE);
  }
}

// ---------- stories: only verified facts, see README for sources ----------
interface Story {
  kicker: string;
  color: RGB;
  icon: IconKind;
  headline: string[]; // <=15 chars per line, scale 4
  sub: string[]; // <=24 chars per line, scale 3
  takeaway: string; // <=37 chars, scale 2
}

const STORIES: Story[] = [
  {
    kicker: "TAIWAN",
    color: [0x0b, 0x6e, 0x4f],
    icon: "ballot",
    headline: ["TAIWAN VOTES", "KMT WINS 11 OF", "22 LOCAL POSTS"],
    sub: ["NUCLEAR VOTE PASSES", "YES 7,434,677", "NO 4,557,768 - 62%"],
    takeaway: "ALL 22 RACES COUNTED",
  },
  {
    kicker: "SPAIN",
    color: [0xb3, 0x26, 0x1e],
    icon: "flag",
    headline: ["SPAIN VOTES IN", "SNAP ELECTION", "TODAY"],
    sub: ["CONSERVATIVES LEAD", "THE POLLS", "PP 31.5% - PSOE 29%"],
    takeaway: "350 SEATS - 176 TO WIN",
  },
  {
    kicker: "AFGHANISTAN",
    color: [0xc2, 0x41, 0x0c],
    icon: "blast",
    headline: ["BLAST BESIDE", "AFGHAN SCHOOL", "KILLS 10"],
    sub: ["WOUNDS 110", "MOSTLY CHILDREN", "KUNAR PROVINCE"],
    takeaway: "EXPLOSIVES STORE BLAST",
  },
  {
    kicker: "STRAIT OF HORMUZ",
    color: [0x1d, 0x4e, 0x89],
    icon: "tanker",
    headline: ["TWO TANKERS", "HIT MINES NEAR", "HORMUZ STRAIT"],
    sub: ["IRGC SAYS", "NOT INDEPENDENTLY", "VERIFIED"],
    takeaway: "AFTER 4 HIT MINES NOV 24",
  },
  {
    kicker: "MYANMAR",
    color: [0x7e, 0x22, 0xce],
    icon: "plane",
    headline: ["MYANMAR STRIKES", "KILL ABOUT 60", "IN THREE DAYS"],
    sub: ["WEDDING VENUE HIT", "21 DEAD THERE", "SCHOOL HIT NOV 27"],
    takeaway: "ARMY DID NOT RESPOND",
  },
  {
    kicker: "UNITED STATES",
    color: [0xa1, 0x62, 0x07],
    icon: "bag",
    headline: ["US BLACK FRIDAY", "ONLINE SALES", "RECORD $13.1BN"],
    sub: ["UP 11% ON LAST YEAR", "TOYS, AI DEVICES", "LEAD THE SALES"],
    takeaway: "ADOBE ANALYTICS DATA",
  },
];

// ---------- layout ----------
// Guard: every text line must fit its allotted width, so a typo in the
// story table fails loudly instead of painting over its neighbour.
function assertFits(): void {
  for (const s of STORIES) {
    if (textWidth(s.kicker, 2) > 360) throw new Error("kicker too wide: " + s.kicker);
    for (const l of s.headline) {
      if (textWidth(l, 4) > 360) throw new Error("headline too wide: " + l);
    }
    for (const l of s.sub) {
      if (textWidth(l, 3) > 448) throw new Error("sub too wide: " + l);
    }
    if (textWidth(s.takeaway, 2) > 448) throw new Error("takeaway too wide: " + s.takeaway);
  }
  if (textWidth("SUNDAY 29 NOVEMBER 2026", 5) > W) throw new Error("date too wide");
}

function drawCell(cv: Canvas, s: Story, x: number, y: number): void {
  const w = 488;
  const h = 256;
  cv.fillRect(x, y, w, h, WHITE);
  cv.strokeRect(x, y, w, h, CELL_BORDER);
  cv.fillRect(x, y, 10, h, s.color);
  // icon tile
  cv.fillRect(x + 20, y + 18, 84, 84, tint(s.color, 0.88));
  cv.strokeRect(x + 20, y + 18, 84, 84, CELL_BORDER);
  drawIcon(cv, s.icon, x + 20, y + 18, s.color);
  // kicker + headline (right of the icon)
  drawText(cv, s.kicker, x + 112, y + 18, 2, s.color);
  for (let i = 0; i < s.headline.length; i++) {
    drawText(cv, s.headline[i], x + 112, y + 40 + i * 31, 4, INK);
  }
  // sub-lines, full cell width
  for (let i = 0; i < s.sub.length; i++) {
    drawText(cv, s.sub[i], x + 20, y + 140 + i * 25, 3, MUTED);
  }
  // takeaway strip
  cv.fillRect(x + 20, y + 218, w - 40, 26, tint(s.color, 0.88));
  drawText(cv, s.takeaway, x + 28, y + 224, 2, s.color);
}

function drawImage(): Buffer {
  const cv = new Canvas();
  cv.fillRect(0, 0, W, H, PAPER);
  // header
  cv.fillRect(0, 0, W, 168, NAVY);
  drawTextCentered(cv, "WORLD NEWS", 512, 22, 8, WHITE);
  cv.fillRect(392, 92, 240, 4, GOLD);
  drawTextCentered(cv, "SUNDAY 29 NOVEMBER 2026", 512, 108, 5, GOLD);
  cv.fillRect(0, 164, W, 4, RED);
  // grid: 2 columns x 3 rows
  const xs = [16, 520];
  const ys = [184, 452, 720];
  for (let i = 0; i < 6; i++) {
    drawCell(cv, STORIES[i], xs[i % 2], ys[Math.floor(i / 2)]);
  }
  // footer: sources
  cv.fillRect(0, 976, W, 48, NAVY);
  drawTextCentered(
    cv,
    "SOURCES: TAIWAN CEC - REUTERS - AP - IRNA - DAWN - ADOBE ANALYTICS",
    512,
    993,
    2,
    WHITE,
  );
  return encodePNG(cv);
}

function main(): void {
  assertFits();
  const outDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
  fs.mkdirSync(outDir, { recursive: true });
  const png = drawImage();
  fs.writeFileSync(path.join(outDir, "entry.png"), png);
}

main();
