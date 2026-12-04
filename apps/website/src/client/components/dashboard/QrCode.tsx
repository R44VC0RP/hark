/**
 * A small QR code encoder, vendored so the dashboard needs no dependency:
 * byte mode, error correction level M, versions 1 to 10 (up to 213 bytes,
 * which covers every link Hark shows). The code is drawn as one SVG path of
 * dark modules on a white tile with the 4-module quiet zone scanners expect.
 *
 * It follows ISO/IEC 18004: encode the bytes, add Reed-Solomon error
 * correction per block, interleave, place the function patterns and the data
 * in the zigzag order, then pick the mask with the lowest penalty.
 */

/** Per version (1 to 10) at level M: [EC codewords per block, blocks, data codewords, blocks, data codewords]. */
const BLOCKS: readonly (readonly [number, number, number, number, number])[] = [
  [10, 1, 16, 0, 0],
  [16, 1, 28, 0, 0],
  [26, 1, 44, 0, 0],
  [18, 2, 32, 0, 0],
  [24, 2, 43, 0, 0],
  [16, 4, 27, 0, 0],
  [18, 4, 31, 0, 0],
  [22, 2, 38, 2, 39],
  [22, 3, 36, 2, 37],
  [26, 4, 43, 1, 44],
];

/** Alignment pattern centres per version (1 to 10). */
const ALIGNMENT: readonly (readonly number[])[] = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
];

const MAX_VERSION = BLOCKS.length;

function dataCodewords(version: number): number {
  const [, blocksA, dataA, blocksB, dataB] = BLOCKS[version - 1] ?? [0, 0, 0, 0, 0];
  return blocksA * dataA + blocksB * dataB;
}

/** Bytes a version holds in byte mode: its data bits minus the mode and length headers. */
function byteCapacity(version: number): number {
  return Math.floor((dataCodewords(version) * 8 - 4 - (version < 10 ? 8 : 16)) / 8);
}

/** Multiplication in GF(2^8) with the QR polynomial x^8 + x^4 + x^3 + x^2 + 1. */
function gfMultiply(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i -= 1) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z & 0xff;
}

/** Coefficients of the Reed-Solomon generator of `degree` (highest power first, leading 1 dropped). */
function rsDivisor(degree: number): number[] {
  const result = new Array<number>(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i += 1) {
    for (let j = 0; j < degree; j += 1) {
      result[j] = gfMultiply(result[j] ?? 0, root);
      if (j + 1 < degree) result[j] = (result[j] ?? 0) ^ (result[j + 1] ?? 0);
    }
    root = gfMultiply(root, 2);
  }
  return result;
}

/** The error correction codewords for one block of data. */
function rsRemainder(data: readonly number[], divisor: readonly number[]): number[] {
  const result = new Array<number>(divisor.length).fill(0);
  for (const byte of data) {
    const factor = byte ^ (result.shift() ?? 0);
    result.push(0);
    divisor.forEach((coefficient, index) => {
      result[index] = (result[index] ?? 0) ^ gfMultiply(coefficient, factor);
    });
  }
  return result;
}

/** The final codeword sequence: data padded to the version's size, then EC, both interleaved by block. */
function codewords(bytes: Uint8Array, version: number): number[] {
  const capacityBits = dataCodewords(version) * 8;
  const bits: number[] = [];
  const push = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) push(byte, 8);
  push(0, Math.min(4, capacityBits - bits.length));
  push(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < capacityBits; pad ^= 0xec ^ 0x11) push(pad, 8);

  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let value = 0;
    for (let j = 0; j < 8; j += 1) value = (value << 1) | (bits[i + j] ?? 0);
    data.push(value);
  }

  const [ecLength, blocksA, dataA, blocksB, dataB] = BLOCKS[version - 1] ?? [0, 0, 0, 0, 0];
  const divisor = rsDivisor(ecLength);
  const blocks: { data: number[]; ec: number[] }[] = [];
  let offset = 0;
  for (const [count, length] of [
    [blocksA, dataA],
    [blocksB, dataB],
  ] as const) {
    for (let i = 0; i < count; i += 1) {
      const block = data.slice(offset, offset + length);
      offset += length;
      blocks.push({ data: block, ec: rsRemainder(block, divisor) });
    }
  }

  const result: number[] = [];
  const longest = Math.max(dataA, dataB);
  for (let i = 0; i < longest; i += 1) {
    for (const block of blocks) {
      const value = block.data[i];
      if (value !== undefined) result.push(value);
    }
  }
  for (let i = 0; i < ecLength; i += 1) {
    for (const block of blocks) result.push(block.ec[i] ?? 0);
  }
  return result;
}

const MASKS: readonly ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** How hard a finished symbol is to scan, by the standard's four rules; lower is better. */
function penalty(modules: boolean[][]): number {
  const size = modules.length;
  const at = (x: number, y: number) => modules[y]?.[x] ?? false;
  let score = 0;
  // Rule 1: runs of five or more in a row or column. Rule 3: finder-like 1:1:3:1:1 patterns.
  const line = (get: (index: number) => boolean) => {
    let run = 1;
    for (let i = 1; i < size; i += 1) {
      if (get(i) === get(i - 1)) {
        run += 1;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
      } else {
        run = 1;
      }
    }
    for (let i = 0; i + 10 < size; i += 1) {
      const bit = (offset: number) => get(i + offset);
      const core = (offset: number) =>
        bit(offset) &&
        !bit(offset + 1) &&
        bit(offset + 2) &&
        bit(offset + 3) &&
        bit(offset + 4) &&
        !bit(offset + 5) &&
        bit(offset + 6);
      const quiet = (offset: number) =>
        !bit(offset) && !bit(offset + 1) && !bit(offset + 2) && !bit(offset + 3);
      if ((core(0) && quiet(7)) || (quiet(0) && core(4))) score += 40;
    }
  };
  for (let i = 0; i < size; i += 1) {
    line((index) => at(index, i));
    line((index) => at(i, index));
  }
  // Rule 2: 2 by 2 blocks of one colour.
  for (let y = 0; y + 1 < size; y += 1) {
    for (let x = 0; x + 1 < size; x += 1) {
      const colour = at(x, y);
      if (colour === at(x + 1, y) && colour === at(x, y + 1) && colour === at(x + 1, y + 1)) {
        score += 3;
      }
    }
  }
  // Rule 4: how far the share of dark modules is from half.
  let dark = 0;
  for (const row of modules) for (const module of row) if (module) dark += 1;
  const total = size * size;
  score += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;
  return score;
}

/**
 * The QR code for `text` as rows of modules (`true` is dark), without the
 * quiet zone. Throws when the text is longer than version 10 holds.
 */
export function qrModules(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  while (version <= MAX_VERSION && byteCapacity(version) < bytes.length) version += 1;
  if (version > MAX_VERSION) {
    throw new RangeError(
      `QR code: ${bytes.length} bytes is more than ${byteCapacity(MAX_VERSION)}`,
    );
  }

  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const reserved = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const setFunction = (x: number, y: number, dark: boolean) => {
    const row = modules[y];
    const flags = reserved[y];
    if (!row || !flags || x < 0 || x >= size) return;
    row[x] = dark;
    flags[x] = true;
  };

  // Timing patterns.
  for (let i = 0; i < size; i += 1) {
    setFunction(6, i, i % 2 === 0);
    setFunction(i, 6, i % 2 === 0);
  }
  // Finder patterns with their separators.
  for (const [cx, cy] of [
    [3, 3],
    [size - 4, 3],
    [3, size - 4],
  ] as const) {
    for (let dy = -4; dy <= 4; dy += 1) {
      for (let dx = -4; dx <= 4; dx += 1) {
        const distance = Math.max(Math.abs(dx), Math.abs(dy));
        if (cy + dy >= 0 && cy + dy < size) {
          setFunction(cx + dx, cy + dy, distance !== 2 && distance !== 4);
        }
      }
    }
  }
  // Alignment patterns, except where a finder pattern sits.
  const centres = ALIGNMENT[version - 1] ?? [];
  const last = centres.length - 1;
  centres.forEach((cy, i) => {
    centres.forEach((cx, j) => {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          setFunction(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    });
  });
  // Format information (level M and the mask), written twice; also reserves its modules.
  const drawFormat = (mask: number) => {
    const data = mask; // level M is 0b00, so the five format bits are just the mask
    let remainder = data;
    for (let i = 0; i < 10; i += 1) remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
    const bits = ((data << 10) | remainder) ^ 0x5412;
    const bit = (index: number) => ((bits >>> index) & 1) === 1;
    for (let i = 0; i <= 5; i += 1) setFunction(8, i, bit(i));
    setFunction(8, 7, bit(6));
    setFunction(8, 8, bit(7));
    setFunction(7, 8, bit(8));
    for (let i = 9; i < 15; i += 1) setFunction(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i += 1) setFunction(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i += 1) setFunction(8, size - 15 + i, bit(i));
    setFunction(8, size - 8, true);
  };
  drawFormat(0);
  // Version information, from version 7 up.
  if (version >= 7) {
    let remainder = version;
    for (let i = 0; i < 12; i += 1) remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25);
    const bits = (version << 12) | remainder;
    for (let i = 0; i < 18; i += 1) {
      const dark = ((bits >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunction(a, b, dark);
      setFunction(b, a, dark);
    }
  }

  // Data and error correction, in two-column strips from the right, alternating up and down.
  const stream = codewords(bytes, version);
  let index = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step += 1) {
      for (let j = 0; j < 2; j += 1) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - step : step;
        const row = modules[y];
        if (!row || reserved[y]?.[x] || index >= stream.length * 8) continue;
        row[x] = (((stream[index >>> 3] ?? 0) >>> (7 - (index & 7))) & 1) === 1;
        index += 1;
      }
    }
  }

  // Try every mask on the data modules and keep the easiest symbol to scan.
  const applyMask = (mask: number) => {
    const test = MASKS[mask];
    if (!test) return;
    for (let y = 0; y < size; y += 1) {
      const row = modules[y];
      if (!row) continue;
      for (let x = 0; x < size; x += 1) {
        if (!reserved[y]?.[x] && test(x, y)) row[x] = !row[x];
      }
    }
  };
  let best = 0;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let mask = 0; mask < MASKS.length; mask += 1) {
    applyMask(mask);
    drawFormat(mask);
    const score = penalty(modules);
    if (score < bestScore) {
      best = mask;
      bestScore = score;
    }
    applyMask(mask); // XOR again to undo
  }
  applyMask(best);
  drawFormat(best);
  return modules;
}

const QUIET_ZONE = 4;

/** SVG path data for the dark modules, in module units, offset by the quiet zone. */
export function qrPath(modules: boolean[][]): string {
  let path = "";
  modules.forEach((row, y) => {
    row.forEach((dark, x) => {
      if (dark) path += `M${x + QUIET_ZONE} ${y + QUIET_ZONE}h1v1h-1z`;
    });
  });
  return path;
}

/**
 * A QR code for `value` on a white tile. Always put the plain link next to
 * it: a code can't be clicked, copied or read aloud.
 */
export function QrCode({
  value,
  label,
  size = 168,
}: {
  value: string;
  /** What scanning it does, for screen readers, e.g. "QR code for the App Store link". */
  label: string;
  /** Rendered width and height in CSS pixels, quiet zone included. */
  size?: number;
}) {
  let modules: boolean[][];
  try {
    modules = qrModules(value);
  } catch {
    // Too long to encode: the plain link beside it still works.
    return null;
  }
  const side = modules.length + QUIET_ZONE * 2;
  return (
    <svg
      aria-label={label}
      className="shrink-0 rounded-control"
      height={size}
      role="img"
      shapeRendering="crispEdges"
      viewBox={`0 0 ${side} ${side}`}
      width={size}
    >
      <rect fill="#ffffff" height={side} width={side} />
      <path d={qrPath(modules)} fill="#111111" />
    </svg>
  );
}
