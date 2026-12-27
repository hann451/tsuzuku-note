import { resolveTrackLabel } from '../content/loader.js';
import { formatDurationJa } from './daykey.js';
import { getSessionEffectiveMs } from './today.js';
import { t } from '../i18n/ja.js';

function resolveSessionTitle(session, { tasks = [], pack = null, settings = {} }) {
  const ref = session?.ref;
  if (!ref || !ref.type) return null;
  if (ref.type === 'unit') {
    const unit = pack?.units?.find((u) => u.id === ref.id);
    return unit?.title || ref.title || null;
  }
  if (ref.type === 'task') {
    const task = tasks.find((tk) => tk && tk.id === ref.id);
    return task?.title || ref.title || null;
  }
  if (ref.type === 'minline') {
    return settings?.minLine?.label || pack?.defaultMinLine?.label || t('defaults.minLineLabel');
  }
  return ref.title || null;
}

/**
 * Generate Obsidian Daily Note Markdown summary for a given dayKey (Design 1-6).
 * Format:
 * ## 学習ログ 2026-12-26
 * - 試験 45分（単元名） 次：次の一手
 * - 研究 25分
 * - 課題 10分
 * 合計 1時間20分
 */
export function generateDailyMarkdown({
  todayKey,
  sessions = [],
  tasks = [],
  pack = null,
  settings = {},
}) {
  const daySessions = (sessions || [])
    .filter((s) => s && !s.deletedAt && s.dayKey === todayKey)
    .slice()
    .sort((a, b) => {
      const ta = new Date(a.endedAt || a.startedAt || a.createdAt || 0).getTime();
      const tb = new Date(b.endedAt || b.startedAt || b.createdAt || 0).getTime();
      return ta - tb;
    });

  const lines = [t('record.markdownHeading', { dayKey: todayKey })];

  if (daySessions.length === 0) {
    lines.push(t('record.markdownEmpty'));
    lines.push(t('record.markdownTotal', { duration: formatDurationJa(0) }));
    return lines.join('\n');
  }

  const trackOrder = ['exam', 'research', 'assignment'];
  const grouped = new Map();
  for (const s of daySessions) {
    const tr = s.trackId || 'exam';
    if (!grouped.has(tr)) grouped.set(tr, []);
    grouped.get(tr).push(s);
    if (!trackOrder.includes(tr)) trackOrder.push(tr);
  }

  let totalSec = 0;
  let anySubMinute = false;

  for (const tr of trackOrder) {
    const list = grouped.get(tr);
    if (!list || list.length === 0) continue;

    let trackSec = 0;
    let trackHasMs = false;
    const titles = [];
    let latestNextStep = null;

    for (const s of list) {
      const ms = getSessionEffectiveMs(s);
      trackSec += Math.floor(ms / 1000);
      if (ms > 0) trackHasMs = true;

      const title = resolveSessionTitle(s, { tasks, pack, settings });
      if (title && !titles.includes(title)) {
        titles.push(title);
      }
      if (typeof s.nextStep === 'string' && s.nextStep.trim()) {
        latestNextStep = s.nextStep.trim();
      }
    }

    totalSec += trackSec;
    const trackMin = Math.floor(trackSec / 60);
    if (trackMin === 0 && trackHasMs) anySubMinute = true;

    const label = resolveTrackLabel(tr, settings, pack);
    const durStr = trackMin === 0 && trackHasMs ? t('time.underOneMinute') : formatDurationJa(trackMin);
    const titlePart = titles.length > 0 ? `（${titles.join('・')}）` : '';
    const nextPart = latestNextStep ? ` 次：${latestNextStep}` : '';
    lines.push(`- ${label} ${durStr}${titlePart}${nextPart}`);
  }

  const totalMin = Math.floor(totalSec / 60);
  const totalStr =
    totalMin === 0 && anySubMinute ? t('time.underOneMinute') : formatDurationJa(totalMin);
  lines.push(t('record.markdownTotal', { duration: totalStr }));

  return lines.join('\n');
}
