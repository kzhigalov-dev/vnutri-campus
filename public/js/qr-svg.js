// Self-contained ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level M, Versions 1-10).
// Zero external dependencies; renders crisp SVG for offline/kiosk route handoff.

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
}

function gfMul(a, b) {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGenerator(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecCount) {
  const gen = rsGenerator(ecCount);
  const msg = new Uint8Array(data.length + ecCount);
  msg.set(data);
  for (let i = 0; i < data.length; i++) {
    const coef = msg[i];
    if (coef === 0) continue;
    for (let j = 0; j < gen.length; j++) {
      msg[i + j] ^= gfMul(gen[j], coef);
    }
  }
  return msg.slice(data.length);
}

// [version, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data, alignCoords]
const VERSION_SPECS = [
  null,
  [1, 10, 1, 16, 0, 0, []],
  [2, 16, 1, 28, 0, 0, [6, 18]],
  [3, 26, 1, 44, 0, 0, [6, 22]],
  [4, 18, 2, 32, 0, 0, [6, 26]],
  [5, 24, 2, 43, 0, 0, [6, 30]],
  [6, 16, 4, 27, 0, 0, [6, 34]],
  [7, 18, 4, 31, 0, 0, [6, 22, 38]],
  [8, 22, 2, 38, 2, 39, [6, 24, 42]],
  [9, 22, 3, 36, 2, 37, [6, 26, 46]],
  [10, 26, 4, 43, 1, 44, [6, 28, 50]],
];

function selectVersion(byteLength) {
  for (let v = 1; v < VERSION_SPECS.length; v++) {
    const [, , g1b, g1d, g2b, g2d] = VERSION_SPECS[v];
    const totalDataBytes = g1b * g1d + g2b * g2d;
    const headerBits = 4 + (v >= 10 ? 16 : 8);
    const maxBytes = Math.floor((totalDataBytes * 8 - headerBits) / 8);
    if (byteLength <= maxBytes) return v;
  }
  throw new RangeError(`QR payload too long (${byteLength} bytes; max 213)`);
}

function encodeDataCodewords(bytes, version) {
  const [, , g1b, g1d, g2b, g2d] = VERSION_SPECS[version];
  const totalBytes = g1b * g1d + g2b * g2d;
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, version >= 10 ? 16 : 8);
  for (const b of bytes) pushBits(b, 8);
  const maxBits = totalBytes * 8;
  for (let i = 0; i < 4 && bits.length < maxBits; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
    codewords.push(b);
  }
  const pad = [0xec, 0x11];
  for (let i = 0; codewords.length < totalBytes; i++) codewords.push(pad[i % 2]);
  return new Uint8Array(codewords);
}

function interleaveCodewords(data, version) {
  const [, ecCount, g1b, g1d, g2b, g2d] = VERSION_SPECS[version];
  const blocks = [];
  let offset = 0;
  for (let i = 0; i < g1b; i++) {
    const slice = data.slice(offset, offset + g1d);
    blocks.push({data: slice, ec: rsRemainder(slice, ecCount)});
    offset += g1d;
  }
  for (let i = 0; i < g2b; i++) {
    const slice = data.slice(offset, offset + g2d);
    blocks.push({data: slice, ec: rsRemainder(slice, ecCount)});
    offset += g2d;
  }
  const out = [];
  const maxDataLen = Math.max(g1d, g2d);
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of blocks) if (i < blk.data.length) out.push(blk.data[i]);
  }
  for (let i = 0; i < ecCount; i++) {
    for (const blk of blocks) out.push(blk.ec[i]);
  }
  return out;
}

function bchFormatInfo(mask) {
  // ECC Level M = 00
  const data = mask & 7;
  let rem = data << 10;
  const poly = 0x537;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) rem ^= poly << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function bchVersionInfo(version) {
  let rem = version << 12;
  const poly = 0x1f25;
  for (let i = 17; i >= 12; i--) {
    if ((rem >>> i) & 1) rem ^= poly << (i - 12);
  }
  return (version << 12) | rem;
}

function createMatrix(version) {
  const size = 17 + version * 4;
  const modules = Array.from({length: size}, () => new Uint8Array(size));
  const reserved = Array.from({length: size}, () => new Uint8Array(size));
  const setFn = (r, c, dark) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    modules[r][c] = dark ? 1 : 0;
    reserved[r][c] = 1;
  };
  const drawFinder = (r0, c0) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const dark =
          r >= 0 && r <= 6 && c >= 0 && c <= 6 &&
          (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
        setFn(r0 + r, c0 + c, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }
  setFn(size - 8, 8, true);

  const align = VERSION_SPECS[version][6];
  for (const r of align) {
    for (const c of align) {
      if (reserved[r][c]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFn(r + dr, c + dc, dark);
        }
      }
    }
  }

  // Reserve format info cells
  for (let i = 0; i < 9; i++) {
    if (!reserved[8][i]) reserved[8][i] = 1;
    if (!reserved[i][8]) reserved[i][8] = 1;
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][size - 1 - i] = 1;
    if (i < 7) reserved[size - 1 - i][8] = 1;
  }

  if (version >= 7) {
    const verBits = bchVersionInfo(version);
    for (let i = 0; i < 18; i++) {
      const bit = (verBits >>> i) & 1;
      const a = Math.floor(i / 3), b = (i % 3) + size - 11;
      setFn(a, b, bit);
      setFn(b, a, bit);
    }
  }

  return {size, modules, reserved};
}

function applyMaskAndFormat(base, codewords, mask) {
  const {size} = base;
  const grid = base.modules.map(row => new Uint8Array(row));
  const reserved = base.reserved;
  const maskFn = [
    (r, c) => (r + c) % 2 === 0,
    (r) => r % 2 === 0,
    (_, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
  ][mask];

  let cwIdx = 0, bitIdx = 7;
  let dir = -1, row = size - 1;
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col--;
    while (row >= 0 && row < size) {
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (reserved[row][c]) continue;
        let bit = 0;
        if (cwIdx < codewords.length) {
          bit = (codewords[cwIdx] >>> bitIdx) & 1;
          bitIdx--;
          if (bitIdx < 0) {
            bitIdx = 7;
            cwIdx++;
          }
        }
        grid[row][c] = bit ^ (maskFn(row, c) ? 1 : 0);
      }
      row += dir;
    }
    dir = -dir;
    row += dir;
  }

  const fmt = bchFormatInfo(mask);
  for (let i = 0; i < 15; i++) {
    const bit = (fmt >>> i) & 1;
    if (i < 6) grid[8][i] = bit;
    else if (i < 8) grid[8][i + 1] = bit;
    else grid[8][size - 15 + i] = bit;

    if (i < 8) grid[size - 1 - i][8] = bit;
    else if (i === 8) grid[7][8] = bit;
    else grid[14 - i][8] = bit;
  }
  return grid;
}

function penaltyScore(grid) {
  const n = grid.length;
  let score = 0;
  // Rule 1: runs of 5+ same color
  for (let r = 0; r < n; r++) {
    let runR = 1, runC = 1;
    for (let i = 1; i < n; i++) {
      if (grid[r][i] === grid[r][i - 1]) runR++;
      else { if (runR >= 5) score += runR - 2; runR = 1; }
      if (grid[i][r] === grid[i - 1][r]) runC++;
      else { if (runC >= 5) score += runC - 2; runC = 1; }
    }
    if (runR >= 5) score += runR - 2;
    if (runC >= 5) score += runC - 2;
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = grid[r][c];
      if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) score += 3;
    }
  }
  // Rule 3: dark balance
  let dark = 0;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (grid[r][c]) dark++;
  const pct = Math.abs((dark * 100) / (n * n) - 50);
  score += Math.floor(pct / 5) * 10;
  return score;
}

/** Encode UTF-8 text into a 2D QR module matrix (`0`/`1`). */
export function encodeQrMatrix(text) {
  const bytes = new TextEncoder().encode(String(text ?? ''));
  const version = selectVersion(bytes.length);
  const data = encodeDataCodewords(bytes, version);
  const codewords = interleaveCodewords(data, version);
  const base = createMatrix(version);
  let best = null, bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = applyMaskAndFormat(base, codewords, mask);
    const s = penaltyScore(candidate);
    if (s < bestScore) {
      bestScore = s;
      best = candidate;
    }
  }
  return {version, size: base.size, modules: best};
}

/** Render a crisp SVG QR code string with quiet zone. */
export function renderQrSvg(text, {size = 180, margin = 2, dark = '#17201b', light = '#ffffff', label = 'QR-код'} = {}) {
  const {size: count, modules} = encodeQrMatrix(text);
  const viewSize = count + margin * 2;
  let paths = '';
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (modules[r][c]) paths += `M${c + margin},${r + margin}h1v1h-1z`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${viewSize} ${viewSize}" role="img" aria-label="${label}" shape-rendering="crispEdges"><rect width="${viewSize}" height="${viewSize}" fill="${light}"/><path d="${paths}" fill="${dark}"/></svg>`;
}
