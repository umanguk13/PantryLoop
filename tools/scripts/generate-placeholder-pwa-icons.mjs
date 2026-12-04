// Generates the PLACEHOLDER PWA icons (task 31.1, Requirement 22.1) as PNG files without dependencies.
// The artwork is a white ring on the placeholder primary color. It is not a brand asset (Requirement 9.6).
// Usage: node tools/scripts/generate-placeholder-pwa-icons.mjs
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const outDir = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../apps/frontend/web/public/icons",
);

const BG = [0x1b, 0x5e, 0x3a]; // --pl-color-primary (placeholder)
const FG = [0xff, 0xff, 0xff];

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** ringOuter and ringInner are fractions of the icon size (radius). */
function png(size, ringOuter, ringInner) {
  const rows = [];
  const c = size / 2;
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 3);
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x + 0.5 - c, y + 0.5 - c) / size;
      const px = d <= ringOuter && d >= ringInner ? FG : BG;
      row.set(px, 1 + x * 3);
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

mkdirSync(outDir, { recursive: true });
// "any" icons: ring fills most of the canvas. Maskable: ring stays inside the 80% safe zone (radius 0.4).
const files = {
  "placeholder-icon-192.png": png(192, 0.36, 0.26),
  "placeholder-icon-512.png": png(512, 0.36, 0.26),
  "placeholder-icon-maskable-512.png": png(512, 0.28, 0.2),
};
for (const [name, data] of Object.entries(files)) {
  writeFileSync(resolve(outDir, name), data);
  console.log(`wrote ${name} (${data.length} bytes)`);
}
