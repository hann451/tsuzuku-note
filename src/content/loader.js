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
 * Validate and normalize an HTTPS-only URL (used for pack defaultLinks).
 * Only `https:` with a non-empty hostname is permitted.
 */
export function sanitizeHttpsHref(rawHref) {
  const safe = sanitizeAllowedHref(rawHref);
  if (!safe) return null;
  try {
    const parsed = new URL(safe);
    return parsed.protocol === 'https:' ? safe : null;
  } catch {
    return null;
  }
}

/**
 * Validate a link href inside a content pack definition.
 * Allows `{guideBase}` / `{quizBase}` prefix templates as well as literal `https:` / `obsidian:` URLs.
 */
export function isValidPackLinkHref(rawHref) {
  if (typeof rawHref !== 'string') return false;
  const trimmed = rawHref.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return false;

  if (
    trimmed.startsWith('{guideBase}') ||
    trimmed.startsWith('{quizBase}') ||
    trimmed.startsWith('{animBase}')
  ) {
    const sample = trimmed
      .replaceAll('{guideBase}', 'https://example.invalid')
      .replaceAll('{quizBase}', 'https://example.invalid')
      .replaceAll('{animBase}', 'https://example.invalid/');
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
  if (pack.defaultLinks != null) {
    if (typeof pack.defaultLinks !== 'object' || Array.isArray(pack.defaultLinks)) {
      throw new Error('Content pack defaultLinks must be an object');
    }
    for (const [key, rawUrl] of Object.entries(pack.defaultLinks)) {
      if (rawUrl == null || rawUrl === '') continue;
      if (!sanitizeHttpsHref(rawUrl)) {
        throw new Error(
          `Content pack contains disallowed link scheme in defaultLinks.${key}`
        );
      }
    }
  }
  if (pack.officialResources != null) {
    if (typeof pack.officialResources !== 'object' || Array.isArray(pack.officialResources)) {
      throw new Error('Content pack officialResources must be an object');
    }
    const pubUrl = pack.officialResources.publicExamUrl;
    if (pubUrl != null && pubUrl !== '') {
      if (!sanitizeHttpsHref(pubUrl)) {
        throw new Error(
          'Content pack contains disallowed link scheme in officialResources.publicExamUrl'
        );
      }
    }
    if (pack.officialResources.secondary != null) {
      if (
        typeof pack.officialResources.secondary !== 'object' ||
        Array.isArray(pack.officialResources.secondary)
      ) {
        throw new Error('Content pack officialResources.secondary must be an object');
      }
      const secUrl = pack.officialResources.secondary.url;
      if (secUrl != null && secUrl !== '') {
        if (!sanitizeHttpsHref(secUrl)) {
          throw new Error(
            'Content pack contains disallowed link scheme in officialResources.secondary.url'
          );
        }
      }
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
 * Resolve effective base link URLs with priority:
 * settings.links (user-configured) > pack.defaultLinks (https: only).
 */
export function resolveEffectiveLinks(linksSettings = {}, pack = null) {
  const userLinks = linksSettings && typeof linksSettings === 'object' ? linksSettings : {};
  const packDefaults =
    pack?.defaultLinks && typeof pack.defaultLinks === 'object' ? pack.defaultLinks : {};

  const guideBase =
    sanitizeAllowedHref(userLinks.guideBase) ||
    sanitizeHttpsHref(packDefaults.guideBase) ||
    null;
  const quizBase =
    sanitizeAllowedHref(userLinks.quizBase) ||
    sanitizeHttpsHref(packDefaults.quizBase) ||
    null;
  const animBase =
    sanitizeAllowedHref(userLinks.animBase) ||
    sanitizeHttpsHref(packDefaults.animBase) ||
    null;

  return {
    ...userLinks,
    guideBase,
    quizBase,
    animBase,
  };
}

/**
 * Resolve link template placeholders ({guideBase}, {quizBase}) against settings.links
 * with fallback to pack.defaultLinks (https: only).
 * Returns null if a required base placeholder is not configured or the resulting scheme is not https:/obsidian:.
 */
export function resolveLinkHref(templateHref, linksSettings = {}, pack = null) {
  if (typeof templateHref !== 'string' || !templateHref.trim()) return null;

  let href = templateHref.trim();
  const effectiveLinks = resolveEffectiveLinks(linksSettings, pack);
  const placeholders = [
    { token: '{guideBase}', value: effectiveLinks.guideBase },
    { token: '{quizBase}', value: effectiveLinks.quizBase },
    { token: '{animBase}', value: effectiveLinks.animBase },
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
 * Resolve the official exam resource URL (https: only) & label (P0-3),
 * plus optional secondary resource (e.g. excerpt public exam for round 2).
 * Priority: settings.links.officialExamUrl > pack.officialResources.publicExamUrl.
 */
export function resolveOfficialExamResource({ settings = {}, pack = null } = {}) {
  const userUrl = sanitizeHttpsHref(settings?.links?.officialExamUrl);
  const packUrl = sanitizeHttpsHref(pack?.officialResources?.publicExamUrl);
  const label =
    typeof pack?.officialResources?.label === 'string' && pack.officialResources.label.trim()
      ? pack.officialResources.label.trim()
      : 'IPA公開問題（サンプル問題セット）';
  const secUrl = sanitizeHttpsHref(pack?.officialResources?.secondary?.url);
  const secLabel =
    typeof pack?.officialResources?.secondary?.label === 'string' &&
    pack.officialResources.secondary.label.trim()
      ? pack.officialResources.secondary.label.trim()
      : 'IPA公開問題（令和7年度・抜粋）';
  return {
    url: userUrl || packUrl || null,
    label,
    secondary: secUrl ? { url: secUrl, label: secLabel } : null,
  };
}

/**
 * Resolve the minimal-line external link:
 * 1) settings.minLine.url (supports {quizBase}/{guideBase} templates or https:/obsidian:)
 * 2) pack.defaultMinLine.url
 * 3) settings.links.quizBase
 * 4) pack.defaultLinks.quizBase (https: only)
 */
export function resolveMinLineHref({ settings = {}, pack = null } = {}) {
  const effectiveLinks = resolveEffectiveLinks(settings?.links, pack);
  const fromSettings = resolveLinkHref(settings?.minLine?.url, effectiveLinks);
  if (fromSettings) return fromSettings;
  const fromPack = resolveLinkHref(pack?.defaultMinLine?.url, effectiveLinks);
  if (fromPack) return fromPack;
  return sanitizeAllowedHref(effectiveLinks.quizBase);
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
  const effectiveLinks = resolveEffectiveLinks(linksSettings, pack);

  if (unit && Array.isArray(unit.links)) {
    for (const link of unit.links) {
      const href = resolveLinkHref(link.href, effectiveLinks);
      if (!href) continue;
      let label = typeof link.label === 'string' && link.label.trim() ? link.label.trim() : '';
      if (!label) {
        if (link.type === 'quiz') label = t('session.linkQuiz');
        else if (link.type === 'guide') label = t('session.linkGuide');
        else if (link.type === 'video') label = t('session.linkVideo');
      }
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
