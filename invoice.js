// A bounded reader for the signed, fixed-price testnet invoices this counter accepts.
// It verifies the Bech32m checksum. Only the operator's node can attest settlement.
export const PRICE = 100_000_000n;
export const PURPOSE = 'Cupshift coffee';
export const STATES = ['Open', 'Received', 'Paid', 'Cancelled', 'Expired'];

function requireField(ok, message = 'Malformed Fiber invoice.') {
  if (!ok) throw new Error(message);
}

function envelope(text) {
  requireField(typeof text === 'string' && text.length <= 6000, 'Expected one testnet invoice.');
  const split = text.lastIndexOf('1');
  const prefix = text.slice(0, split);
  requireField(prefix === 'fibt' + PRICE, 'Use a fixed 1 tCKB Fiber testnet invoice.');
  const alphabet = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
  const data = Array.from(text.slice(split + 1), c => alphabet.indexOf(c));
  requireField(data.length > 111 && !data.includes(-1) && data[0] === 1, 'Expected a signed Fiber invoice.');
  const codes = Array.from(prefix, c => c.charCodeAt(0));
  const words = [...codes.map(n => n >> 5), 0, ...codes.map(n => n & 31), ...data];
  let residue = 1;
  const generators = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  for (const word of words) {
    const high = residue >>> 25;
    residue = ((residue & 0x1ffffff) << 5) ^ word;
    for (let k = 0; k < 5; k++) if (high & (1 << k)) residue ^= generators[k];
  }
  requireField(residue === 0x2bc830a3, 'Checksum failed. Copy the full invoice again.');
  // The signature is 104 words, followed by the 6 checksum words.
  const bytes = [];
  let buffer = 0;
  let bits = 0;
  for (const word of data.slice(1, -110)) {
    buffer = (buffer << 5) | word;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >>> bits) & 255);
    }
  }
  requireField(bits < 5 && !(buffer & ((1 << bits) - 1)));
  return bytes;
}

// Fiber uses the arcode-rs adaptive model. Keep the same 48-bit interval, float
// rounding and strict comparison boundaries. 257 equiprobable symbols start at 1.
function expand(bytes) {
  const half = 2 ** 47;
  const q = half / 2;
  const cumulative = Uint32Array.from({length:258}, (_, i) => i);
  const out = [];
  let cursor = 0;
  function next() {
    const n = cursor++;
    requireField(n < bytes.length * 8 + 48);
    return (bytes[n >> 3] >> (7 - n % 8)) & 1;
  }
  let lo = 0, hi = half * 2, value = 0;
  for (let i = 0; i < 48; i++) value = 2 * value + next();
  function scale(base) {
    lo = (lo - base) * 2;
    hi = (hi - base) * 2;
    value = (value - base) * 2 + next();
  }
  while (out.length <= 16384) {
    const edge = i => lo + Math.floor((hi - lo) * (cumulative[i] / cumulative[257]));
    let left = 0, right = 257;
    while (left + 1 < right) {
      const mid = (left + right) >> 1;
      if (edge(mid) <= value) left = mid;
      else right = mid;
    }
    if (left === 256) return Uint8Array.from(out);
    out.push(left);
    [lo, hi] = [edge(left), edge(right)];
    for (let i = right; i <= 257; i++) cumulative[i]++;
    while (hi < half || lo > half) scale(hi < half ? 0 : half);
    while (lo > q && hi < q * 3) scale(q);
  }
  throw new Error('Invoice is too large.');
}

const view = b => new DataView(b.buffer, b.byteOffset, b.length);
function word(b, offset = 0) {
  requireField(b.length >= offset + 4);
  return view(b).getUint32(offset, true);
}

// Molecule tables and dynamic vectors share an offsets header.
function fields(b) {
  requireField(word(b) === b.length);
  if (b.length === 4) return [];
  const start = word(b, 4);
  requireField(start >= 8 && start % 4 === 0 && start <= b.length);
  const parts = [];
  for (let i = 4; i < start; i += 4) {
    const a = word(b, i);
    const z = i + 4 === start ? b.length : word(b, i + 4);
    requireField(z >= a && z <= b.length);
    parts.push(b.subarray(a, z));
  }
  return parts;
}

export function readInvoice(address) {
  const data = fields(expand(envelope(address)));
  requireField(data.length === 3);
  const [time, hash, attrs] = data;
  requireField(time.length === 16 && hash.length === 32 && view(time).getBigUint64(8, true) === 0n);
  const created = Number(view(time).getBigUint64(0, true));
  requireField(Number.isSafeInteger(created));
  const paymentHash = '0x' + Array.from(hash, n => n.toString(16).padStart(2, '0')).join('');
  let description = '', expires = null;
  const seen = new Set();
  for (const attr of fields(attrs)) {
    const tag = word(attr);
    requireField(tag !== 6, 'Token invoices are not accepted.');
    requireField(tag <= 10 && !seen.has(tag), 'Duplicate or unsupported invoice fields.');
    seen.add(tag);
    if (tag === 0) {
      requireField(attr.length === 12);
      expires = created + 1000 * Number(view(attr).getBigUint64(4, true));
      requireField(Number.isSafeInteger(expires));
    }
    if (tag === 1) {
      const parts = fields(attr.subarray(4));
      requireField(parts.length === 1 && word(parts[0]) === parts[0].length - 4);
      description = new TextDecoder('utf-8', {fatal:true}).decode(parts[0].subarray(4));
    }
  }
  return {paymentHash, created, expires, description, shannons: PRICE.toString()};
}

export function eligible(invoice, now) {
  requireField(invoice.description === PURPOSE, 'Use a dedicated “Cupshift coffee” invoice.');
  requireField(invoice.created <= now && now - invoice.created <= 86_400_000,
    'Only invoices issued within the last 24 hours can enter this shift.');
  requireField(invoice.expires !== null && invoice.expires > invoice.created, 'Missing or invalid expiry.');
}

export function approvedStatus(state) {
  requireField(STATES.includes(state), 'The node returned an unknown invoice state.');
  return state === 'Paid';
}
