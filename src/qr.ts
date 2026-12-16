/**
 * Small QR Code encoder for the pairing QR code.
 * Supports byte mode, error correction level L, versions 1 to 10, mask 0.
 * No dependencies. Based on the QR Code specification (ISO/IEC 18004).
 */

// Error correction level L: codewords per block and number of blocks for versions 1..10.
const EC_PER_BLOCK = [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18];
const NUM_BLOCKS = [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4];
const MIN_VERSION = 1;
const MAX_VERSION = 10;
const MASK = 0;
const ECC_FORMAT_BITS_L = 1; // L = 01

function alignmentPositions(version: number): number[] {
  if (version === 1) return [];
  const size = version * 4 + 17;
  const numAlign = Math.floor(version / 7) + 2;
  const step = Math.ceil((size - 13) / (numAlign - 1) / 2) * 2;
  const result = [6];
  for (let pos = size - 7; pos > 6 && result.length < numAlign; pos -= step) {
    result.push(pos);
  }
  return result.sort((a, b) => a - b);
}

function rawDataModules(version: number): number {
  let result = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const numAlign = Math.floor(version / 7) + 2;
    result -= (25 * numAlign - 10) * numAlign - 55;
    if (version >= 7) result -= 36;
  }
  return result;
}

function totalCodewords(version: number): number {
  return Math.floor(rawDataModules(version) / 8);
}

function dataCodewords(version: number): number {
  return totalCodewords(version) - EC_PER_BLOCK[version] * NUM_BLOCKS[version];
}

function dataCapacityBits(version: number): number {
  return dataCodewords(version) * 8;
}

function countBits(version: number): number {
  return version <= 9 ? 8 : 16;
}

function requiredBits(version: number, byteLength: number): number {
  return 4 + countBits(version) + byteLength * 8;
}

export function qrVersionFor(text: string): number {
  const len = new TextEncoder().encode(text).length;
  for (let v = MIN_VERSION; v <= MAX_VERSION; v++) {
    if (requiredBits(v, len) <= dataCapacityBits(v)) return v;
  }
  throw new Error(`Der Text ist zu lang für einen QR-Code (${len} Bytes, höchstens ${maxBytes()} Bytes).`);
}

function maxBytes(): number {
  // Highest byte count that still fits into version MAX_VERSION.
  const v = MAX_VERSION;
  return Math.floor((dataCapacityBits(v) - 4 - countBits(v)) / 8);
}

function gfMultiply(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z & 0xff;
}

function rsDivisor(degree: number): number[] {
  const result = new Array<number>(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      result[j] = gfMultiply(result[j], root);
      if (j + 1 < degree) result[j] ^= result[j + 1];
    }
    root = gfMultiply(root, 0x02);
  }
  return result;
}

function rsRemainder(data: number[], divisor: number[]): number[] {
  const result = new Array<number>(divisor.length).fill(0);
  for (const b of data) {
    const factor = b ^ (result.shift() as number);
    result.push(0);
    for (let i = 0; i < divisor.length; i++) {
      result[i] ^= gfMultiply(divisor[i], factor);
    }
  }
  return result;
}

function buildCodewords(bytes: Uint8Array, version: number): number[] {
  const capacityBits = dataCapacityBits(version);
  const bits: number[] = [];
  const pushBits = (value: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  pushBits(0b0100, 4); // byte mode
  pushBits(bytes.length, countBits(version));
  for (const b of bytes) pushBits(b, 8);
  // Terminator: up to 4 zero bits, but only as many as fit.
  for (let i = 0; i < 4 && bits.length < capacityBits; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
    data.push(b);
  }
  for (let i = 0; data.length < dataCodewords(version); i++) {
    data.push(i % 2 === 0 ? 0xec : 0x11);
  }

  // Split into blocks, add error correction, then interleave.
  const numBlocks = NUM_BLOCKS[version];
  const ecLen = EC_PER_BLOCK[version];
  const raw = totalCodewords(version);
  const numShortBlocks = numBlocks - (raw % numBlocks);
  const shortBlockTotal = Math.floor(raw / numBlocks);
  const divisor = rsDivisor(ecLen);

  const dataBlocks: number[][] = [];
  const ecBlocks: number[][] = [];
  let offset = 0;
  for (let i = 0; i < numBlocks; i++) {
    const len = shortBlockTotal - ecLen + (i < numShortBlocks ? 0 : 1);
    const block = data.slice(offset, offset + len);
    offset += len;
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, divisor));
  }

  const result: number[] = [];
  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxDataLen; i++) {
    for (const block of dataBlocks) {
      if (i < block.length) result.push(block[i]);
    }
  }
  for (let i = 0; i < ecLen; i++) {
    for (const block of ecBlocks) result.push(block[i]);
  }
  return result;
}

function formatBits(): number {
  const data = (ECC_FORMAT_BITS_L << 3) | MASK;
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if (rem & (1 << i)) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function versionBits(version: number): number {
  let rem = version;
  for (let i = 0; i < 12; i++) {
    rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  }
  return (version << 12) | (rem & 0xfff);
}

/** Build the QR module matrix. true = dark. Size is 17 + 4 * version, without quiet zone. */
export function qrMatrix(text: string): boolean[][] {
  const version = qrVersionFor(text);
  const size = version * 4 + 17;
  const modules: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const isFunction: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));

  const setFunction = (x: number, y: number, dark: boolean) => {
    modules[y][x] = dark;
    isFunction[y][x] = true;
  };

  // Timing patterns.
  for (let i = 0; i < size; i++) {
    setFunction(6, i, i % 2 === 0);
    setFunction(i, 6, i % 2 === 0);
  }

  // Finder patterns with separators.
  const drawFinder = (cx: number, cy: number) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || x >= size || y < 0 || y >= size) continue;
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        setFunction(x, y, d !== 2 && d !== 4);
      }
    }
  };
  drawFinder(3, 3);
  drawFinder(size - 4, 3);
  drawFinder(3, size - 4);

  // Alignment patterns.
  const align = alignmentPositions(version);
  for (const ay of align) {
    for (const ax of align) {
      const overlapsFinder =
        (ax === 6 && ay === 6) || (ax === 6 && ay === size - 7) || (ax === size - 7 && ay === 6);
      if (overlapsFinder) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          setFunction(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    }
  }

  // Format information and the dark module.
  const fbits = formatBits();
  const fbit = (i: number) => ((fbits >>> i) & 1) === 1;
  for (let i = 0; i <= 5; i++) setFunction(8, i, fbit(i));
  setFunction(8, 7, fbit(6));
  setFunction(8, 8, fbit(7));
  setFunction(7, 8, fbit(8));
  for (let i = 9; i < 15; i++) setFunction(14 - i, 8, fbit(i));
  for (let i = 0; i < 8; i++) setFunction(size - 1 - i, 8, fbit(i));
  for (let i = 8; i < 15; i++) setFunction(8, size - 15 + i, fbit(i));
  setFunction(8, size - 8, true);

  // Version information (version 7 and higher).
  if (version >= 7) {
    const vbits = versionBits(version);
    for (let i = 0; i < 18; i++) {
      const bit = ((vbits >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunction(a, b, bit);
      setFunction(b, a, bit);
    }
  }

  // Place data bits in a zigzag and apply the mask to data modules only.
  const codewords = buildCodewords(new TextEncoder().encode(text), version);
  const totalBits = codewords.length * 8;
  let bitIndex = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (isFunction[y][x]) continue;
        let dark = false;
        if (bitIndex < totalBits) {
          dark = ((codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1) === 1;
          bitIndex++;
        }
        if ((x + y) % 2 === 0) dark = !dark;
        modules[y][x] = dark;
      }
    }
  }
  return modules;
}

/** Render text as a QR code SVG image (with a white quiet zone). */
export function qrSvg(text: string, quietZone = 4): string {
  const matrix = qrMatrix(text);
  const size = matrix.length;
  const total = size + quietZone * 2;
  let path = "";
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (matrix[y][x]) path += `M${x + quietZone},${y + quietZone}h1v1h-1z`;
    }
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges" role="img" aria-label="QR-Code">` +
    `<rect width="${total}" height="${total}" fill="#ffffff"/>` +
    `<path d="${path}" fill="#000000"/></svg>`
  );
}
