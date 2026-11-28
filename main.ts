// PNG squeeze entry: re-encode each screenshot losslessly into the smallest PNG we can build.
// Strategy: decode to RGBA, build every colour representation that stays pixel-exact
// (palette, grey, grey+alpha, RGB, RGB+tRNS, RGBA), filter each one several ways
// (fixed filters plus two per-row adaptive choices), deflate at level 9, keep the
// smallest complete file. Everything is a fixed function of the input bytes.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { constants, deflateSync, inflateSync } from 'node:zlib';

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  Buffer.from(data).copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function decodePng(buf) {
  for (let i = 0; i < 8; i++) if (buf[i] !== SIGNATURE[i]) return null;
  let width = 0;
  let height = 0;
  let colorType = -1;
  let palette = null;
  let trns = null;
  const idatParts = [];
  let pos = 8;
  while (pos + 8 <= buf.length) {
    const length = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8 || data[12] !== 0) return null; // bit depth 8, non-interlaced only
      colorType = data[9];
      if (!(colorType in CHANNELS)) return null;
    } else if (type === 'PLTE') {
      palette = data;
    } else if (type === 'tRNS') {
      trns = data;
    } else if (type === 'IDAT') {
      idatParts.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + length;
  }
  if (!width || !height || idatParts.length === 0) return null;
  const channels = CHANNELS[colorType];
  const rowBytes = width * channels;
  let raw;
  try {
    raw = inflateSync(Buffer.concat(idatParts));
  } catch {
    return null;
  }
  if (raw.length < height * (rowBytes + 1)) return null;
  const rows = new Uint8Array(height * rowBytes);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (rowBytes + 1)];
    const src = y * (rowBytes + 1) + 1;
    const dst = y * rowBytes;
    const up = dst - rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const left = x >= channels ? rows[dst + x - channels] : 0;
      const above = y > 0 ? rows[up + x] : 0;
      const upperLeft = y > 0 && x >= channels ? rows[up + x - channels] : 0;
      let predictor = 0;
      if (filter === 1) predictor = left;
      else if (filter === 2) predictor = above;
      else if (filter === 3) predictor = (left + above) >> 1;
      else if (filter === 4) predictor = paeth(left, above, upperLeft);
      else if (filter !== 0) return null;
      rows[dst + x] = (raw[src + x] + predictor) & 0xff;
    }
  }
  const rgba = new Uint8Array(width * height * 4);
  const trnsGrey = colorType === 0 && trns && trns.length >= 2 ? trns.readUInt16BE(0) : -1;
  const trnsRgb =
    colorType === 2 && trns && trns.length >= 6
      ? [trns.readUInt16BE(0), trns.readUInt16BE(2), trns.readUInt16BE(4)]
      : null;
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    if (colorType === 6) {
      rgba.set(rows.subarray(i * 4, i * 4 + 4), o);
    } else if (colorType === 2) {
      const r = rows[i * 3];
      const g = rows[i * 3 + 1];
      const b = rows[i * 3 + 2];
      rgba[o] = r;
      rgba[o + 1] = g;
      rgba[o + 2] = b;
      rgba[o + 3] = trnsRgb && r === trnsRgb[0] && g === trnsRgb[1] && b === trnsRgb[2] ? 0 : 255;
    } else if (colorType === 0) {
      const g = rows[i];
      rgba[o] = g;
      rgba[o + 1] = g;
      rgba[o + 2] = g;
      rgba[o + 3] = g === trnsGrey ? 0 : 255;
    } else if (colorType === 4) {
      const g = rows[i * 2];
      rgba[o] = g;
      rgba[o + 1] = g;
      rgba[o + 2] = g;
      rgba[o + 3] = rows[i * 2 + 1];
    } else {
      // palette
      if (!palette) return null;
      const idx = rows[i];
      rgba[o] = palette[idx * 3] ?? 0;
      rgba[o + 1] = palette[idx * 3 + 1] ?? 0;
      rgba[o + 2] = palette[idx * 3 + 2] ?? 0;
      rgba[o + 3] = trns && idx < trns.length ? trns[idx] : 255;
    }
  }
  return { width, height, rgba };
}

function buildCandidates(image) {
  const { width, height, rgba } = image;
  const pixels = width * height;
  let allAlpha255 = true;
  let alphaOnly01 = true;
  let allGrey = true;
  const unique = new Map();
  const transparentRgb = new Set();
  const opaqueRgb = new Set();
  const transparentGrey = new Set();
  const opaqueGrey = new Set();
  for (let i = 0; i < pixels; i++) {
    const o = i * 4;
    const r = rgba[o];
    const g = rgba[o + 1];
    const b = rgba[o + 2];
    const a = rgba[o + 3];
    if (a !== 255) allAlpha255 = false;
    if (a !== 0 && a !== 255) alphaOnly01 = false;
    if (r !== g || g !== b) allGrey = false;
    const key = (r << 24) | (g << 16) | (b << 8) | a;
    if (!unique.has(key)) unique.set(key, unique.size);
    const rgbKey = (r << 16) | (g << 8) | b;
    if (a === 0) {
      transparentRgb.add(rgbKey);
      transparentGrey.add(g);
    } else if (a === 255) {
      opaqueRgb.add(rgbKey);
      opaqueGrey.add(g);
    }
  }
  const candidates = [];
  if (unique.size <= 256) {
    const plte = Buffer.alloc(unique.size * 3);
    const alphas = [];
    for (const [key, idx] of unique) {
      plte[idx * 3] = (key >>> 24) & 0xff;
      plte[idx * 3 + 1] = (key >>> 16) & 0xff;
      plte[idx * 3 + 2] = (key >>> 8) & 0xff;
      alphas[idx] = key & 0xff;
    }
    let lastAlpha = -1;
    for (let i = 0; i < alphas.length; i++) if (alphas[i] < 255) lastAlpha = i;
    const extra = [{ type: 'PLTE', data: plte }];
    if (lastAlpha >= 0) extra.push({ type: 'tRNS', data: Buffer.from(alphas.slice(0, lastAlpha + 1)) });
    const data = new Uint8Array(pixels);
    for (let i = 0; i < pixels; i++) {
      const o = i * 4;
      data[i] = unique.get((rgba[o] << 24) | (rgba[o + 1] << 16) | (rgba[o + 2] << 8) | rgba[o + 3]);
    }
    candidates.push({ colorType: 3, bpp: 1, data, extra });
  }
  if (allGrey) {
    const onlyTransparentGrey =
      alphaOnly01 && transparentGrey.size === 1 && ![...transparentGrey].some((g) => opaqueGrey.has(g));
    if (allAlpha255 || onlyTransparentGrey) {
      const data = new Uint8Array(pixels);
      for (let i = 0; i < pixels; i++) data[i] = rgba[i * 4];
      const extra = [];
      if (onlyTransparentGrey) {
        const t = Buffer.alloc(2);
        t.writeUInt16BE([...transparentGrey][0], 0);
        extra.push({ type: 'tRNS', data: t });
      }
      candidates.push({ colorType: 0, bpp: 1, data, extra });
    } else {
      const data = new Uint8Array(pixels * 2);
      for (let i = 0; i < pixels; i++) {
        data[i * 2] = rgba[i * 4];
        data[i * 2 + 1] = rgba[i * 4 + 3];
      }
      candidates.push({ colorType: 4, bpp: 2, data, extra: [] });
    }
  }
  const onlyTransparentRgb =
    alphaOnly01 && transparentRgb.size === 1 && ![...transparentRgb].some((c) => opaqueRgb.has(c));
  if (allAlpha255 || onlyTransparentRgb) {
    const data = new Uint8Array(pixels * 3);
    for (let i = 0; i < pixels; i++) {
      data[i * 3] = rgba[i * 4];
      data[i * 3 + 1] = rgba[i * 4 + 1];
      data[i * 3 + 2] = rgba[i * 4 + 2];
    }
    const extra = [];
    if (onlyTransparentRgb) {
      const c = [...transparentRgb][0];
      const t = Buffer.alloc(6);
      t.writeUInt16BE((c >>> 16) & 0xff, 0);
      t.writeUInt16BE((c >>> 8) & 0xff, 2);
      t.writeUInt16BE(c & 0xff, 4);
      extra.push({ type: 'tRNS', data: t });
    }
    candidates.push({ colorType: 2, bpp: 3, data, extra });
  }
  // RGBA is the fallback representation: whenever a leaner exact representation
  // exists (palette, grey, grey+alpha or RGB), its filtered stream is shorter per
  // pixel and wins in practice, so only keep RGBA when nothing leaner applies.
  if (candidates.length === 0) candidates.push({ colorType: 6, bpp: 4, data: rgba, extra: [] });
  return candidates;
}

function filterRowInto(out, raw, rowStart, rowBytes, bpp, y, filter) {
  const upStart = rowStart - rowBytes;
  for (let x = 0; x < rowBytes; x++) {
    const value = raw[rowStart + x];
    const left = x >= bpp ? raw[rowStart + x - bpp] : 0;
    const above = y > 0 ? raw[upStart + x] : 0;
    const upperLeft = y > 0 && x >= bpp ? raw[upStart + x - bpp] : 0;
    let predictor = 0;
    if (filter === 1) predictor = left;
    else if (filter === 2) predictor = above;
    else if (filter === 3) predictor = (left + above) >> 1;
    else if (filter === 4) predictor = paeth(left, above, upperLeft);
    out[x] = (value - predictor) & 0xff;
  }
}

function msadScore(bytes) {
  let score = 0;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    score += b < 128 ? b : 256 - b;
  }
  return score;
}

const ENTROPY_COUNTS = new Uint32Array(256);
const ENTROPY_TOUCHED = new Int32Array(256);

function entropyScore(bytes) {
  let touched = 0;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (ENTROPY_COUNTS[b] === 0) ENTROPY_TOUCHED[touched++] = b;
    ENTROPY_COUNTS[b]++;
  }
  let score = 0;
  for (let i = 0; i < touched; i++) {
    const c = ENTROPY_COUNTS[ENTROPY_TOUCHED[i]];
    if (c > 1) score += c * Math.log2(c);
    ENTROPY_COUNTS[ENTROPY_TOUCHED[i]] = 0;
  }
  return score; // larger means a more concentrated (cheaper) row
}

// One pass over the rows builds every stream worth deflating: all five fixed
// filters and two adaptive streams whose per-row filter is chosen by MSAD and by
// entropy. Both adaptive choices are scored from the same five filtered rows, so
// the row work happens once.
function buildStreams(candidate, width, height) {
  const rowBytes = width * candidate.bpp;
  const streams = [0, 1, 2, 3, 4].map(() => Buffer.alloc(height * (rowBytes + 1)));
  const msadStream = Buffer.alloc(height * (rowBytes + 1));
  const entropyStream = Buffer.alloc(height * (rowBytes + 1));
  const rows = [0, 1, 2, 3, 4].map(() => new Uint8Array(rowBytes));
  for (let y = 0; y < height; y++) {
    const rowStart = y * rowBytes;
    const outStart = y * (rowBytes + 1);
    for (let f = 0; f <= 4; f++) filterRowInto(rows[f], candidate.data, rowStart, rowBytes, candidate.bpp, y, f);
    for (let f = 0; f <= 4; f++) {
      streams[f][outStart] = f;
      streams[f].set(rows[f], outStart + 1);
    }
    let msadFilter = 4;
    let msadBest = Infinity;
    let entropyFilter = 4;
    let entropyBest = -Infinity;
    for (let f = 0; f <= 4; f++) {
      const msad = msadScore(rows[f]);
      if (msad < msadBest) {
        msadBest = msad;
        msadFilter = f;
      }
      const entropy = entropyScore(rows[f]);
      if (entropy > entropyBest) {
        entropyBest = entropy;
        entropyFilter = f;
      }
    }
    msadStream[outStart] = msadFilter;
    msadStream.set(rows[msadFilter], outStart + 1);
    entropyStream[outStart] = entropyFilter;
    entropyStream.set(rows[entropyFilter], outStart + 1);
  }
  return [...streams, msadStream, entropyStream];
}

function buildPng(image, candidate, idat) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(image.width, 0);
  ihdr.writeUInt32BE(image.height, 4);
  ihdr[8] = 8;
  ihdr[9] = candidate.colorType;
  const parts = [Buffer.from(SIGNATURE), chunk('IHDR', ihdr)];
  for (const extra of candidate.extra) parts.push(chunk(extra.type, extra.data));
  parts.push(chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}

function squeeze(image) {
  let best = null;
  for (const candidate of buildCandidates(image)) {
    let bestStream = null;
    let bestIdat = null;
    for (const stream of buildStreams(candidate, image.width, image.height)) {
      const idat = deflateSync(stream, { level: 9, memLevel: 9, strategy: constants.Z_DEFAULT_STRATEGY });
      if (!bestIdat || idat.length < bestIdat.length) {
        bestIdat = idat;
        bestStream = stream;
      }
    }
    const filteredIdat = deflateSync(bestStream, { level: 9, memLevel: 9, strategy: constants.Z_FILTERED });
    if (filteredIdat.length < bestIdat.length) bestIdat = filteredIdat;
    const png = buildPng(image, candidate, bestIdat);
    if (!best || png.length < best.length) best = png;
  }
  return best;
}

for (const id of readdirSync(INPUT_DIR).sort()) {
  const inputPath = join(INPUT_DIR, id, 'image.png');
  const input = readFileSync(inputPath);
  const image = decodePng(input);
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'image.png'), image ? squeeze(image) : input);
}
