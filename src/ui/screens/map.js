import {
  resolveEffectiveLinks,
  resolveLinkHref,
  resolveTrackLabel,
  sanitizeAllowedHref,
} from '../../content/loader.js';
import {
  addDays,
  diffDays,
  formatDurationJa,
  formatLocalISO,
  formatShortDateJa,
  getCalendarDayKey,
  getDayKey,
} from '../../domain/daykey.js';
import {
  computeQuizStatsByUnit,
  countMastered,
  extractFeSiteQuestionNumbers,
  resolveVisualHrefForUnit,
  resolveWrongQuizRetries,
} from '../../domain/quiz.js';
import {
  computeUnitCoverage,
  computeUnitDisplayScore,
  isNoQuizUnit,
  isUnitPassed,
} from '../../domain/mastery.js';
import {
  shouldShowQuizImportBanner,
  tryImportQuizFromClipboardOrFallback,
} from '../../domain/quizBridge.js';
import { computeReviewQueue, REVIEW_INTERVALS } from '../../domain/review.js';
import { buildSessionUnitQuizHref } from '../../domain/session.js';
import { pickNextAction } from '../../domain/today.js';
import { t } from '../../i18n/ja.js';
import { createIcon, createUnitStatusIcon } from '../icon.js';
import { openQuizImportSheet } from '../components/quiz-import.js';
import { createSegmented } from '../components/segmented.js';
import { openSheet } from '../components/sheet.js';
import { showToast } from '../components/toast.js';

let selectedUnitId = null;
const prevStatusByUnit = new Map();

function isSplitLayout() {
  return globalThis.matchMedia?.('(min-width: 600px)')?.matches ?? false;
}

function formatLastStudied(iso, todayKey, dayStartHour) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const dk = getDayKey(d, dayStartHour);
  const delta = diffDays(dk, todayKey);
  if (delta <= 0) return t('time.todayWord');
  if (delta === 1) return t('time.yesterdayWord');
  return t('time.daysAgo', { days: delta });
}

function withNoteBack(rawHref) {
  try {
    const u = new URL(rawHref);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return rawHref;
    u.searchParams.set('from', 'note');
    if (typeof window !== 'undefined' && /^https?:|^file:/.test(window.location.href)) {
      u.searchParams.set('back', window.location.href);
    }
    return u.href;
  } catch {
    return rawHref;
  }
}

/**
 * Usable2 M-5: Compact list row inside collapsed field <details> (max 3 subtitle items, no quiz-status-pill).
 */
function buildUnitRowElement({
  unit,
  progress,
  quizStats = null,
  quizAttempts = [],
  pack = null,
  inReviewQueue = false,
  todayKey,
  dayStartHour,
  isSelected,
  onSelect,
}) {
  const status = progress?.status || 'untouched';
  const statusLabel = t(`detail.unitStatus.${status}`);

  const li = document.createElement('li');
  li.className = 'row-item';
  if (isSelected) {
    li.classList.add('is-selected-row');
    li.setAttribute('aria-current', 'true');
  }

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'row-body row-body--no-check pressable pressable-surface';

  const main = document.createElement('span');
  main.className = 'row-main';

  const statusIconWrap = document.createElement('span');
  statusIconWrap.className = 'unit-status-icon-wrap';
  statusIconWrap.appendChild(createUnitStatusIcon(status, { ariaLabel: statusLabel }));
  main.appendChild(statusIconWrap);

  const textWrap = document.createElement('span');
  textWrap.className = 'row-text';

  const titleEl = document.createElement('span');
  titleEl.className = 'row-title';
  titleEl.textContent = unit.title;
  textWrap.appendChild(titleEl);

  // Max 3 elements: 状態 · 正解 2/3 · 3日前 (unified exact unit-question population)
  const subParts = [statusLabel];
  const displayScore = computeUnitDisplayScore(unit.id, {
    progress,
    quizAttempts,
    quizStats,
    pack,
  });
  if (displayScore) {
    subParts.push(displayScore.label);
  }
  const lastWhen = formatLastStudied(progress?.lastStudiedAt, todayKey, dayStartHour);
  if (lastWhen) {
    subParts.push(lastWhen);
  }
  const subEl = document.createElement('span');
  subEl.className = 'row-subtitle tabular';
  const subTxt = document.createElement('span');
  subTxt.className = 'row-subtitle-text';
  subTxt.textContent = subParts.slice(0, 3).join(' · ');
  subEl.appendChild(subTxt);
  textWrap.appendChild(subEl);

  main.appendChild(textWrap);
  btn.appendChild(main);

  const meta = document.createElement('span');
  meta.className = 'row-meta';
  if (inReviewQueue) {
    const dot = document.createElement('span');
    dot.className = 'map-row-review-dot';
    dot.setAttribute('aria-label', '今日の復習');
    meta.appendChild(dot);
  }
  meta.appendChild(createIcon('chevron-right', { size: 16, className: 'icon row-chevron' }));
  btn.appendChild(meta);

  btn.addEventListener('click', () => onSelect(unit));
  li.appendChild(btn);
  return li;
}

function createStartUnitButton({ unit, pack, onStartSession, closeSheet = null }) {
  const startBtn = document.createElement('button');
  startBtn.type = 'button';
  startBtn.className = 'btn btn-primary btn-lg pressable';
  startBtn.textContent = `▶ ${t('map.startUnit')}`;
  startBtn.addEventListener('click', () => {
    if (closeSheet) closeSheet('start');
    onStartSession({
      trackId: 'exam',
      ref: { type: 'unit', id: unit.id, packId: pack.packId, title: unit.title },
      prevPosition: null,
    });
  });
  return startBtn;
}

/**
 * Usable2 D-1..D-4: Unit Detail reduced to 4 clean blocks:
 * 1. Single status line (omitting empty values)
 * 2. Single black CTA [▶ この単元で始める]
 * 3. Outline action links (max 3: [動きで見る] [読む（解説）] [解く（クイズ） / 間違えたN問を解く]; omit quiz if quiz==='none')
 * 4. Collapsed <details> "状態を手で変える" with 4-choice segmented + Undo toast
 */
function createUnitDetailContent({
  unit,
  progress,
  quizStats = null,
  pack,
  settings,
  todayKey,
  store,
  onStartSession,
  onRefresh,
  closeSheet = null,
  includeStartButton = true,
}) {
  const wrap = document.createElement('div');
  wrap.className = 'sheet-actions-col';
  wrap.style.gap = '16px';

  const currentStatus = progress?.status || 'untouched';
  const statusLabel = t(`detail.unitStatus.${currentStatus}`);

  const currentQuizAttempts = store.snapshot().quizAttempts || [];
  // Block 1: Single factual status line (omit missing values; unified exact unit-question population)
  const lineParts = [statusLabel];
  const displayScore = computeUnitDisplayScore(unit.id, {
    progress,
    quizAttempts: currentQuizAttempts,
    quizStats,
    pack,
  });
  if (displayScore) {
    lineParts.push(displayScore.label);
  }
  const wrongCount = quizStats?.unresolvedWrongIds?.length || 0;
  if (wrongCount > 0) {
    const earliest = quizStats.unresolvedWrongEarliestDayKey;
    const isSameDayOnly =
      typeof earliest === 'string' && earliest !== '0000-00-00' && earliest >= todayKey;
    lineParts.push(
      isSameDayOnly
        ? `誤答 ${wrongCount}問（明日の復習に入ります）`
        : `誤答 ${wrongCount}問`
    );
  }
  if (progress?.review?.dueOn && currentStatus !== 'mastered') {
    lineParts.push(`次の復習 ${formatShortDateJa(progress.review.dueOn)}`);
  }
  if ((progress?.totalMin || 0) > 0) {
    lineParts.push(`合計 ${formatDurationJa(progress.totalMin)}`);
  }

  const statusLine = document.createElement('p');
  statusLine.className = 'unit-detail-summary-line tabular';
  statusLine.textContent = lineParts.join(' · ');
  wrap.appendChild(statusLine);

  // Swarm #5: Honest pass criteria wording ("全N問中K問正解で通過") for unpassed units
  if (!isNoQuizUnit(unit, { pack }) && !isUnitPassed(progress)) {
    const cov = computeUnitCoverage(unit.id, currentQuizAttempts, {
      pack,
      cycleStartedAt: progress?.passCycle?.startedAt || null,
    });
    if (cov.total > 0) {
      const passNote = document.createElement('p');
      passNote.className = 't-footnote';
      passNote.textContent = t('session.passConditionUnpassed', {
        n: cov.total,
        required: cov.requiredCorrect,
        answered: cov.answered,
        correct: cov.correct,
      });
      wrap.appendChild(passNote);
    }
  }

  // Audit2 P1-4: Show "分かったこと：{keyPoint}" on unit detail sheet
  if (unit?.keyPoint) {
    const kpEl = document.createElement('p');
    kpEl.className = 'unit-detail-keypoint';
    kpEl.textContent = `分かったこと：${unit.keyPoint}`;
    wrap.appendChild(kpEl);
  }

  // Block 2: Sole black primary CTA (when rendered inline on desktop split pane)
  if (includeStartButton) {
    wrap.appendChild(
      createStartUnitButton({
        unit,
        pack,
        onStartSession,
        closeSheet,
      })
    );
  }

  // Audit2 P1-2 & P1-8: Unified order [動きで見る] → [読む（解説）] → [解く（クイズ） / 間違えたN問を解く]
  const linksSettings = settings?.links || {};
  const effectiveLinks = resolveEffectiveLinks(linksSettings, pack);
  const actionLinks = [];

  const visualHref = resolveVisualHrefForUnit(unit.id, settings, pack);
  if (visualHref) {
    actionLinks.push({ type: 'visual', label: '動きで見る', href: withNoteBack(visualHref) });
  }

  const guideUnitLink = (unit.links || []).find((l) => l.type === 'guide');
  if (guideUnitLink) {
    const gHref = resolveLinkHref(guideUnitLink.href, linksSettings, pack);
    if (gHref) {
      actionLinks.push({ type: 'guide', label: '読む（解説）', href: withNoteBack(gHref) });
    }
  }

  // D-2 & D-3: Omit quiz button completely when unit.quiz === 'none'.
  // When wrongCount > 0 with retryable fe-site IDs, REPLACE [解く（クイズ）] with [間違えたN問を解く].
  if (unit.quiz !== 'none') {
    let addedWrongRetry = false;
    if (wrongCount > 0) {
      const retries = resolveWrongQuizRetries(unit.id, quizStats.unresolvedWrongIds, settings, pack);
      const feRetry = retries.find((r) => r.retry === 'ids' && r.href);
      if (feRetry) {
        const nums = extractFeSiteQuestionNumbers(quizStats.unresolvedWrongIds);
        actionLinks.push({
          type: 'quiz',
          label: `間違えた${nums.length}問を解く`,
          href: withNoteBack(feRetry.href),
        });
        addedWrongRetry = true;
      }
    }
    if (!addedWrongRetry) {
      const backUrl =
        typeof window !== 'undefined' && /^https?:|^file:/.test(window.location.href)
          ? window.location.href
          : null;
      if (!isUnitPassed(progress)) {
        const unitQuiz = buildSessionUnitQuizHref({
          quizBase: effectiveLinks.quizBase,
          unitId: unit.id,
          unitProgress: progress,
          quizAttempts: currentQuizAttempts,
          pack,
          backUrl,
        });
        if (unitQuiz.href) {
          actionLinks.push({ type: 'quiz', label: '解く（クイズ）', href: unitQuiz.href });
        }
      } else {
        const quizBase = sanitizeAllowedHref(effectiveLinks.quizBase);
        if (quizBase) {
          try {
            const qu = new URL(quizBase);
            qu.searchParams.set('unit', unit.id);
            qu.searchParams.set('n', 'all');
            qu.searchParams.set('from', 'note');
            if (backUrl) {
              qu.searchParams.set('back', backUrl);
            }
            actionLinks.push({ type: 'quiz', label: '解く（クイズ）', href: qu.href });
          } catch {
            // ignore
          }
        }
      }
    }
  }

  // Personal private-links.json entries (stored locally only)
  const privateEntries = settings?.privateLinks?.[unit.id];
  if (Array.isArray(privateEntries)) {
    for (const pl of privateEntries) {
      const safePl = sanitizeAllowedHref(pl?.href);
      if (safePl) actionLinks.push({ type: 'private', label: pl.label || '解説書', href: safePl });
    }
  }

  if (actionLinks.length > 0) {
    const linkList = document.createElement('div');
    linkList.className = 'unit-links-row';
    for (const link of actionLinks) {
      const safeHref = sanitizeAllowedHref(link.href);
      if (!safeHref) continue;
      const a = document.createElement('a');
      a.className = 'session-link-btn pressable pressable-surface';
      a.href = safeHref;
      if (link.type === 'private') {
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
      }
      if (link.type === 'quiz') {
        a.addEventListener('click', () => {
          store.putMeta({ lastQuizOpenedAt: formatLocalISO(new Date()) }).catch(() => {});
        });
      }
      a.append(
        document.createTextNode(link.label),
        createIcon('arrow-up-right', { size: 15 })
      );
      linkList.appendChild(a);
    }
    wrap.appendChild(linkList);
  }

  if (isNoQuizUnit(unit, { pack })) {
    const noQuizNote = document.createElement('p');
    noQuizNote.className = 't-footnote';
    noQuizNote.textContent = t('map.noQuizNote');
    wrap.appendChild(noQuizNote);
  }

  // Block 4 (D-4): Collapsed <details> "状態を手で変える" + Undo toast
  const statusDetails = document.createElement('details');
  statusDetails.className = 'collapse-details';
  const statusSummary = document.createElement('summary');
  statusSummary.className = 'collapse-summary pressable';
  statusSummary.textContent = '状態を手で変える';
  statusDetails.appendChild(statusSummary);

  const statusSegWrap = document.createElement('div');
  statusSegWrap.style.marginTop = '8px';
  const unitPassed = isUnitPassed(progress);
  const statusSeg = createSegmented({
    ariaLabel: t('detail.statusLabel'),
    value: currentStatus,
    options: getManualStatusOptions(progress),
    onChange: async (nextStatus) => {
      if (!unitPassed && (nextStatus === 'reviewing' || nextStatus === 'mastered')) {
        return;
      }
      const nowIso = formatLocalISO(new Date());
      const progressId = `${pack.packId}:${unit.id}`;
      const prevRecord = progress ? { ...progress } : null;
      let nextReview = progress?.review || null;
      if (nextStatus === 'untouched') {
        nextReview = null;
      } else if (nextStatus === 'mastered') {
        nextReview = {
          ...(progress?.review || {}),
          stage: REVIEW_INTERVALS.length - 1,
          dueOn: null,
          lastRating: progress?.review?.lastRating ?? 3,
          source: 'self',
        };
      } else if (nextStatus === 'reviewing') {
        if (!nextReview || !nextReview.dueOn) {
          nextReview = {
            ...(progress?.review || {}),
            stage: nextReview?.stage ?? 0,
            dueOn: addDays(todayKey, REVIEW_INTERVALS[0]),
            lastRating: nextReview?.lastRating ?? null,
            source: 'self',
          };
        }
      }

      await store.put('unitProgress', {
        ...(progress || {}),
        id: progressId,
        packId: pack.packId,
        unitId: unit.id,
        ...(progress?.demo === true ? { demo: true } : {}),
        status: nextStatus,
        passed: Boolean(progress?.passed),
        review: nextReview,
        lastStudiedAt: progress?.lastStudiedAt || null,
        totalMin: progress?.totalMin || 0,
        updatedAt: nowIso,
        deletedAt: null,
      });

      if (closeSheet) closeSheet('status');
      onRefresh();

      showToast(t('map.statusUpdated', { status: t(`detail.unitStatus.${nextStatus}`) }), {
        actionLabel: t('today.toastUndo'),
        durationMs: 5000,
        onAction: async () => {
          if (prevRecord) {
            await store.put('unitProgress', {
              ...prevRecord,
              updatedAt: formatLocalISO(new Date()),
            });
          } else {
            await store.remove('unitProgress', progressId);
          }
          onRefresh();
        },
      });
    },
  });
  statusSegWrap.appendChild(statusSeg.el);
  const manualNote = document.createElement('p');
  manualNote.className = 't-footnote manual-status-note';
  manualNote.textContent = unitPassed ? t('map.manualStatusNote') : t('map.manualStatusNoteUnpassed');
  statusSegWrap.appendChild(manualNote);
  statusDetails.appendChild(statusSegWrap);
  wrap.appendChild(statusDetails);

  return wrap;
}

/**
 * Build manual status segmented options for Map detail sheet.
 * Unpassed units disable "復習中" and "定着" so manual overrides cannot create
 * states that startup normalization reverts back to "学習中".
 */
export function getManualStatusOptions(progress) {
  const passed = isUnitPassed(progress);
  return [
    { value: 'untouched', label: t('detail.unitStatus.untouched'), disabled: false },
    { value: 'learning', label: t('detail.unitStatus.learning'), disabled: false },
    { value: 'reviewing', label: t('detail.unitStatus.reviewing'), disabled: !passed },
    { value: 'mastered', label: t('detail.unitStatus.mastered'), disabled: !passed },
  ];
}

/**
 * Usable2 M-6: Review queue sheet sorted nearest dueOn first (matches Today tab order).
 */
export function openReviewQueueSheet({ reviewQueue, unitById, pack, onStartSession }) {
  const sorted = (reviewQueue || []).slice().sort((a, b) => {
    const da = a.dueOn || '0000-00-00';
    const db = b.dueOn || '0000-00-00';
    if (da !== db) return db > da ? 1 : -1;
    return a.unitId < b.unitId ? -1 : a.unitId > b.unitId ? 1 : 0;
  });

  openSheet({
    title: `今日の復習（${sorted.length}）`,
    content: ({ close }) => {
      if (sorted.length === 0) {
        const p = document.createElement('p');
        p.className = 't-subhead';
        p.textContent = '今日の復習はありません';
        return p;
      }
      const ul = document.createElement('ul');
      ul.className = 'row-list';
      for (const rq of sorted) {
        const unit = unitById.get(rq.unitId);
        if (!unit) continue;

        const reasonParts = [];
        const reasons = Array.isArray(rq.reasons) ? rq.reasons : ['due'];
        if (reasons.includes('quiz_wrong') && rq.quizWrongCount > 0) {
          reasonParts.push(`誤答 ${rq.quizWrongCount}問`);
        }
        if (reasons.includes('due')) {
          reasonParts.push(`${(rq.stage ?? 0) + 1}回目の復習`);
        }

        const li = document.createElement('li');
        li.className = 'action-row';
        const top = document.createElement('div');
        top.className = 'action-row-top action-row-top--no-check';

        const body = document.createElement('div');
        body.className = 'action-row-body action-row-body--static action-row-body--no-check';
        const txt = document.createElement('span');
        txt.className = 'row-text';
        const tt = document.createElement('span');
        tt.className = 'row-title';
        tt.textContent = unit.title;
        const sb = document.createElement('span');
        sb.className = 'row-subtitle tabular';
        sb.textContent = reasonParts.join(' · ');
        txt.append(tt, sb);
        body.appendChild(txt);

        const startBtn = document.createElement('button');
        startBtn.type = 'button';
        startBtn.className = 'btn btn-secondary btn-sm pressable';
        startBtn.textContent = t('today.startBtn');
        startBtn.addEventListener('click', () => {
          close('start');
          onStartSession({
            trackId: 'exam',
            ref: { type: 'unit', id: unit.id, packId: pack.packId, title: unit.title },
            prevPosition: null,
          });
        });

        top.append(body, startBtn);
        li.appendChild(top);
        ul.appendChild(li);
      }
      return ul;
    },
  });
}

/**
 * Render Unit Map tab screen (Usable2 P0-2, P0-6, M-1..M-6, D-1..D-4, Q-11).
 */
export function renderMapScreen(
  container,
  { store, pack, onStartSession, onNavigate, onRefresh }
) {
  const snap = store.snapshot();
  const {
    unitProgress = [],
    quizAttempts = [],
    settings = {},
    meta = {},
    sessions = [],
    tasks = [],
    todos = [],
    dayLogs = [],
    activeSession = null,
  } = snap;
  const now = new Date();
  const dayStartHour = settings?.dayStartHour ?? 4;
  const todayKey = getDayKey(now, dayStartHour);
  const calendarDayKey = getCalendarDayKey(now);

  // Header
  const header = document.createElement('header');
  header.className = 'screen-header';
  const h1 = document.createElement('h1');
  h1.className = 't-title2';
  h1.textContent = pack?.examName || resolveTrackLabel('exam', settings, pack);
  header.appendChild(h1);
  container.appendChild(header);

  if (!pack || !Array.isArray(pack.units) || pack.units.length === 0) {
    const card = document.createElement('div');
    card.className = 'state-card';
    const p = document.createElement('p');
    p.className = 'state-card-text';
    p.textContent = t('map.noPackTitle');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-primary btn-sm pressable';
    btn.textContent = t('map.noPackAction');
    btn.addEventListener('click', () => onNavigate('/settings'));
    card.append(p, btn);
    container.appendChild(card);
    return { destroy() {} };
  }

  // P1-5 B: Fallback quiz import banner when returning within 2 hours with 0 auto-synced results
  if (shouldShowQuizImportBanner({ meta, quizAttempts, nowMs: now.getTime() })) {
    const pasteBtn = document.createElement('button');
    pasteBtn.type = 'button';
    pasteBtn.className = 'map-quiz-paste-banner pressable';
    pasteBtn.textContent = t('today.quizImportBannerBtn');
    pasteBtn.addEventListener('click', async () => {
      const res = await tryImportQuizFromClipboardOrFallback({
        store,
        pack,
        dayStartHour,
        onFallbackSheet: () => {
          openQuizImportSheet({
            store,
            pack,
            onImported: () => onRefresh(),
          });
        },
      });
      if (res.imported) {
        showToast(t('quiz.toastImported', { added: res.added, skipped: res.skipped }));
        onRefresh();
      }
    });
    container.appendChild(pasteBtn);
  }

  const progressByUnit = new Map();
  for (const up of unitProgress) {
    if (!up || up.deletedAt) continue;
    if (up.packId === pack.packId) {
      progressByUnit.set(up.unitId, up);
    }
  }

  const unitById = new Map(pack.units.map((u) => [u.id, u]));
  const validUnitIds = new Set(pack.units.map((u) => u.id));
  const quizStatsByUnit = computeQuizStatsByUnit(quizAttempts, { dayStartHour, pack });
  const reviewQueue = computeReviewQueue(unitProgress, todayKey, pack.packId, {
    quizAttempts,
    dayStartHour,
    validUnitIds,
  });
  const reviewQueueSet = new Set(reviewQueue.map((rq) => rq.unitId));

  // M-4: Highlight next-action unit (at most 1 cell)
  const dayLog = dayLogs.find((d) => d && !d.deletedAt && d.id === todayKey) || null;
  const nextAction = pickNextAction(
    {
      activeSession,
      sessions,
      tasks,
      todos,
      unitProgress,
      quizAttempts,
      pack,
      dayLog,
      settings,
      todayKey,
      deadlineDayKey: calendarDayKey,
    },
    now
  );
  const nextActionUnitId = nextAction.primary?.unitId || null;

  // M-2 & P0-2: 1-line summary (定着 N / 55 · 今日の復習 M ›) + compact 1-line legend (total <= 72px)
  const masteredCount = countMastered(snap, pack);
  const totalUnits = pack.units.length;

  const summaryWrap = document.createElement('div');
  summaryWrap.className = 'map-compact-head';

  const summaryLine = document.createElement('div');
  summaryLine.className = 'map-summary-line t-headline tabular';

  const masteredSpan = document.createElement('span');
  masteredSpan.textContent = `定着 ${masteredCount} / ${totalUnits}`;
  const dotSep = document.createElement('span');
  dotSep.className = 'map-summary-sep';
  dotSep.setAttribute('aria-hidden', 'true');
  dotSep.textContent = ' · ';

  const reviewBtn = document.createElement('button');
  reviewBtn.type = 'button';
  reviewBtn.className = 'map-review-trigger pressable tabular';
  reviewBtn.textContent = `今日の復習 ${reviewQueue.length} ›`;
  reviewBtn.addEventListener('click', () => {
    openReviewQueueSheet({
      reviewQueue,
      unitById,
      pack,
      onStartSession,
    });
  });

  summaryLine.append(masteredSpan, dotSep, reviewBtn);

  const legend = document.createElement('div');
  legend.className = 'map-legend';
  legend.setAttribute('aria-hidden', 'true');
  const legendItems = [
    { cls: 'untouched', label: '未着手' },
    { cls: 'learning', label: '学習中' },
    { cls: 'reviewing', label: '復習中' },
    { cls: 'mastered', label: '定着' },
    { cls: 'dot', label: '今日の復習' },
  ];
  for (const item of legendItems) {
    const sp = document.createElement('span');
    sp.className = 'map-legend-item';
    const sw = document.createElement('span');
    sw.className = `map-legend-swatch map-legend-swatch--${item.cls}`;
    sp.append(sw, document.createTextNode(item.label));
    legend.appendChild(sp);
  }

  summaryWrap.append(summaryLine, legend);
  container.appendChild(summaryWrap);

  const subjectOrder = new Map((pack.subjects || []).map((s, idx) => [s.id, idx]));
  const allUnits = pack.units.slice().sort((a, b) => {
    const sa = subjectOrder.get(a.subject) ?? 99;
    const sb = subjectOrder.get(b.subject) ?? 99;
    if (sa !== sb) return sa - sb;
    return (a.order ?? 0) - (b.order ?? 0);
  });

  let selectedUnit = allUnits.find((u) => u.id === selectedUnitId) || null;
  if (!selectedUnit && isSplitLayout() && allUnits.length > 0) {
    selectedUnit =
      (nextActionUnitId ? unitById.get(nextActionUnitId) : null) ||
      (reviewQueue[0] ? unitById.get(reviewQueue[0].unitId) : null) ||
      allUnits[0];
    selectedUnitId = selectedUnit?.id || null;
  }

  const split = document.createElement('div');
  split.className = 'split-layout split-layout--map';

  const listPane = document.createElement('div');
  listPane.className = 'split-list';

  const detailPane = document.createElement('aside');
  detailPane.className = 'split-detail';

  function handleSelectUnit(unit) {
    selectedUnitId = unit.id;
    if (isSplitLayout()) {
      onRefresh();
      return;
    }
    openSheet({
      title: unit.title,
      content: ({ close }) =>
        createUnitDetailContent({
          unit,
          progress: progressByUnit.get(unit.id) || null,
          quizStats: quizStatsByUnit.get(unit.id) || null,
          pack,
          settings,
          todayKey,
          store,
          onStartSession,
          onRefresh,
          closeSheet: close,
          includeStartButton: false,
        }),
      footer: ({ close }) =>
        createStartUnitButton({
          unit,
          pack,
          onStartSession,
          closeSheet: close,
        }),
    });
  }

  // Group all 55 units into the 5 fields
  const gridFields = new Map();
  for (const unit of allUnits) {
    const key = `${unit.subject === 'B' ? '科目B' : '科目A'} ${unit.field || pack.examName}`;
    if (!gridFields.has(key)) gridFields.set(key, []);
    gridFields.get(key).push(unit);
  }

  const allCells = [];
  for (const [fieldTitle, unitsInField] of gridFields.entries()) {
    const sec = document.createElement('section');
    sec.className = 'map-grid-section';

    const head = document.createElement('div');
    head.className = 'map-grid-head';
    const h2 = document.createElement('h2');
    h2.className = 'map-grid-title';
    h2.textContent = fieldTitle;
    const doneInField = unitsInField.filter(
      (u) => progressByUnit.get(u.id)?.status === 'mastered'
    ).length;
    const cnt = document.createElement('span');
    cnt.className = 'map-grid-count tabular';
    cnt.textContent = `${doneInField}/${unitsInField.length}`;
    head.append(h2, cnt);
    sec.appendChild(head);

    const gridEl = document.createElement('div');
    gridEl.className = 'map-cell-grid';
    gridEl.setAttribute('role', 'group');
    gridEl.setAttribute('aria-label', fieldTitle);

    for (const unit of unitsInField) {
      // M-3: Progress fill strictly from unitProgress.status; review dot strictly from computeReviewQueue
      const progress = progressByUnit.get(unit.id) || null;
      const status = progress?.status || 'untouched';
      const statusLabel = t(`detail.unitStatus.${status}`);
      const inReview = reviewQueueSet.has(unit.id);
      const isNext = unit.id === nextActionUnitId;

      const prevSt = prevStatusByUnit.get(unit.id);
      const statusChanged = Boolean(prevSt && prevSt !== status);
      prevStatusByUnit.set(unit.id, status);

      const cellBtn = document.createElement('button');
      cellBtn.type = 'button';
      cellBtn.className = `map-cell map-cell--${status} pressable${
        statusChanged ? ' is-status-changed' : ''
      }${isNext ? ' is-next-action' : ''}${
        isSplitLayout() && selectedUnit?.id === unit.id ? ' is-selected' : ''
      }`;
      cellBtn.dataset.unitId = unit.id;
      cellBtn.title = `${unit.title}（${statusLabel}${inReview ? '・今日の復習' : ''}）`;
      cellBtn.setAttribute(
        'aria-label',
        `${unit.title} ${statusLabel}${inReview ? ' 今日の復習' : ''}`
      );

      const fillLayer = document.createElement('span');
      fillLayer.className = 'map-cell-fill';
      fillLayer.setAttribute('aria-hidden', 'true');

      const numSpan = document.createElement('span');
      numSpan.className = 'map-cell-num tabular';
      numSpan.textContent = String(unit.order ?? '');

      cellBtn.append(fillLayer, numSpan);
      if (inReview) {
        const dot = document.createElement('span');
        dot.className = 'map-cell-dot';
        dot.setAttribute('aria-hidden', 'true');
        cellBtn.appendChild(dot);
      }

      cellBtn.addEventListener('click', () => handleSelectUnit(unit));
      allCells.push(cellBtn);
      gridEl.appendChild(cellBtn);
    }

    sec.appendChild(gridEl);

    // M-5: Collapsed <details> "単元名で見る（N）" below each field grid
    const listDetails = document.createElement('details');
    listDetails.className = 'collapse-details map-field-details';
    const listSummary = document.createElement('summary');
    listSummary.className = 'collapse-summary pressable';
    listSummary.textContent = `単元名で見る（${unitsInField.length}）`;
    listDetails.appendChild(listSummary);

    const ul = document.createElement('ul');
    ul.className = 'row-list';
    for (const unit of unitsInField) {
      ul.appendChild(
        buildUnitRowElement({
          unit,
          progress: progressByUnit.get(unit.id) || null,
          quizStats: quizStatsByUnit.get(unit.id) || null,
          quizAttempts,
          pack,
          inReviewQueue: reviewQueueSet.has(unit.id),
          todayKey,
          dayStartHour,
          isSelected: isSplitLayout() && selectedUnit?.id === unit.id,
          onSelect: handleSelectUnit,
        })
      );
    }
    listDetails.appendChild(ul);
    sec.appendChild(listDetails);

    listPane.appendChild(sec);
  }

  // Keyboard arrow navigation across map cells
  listPane.addEventListener('keydown', (e) => {
    const idx = allCells.indexOf(document.activeElement);
    if (idx < 0) return;
    const cols = window.innerWidth >= 1180 ? 12 : 6;
    let next = -1;
    if (e.key === 'ArrowRight') next = Math.min(allCells.length - 1, idx + 1);
    else if (e.key === 'ArrowLeft') next = Math.max(0, idx - 1);
    else if (e.key === 'ArrowDown') next = Math.min(allCells.length - 1, idx + cols);
    else if (e.key === 'ArrowUp') next = Math.max(0, idx - cols);
    if (next >= 0 && next !== idx) {
      e.preventDefault();
      allCells[next].focus();
    }
  });

  // Right detail pane (iPad / desktop >=600px)
  if (selectedUnit) {
    const card = document.createElement('div');
    card.className = 'card split-detail-card';
    const dTitle = document.createElement('h2');
    dTitle.className = 't-headline';
    dTitle.style.marginBottom = '12px';
    dTitle.textContent = selectedUnit.title;
    card.appendChild(dTitle);
    card.appendChild(
      createUnitDetailContent({
        unit: selectedUnit,
        progress: progressByUnit.get(selectedUnit.id) || null,
        quizStats: quizStatsByUnit.get(selectedUnit.id) || null,
        pack,
        settings,
        todayKey,
        store,
        onStartSession,
        onRefresh,
      })
    );
    detailPane.appendChild(card);
  } else {
    const emptyDetail = document.createElement('div');
    emptyDetail.className = 'card split-detail-empty';
    const p = document.createElement('p');
    p.className = 't-subhead';
    p.textContent = t('map.selectPrompt');
    emptyDetail.appendChild(p);
    detailPane.appendChild(emptyDetail);
  }

  split.append(listPane, detailPane);
  container.appendChild(split);

  const mq = globalThis.matchMedia?.('(min-width: 600px)');
  const onMqChange = () => onRefresh();
  mq?.addEventListener?.('change', onMqChange);

  return {
    destroy() {
      mq?.removeEventListener?.('change', onMqChange);
    },
  };
}
