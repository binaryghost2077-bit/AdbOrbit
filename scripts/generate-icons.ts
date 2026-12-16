// Erzeugt die PNG-App-Icons ohne zusätzliche Abhängigkeiten.
// Aufruf: bun run icons
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

const OUT_DIR = join(import.meta.dir, "..", "public", "icons");

const TILE_START = [79, 169, 255]; // #4fa9ff
const TILE_END = [29, 94, 203]; // #1d5ecb
const WHITE = [255, 255, 255];
const GOLD = [255, 209, 102]; // #ffd166

const ANGLE = (-26 * Math.PI) / 180;
const COS = Math.cos(ANGLE);
const SIN = Math.sin(ANGLE);
const SAFE_SCALE = 1 / 6; // Motiv passt in den 66-dp-Sicherheitskreis von 108 dp.

type Color = [number, number, number];
type Canvas = { r: Float64Array; g: Float64Array; b: Float64Array; a: Float64Array };

function makeCanvas(n: number): Canvas {
  const size = n * n;
  return { r: new Float64Array(size), g: new Float64Array(size), b: new Float64Array(size), a: new Float64Array(size) };
}

function composite(canvas: Canvas, i: number, color: Color, alpha: number): void {
  if (alpha <= 0) return;
  const inv = 1 - alpha;
  canvas.r[i] = (color[0] / 255) * alpha + canvas.r[i] * inv;
  canvas.g[i] = (color[1] / 255) * alpha + canvas.g[i] * inv;
  canvas.b[i] = (color[2] / 255) * alpha + canvas.b[i] * inv;
  canvas.a[i] = alpha + canvas.a[i] * inv;
}

function coverage(sdf: number, unitsPerPixel: number): number {
  return Math.min(1, Math.max(0, 0.5 - sdf / unitsPerPixel));
}

// Zeichnet das Orbit-Motiv. size ist die Kantenlänge in Design-Einheiten.
// scale verkleinert das 512er-Master-Motiv (1 = volle Größe, 1/6 = Adaptive-Sicherheitszone).
function drawMotif(canvas: Canvas, n: number, size: number, scale: number): void {
  const unitsPerPixel = size / n;
  const center = size / 2;
  const rx = 188 * scale;
  const ry = 76 * scale;
  const halfStroke = 10 * scale;
  const planetR = 56 * scale;
  const satX = center + 120.65 * scale;
  const satY = center - 106.59 * scale;
  const satR = 22 * scale;

  for (let py = 0; py < n; py++) {
    const y = (py + 0.5) * unitsPerPixel;
    for (let px = 0; px < n; px++) {
      const x = (px + 0.5) * unitsPerPixel;
      const i = py * n + px;
      const dx = x - center;
      const dy = y - center;

      // Ellipse um -26 Grad gedreht: Punkt in lokale Achsen zurückdrehen.
      const u = dx * COS + dy * SIN;
      const v = -dx * SIN + dy * COS;
      const norm = Math.hypot(u / rx, v / ry);
      let ringSdf = Infinity;
      if (norm > 1e-6) {
        const grad = Math.hypot(u / (rx * rx), v / (ry * ry)) / norm;
        if (grad > 1e-9) ringSdf = Math.abs((norm - 1) / grad) - halfStroke;
      }
      composite(canvas, i, WHITE, coverage(ringSdf, unitsPerPixel));

      const planetSdf = Math.hypot(dx, dy) - planetR;
      composite(canvas, i, WHITE, coverage(planetSdf, unitsPerPixel));

      const satSdf = Math.hypot(x - satX, y - satY) - satR;
      composite(canvas, i, GOLD, coverage(satSdf, unitsPerPixel));
    }
  }
}

function renderAppIcon(n: number): Canvas {
  const canvas = makeCanvas(n);
  const unitsPerPixel = 512 / n;
  for (let py = 0; py < n; py++) {
    const y = (py + 0.5) * unitsPerPixel;
    for (let px = 0; px < n; px++) {
      const x = (px + 0.5) * unitsPerPixel;
      const i = py * n + px;
      const t = Math.min(1, Math.max(0, (x + y) / 1024));
      canvas.r[i] = (TILE_START[0] + (TILE_END[0] - TILE_START[0]) * t) / 255;
      canvas.g[i] = (TILE_START[1] + (TILE_END[1] - TILE_START[1]) * t) / 255;
      canvas.b[i] = (TILE_START[2] + (TILE_END[2] - TILE_START[2]) * t) / 255;
      canvas.a[i] = 1;
    }
  }
  drawMotif(canvas, n, 512, 1);
  return canvas;
}

function renderAdaptiveForeground(n: number): Canvas {
  const canvas = makeCanvas(n);
  drawMotif(canvas, n, 108, SAFE_SCALE);
  return canvas;
}

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of data) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc);
  return out;
}

function encodePng(canvas: Canvas, n: number): Uint8Array {
  const raw = new Uint8Array((n * 4 + 1) * n);
  for (let y = 0; y < n; y++) {
    const rowStart = y * (n * 4 + 1);
    raw[rowStart] = 0; // Filter: None
    for (let x = 0; x < n; x++) {
      const src = y * n + x;
      const dst = rowStart + 1 + x * 4;
      const a = canvas.a[src];
      const scale = a > 1e-9 ? 1 / a : 0;
      raw[dst] = Math.round(Math.min(1, Math.max(0, canvas.r[src] * scale)) * 255);
      raw[dst + 1] = Math.round(Math.min(1, Math.max(0, canvas.g[src] * scale)) * 255);
      raw[dst + 2] = Math.round(Math.min(1, Math.max(0, canvas.b[src] * scale)) * 255);
      raw[dst + 3] = Math.round(Math.min(1, Math.max(0, a)) * 255);
    }
  }

  const header = new Uint8Array(13);
  const headerView = new DataView(header.buffer);
  headerView.setUint32(0, n);
  headerView.setUint32(4, n);
  header[8] = 8; // 8 Bit pro Kanal
  header[9] = 6; // RGBA
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;

  const signature = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const parts = [signature, chunk("IHDR", header), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", new Uint8Array(0))];
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const png = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    png.set(part, offset);
    offset += part.length;
  }
  return png;
}

function writeIcon(name: string, canvas: Canvas, n: number): void {
  const file = join(OUT_DIR, name);
  const bytes = encodePng(canvas, n);
  writeFileSync(file, bytes);
  console.log(`${name}: ${n}x${n}, ${bytes.length} Bytes`);
}

mkdirSync(OUT_DIR, { recursive: true });
for (const size of [180, 192, 512]) {
  writeIcon(`app-icon-${size}.png`, renderAppIcon(size), size);
}
writeIcon("app-icon-adaptive-foreground-432.png", renderAdaptiveForeground(432), 432);
