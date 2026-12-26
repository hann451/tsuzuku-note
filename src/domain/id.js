// Crockford Base32 ULID-like monotonic time-ordered ID generator (zero dependencies)
const ENCODING = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
let lastTime = 0;
let lastSeq = 0;

function encodeTime(now, len = 10) {
  let mod = now;
  let str = '';
  for (let i = len - 1; i >= 0; i -= 1) {
    const rem = mod % 32;
    str = ENCODING[rem] + str;
    mod = Math.floor(mod / 32);
  }
  return str;
}

function encodeRandom(len = 10) {
  let str = '';
  if (globalThis.crypto?.getRandomValues) {
    const bytes = new Uint8Array(len);
    globalThis.crypto.getRandomValues(bytes);
    for (let i = 0; i < len; i += 1) {
      str += ENCODING[bytes[i] % 32];
    }
  } else {
    for (let i = 0; i < len; i += 1) {
      str += ENCODING[Math.floor(Math.random() * 32)];
    }
  }
  return str;
}

export function createId(prefix = 'id') {
  const now = Date.now();
  if (now === lastTime) {
    lastSeq += 1;
  } else {
    lastTime = now;
    lastSeq = 0;
  }
  const timePart = encodeTime(now, 10);
  const seqPart = ENCODING[lastSeq % 32];
  const randPart = encodeRandom(9);
  return `${prefix}_${timePart}${seqPart}${randPart}`;
}
