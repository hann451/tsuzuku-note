import { resolveLinkHref, resolveTrackLabel, sanitizeAllowedHref } from '../../content/loader.js';
import {
  addDays,
  diffDays,
  formatDurationJa,
  formatLocalISO,
  formatShortDateJa,
  getDayKey,
} from '../../domain/daykey.js';
import { computeReviewQueue, REVIEW_INTERVALS } from '../../domain/review.js';
import { t } from '../../i18n/ja.js';
import { createIcon, createUnitStatusIcon } from '../icon.js';
import { createSegmented } from '../components/segmented.js';
import { openSheet } from '../components/sheet.js';
import { showToast } from '../components/toast.js';

let activeSubjectId = null;
let selectedUnitId = null;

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

function buildUnitRowElement({
  unit,
  progress,
  todayKey,
  dayStartHour,
  isSelected,
  isDueSection = false,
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

  // Subtitle: status · last studied · next review
  const subParts = [statusLabel];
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

  // Right meta: due badge only when due/overdue + chevron
  const meta = document.createElement('span');
  meta.className = 'row-meta';
  if (progress?.review?.dueOn && (status === 'reviewing' || status === 'learning')) {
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
    } else if (isDueSection) {
      const b = document.createElement('span');
      b.className = 'row-meta-badge';
      b.textContent = t('today.badgeReview');
      meta.appendChild(b);
    }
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
  wrap.appendChild(statusField);

  // UX §9 B6: Place links ABOVE key-value info
  const linksSettings = settings?.links || {};
  const resolvedLinks = [];
  for (const link of unit.links || []) {
    const href = resolveLinkHref(link.href, linksSettings, pack);
    if (!href) continue;
    resolvedLinks.push({ ...link, href });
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
  const { unitProgress, settings } = snap;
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

  const allReviewQueue = computeReviewQueue(unitProgress, todayKey, pack.packId);
  const masteredCount = pack.units.filter(
    (u) => progressByUnit.get(u.id)?.status === 'mastered'
  ).length;

  // UX §9 B3: Summary card — hero mastered count + due count + 4px progress bar
  const totalUnits = pack.units.length;
  const pct = totalUnits > 0 ? Math.round((masteredCount / totalUnits) * 100) : 0;

  const summaryCard = document.createElement('div');
  summaryCard.className = 'card map-summary tabular';

  const summaryTop = document.createElement('div');
  summaryTop.className = 'map-summary-top';

  const heroWrap = document.createElement('div');
  heroWrap.className = 'map-summary-hero';
  const countSpan = document.createElement('span');
  countSpan.className = 'map-summary-count';
  countSpan.textContent = String(masteredCount);
  const totalSpan = document.createElement('span');
  totalSpan.className = 'map-summary-total';
  totalSpan.textContent = t('map.summaryTotalSuffix', { total: totalUnits });
  heroWrap.append(countSpan, totalSpan);

  const dueSpan = document.createElement('span');
  dueSpan.className = 'map-summary-due';
  dueSpan.textContent = t('map.summaryDue', { due: allReviewQueue.length });

  summaryTop.append(heroWrap, dueSpan);

  const progressBar = document.createElement('div');
  progressBar.className = 'map-progress-bar';
  progressBar.setAttribute('aria-hidden', 'true');
  const progressFill = document.createElement('div');
  progressFill.className = 'map-progress-fill';
  progressFill.style.width = `${pct}%`;
  progressBar.appendChild(progressFill);

  summaryCard.append(summaryTop, progressBar);
  container.appendChild(summaryCard);

  // Subject segmented control (labels from pack.subjects)
  const subjects = Array.isArray(pack.subjects) && pack.subjects.length > 0
    ? pack.subjects
    : [{ id: 'default', label: pack.shortName || pack.examName }];

  if (!activeSubjectId || !subjects.some((s) => s.id === activeSubjectId)) {
    activeSubjectId = subjects[0].id;
  }

  if (subjects.length > 1) {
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

  const subjectUnits = pack.units
    .filter((u) => subjects.length === 1 || u.subject === activeSubjectId)
    .slice()
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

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

  // Due Review section (shown ONLY when review items are due; NOT sticky per UX §9 B5)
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

  // Group units by field in collapsible <details> (UX §9 B4 & B5)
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

  fieldEntries.forEach(([fieldName, unitsInField], idx) => {
    const details = document.createElement('details');
    details.className = 'collapse-details section-block field-section';
    details.open = anyFieldOpen ? openFlags[idx] : idx === 0;

    const summary = document.createElement('summary');
    summary.className = 'collapse-summary field-summary sticky-field-heading pressable';
    const h2 = document.createElement('h2');
    h2.className = 'section-title';
    h2.textContent = fieldName;
    const doneInField = unitsInField.filter(
      (u) => progressByUnit.get(u.id)?.status === 'mastered'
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
