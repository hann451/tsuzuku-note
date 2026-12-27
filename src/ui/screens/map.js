import { resolveEffectiveLinks, resolveLinkHref, resolveTrackLabel, sanitizeAllowedHref } from '../../content/loader.js';
import {
  addDays,
  diffDays,
  formatDurationJa,
  formatLocalISO,
  formatShortDateJa,
  getDayKey,
} from '../../domain/daykey.js';
import {
  computeQuizStatsByUnit,
  computeUnifiedUnitStatus,
  extractFeSiteQuestionNumbers,
  resolveVisualHrefForUnit,
  resolveWrongQuizHref,
  resolveWrongQuizRetries,
  UNIT_VISUAL_PATHS,
} from '../../domain/quiz.js';
import { computeReviewQueue, REVIEW_INTERVALS } from '../../domain/review.js';
import { t } from '../../i18n/ja.js';
import { createIcon, createUnitStatusIcon } from '../icon.js';
import { createChip, createChipGroup } from '../components/chip.js';
import { createSegmented } from '../components/segmented.js';
import { openSheet } from '../components/sheet.js';
import { showToast } from '../components/toast.js';

let activeSubjectId = null;
let selectedUnitId = null;
let activeQuizFilter = 'all';
let activeMapView = 'grid'; // P1-3: default = 'grid' (地図), toggleable to 'list' (一覧)
const prevUnifiedStatusByUnit = new Map();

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

function formatQuizSummaryLine(quizStats) {
  if (!quizStats || quizStats.total <= 0) return null;
  if (quizStats.lastDayKey) {
    return t('quiz.rowSummaryWithDate', {
      total: quizStats.total,
      correct: quizStats.correct,
      accuracy: quizStats.accuracy,
      date: formatShortDateJa(quizStats.lastDayKey),
    });
  }
  return t('quiz.rowSummary', {
    total: quizStats.total,
    correct: quizStats.correct,
    accuracy: quizStats.accuracy,
  });
}

function buildUnitRowElement({
  unit,
  progress,
  quizStats = null,
  reviewReasons = null,
  todayKey,
  dayStartHour,
  isSelected,
  isDueSection = false,
  onSelect,
}) {
  const unified = computeUnifiedUnitStatus(progress, quizStats, { todayKey });
  const status = unified.status;
  const statusLabel = unified.label;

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

  // UX §9 B1: 2-line row — 16px status icon at row start, status name at start of subtitle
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

  // Subtitle: status · quiz summary · last studied · next review
  const subParts = [statusLabel];
  const quizLine = formatQuizSummaryLine(quizStats);
  if (quizLine) {
    subParts.push(quizLine);
  }
  if (quizStats?.officialStats && quizStats.officialStats.total > 0) {
    subParts.push(`過去問 ${quizStats.officialStats.correct}/${quizStats.officialStats.total}`);
  }
  const lastWhen = formatLastStudied(progress?.lastStudiedAt, todayKey, dayStartHour);
  if (lastWhen) {
    subParts.push(t('map.lastStudied', { when: lastWhen }));
  }
  if (progress?.review?.dueOn && status !== 'mastered') {
    subParts.push(t('map.nextReview', { date: formatShortDateJa(progress.review.dueOn) }));
  }
  const subEl = document.createElement('span');
  subEl.className = 'row-subtitle tabular';
  const subTxt = document.createElement('span');
  subTxt.className = 'row-subtitle-text';
  subTxt.textContent = subParts.join(' · ');
  subEl.appendChild(subTxt);
  textWrap.appendChild(subEl);

  main.appendChild(textWrap);
  btn.appendChild(main);

  // Right meta: review reason / due badge / quiz status label + chevron
  const meta = document.createElement('span');
  meta.className = 'row-meta';
  const hasQuizWrongReason = Array.isArray(reviewReasons) && reviewReasons.includes('quiz_wrong');
  const hasDueReason = Array.isArray(reviewReasons) && reviewReasons.includes('due');

  if (isDueSection && hasQuizWrongReason) {
    const b = document.createElement('span');
    b.className = 'row-meta-badge badge--solid';
    b.textContent = t('today.badgeQuizWrong');
    meta.appendChild(b);
  }
  if (isDueSection && hasDueReason) {
    const b = document.createElement('span');
    b.className = 'row-meta-badge';
    b.textContent = t('today.badgeReviewDue');
    meta.appendChild(b);
  } else if (!isDueSection && progress?.review?.dueOn && (status === 'reviewing' || status === 'learning')) {
    const dueOn = progress.review.dueOn;
    if (dueOn < todayKey) {
      const b = document.createElement('span');
      b.className = 'row-meta-badge badge--solid';
      b.textContent = t('today.badgeOverdue');
      meta.appendChild(b);
    } else if (dueOn === todayKey) {
      const b = document.createElement('span');
      b.className = 'row-meta-badge';
      b.textContent = t('today.badgeDueToday');
      meta.appendChild(b);
    }
  }
  if (!isDueSection && quizStats && quizStats.status !== 'unanswered') {
    const qPill = document.createElement('span');
    qPill.className = `quiz-status-pill quiz-status-pill--${quizStats.status}`;
    qPill.textContent = t(`quiz.status.${quizStats.status}`);
    meta.appendChild(qPill);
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
  startBtn.textContent = t('map.startUnit');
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
  const unified = computeUnifiedUnitStatus(progress, quizStats, { todayKey });

  // P0-3e: Show unified status mismatch detail when self-eval and quiz disagree
  if (unified.mismatchNote) {
    const mismatchBox = document.createElement('div');
    mismatchBox.className = 'quiz-mismatch-note';
    mismatchBox.textContent = `${unified.icon} ${unified.label}：${unified.mismatchNote}`;
    wrap.appendChild(mismatchBox);
  }

  // Status 4-choice segmented control
  const statusField = document.createElement('div');
  statusField.className = 'field';
  const statusLbl = document.createElement('span');
  statusLbl.className = 'field-label';
  statusLbl.textContent = t('detail.statusLabel');

  const statusSeg = createSegmented({
    ariaLabel: t('detail.statusLabel'),
    value: currentStatus,
    options: [
      { value: 'untouched', label: t('detail.unitStatus.untouched') },
      { value: 'learning', label: t('detail.unitStatus.learning') },
      { value: 'reviewing', label: t('detail.unitStatus.reviewing') },
      { value: 'mastered', label: t('detail.unitStatus.mastered') },
    ],
    onChange: async (nextStatus) => {
      const nowIso = formatLocalISO(new Date());
      const progressId = `${pack.packId}:${unit.id}`;
      let nextReview = progress?.review || null;
      if (nextStatus === 'untouched') {
        nextReview = null;
      } else if (nextStatus === 'mastered') {
        nextReview = {
          stage: REVIEW_INTERVALS.length - 1,
          dueOn: null,
          lastRating: progress?.review?.lastRating ?? 3,
        };
      } else if (nextStatus === 'reviewing') {
        if (!nextReview || !nextReview.dueOn) {
          nextReview = {
            stage: nextReview?.stage ?? 0,
            dueOn: addDays(todayKey, REVIEW_INTERVALS[0]),
            lastRating: nextReview?.lastRating ?? null,
          };
        }
      }

      await store.put('unitProgress', {
        id: progressId,
        packId: pack.packId,
        unitId: unit.id,
        ...(progress?.demo === true ? { demo: true } : {}),
        status: nextStatus,
        review: nextReview,
        lastStudiedAt: progress?.lastStudiedAt || null,
        totalMin: progress?.totalMin || 0,
        updatedAt: nowIso,
      });
      showToast(t('map.statusUpdated', { status: t(`detail.unitStatus.${nextStatus}`) }));
      if (closeSheet) closeSheet('status');
      onRefresh();
    },
  });
  statusField.append(statusLbl, statusSeg.el);
  if (quizStats && quizStats.suggestedRating != null) {
    const ratingLabels = t('session.ratingExam');
    const suggestedLabel = Array.isArray(ratingLabels)
      ? ratingLabels[quizStats.suggestedRating - 1]
      : String(quizStats.suggestedRating);
    const suggestP = document.createElement('p');
    suggestP.className = 'quiz-detail-suggest';
    suggestP.textContent = t('quiz.detailSuggestRating', {
      rating: suggestedLabel,
      status: t(`quiz.status.${quizStats.status}`),
    });
    statusField.appendChild(suggestP);
  }
  wrap.appendChild(statusField);

  // Quiz result overlay (never mutates unitProgress)
  if (quizStats && quizStats.total > 0) {
    const quizBox = document.createElement('div');
    quizBox.className = 'quiz-detail-box tabular';

    const head = document.createElement('div');
    head.className = 'quiz-detail-head';
    const qLbl = document.createElement('span');
    qLbl.className = 'field-label';
    qLbl.textContent = t('quiz.detailHeading');
    const qPill = document.createElement('span');
    qPill.className = `quiz-status-pill quiz-status-pill--${quizStats.status}`;
    qPill.textContent = t(`quiz.status.${quizStats.status}`);
    head.append(qLbl, qPill);
    quizBox.appendChild(head);

    const statLine = document.createElement('p');
    statLine.className = 'quiz-detail-stat';
    statLine.textContent = formatQuizSummaryLine(quizStats);
    quizBox.appendChild(statLine);

    if (quizStats.officialStats && quizStats.officialStats.total > 0) {
      const offP = document.createElement('p');
      offP.className = 'quiz-detail-stat';
      offP.textContent = `過去問 ${quizStats.officialStats.correct}/${quizStats.officialStats.total}（${quizStats.officialStats.accuracy}%）`;
      quizBox.appendChild(offP);
    }

    if (quizStats.unresolvedWrongIds.length > 0) {
      const retries = resolveWrongQuizRetries(unit.id, quizStats.unresolvedWrongIds, settings, pack);
      for (const retry of retries) {
        if (retry.retry === 'ids' && retry.href) {
          const nums = extractFeSiteQuestionNumbers(quizStats.unresolvedWrongIds);
          const displayNums = nums.map((n) => `問${n}`).join('・');
          const wrongP = document.createElement('p');
          wrongP.className = 'quiz-detail-wrong';
          wrongP.textContent = t('quiz.detailWrongNumbers', { numbers: displayNums });
          quizBox.appendChild(wrongP);

          const wrongLink = document.createElement('a');
          wrongLink.className = 'session-link-btn pressable pressable-surface';
          wrongLink.href = retry.href;
          wrongLink.append(
            document.createTextNode(t('quiz.detailSolveWrongBtn', { count: nums.length })),
            createIcon('arrow-up-right', { size: 16 })
          );
          quizBox.appendChild(wrongLink);
        } else if (retry.note) {
          const noteP = document.createElement('p');
          noteP.className = 'quiz-detail-wrong';
          noteP.textContent = retry.note;
          quizBox.appendChild(noteP);
        }
      }
    }

    wrap.appendChild(quizBox);
  }

  // P1-3: Fixed outline action links [図で見る] [5問解く] [解説] (+ personal private-links)
  const linksSettings = settings?.links || {};
  const effectiveLinks = resolveEffectiveLinks(linksSettings, pack);
  const resolvedLinks = [];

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

  const visualHref = resolveVisualHrefForUnit(unit.id, settings, pack);
  if (visualHref) {
    resolvedLinks.push({ type: 'visual', label: '図で見る', href: withNoteBack(visualHref) });
  }
  const quizBase = sanitizeAllowedHref(effectiveLinks.quizBase);
  if (quizBase) {
    try {
      const qu = new URL(quizBase);
      qu.searchParams.set('unit', unit.id);
      qu.searchParams.set('n', '5');
      qu.searchParams.set('from', 'note');
      if (typeof window !== 'undefined' && /^https?:|^file:/.test(window.location.href)) {
        qu.searchParams.set('back', window.location.href);
      }
      resolvedLinks.push({ type: 'quiz', label: '5問解く', href: qu.href });
    } catch {
      // ignore
    }
  }
  const guideUnitLink = (unit.links || []).find((l) => l.type === 'guide');
  if (guideUnitLink) {
    const gHref = resolveLinkHref(guideUnitLink.href, linksSettings, pack);
    if (gHref) resolvedLinks.push({ type: 'guide', label: '解説', href: withNoteBack(gHref) });
  }
  // Personal private-links.json entries (big3 §3-4 #5, stored locally only)
  const privateEntries = settings?.privateLinks?.[unit.id];
  if (Array.isArray(privateEntries)) {
    for (const pl of privateEntries) {
      const safePl = sanitizeAllowedHref(pl?.href);
      if (safePl) resolvedLinks.push({ type: 'private', label: pl.label || '解説書 ▶', href: safePl });
    }
  }

  if (resolvedLinks.length > 0) {
    const linkSec = document.createElement('div');
    linkSec.className = 'field';
    const lLbl = document.createElement('span');
    lLbl.className = 'field-label';
    lLbl.textContent = t('map.linksHeading');
    const linkList = document.createElement('div');
    linkList.className = 'unit-links-row';
    for (const link of resolvedLinks) {
      const safeHref = sanitizeAllowedHref(link.href);
      if (!safeHref) continue;
      const a = document.createElement('a');
      a.className = 'session-link-btn pressable pressable-surface';
      a.href = safeHref;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.append(
        document.createTextNode(link.label),
        createIcon('arrow-up-right', { size: 16 })
      );
      linkList.appendChild(a);
    }
    linkSec.append(lLbl, linkList);
    wrap.appendChild(linkSec);
  }

  // Key-Value info
  const kv = document.createElement('div');
  kv.className = 'detail-kv';

  function addKv(label, valueText) {
    const row = document.createElement('div');
    row.className = 'detail-kv-row';
    const l = document.createElement('span');
    l.className = 'detail-kv-label';
    l.textContent = label;
    const v = document.createElement('span');
    v.className = 'detail-kv-value';
    v.textContent = valueText;
    row.append(l, v);
    kv.appendChild(row);
  }

  if (unit.field) {
    addKv(t('detail.fieldLabel'), unit.field);
  }
  addKv(
    t('detail.nextReviewLabel'),
    progress?.review?.dueOn && currentStatus !== 'mastered'
      ? formatShortDateJa(progress.review.dueOn)
      : t('detail.none')
  );
  addKv(t('detail.totalTimeLabel'), formatDurationJa(progress?.totalMin || 0));
  wrap.appendChild(kv);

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

  return wrap;
}

/**
 * Render Unit Map tab screen (Design 1-5, 4-2).
 */
export function renderMapScreen(
  container,
  { store, pack, onStartSession, onNavigate, onRefresh }
) {
  const snap = store.snapshot();
  const { unitProgress, quizAttempts = [], settings } = snap;
  const dayStartHour = settings?.dayStartHour ?? 4;
  const todayKey = getDayKey(new Date(), dayStartHour);

  // Header (exam name from pack/settings, never hardcoded)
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

  const progressByUnit = new Map();
  for (const up of unitProgress) {
    if (!up || up.deletedAt) continue;
    if (up.packId === pack.packId) {
      progressByUnit.set(up.unitId, up);
    }
  }

  const validUnitIds = new Set(pack.units.map((u) => u.id));
  const quizStatsByUnit = computeQuizStatsByUnit(quizAttempts, { dayStartHour, pack });
  const allReviewQueue = computeReviewQueue(unitProgress, todayKey, pack.packId, {
    quizAttempts,
    dayStartHour,
    validUnitIds,
  });

  // P0-3e + P1-3: Unified 4-state counts for summary & 4-tone stacked bar
  const unifiedByUnit = new Map();
  const statusCounts = { mastered: 0, reviewing: 0, learning: 0, untouched: 0 };
  for (const u of pack.units) {
    const uni = computeUnifiedUnitStatus(
      progressByUnit.get(u.id) || null,
      quizStatsByUnit.get(u.id) || null,
      { todayKey }
    );
    unifiedByUnit.set(u.id, uni);
    statusCounts[uni.status] = (statusCounts[uni.status] || 0) + 1;
  }

  const totalUnits = pack.units.length;
  const summaryCard = document.createElement('div');
  summaryCard.className = 'card map-summary tabular';

  const summaryTop = document.createElement('div');
  summaryTop.className = 'map-summary-top';

  const heroWrap = document.createElement('div');
  heroWrap.className = 'map-summary-hero';
  const heroLbl = document.createElement('span');
  heroLbl.className = 'map-summary-prefix';
  heroLbl.textContent = '定着 ';
  const countSpan = document.createElement('span');
  countSpan.className = 'map-summary-count';
  countSpan.textContent = String(statusCounts.mastered);
  const totalSpan = document.createElement('span');
  totalSpan.className = 'map-summary-total';
  totalSpan.textContent = ` / ${totalUnits}`;
  heroWrap.append(heroLbl, countSpan, totalSpan);

  const dueSpan = document.createElement('span');
  dueSpan.className = 'map-summary-due';
  dueSpan.textContent = `要復習 ${statusCounts.reviewing}`;

  summaryTop.append(heroWrap, dueSpan);

  // P1-3: 4-tone stacked bar (mastered / reviewing / learning / untouched)
  const progressBar = document.createElement('div');
  progressBar.className = 'map-stacked-bar';
  progressBar.setAttribute('aria-hidden', 'true');
  if (totalUnits > 0) {
    for (const st of ['mastered', 'reviewing', 'learning', 'untouched']) {
      const cnt = statusCounts[st] || 0;
      if (cnt <= 0) continue;
      const seg = document.createElement('div');
      seg.className = `map-stacked-seg map-stacked-seg--${st}`;
      seg.style.width = `${(cnt / totalUnits) * 100}%`;
      progressBar.appendChild(seg);
    }
  }

  summaryCard.append(summaryTop, progressBar);
  container.appendChild(summaryCard);

  // P1-3: View mode toggle (地図 default | 一覧)
  const viewToggleWrap = document.createElement('div');
  viewToggleWrap.className = 'screen-segmented';
  const viewSeg = createSegmented({
    ariaLabel: '表示形式',
    value: activeMapView,
    options: [
      { value: 'grid', label: '地図' },
      { value: 'list', label: '一覧' },
    ],
    onChange: (val) => {
      activeMapView = val;
      onRefresh();
    },
  });
  viewToggleWrap.appendChild(viewSeg.el);
  container.appendChild(viewToggleWrap);

  // Subject segmented control (shown in list view; grid view displays all 55 cells compactly)
  const subjects = Array.isArray(pack.subjects) && pack.subjects.length > 0
    ? pack.subjects
    : [{ id: 'default', label: pack.shortName || pack.examName }];

  if (!activeSubjectId || !subjects.some((s) => s.id === activeSubjectId)) {
    activeSubjectId = subjects[0].id;
  }

  if (activeMapView === 'list' && subjects.length > 1) {
    const segWrap = document.createElement('div');
    segWrap.className = 'screen-segmented';
    const seg = createSegmented({
      ariaLabel: t('map.subjectAria'),
      value: activeSubjectId,
      options: subjects.map((s) => ({ value: s.id, label: s.label })),
      onChange: (val) => {
        activeSubjectId = val;
        selectedUnitId = null;
        onRefresh();
      },
    });
    segWrap.appendChild(seg.el);
    container.appendChild(segWrap);
  }

  const allSubjectUnits = pack.units
    .filter((u) => activeMapView === 'grid' || subjects.length === 1 || u.subject === activeSubjectId)
    .slice()
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

  const wrongSubjectCount = allSubjectUnits.filter((u) => {
    const qs = quizStatsByUnit.get(u.id);
    return qs && (qs.unresolvedWrongIds.length > 0 || qs.status === 'needs_review');
  }).length;

  // Filter chips: すべて / 間違えた単元
  {
    const filterWrap = document.createElement('div');
    filterWrap.className = 'map-filter-bar';
    const allChip = createChip({
      label: `${t('map.filterAll')} (${allSubjectUnits.length})`,
      selected: activeQuizFilter === 'all',
      onClick: () => {
        if (activeQuizFilter === 'all') return;
        activeQuizFilter = 'all';
        onRefresh();
      },
    });
    const wrongChip = createChip({
      label: `${t('map.filterWrong')} (${wrongSubjectCount})`,
      selected: activeQuizFilter === 'wrong',
      onClick: () => {
        if (activeQuizFilter === 'wrong') return;
        activeQuizFilter = 'wrong';
        onRefresh();
      },
    });
    filterWrap.appendChild(createChipGroup([allChip, wrongChip]));
    container.appendChild(filterWrap);
  }

  const subjectUnits =
    activeQuizFilter === 'wrong'
      ? allSubjectUnits.filter((u) => {
          const qs = quizStatsByUnit.get(u.id);
          return qs && (qs.unresolvedWrongIds.length > 0 || qs.status === 'needs_review');
        })
      : allSubjectUnits;

  const subjectUnitMap = new Map(subjectUnits.map((u) => [u.id, u]));
  const subjectReviewQueue = allReviewQueue.filter((rq) => subjectUnitMap.has(rq.unitId));

  let selectedUnit = subjectUnits.find((u) => u.id === selectedUnitId) || null;
  if (!selectedUnit && isSplitLayout() && subjectUnits.length > 0) {
    selectedUnit = subjectReviewQueue[0]
      ? subjectUnitMap.get(subjectReviewQueue[0].unitId)
      : subjectUnits[0];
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

  if (activeMapView === 'grid') {
    // P1-3: 55-cell visual map grouped by field (44x44px buttons, 6/row @390px, 12/row @1180px+, keyboard nav, M-fill)
    const gridFields = new Map();
    for (const unit of subjectUnits) {
      const key = `${unit.subject === 'B' ? '科目B' : '科目A'} · ${unit.field || pack.examName}`;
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
      const doneInField = unitsInField.filter((u) => unifiedByUnit.get(u.id)?.status === 'mastered').length;
      const cnt = document.createElement('span');
      cnt.className = 'section-count tabular';
      cnt.textContent = `${doneInField}/${unitsInField.length}`;
      head.append(h2, cnt);
      sec.appendChild(head);

      const gridEl = document.createElement('div');
      gridEl.className = 'map-cell-grid';
      gridEl.setAttribute('role', 'group');
      gridEl.setAttribute('aria-label', fieldTitle);

      for (const unit of unitsInField) {
        const uni = unifiedByUnit.get(unit.id) || { status: 'untouched', icon: '○', label: '未着手' };
        const prevSt = prevUnifiedStatusByUnit.get(unit.id);
        const statusChanged = Boolean(prevSt && prevSt !== uni.status);
        prevUnifiedStatusByUnit.set(unit.id, uni.status);

        const hasAnim = Boolean(UNIT_VISUAL_PATHS[unit.id]);
        const cellBtn = document.createElement('button');
        cellBtn.type = 'button';
        cellBtn.className = `map-cell map-cell--${uni.status} pressable${
          statusChanged ? ' is-status-changed' : ''
        }${isSplitLayout() && selectedUnit?.id === unit.id ? ' is-selected' : ''}`;
        cellBtn.dataset.unitId = unit.id;
        cellBtn.title = `${unit.title}（${uni.label}）`;
        cellBtn.setAttribute('aria-label', `${unit.title} ${uni.label}${hasAnim ? ' 図解あり' : ''}`);

        const fillLayer = document.createElement('span');
        fillLayer.className = 'map-cell-fill';
        fillLayer.setAttribute('aria-hidden', 'true');

        const numSpan = document.createElement('span');
        numSpan.className = 'map-cell-num tabular';
        numSpan.textContent = String(unit.order ?? '');

        cellBtn.append(fillLayer, numSpan);
        if (hasAnim) {
          const animMark = document.createElement('span');
          animMark.className = 'map-cell-anim';
          animMark.setAttribute('aria-hidden', 'true');
          animMark.textContent = '▶';
          cellBtn.appendChild(animMark);
        }

        cellBtn.addEventListener('click', () => handleSelectUnit(unit));
        allCells.push(cellBtn);
        gridEl.appendChild(cellBtn);
      }

      sec.appendChild(gridEl);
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
  } else {
    // List view (existing collapsible fields + due review queue)
    if (subjectReviewQueue.length > 0) {
      const revSec = document.createElement('section');
      revSec.className = 'section-block';
      const head = document.createElement('div');
      head.className = 'section-heading';
      const h2 = document.createElement('h2');
      h2.className = 'section-title';
      h2.textContent = t('map.reviewDueHeading');
      const cnt = document.createElement('span');
      cnt.className = 'section-count';
      cnt.textContent = String(subjectReviewQueue.length);
      head.append(h2, cnt);
      revSec.appendChild(head);

      const ul = document.createElement('ul');
      ul.className = 'row-list';
      for (const rq of subjectReviewQueue) {
        const unit = subjectUnitMap.get(rq.unitId);
        if (!unit) continue;
        ul.appendChild(
          buildUnitRowElement({
            unit,
            progress: progressByUnit.get(unit.id) || null,
            quizStats: quizStatsByUnit.get(unit.id) || null,
            reviewReasons: rq.reasons || ['due'],
            todayKey,
            dayStartHour,
            isSelected: isSplitLayout() && selectedUnit?.id === unit.id,
            isDueSection: true,
            onSelect: handleSelectUnit,
          })
        );
      }
      revSec.appendChild(ul);
      listPane.appendChild(revSec);
    }

    const dueUnitIds = new Set(subjectReviewQueue.map((rq) => rq.unitId));
    const fieldsMap = new Map();
    for (const unit of subjectUnits) {
      const f = unit.field || pack.examName;
      if (!fieldsMap.has(f)) fieldsMap.set(f, []);
      fieldsMap.get(f).push(unit);
    }

    const fieldEntries = Array.from(fieldsMap.entries());
    const openFlags = fieldEntries.map(([, unitsInField]) =>
      unitsInField.some((u) => {
        if (dueUnitIds.has(u.id)) return true;
        return progressByUnit.get(u.id)?.status === 'learning';
      })
    );
    const anyFieldOpen = openFlags.some(Boolean);

    if (activeQuizFilter === 'wrong' && subjectUnits.length === 0) {
      const emptyCard = document.createElement('div');
      emptyCard.className = 'state-card';
      const p = document.createElement('p');
      p.className = 'state-card-text';
      p.textContent = t('map.filterWrongEmpty');
      emptyCard.appendChild(p);
      listPane.appendChild(emptyCard);
    }

    fieldEntries.forEach(([fieldName, unitsInField], idx) => {
      const details = document.createElement('details');
      details.className = 'collapse-details section-block field-section';
      details.open = activeQuizFilter === 'wrong' ? true : (anyFieldOpen ? openFlags[idx] : idx === 0);

      const summary = document.createElement('summary');
      summary.className = 'collapse-summary field-summary sticky-field-heading pressable';
      const h2 = document.createElement('h2');
      h2.className = 'section-title';
      h2.textContent = fieldName;
      const doneInField = unitsInField.filter(
        (u) => unifiedByUnit.get(u.id)?.status === 'mastered'
      ).length;
      const cnt = document.createElement('span');
      cnt.className = 'section-count';
      cnt.textContent = `${doneInField} / ${unitsInField.length}`;
      summary.append(h2, cnt);
      details.appendChild(summary);

      const ul = document.createElement('ul');
      ul.className = 'row-list';
      for (const unit of unitsInField) {
        ul.appendChild(
          buildUnitRowElement({
            unit,
            progress: progressByUnit.get(unit.id) || null,
            quizStats: quizStatsByUnit.get(unit.id) || null,
            todayKey,
            dayStartHour,
            isSelected: isSplitLayout() && selectedUnit?.id === unit.id,
            onSelect: handleSelectUnit,
          })
        );
      }
      details.appendChild(ul);
      listPane.appendChild(details);
    });
  }

  // Right detail pane (iPad >=600px)
  if (selectedUnit) {
    const card = document.createElement('div');
    card.className = 'card split-detail-card';
    const dTitle = document.createElement('h2');
    dTitle.className = 't-headline';
    dTitle.style.marginBottom = '16px';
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
