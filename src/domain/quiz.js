import { addDays, formatLocalISO, getDayKey } from './daykey.js';
import { resolveEffectiveLinks, sanitizeAllowedHref, sanitizeHttpsHref } from '../content/loader.js';

export const QUIZ_LOG_KEY = 'fequiz_log_v1';
export const QUIZ_WRONG_KEY = 'fequiz_wrong_v1';
export const QUIZ_CODE_PREFIX = 'TQR1:';
export const QUIZ_SCHEMA = 'tsuzuku.quizResult/v1';
export const MAX_QUIZ_PAYLOAD_BYTES = 1024 * 1024; // 1MB per transfer code
export const MAX_QUIZ_ATTEMPTS = 5000; // per TQR1 transfer code payload
export const MAX_STORED_QUIZ_ATTEMPTS = 20000; // total stored attempts cap (3-pass x 1,479+ questions)
export const MIN_LINE_QUIZ_THRESHOLD = 5;

export const DEFAULT_QUIZ_SOURCES = {
  'fe-site': { label: 'FE学習サイト', kind: 'original', retry: 'ids' },
  space: { label: 'クイズスペース', kind: 'original', retry: 'none' },
  official: { label: '公式過去問', kind: 'official', retry: 'none' },
};

const QUESTION_ID_RE = /^[a-z0-9-]+:[a-zA-Z0-9_-]{1,64}$/;

/**
 * Fallback questionId -> unitId map for one-time migration of legacy fequiz_wrong_v1 (IDs 1..110).
 */
export const FE_SITE_Q_UNIT_MAP = {
  1: 'fe-a-0101', 2: 'fe-a-0101', 3: 'fe-a-0101', 4: 'fe-a-0101', 5: 'fe-a-0101',
  6: 'fe-a-0102', 7: 'fe-a-0102', 8: 'fe-a-0102',
  9: 'fe-a-0103', 10: 'fe-a-0103', 11: 'fe-a-0103',
  12: 'fe-a-0401', 13: 'fe-a-0401',
  14: 'fe-a-0202', 15: 'fe-a-0202',
  16: 'fe-a-0201',
  17: 'fe-a-0301', 18: 'fe-a-0301', 19: 'fe-a-0301', 20: 'fe-a-0301',
  21: 'fe-a-0302', 22: 'fe-a-0302', 23: 'fe-a-0302', 24: 'fe-a-0302',
  25: 'fe-a-0402', 26: 'fe-a-0402', 27: 'fe-a-0402',
  28: 'fe-a-0401', 29: 'fe-a-0401', 30: 'fe-a-0401',
  31: 'fe-a-0302', 32: 'fe-a-0302',
  33: 'fe-a-0602', 34: 'fe-a-0602', 35: 'fe-a-0602', 36: 'fe-a-0602', 37: 'fe-a-0602',
  38: 'fe-a-0601',
  39: 'fe-a-0602', 40: 'fe-a-0602', 41: 'fe-a-0602',
  42: 'fe-a-0601', 43: 'fe-a-0601', 44: 'fe-a-0601', 45: 'fe-a-0601', 46: 'fe-a-0601',
  47: 'fe-a-0601',
  48: 'fe-a-0501', 49: 'fe-a-0501', 50: 'fe-a-0501', 51: 'fe-a-0501', 52: 'fe-a-0501',
  53: 'fe-a-0502', 54: 'fe-a-0502', 55: 'fe-a-0502', 56: 'fe-a-0502', 57: 'fe-a-0502',
  58: 'fe-a-2006', 59: 'fe-a-2006', 60: 'fe-a-2006', 61: 'fe-a-2006',
  62: 'fe-a-0701', 63: 'fe-a-0701', 64: 'fe-a-0701', 65: 'fe-a-0701', 66: 'fe-a-0701',
  67: 'fe-a-0701',
  68: 'fe-a-2005', 69: 'fe-a-2005', 70: 'fe-a-2005', 71: 'fe-a-2005', 72: 'fe-a-2005',
  73: 'fe-a-2005',
  74: 'fe-a-0702', 75: 'fe-a-0702', 76: 'fe-a-0702', 77: 'fe-a-0702', 78: 'fe-a-0702',
  79: 'fe-a-0902', 80: 'fe-a-0902',
  81: 'fe-a-0901', 82: 'fe-a-0901',
  83: 'fe-a-0903',
  84: 'fe-a-1001',
  85: 'fe-a-2011',
  86: 'fe-a-1002',
  87: 'fe-a-1201', 88: 'fe-a-1201',
  89: 'fe-a-1301', 90: 'fe-a-1301',
  91: 'fe-a-1102',
  92: 'fe-a-2014',
  93: 'fe-b-0101', 94: 'fe-b-0101', 95: 'fe-b-0101', 96: 'fe-b-0101',
  97: 'fe-b-0104',
  98: 'fe-b-0102', 99: 'fe-b-0102', 100: 'fe-b-0102', 101: 'fe-b-0102',
  102: 'fe-b-0103', 103: 'fe-b-0103', 104: 'fe-b-0103',
  105: 'fe-b-0104',
  106: 'fe-b-0105', 107: 'fe-b-0105', 108: 'fe-b-0105',
  109: 'fe-b-0201', 110: 'fe-b-0201',
  111: 'fe-a-0104', 112: 'fe-a-0104',
  113: 'fe-a-2001', 114: 'fe-a-2001',
  115: 'fe-a-2003', 116: 'fe-a-2003',
  117: 'fe-a-2004', 118: 'fe-a-2004',
  119: 'fe-a-2007', 120: 'fe-a-2007',
  121: 'fe-a-2008', 122: 'fe-a-2008',
  123: 'fe-b-2002', 124: 'fe-b-2002',
  125: 'fe-a-0801', 126: 'fe-a-0801',
  127: 'fe-a-2009', 128: 'fe-a-2009',
  129: 'fe-a-2010', 130: 'fe-a-2010',
  131: 'fe-b-0106', 132: 'fe-b-0106',
  133: 'fe-a-1003', 134: 'fe-a-1003',
  135: 'fe-a-1302', 136: 'fe-a-1302',
  137: 'fe-a-2013', 138: 'fe-a-2013',
  139: 'fe-a-1101', 140: 'fe-a-1101',
  141: 'fe-b-2001', 142: 'fe-b-2001', 143: 'fe-b-2001',
  144: 'fe-a-2002', 145: 'fe-a-2002', 146: 'fe-a-2002',
  147: 'fe-a-1202', 148: 'fe-a-1202', 149: 'fe-a-1202',
  150: 'fe-a-2012', 151: 'fe-a-2012', 152: 'fe-a-2012',
  153: 'fe-b-0202', 154: 'fe-b-0202', 155: 'fe-b-0202',
  156: 'fe-b-2003', 157: 'fe-b-2003', 158: 'fe-b-2003',
  159: 'fe-a-0201', 160: 'fe-a-0201',
  161: 'fe-a-0903', 162: 'fe-a-0903',
  163: 'fe-a-1001',
  164: 'fe-a-2011',
  165: 'fe-a-1002',
  166: 'fe-a-1102',
  167: 'fe-a-2014', 168: 'fe-a-2014',
  169: 'fe-b-0201', 170: 'fe-b-0201',
  171: 'fe-a-0303', 172: 'fe-a-0303', 173: 'fe-a-0303', 174: 'fe-a-0303', 175: 'fe-a-0303',
  176: 'fe-a-0202', 177: 'fe-a-0202', 178: 'fe-a-0202', 179: 'fe-a-0202', 180: 'fe-a-0202',
  181: 'fe-a-0202', 182: 'fe-a-0202', 183: 'fe-a-0202',
  184: 'fe-a-0102', 185: 'fe-a-0102', 186: 'fe-a-0102', 187: 'fe-a-0102', 188: 'fe-a-0102',
  189: 'fe-a-0102', 190: 'fe-a-0102',
  191: 'fe-a-0201', 192: 'fe-a-0201', 193: 'fe-a-0201', 194: 'fe-a-0201', 195: 'fe-a-0201',
  196: 'fe-a-0201', 197: 'fe-a-0201',
  198: 'fe-a-0402', 199: 'fe-a-0402', 200: 'fe-a-0402', 201: 'fe-a-0402', 202: 'fe-a-0402',
  203: 'fe-a-0402', 204: 'fe-a-0402',
  205: 'fe-b-0105', 206: 'fe-b-0105', 207: 'fe-b-0105', 208: 'fe-b-0105', 209: 'fe-b-0105',
  210: 'fe-b-0105', 211: 'fe-b-0105',
  212: 'fe-b-0101', 213: 'fe-b-0101', 214: 'fe-b-0101', 215: 'fe-b-0101', 216: 'fe-b-0101',
  217: 'fe-b-0101',
  218: 'fe-b-0102', 219: 'fe-b-0102', 220: 'fe-b-0102', 221: 'fe-b-0102', 222: 'fe-b-0102',
  223: 'fe-b-0102',
  224: 'fe-a-0301', 225: 'fe-a-0301', 226: 'fe-a-0301', 227: 'fe-a-0301', 228: 'fe-a-0301',
  229: 'fe-a-0301',
  230: 'fe-a-2006', 231: 'fe-a-2006', 232: 'fe-a-2006', 233: 'fe-a-2006', 234: 'fe-a-2006',
  235: 'fe-a-2006',
  236: 'fe-a-0101', 237: 'fe-a-0101', 238: 'fe-a-0101', 239: 'fe-a-0101', 240: 'fe-a-0101',
  241: 'fe-a-0401', 242: 'fe-a-0401', 243: 'fe-a-0401', 244: 'fe-a-0401', 245: 'fe-a-0401',
  246: 'fe-a-0501', 247: 'fe-a-0501', 248: 'fe-a-0501', 249: 'fe-a-0501', 250: 'fe-a-0501',
  251: 'fe-a-0502', 252: 'fe-a-0502', 253: 'fe-a-0502', 254: 'fe-a-0502', 255: 'fe-a-0502',
  256: 'fe-a-0702', 257: 'fe-a-0702', 258: 'fe-a-0702', 259: 'fe-a-0702',
  260: 'fe-b-0103', 261: 'fe-b-0103', 262: 'fe-b-0103', 263: 'fe-b-0103', 264: 'fe-b-0103',
  265: 'fe-b-0104', 266: 'fe-b-0104', 267: 'fe-b-0104', 268: 'fe-b-0104', 269: 'fe-b-0104',
  270: 'fe-b-0104',
  271: 'fe-a-0901', 272: 'fe-a-0901', 273: 'fe-a-0901', 274: 'fe-a-0901', 275: 'fe-a-0901',
  276: 'fe-a-0902', 277: 'fe-a-0902', 278: 'fe-a-0902', 279: 'fe-a-0902', 280: 'fe-a-0902',
  281: 'fe-a-0903', 282: 'fe-a-0903', 283: 'fe-a-0903', 284: 'fe-a-0903',
  285: 'fe-a-1001', 286: 'fe-a-1001', 287: 'fe-a-1001', 288: 'fe-a-1001', 289: 'fe-a-1001',
  290: 'fe-a-1002', 291: 'fe-a-1002', 292: 'fe-a-1002', 293: 'fe-a-1002', 294: 'fe-a-1002',
  295: 'fe-a-1101', 296: 'fe-a-1101', 297: 'fe-a-1101', 298: 'fe-a-1101', 299: 'fe-a-1101',
  300: 'fe-a-1102', 301: 'fe-a-1102', 302: 'fe-a-1102', 303: 'fe-a-1102', 304: 'fe-a-1102',
  305: 'fe-a-1201', 306: 'fe-a-1201', 307: 'fe-a-1201', 308: 'fe-a-1201', 309: 'fe-a-1201',
  310: 'fe-a-2013', 311: 'fe-a-2013', 312: 'fe-a-2013', 313: 'fe-a-2013', 314: 'fe-a-2013',
  315: 'fe-a-2014', 316: 'fe-a-2014', 317: 'fe-a-2014',
  318: 'fe-a-0103', 319: 'fe-a-0103', 320: 'fe-a-0103', 321: 'fe-a-0103',
  322: 'fe-a-0104', 323: 'fe-a-0104', 324: 'fe-a-0104', 325: 'fe-a-0104', 326: 'fe-a-0104',
  327: 'fe-a-2001', 328: 'fe-a-2001', 329: 'fe-a-2001', 330: 'fe-a-2001',
  331: 'fe-a-2002', 332: 'fe-a-2002', 333: 'fe-a-2002', 334: 'fe-a-2002',
  335: 'fe-a-0801', 336: 'fe-a-0801', 337: 'fe-a-0801', 338: 'fe-a-0801', 339: 'fe-a-0801',
  340: 'fe-a-2009', 341: 'fe-a-2009', 342: 'fe-a-2009', 343: 'fe-a-2009', 344: 'fe-a-2009',
  345: 'fe-a-0302', 346: 'fe-a-0302', 347: 'fe-a-0302', 348: 'fe-a-0302',
  349: 'fe-a-2005', 350: 'fe-a-2005', 351: 'fe-a-2005', 352: 'fe-a-2005',
  353: 'fe-a-0701', 354: 'fe-a-0701', 355: 'fe-a-0701', 356: 'fe-a-0701',
  357: 'fe-a-0601', 358: 'fe-a-0601', 359: 'fe-a-0601',
  360: 'fe-a-0602', 361: 'fe-a-0602',
  362: 'fe-b-0106', 363: 'fe-b-0106', 364: 'fe-b-0106', 365: 'fe-b-0106',
  366: 'fe-b-2001', 367: 'fe-b-2001', 368: 'fe-b-2001',
  369: 'fe-b-2002', 370: 'fe-b-2002', 371: 'fe-b-2002', 372: 'fe-b-2002',
  373: 'fe-b-0201', 374: 'fe-b-0201',
  375: 'fe-b-0202', 376: 'fe-b-0202',
  377: 'fe-b-2003', 378: 'fe-b-2003',
  379: 'fe-a-0303',
  380: 'fe-a-2003', 381: 'fe-a-2003', 382: 'fe-a-2003', 383: 'fe-a-2003',
  384: 'fe-a-2004', 385: 'fe-a-2004', 386: 'fe-a-2004', 387: 'fe-a-2004',
  388: 'fe-a-2010', 389: 'fe-a-2010', 390: 'fe-a-2010', 391: 'fe-a-2010',
  392: 'fe-a-2007', 393: 'fe-a-2007', 394: 'fe-a-2007', 395: 'fe-a-2007',
  396: 'fe-a-2008', 397: 'fe-a-2008', 398: 'fe-a-2008', 399: 'fe-a-2008',
  400: 'fe-a-2011', 401: 'fe-a-2011', 402: 'fe-a-2011',
  403: 'fe-a-1003', 404: 'fe-a-1003', 405: 'fe-a-1003', 406: 'fe-a-1003',
  407: 'fe-a-1301', 408: 'fe-a-1301', 409: 'fe-a-1301', 410: 'fe-a-1301',
  411: 'fe-a-1302', 412: 'fe-a-1302', 413: 'fe-a-1302', 414: 'fe-a-1302',
  415: 'fe-a-2012', 416: 'fe-a-2012', 417: 'fe-a-2012',
  418: 'fe-a-1202', 419: 'fe-a-1202', 420: 'fe-a-1202',
  421: 'fe-a-0702', 422: 'fe-a-2014', 423: 'fe-a-2001', 424: 'fe-a-2011',
};

/**
 * Published visual/animation slugs by unitId for the Unit Detail "[図で見る]" button.
 */
export const UNIT_VISUAL_PATHS = {
  'fe-a-0201': 'anim/ds-basics.html',
  'fe-a-0202': 'anim/bubble-sort.html',
  'fe-b-0101': 'anim/pseudo-trace.html',
  'fe-b-0102': 'anim/array-scan.html',
  'fe-b-0103': 'anim/stack-queue-list.html',
  'fe-b-0104': 'anim/recursion-tree.html',
  'fe-b-0105': 'anim/search-sort.html',
  'fe-b-2001': 'anim/call-stack.html',
};

export function getQuizSourceKey(qId) {
  if (typeof qId !== 'string') return 'unknown';
  const idx = qId.indexOf(':');
  return idx > 0 ? qId.slice(0, idx) : 'unknown';
}

export function getQuizSourceConfig(sourceKey, pack = null) {
  const sources = pack?.quizSources || DEFAULT_QUIZ_SOURCES;
  return (
    sources[sourceKey] ||
    DEFAULT_QUIZ_SOURCES[sourceKey] || {
      label: sourceKey || '外部クイズ',
      kind: 'original',
      retry: 'none',
    }
  );
}

/**
 * Re-lookup unitId at read time using latest mapping (fe-site qUnitMap or pack.unitOverrides)
 * so unit-mapping fixes (e.g. q12/q13 -> fe-a-0401) apply retroactively to stored attempts.
 */
export function resolveAttemptUnitId(att, { pack = null, qUnitMap = FE_SITE_Q_UNIT_MAP } = {}) {
  if (!att || typeof att.q !== 'string') return att?.u || null;
  const overrides = pack?.unitOverrides;
  if (overrides && typeof overrides[att.q] === 'string' && overrides[att.q]) {
    return overrides[att.q];
  }
  const m = /^fe-site:(\d+)$/.exec(att.q);
  if (m && qUnitMap) {
    const mapped = qUnitMap[Number(m[1])];
    return mapped || null;
  }
  return att.u || null;
}

/**
 * Validate untrusted private-links.json (personal layer, never committed to public repo).
 * Accepts { [unitId]: [{ label, href, chapter?, section? }] } or { units: { ... } }.
 */
export function sanitizePrivateLinksMap(raw, validUnitIds = null) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const source =
    raw.units && typeof raw.units === 'object' && !Array.isArray(raw.units) ? raw.units : raw;
  const out = {};
  for (const [unitId, entries] of Object.entries(source)) {
    if (typeof unitId !== 'string' || !unitId.trim()) continue;
    if (validUnitIds instanceof Set && validUnitIds.size > 0 && !validUnitIds.has(unitId)) {
      continue;
    }
    const list = Array.isArray(entries) ? entries : entries ? [entries] : [];
    const clean = [];
    for (const item of list.slice(0, 8)) {
      if (!item || typeof item !== 'object') continue;
      const href = sanitizeHttpsHref(item.href || item.url);
      if (!href) continue;
      const chapter = typeof item.chapter === 'string' || typeof item.chapter === 'number'
        ? String(item.chapter).trim().slice(0, 20)
        : '';
      const label =
        typeof item.label === 'string' && item.label.trim()
          ? item.label.trim().slice(0, 80)
          : chapter
            ? `解説書 第${chapter}章`
            : '解説書を見る';
      clean.push({ label, href });
    }
    if (clean.length > 0) out[unitId] = clean;
  }
  return out;
}

function toBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  const b64 =
    typeof globalThis.btoa === 'function'
      ? globalThis.btoa(bin)
      : Buffer.from(bytes).toString('base64');
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str) {
  if (!/^[A-Za-z0-9_-]+$/.test(str)) {
    throw new Error('コードの形式が正しくありません');
  }
  const padLen = (4 - (str.length % 4)) % 4;
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLen);
  if (typeof globalThis.atob === 'function') {
    const bin = globalThis.atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

export function getPackUnitIdSet(pack) {
  const set = new Set();
  for (const u of pack?.units || []) {
    if (u && typeof u.id === 'string' && u.id.trim()) set.add(u.id.trim());
  }
  return set;
}

/**
 * Strictly validate an untrusted quiz attempt record (id, q, u, ok, at).
 * Rejects unknown unit IDs, invalid question IDs, or non-boolean ok.
 * Strips any extra properties so question stems / chosen answers are never stored.
 */
export function validateQuizAttempt(raw, validUnitIds) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (typeof raw.id !== 'string') return null;
  const id = raw.id.trim();
  if (!id || id.length > 128) return null;

  if (typeof raw.q !== 'string') return null;
  const q = raw.q.trim();
  if (!QUESTION_ID_RE.test(q)) return null;

  if (typeof raw.u !== 'string') return null;
  const u = raw.u.trim();
  if (validUnitIds instanceof Set && validUnitIds.size > 0 && !validUnitIds.has(u)) {
    return null;
  }

  if (typeof raw.ok !== 'boolean') return null;

  let at = null;
  if (raw.at != null) {
    if (typeof raw.at !== 'string' || raw.at.length > 64) return null;
    const ms = Date.parse(raw.at);
    if (!Number.isFinite(ms)) return null;
    at = raw.at;
  }

  const out = {
    id,
    q,
    u,
    ok: raw.ok,
    at,
  };
  if (raw.legacy === true) out.legacy = true;
  if (raw.syllabus === 'current' || raw.syllabus === 'old-only' || raw.syllabus === 'changed') {
    out.syllabus = raw.syllabus;
  }
  if (typeof raw.cite === 'string' && raw.cite.trim()) {
    out.cite = raw.cite.trim().slice(0, 120);
  }
  return out;
}

/**
 * Encode quiz attempts into TQR1:<base64url> transfer code.
 */
export function encodeQuizTransferCode(attempts = []) {
  const payload = {
    v: 1,
    schema: QUIZ_SCHEMA,
    items: (attempts || []).slice(-MAX_QUIZ_ATTEMPTS).map((it) => ({
      id: it.id,
      q: it.q,
      u: it.u,
      ok: Boolean(it.ok),
      at: it.at ?? null,
    })),
  };
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  return `${QUIZ_CODE_PREFIX}${toBase64Url(bytes)}`;
}

/**
 * Parse and validate a TQR1:<base64url> transfer code (untrusted input).
 * Enforces 1MB byte limit, 5,000 item limit, schema check, and pack unit ID allowlist.
 */
export function parseQuizTransferCode(rawText, validUnitIds) {
  if (typeof rawText !== 'string') {
    throw new Error('取り込みコードを入力してください');
  }
  const trimmed = rawText.trim();
  if (!trimmed.startsWith(QUIZ_CODE_PREFIX)) {
    throw new Error('TQR1: で始まる取り込みコードではありません');
  }
  const byteLen = new TextEncoder().encode(trimmed).length;
  if (byteLen > MAX_QUIZ_PAYLOAD_BYTES) {
    throw new Error('コードのサイズ上限（1MB）を超えています');
  }

  const encoded = trimmed.slice(QUIZ_CODE_PREFIX.length);
  if (!encoded) {
    throw new Error('コードの中身が空です');
  }

  let parsed;
  try {
    const bytes = fromBase64Url(encoded);
    const jsonText = new TextDecoder().decode(bytes);
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('コードの読み取りに失敗しました（途中で切れている可能性があります）');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('クイズ結果データの形式が正しくありません');
  }
  if (parsed.schema !== QUIZ_SCHEMA || parsed.v !== 1 || !Array.isArray(parsed.items)) {
    throw new Error('対応していないクイズ結果の形式です');
  }
  if (parsed.items.length > MAX_QUIZ_ATTEMPTS) {
    throw new Error(`件数上限（${MAX_QUIZ_ATTEMPTS}件）を超えています`);
  }

  const valid = [];
  let rejected = 0;
  for (const item of parsed.items) {
    const clean = validateQuizAttempt(item, validUnitIds);
    if (clean) valid.push(clean);
    else rejected += 1;
  }

  return {
    valid,
    rejected,
    total: parsed.items.length,
  };
}

function attemptTimestampMs(rec) {
  if (!rec || !rec.at) return -1;
  const ms = Date.parse(rec.at);
  return Number.isFinite(ms) ? ms : -1;
}

/**
 * Merge incoming validated attempts into existing quizAttempts by id (deduplicating).
 * Preserves deleted tombstones and caps active records at MAX_QUIZ_ATTEMPTS (5,000).
 */
export function mergeQuizAttempts(existing = [], incoming = [], validUnitIds = null) {
  const byId = new Map();
  for (const rec of existing || []) {
    if (rec && typeof rec.id === 'string') {
      byId.set(rec.id, rec);
    }
  }

  let added = 0;
  let skipped = 0;
  let rejected = 0;
  const nowIso = formatLocalISO(new Date());

  for (const raw of incoming || []) {
    const clean = validateQuizAttempt(raw, validUnitIds);
    if (!clean) {
      rejected += 1;
      continue;
    }
    if (byId.has(clean.id)) {
      skipped += 1;
      continue;
    }
    byId.set(clean.id, {
      ...clean,
      createdAt: clean.at || nowIso,
      updatedAt: clean.at || nowIso,
      deletedAt: null,
    });
    added += 1;
  }

  let records = Array.from(byId.values());
  if (records.length > MAX_STORED_QUIZ_ATTEMPTS) {
    records.sort((a, b) => attemptTimestampMs(a) - attemptTimestampMs(b));
    records = records.slice(records.length - MAX_STORED_QUIZ_ATTEMPTS);
  }

  return { records, added, skipped, rejected };
}

/**
 * Read-only ingestion from same-origin localStorage keys (fequiz_log_v1 & one-time fequiz_wrong_v1).
 * NEVER writes to quiz storage keys and NEVER mutates unitProgress.
 */
export async function syncQuizAttemptsFromSameOrigin(
  store,
  pack,
  { storage = null, qUnitMap = FE_SITE_Q_UNIT_MAP } = {}
) {
  const backing = storage || globalThis.localStorage || null;
  if (!backing || typeof backing.getItem !== 'function') {
    return { added: 0, skipped: 0, rejected: 0, legacyImported: 0 };
  }

  const validUnitIds = getPackUnitIdSet(pack);
  const incoming = [];

  // 1. Read fequiz_log_v1 (read-only)
  try {
    const rawLog = backing.getItem(QUIZ_LOG_KEY);
    if (rawLog && rawLog.length <= MAX_QUIZ_PAYLOAD_BYTES) {
      const parsed = JSON.parse(rawLog);
      if (Array.isArray(parsed)) {
        for (const item of parsed.slice(-MAX_QUIZ_ATTEMPTS)) {
          incoming.push(item);
        }
      }
    }
  } catch {
    // Ignore malformed external log
  }

  // 2. One-time migration of legacy fequiz_wrong_v1 (unknown timestamp wrong answers)
  const meta = await store.getMeta();
  let legacyImported = 0;
  let shouldMarkLegacyImported = false;

  if (!meta?.legacyQuizWrongImported) {
    try {
      const rawWrong = backing.getItem(QUIZ_WRONG_KEY);
      if (rawWrong) {
        const parsedWrong = JSON.parse(rawWrong);
        if (Array.isArray(parsedWrong)) {
          for (const rawId of parsedWrong) {
            const qNum = Number(rawId);
            if (!Number.isInteger(qNum)) continue;
            const unitId = qUnitMap?.[qNum];
            if (!unitId) continue;
            incoming.push({
              id: `legacy-wrong:fe-site:${qNum}`,
              q: `fe-site:${qNum}`,
              u: unitId,
              ok: false,
              at: null,
              legacy: true,
            });
            legacyImported += 1;
          }
          shouldMarkLegacyImported = true;
        }
      }
    } catch {
      // Ignore malformed legacy wrong list
    }
  }

  if (incoming.length === 0) {
    if (shouldMarkLegacyImported) {
      await store.putMeta({ legacyQuizWrongImported: true });
    }
    return { added: 0, skipped: 0, rejected: 0, legacyImported: 0 };
  }

  const existing = await store.list('quizAttempts', { includeDeleted: true });
  const merged = mergeQuizAttempts(existing, incoming, validUnitIds);

  if (merged.added > 0) {
    const existingIds = new Set(existing.map((r) => r.id));
    for (const rec of merged.records) {
      if (!existingIds.has(rec.id)) {
        await store.put('quizAttempts', rec);
      }
    }
  }

  if (shouldMarkLegacyImported) {
    await store.putMeta({ legacyQuizWrongImported: true });
  }

  return {
    added: merged.added,
    skipped: merged.skipped,
    rejected: merged.rejected,
    legacyImported,
  };
}

/**
 * Import quiz attempts from a TQR1: transfer code into store.quizAttempts.
 * Never touches unitProgress.
 */
export async function importQuizTransferCode(store, pack, codeText) {
  const validUnitIds = getPackUnitIdSet(pack);
  const parsed = parseQuizTransferCode(codeText, validUnitIds);
  const existing = await store.list('quizAttempts', { includeDeleted: true });
  const merged = mergeQuizAttempts(existing, parsed.valid, validUnitIds);

  if (merged.added > 0) {
    const existingIds = new Set(existing.map((r) => r.id));
    for (const rec of merged.records) {
      if (!existingIds.has(rec.id)) {
        await store.put('quizAttempts', rec);
      }
    }
  }

  return {
    total: parsed.total,
    added: merged.added,
    skipped: merged.skipped,
    rejected: parsed.rejected + merged.rejected,
  };
}

/**
 * Compute per-unit quiz statistics from quizAttempts (always derived fresh, never persisted).
 *
 * Status definitions (claude-anim2.out.md):
 * - unanswered   : total === 0
 * - needs_review : unresolved wrong answer exists OR accuracy < 60%
 * - stable       : accuracy >= 80% AND total >= 5 AND latest 3 attempts are all correct AND no unresolved wrong
 * - almost       : otherwise (e.g. 60-79%, or >=80% with <5 attempts / <3 consecutive recent ok)
 */
export function computeQuizStatsByUnit(
  quizAttempts = [],
  { dayStartHour = 4, pack = null, qUnitMap = FE_SITE_Q_UNIT_MAP } = {}
) {
  const active = (quizAttempts || []).filter(
    (a) => a && !a.deletedAt && a.u && a.q && a.syllabus !== 'old-only'
  );
  const byUnit = new Map();

  for (const att of active) {
    const resolvedUnit = resolveAttemptUnitId(att, { pack, qUnitMap });
    if (!resolvedUnit) continue;
    if (!byUnit.has(resolvedUnit)) byUnit.set(resolvedUnit, []);
    byUnit.get(resolvedUnit).push(att);
  }

  const statsMap = new Map();

  for (const [unitId, list] of byUnit.entries()) {
    // Sort chronologically (legacy null timestamps first)
    const sorted = list.slice().sort((a, b) => {
      const ta = attemptTimestampMs(a);
      const tb = attemptTimestampMs(b);
      if (ta !== tb) return ta - tb;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

    const total = sorted.length;
    let correct = 0;
    let lastAt = null;
    const latestByQuestion = new Map();
    const bySource = {};
    // Track the first wrong attempt in the current unresolved wrong streak per question
    const wrongStreakStartByQuestion = new Map();

    for (const att of sorted) {
      const srcKey = getQuizSourceKey(att.q);
      if (!bySource[srcKey]) {
        const cfg = getQuizSourceConfig(srcKey, pack);
        bySource[srcKey] = {
          source: srcKey,
          label: cfg.label,
          kind: cfg.kind,
          retry: cfg.retry,
          total: 0,
          correct: 0,
          wrong: 0,
          unresolvedWrongCount: 0,
        };
      }
      bySource[srcKey].total += 1;
      if (att.ok) {
        correct += 1;
        bySource[srcKey].correct += 1;
        wrongStreakStartByQuestion.delete(att.q);
      } else {
        bySource[srcKey].wrong += 1;
        if (!wrongStreakStartByQuestion.has(att.q)) {
          wrongStreakStartByQuestion.set(att.q, att);
        }
      }
      if (att.at) lastAt = att.at;
      latestByQuestion.set(att.q, att);
    }

    const wrong = total - correct;
    const accuracy = total > 0 ? Math.round((correct / total) * 100) : 0;

    const unresolvedWrongIds = [];
    let unresolvedWrongEarliestDayKey = null;

    for (const [qId, latest] of latestByQuestion.entries()) {
      if (!latest.ok) {
        unresolvedWrongIds.push(qId);
        const srcKey = getQuizSourceKey(qId);
        if (bySource[srcKey]) bySource[srcKey].unresolvedWrongCount += 1;
        const streakStart = wrongStreakStartByQuestion.get(qId) || latest;
        let dk = '0000-00-00'; // legacy unknown date -> immediately eligible for review
        if (streakStart.at) {
          const parsedDate = new Date(streakStart.at);
          if (!Number.isNaN(parsedDate.getTime())) {
            dk = getDayKey(parsedDate, dayStartHour);
          }
        }
        if (!unresolvedWrongEarliestDayKey || dk < unresolvedWrongEarliestDayKey) {
          unresolvedWrongEarliestDayKey = dk;
        }
      }
    }

    const last3 = sorted.slice(-3);
    const last3AllOk = last3.length === 3 && last3.every((a) => a.ok === true);

    let status = 'unanswered';
    if (total > 0) {
      if (unresolvedWrongIds.length > 0 || accuracy < 60) {
        status = 'needs_review';
      } else if (accuracy >= 80 && total >= 5 && last3AllOk) {
        status = 'stable';
      } else {
        status = 'almost';
      }
    }

    const suggestedRating =
      status === 'needs_review' ? 1 : status === 'almost' ? 2 : status === 'stable' ? 3 : null;

    let lastDayKey = null;
    if (lastAt) {
      const d = new Date(lastAt);
      if (!Number.isNaN(d.getTime())) {
        lastDayKey = getDayKey(d, dayStartHour);
      }
    }

    // Next-day due date for unresolved wrong attempts (day after wrong dayKey)
    const quizReviewDueOn =
      unresolvedWrongEarliestDayKey && unresolvedWrongEarliestDayKey !== '0000-00-00'
        ? addDays(unresolvedWrongEarliestDayKey, 1)
        : unresolvedWrongEarliestDayKey;

    const officialStats = bySource.official
      ? {
          total: bySource.official.total,
          correct: bySource.official.correct,
          accuracy:
            bySource.official.total > 0
              ? Math.round((bySource.official.correct / bySource.official.total) * 100)
              : 0,
        }
      : null;

    statsMap.set(unitId, {
      unitId,
      total,
      correct,
      wrong,
      accuracy,
      lastAt,
      lastDayKey,
      unresolvedWrongIds,
      unresolvedWrongEarliestDayKey,
      quizReviewDueOn,
      status,
      suggestedRating,
      bySource,
      officialStats,
    });
  }

  return statsMap;
}

/**
 * Count non-deleted quiz attempts answered on `todayKey` (respecting dayStartHour).
 */
export function countQuizAttemptsOnDay(quizAttempts = [], todayKey, dayStartHour = 4) {
  let count = 0;
  for (const att of quizAttempts || []) {
    if (!att || att.deletedAt || !att.at) continue;
    const d = new Date(att.at);
    if (Number.isNaN(d.getTime())) continue;
    if (getDayKey(d, dayStartHour) === todayKey) {
      count += 1;
    }
  }
  return count;
}

/**
 * Extract numeric question numbers from namespaced IDs like "fe-site:108" (never exposes stems).
 */
export function extractFeSiteQuestionNumbers(qIds = []) {
  const nums = [];
  for (const qId of qIds || []) {
    const m = /^fe-site:(\d+)$/.exec(String(qId));
    if (m) nums.push(Number(m[1]));
  }
  return Array.from(new Set(nums)).sort((a, b) => a - b);
}

/**
 * Generic source-aware wrong-question retry info.
 * Sources with retry="ids" produce a safe quiz URL; retry="none" returns count-only labels without question IDs in URL.
 */
export function resolveWrongQuizRetries(unitId, unresolvedWrongIds, settings = {}, pack = null) {
  const bySource = new Map();
  for (const qId of unresolvedWrongIds || []) {
    const src = getQuizSourceKey(qId);
    if (!bySource.has(src)) bySource.set(src, []);
    bySource.get(src).push(qId);
  }
  const results = [];
  for (const [src, ids] of bySource.entries()) {
    const cfg = getQuizSourceConfig(src, pack);
    if (cfg.retry === 'ids' && src === 'fe-site') {
      const href = resolveWrongQuizHref(unitId, ids, settings, pack);
      results.push({
        source: src,
        label: cfg.label,
        count: ids.length,
        retry: 'ids',
        href,
      });
    } else {
      results.push({
        source: src,
        label: cfg.label,
        count: ids.length,
        retry: 'none',
        href: null,
        note: `誤答 ${ids.length}問（${cfg.label}で解き直す）`,
      });
    }
  }
  return results;
}

/**
 * Build a safe quiz URL targeting only the unresolved wrong questions for a unit (`?unit=...&ids=...`).
 */
export function resolveWrongQuizHref(unitId, unresolvedWrongIds, settings = {}, pack = null) {
  const nums = extractFeSiteQuestionNumbers(unresolvedWrongIds);
  if (nums.length === 0) return null;
  const effective = resolveEffectiveLinks(settings?.links, pack);
  const base = sanitizeAllowedHref(effective.quizBase);
  if (!base) return null;
  const sep = base.includes('?') ? '&' : '?';
  return sanitizeAllowedHref(
    `${base}${sep}unit=${encodeURIComponent(unitId)}&ids=${encodeURIComponent(nums.join(','))}`
  );
}

/**
 * Resolve a safe "[図で見る]" visual/animation URL for a unit when a published visual exists.
 * Derives sibling path from pack.defaultLinks.animBase or effective guideBase (https: only).
 */
export function resolveVisualHrefForUnit(unitId, settings = {}, pack = null) {
  // Single source of truth: prefer pack unit's explicit visual link when present (usable2 D-5)
  const unit = pack?.units?.find((u) => u && u.id === unitId) || null;
  const packVisual = Array.isArray(unit?.links)
    ? unit.links.find((l) => l && l.type === 'visual' && typeof l.href === 'string')
    : null;
  if (packVisual) {
    const animBase = sanitizeHttpsHref(pack?.defaultLinks?.animBase);
    let raw = packVisual.href.trim();
    if (raw.startsWith('{animBase}') && animBase) {
      raw = `${animBase.replace(/\/+$/, '')}/${raw.slice('{animBase}'.length).replace(/^\/+/, '')}`;
    }
    const safe = sanitizeHttpsHref(raw);
    if (safe) {
      try {
        const url = new URL(safe);
        url.searchParams.set('from', 'note');
        url.searchParams.set('unit', unitId);
        return sanitizeHttpsHref(url.href);
      } catch {
        return safe;
      }
    }
  }
  if (unit && typeof unit.visualSlug === 'string' && unit.visualSlug.trim()) {
    const slug = unit.visualSlug.trim();
    const animBase = sanitizeHttpsHref(pack?.defaultLinks?.animBase);
    if (animBase) {
      const trimmed = animBase.replace(/\/+$/, '');
      return sanitizeHttpsHref(`${trimmed}/${slug}.html?from=note&unit=${encodeURIComponent(unitId)}`);
    }
    const effective = resolveEffectiveLinks(settings?.links, pack);
    const guideBase = sanitizeHttpsHref(effective.guideBase);
    if (guideBase) {
      try {
        const url = new URL(`anim/${slug}.html`, guideBase);
        url.searchParams.set('from', 'note');
        url.searchParams.set('unit', unitId);
        return sanitizeHttpsHref(url.href);
      } catch {
        // fall through
      }
    }
  }
  const relPath = UNIT_VISUAL_PATHS[unitId];
  if (!relPath) return null;
  const animBase = sanitizeHttpsHref(pack?.defaultLinks?.animBase);
  if (animBase) {
    const trimmed = animBase.replace(/\/+$/, '');
    const file = relPath.replace(/^anim\//, '');
    return sanitizeHttpsHref(`${trimmed}/${file}?from=note&unit=${encodeURIComponent(unitId)}`);
  }
  const effective = resolveEffectiveLinks(settings?.links, pack);
  const guideBase = sanitizeHttpsHref(effective.guideBase);
  if (!guideBase) return null;
  try {
    const url = new URL(relPath, guideBase);
    url.searchParams.set('from', 'note');
    url.searchParams.set('unit', unitId);
    return sanitizeHttpsHref(url.href);
  } catch {
    return null;
  }
}

/**
 * Usable2 P0-2: Single canonical counter for mastered units shared by Map and Record screens.
 * Progress status ("定着") is determined solely by unitProgress.status === 'mastered'.
 */
export function countMastered(snapshot = {}, pack = null) {
  const unitProgress = Array.isArray(snapshot?.unitProgress) ? snapshot.unitProgress : [];
  const packId = pack?.packId || null;
  const validUnitIds =
    pack && Array.isArray(pack.units) ? new Set(pack.units.map((u) => u.id)) : null;

  const masteredIds = new Set();
  for (const up of unitProgress) {
    if (!up || up.deletedAt) continue;
    if (packId && up.packId !== packId) continue;
    if (validUnitIds && !validUnitIds.has(up.unitId)) continue;
    if (up.status === 'mastered') {
      masteredIds.add(up.unitId);
    }
  }
  return masteredIds.size;
}

/**
 * P0-3e: Unified 4-state display status combining self-evaluation (unitProgress) and quizStats.
 * Raw unitProgress and quizAttempts remain strictly separate in storage.
 *
 * - untouched (○): no study and no quiz
 * - learning  (◐): study record exists, or quiz is 'almost'/'stable' without mastered self-eval
 * - reviewing (◎): review due, self-eval is reviewing, or quiz has unresolved wrong / needs_review
 * - mastered  (●): self-eval is mastered AND quiz is stable or unanswered
 *
 * Mismatch case: self-eval is mastered while quiz has wrong answers -> status='reviewing' + mismatchNote.
 */
export function computeUnifiedUnitStatus(progress = null, quizStats = null, { todayKey = null } = {}) {
  const selfStatus = progress?.status || 'untouched';
  const hasStudy =
    selfStatus !== 'untouched' ||
    Boolean(progress?.lastStudiedAt) ||
    (Number(progress?.totalMin) || 0) > 0;
  const quizStatus = quizStats?.status || 'unanswered';
  const hasQuiz = (quizStats?.total || 0) > 0;
  const wrongCount = quizStats?.unresolvedWrongIds?.length || 0;
  const reviewDue = Boolean(
    todayKey &&
      progress?.review?.dueOn &&
      selfStatus !== 'mastered' &&
      progress.review.dueOn <= todayKey
  );

  // Mismatch: self-evaluation is mastered, but quiz indicates needs_review / wrong answers
  if (selfStatus === 'mastered' && (wrongCount > 0 || quizStatus === 'needs_review')) {
    return {
      status: 'reviewing',
      icon: '◎',
      label: '復習中',
      mismatchNote:
        wrongCount > 0
          ? `自己評価は定着・クイズで誤答 ${wrongCount}問`
          : '自己評価は定着・クイズは復習中',
    };
  }

  if (selfStatus === 'mastered' && (quizStatus === 'stable' || quizStatus === 'unanswered')) {
    return { status: 'mastered', icon: '●', label: '定着', mismatchNote: null };
  }

  if (reviewDue || selfStatus === 'reviewing' || wrongCount > 0 || quizStatus === 'needs_review') {
    return { status: 'reviewing', icon: '◎', label: '復習中', mismatchNote: null };
  }

  if (hasStudy || hasQuiz) {
    return { status: 'learning', icon: '◐', label: '学習中', mismatchNote: null };
  }

  return { status: 'untouched', icon: '○', label: '未着手', mismatchNote: null };
}
