import { t } from '../i18n/ja.js';

const ALLOWED_LINK_PROTOCOLS = new Set(['https:', 'obsidian:']);

/**
 * Validate and normalize an external/app link href.
 * Only `https:` and `obsidian:` schemes are permitted; everything else
 * (including `javascript:`, `data:`, `http:`, control characters) returns null.
 */
export function sanitizeAllowedHref(rawHref) {
  if (typeof rawHref !== 'string') return null;
  const trimmed = rawHref.trim();
  if (!trimmed) return null;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (!ALLOWED_LINK_PROTOCOLS.has(parsed.protocol)) {
    return null;
  }
  if (parsed.protocol === 'https:' && !parsed.hostname) {
    return null;
  }
  return trimmed;
}

/**
 * Validate a link href inside a content pack definition.
 * Allows `{guideBase}` / `{quizBase}` prefix templates as well as literal `https:` / `obsidian:` URLs.
 */
export function isValidPackLinkHref(rawHref) {
  if (typeof rawHref !== 'string') return false;
  const trimmed = rawHref.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return false;

  if (trimmed.startsWith('{guideBase}') || trimmed.startsWith('{quizBase}')) {
    const sample = trimmed
      .replaceAll('{guideBase}', 'https://example.invalid')
      .replaceAll('{quizBase}', 'https://example.invalid');
    if (/\{[a-zA-Z0-9_]+\}/.test(sample)) return false;
    return sanitizeAllowedHref(sample) !== null;
  }

  return sanitizeAllowedHref(trimmed) !== null;
}

/**
 * Validate a content pack JSON object (Design 5-4).
 * Ensures required metadata exists and rejects any link with a disallowed scheme.
 */
export function validatePack(pack) {
  if (!pack || typeof pack !== 'object') {
    throw new Error('Content pack must be an object');
  }
  const required = ['packId', 'version', 'title', 'examName', 'license', 'author'];
  for (const key of required) {
    if (typeof pack[key] !== 'string' || !pack[key].trim()) {
      throw new Error(`Content pack missing required field: ${key}`);
    }
  }
  if (!Array.isArray(pack.subjects) || !Array.isArray(pack.units)) {
    throw new Error('Content pack must include subjects and units arrays');
  }
  if (pack.defaultMinLine?.url != null && pack.defaultMinLine.url !== '') {
    if (!sanitizeAllowedHref(pack.defaultMinLine.url)) {
      throw new Error('Content pack contains disallowed link scheme in defaultMinLine.url');
    }
  }
  for (const unit of pack.units) {
    if (!unit || !Array.isArray(unit.links)) continue;
    for (const link of unit.links) {
      if (!link || !isValidPackLinkHref(link.href)) {
        throw new Error(
          `Content pack contains disallowed link scheme in unit ${unit.id || '(unknown)'}`
        );
      }
    }
  }
  return pack;
}

/**
 * Fetch and validate a content pack from a relative URL.
 */
export async function loadPack(src) {
  const res = await fetch(src, { cache: 'no-cache' });
  if (!res.ok) {
    throw new Error(`Failed to fetch content pack (${res.status}): ${src}`);
  }
  const json = await res.json();
  return validatePack(json);
}

/**
 * Resolve link template placeholders ({guideBase}, {quizBase}) against settings.links.
 * Returns null if a required base placeholder is not configured or the resulting scheme is not https:/obsidian:.
 */
export function resolveLinkHref(templateHref, linksSettings = {}) {
  if (typeof templateHref !== 'string' || !templateHref.trim()) return null;

  let href = templateHref.trim();
  const placeholders = [
    { token: '{guideBase}', value: linksSettings?.guideBase },
    { token: '{quizBase}', value: linksSettings?.quizBase },
  ];

  for (const { token, value } of placeholders) {
    if (href.includes(token)) {
      if (typeof value !== 'string' || !value.trim()) {
        return null;
      }
      const rawBase = value.trim().replace(/\/+$/, '');
      if (href.includes(`${token}?`) && rawBase.includes('?')) {
        href = href.replaceAll(`${token}?`, `${rawBase}&`);
      }
      if (href.includes(`${token}#`) && rawBase.includes('#')) {
        const baseNoHash = rawBase.split('#')[0].replace(/\/+$/, '');
        href = href.replaceAll(`${token}#`, `${baseNoHash}#`);
      }
      href = href.replaceAll(token, rawBase);
    }
  }

  // Reject unresolved placeholders
  if (/\{[a-zA-Z0-9_]+\}/.test(href)) return null;
  return sanitizeAllowedHref(href);
}

/**
 * Resolve the minimal-line external link:
 * 1) settings.minLine.url (supports {quizBase}/{guideBase} templates or https:/obsidian:)
 * 2) pack.defaultMinLine.url
 * 3) fallback to settings.links.quizBase
 */
export function resolveMinLineHref({ settings = {}, pack = null } = {}) {
  const linksSettings = settings?.links || {};
  const fromSettings = resolveLinkHref(settings?.minLine?.url, linksSettings);
  if (fromSettings) return fromSettings;
  const fromPack = resolveLinkHref(pack?.defaultMinLine?.url, linksSettings);
  if (fromPack) return fromPack;
  return sanitizeAllowedHref(linksSettings.quizBase);
}

/**
 * Build resolved external links for a session target (unit, task, or minline).
 * Only returns links that are configured/resolved and pass scheme validation.
 */
export function resolveSessionLinks({
  unit = null,
  task = null,
  minLine = false,
  settings = {},
  pack = null,
}) {
  const result = [];
  const linksSettings = settings?.links || {};

  if (unit && Array.isArray(unit.links)) {
    for (const link of unit.links) {
      const href = resolveLinkHref(link.href, linksSettings);
      if (!href) continue;
      let label = link.label;
      if (link.type === 'quiz') label = t('session.linkQuiz');
      else if (link.type === 'guide') label = t('session.linkGuide');
      else if (link.type === 'video') label = t('session.linkVideo');
      result.push({ type: link.type, label, href, external: true });
    }
  }

  if (minLine) {
    const minHref = resolveMinLineHref({ settings, pack });
    if (minHref) {
      const minLabel =
        settings?.minLine?.label ||
        pack?.defaultMinLine?.label ||
        t('defaults.minLineLabel');
      result.push({
        type: 'minline',
        label: t('session.linkMinLine', { label: minLabel }),
        href: minHref,
        external: minHref.toLowerCase().startsWith('https:'),
      });
    }
  }

  const safeObsidian = sanitizeAllowedHref(task?.links?.obsidian);
  const safeExternal = sanitizeAllowedHref(task?.links?.external);

  if (safeObsidian) {
    result.push({
      type: 'obsidian',
      label: t('session.linkObsidian'),
      href: safeObsidian,
      external: safeObsidian.toLowerCase().startsWith('https:'),
    });
  } else if (safeExternal) {
    result.push({
      type: 'external',
      label: t('session.linkGuide'),
      href: safeExternal,
      external: safeExternal.toLowerCase().startsWith('https:'),
    });
  } else if (linksSettings.obsidianVault && task?.title) {
    const vault = encodeURIComponent(linksSettings.obsidianVault);
    const file = encodeURIComponent(task.title);
    result.push({
      type: 'obsidian',
      label: t('session.linkObsidian'),
      href: `obsidian://open?vault=${vault}&file=${file}`,
      external: false,
    });
  }

  return result;
}

/**
 * Resolve track display label without hardcoding any exam name in engine code.
 */
export function resolveTrackLabel(trackId, settings = {}, pack = null) {
  const track = settings?.tracks?.find((tr) => tr.id === trackId);
  if (trackId === 'exam' || track?.kind === 'exam') {
    if (track?.label && track.label.trim()) return track.label.trim();
    if (pack?.shortName && pack.shortName.trim()) return pack.shortName.trim();
    if (pack?.examName && pack.examName.trim()) return pack.examName.trim();
    return t('tracks.examFallback');
  }
  if (track?.label && track.label.trim()) return track.label.trim();
  if (trackId === 'research') return t('tracks.research');
  if (trackId === 'assignment') return t('tracks.assignment');
  return trackId || '';
}

/**
 * Resolve the unit map tab label from the loaded pack's tabLabel.
 * Falls back to '単元' when no pack is loaded or tabLabel is missing.
 */
export function resolveMapTabLabel(pack = null, settings = {}) {
  const track = settings?.tracks?.find((tr) => tr.id === 'exam');
  if (track?.label && track.label.trim()) return track.label.trim();
  if (pack?.tabLabel && pack.tabLabel.trim()) return pack.tabLabel.trim();
  return t('nav.mapFallback');
}
