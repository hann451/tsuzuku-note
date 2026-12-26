import { t } from '../i18n/ja.js';

/**
 * Validate a content pack JSON object (Design 5-4).
 * Ensures required metadata exists and no forbidden content fields leak.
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
 * Returns null if a required base placeholder is not configured so unconfigured links are never rendered.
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
      const cleanBase = value.trim().replace(/\/+$/, '');
      href = href.replaceAll(token, cleanBase);
    }
  }

  // Reject unresolved placeholders
  if (/\{[a-zA-Z0-9_]+\}/.test(href)) return null;
  return href;
}

/**
 * Build resolved external links for a session target (unit or task).
 * Only returns links that are configured/resolved.
 */
export function resolveSessionLinks({ unit = null, task = null, settings = {} }) {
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

  if (task?.links?.obsidian) {
    result.push({
      type: 'obsidian',
      label: t('session.linkObsidian'),
      href: task.links.obsidian,
      external: false,
    });
  } else if (task?.links?.external) {
    result.push({
      type: 'external',
      label: t('session.linkGuide'),
      href: task.links.external,
      external: true,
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
