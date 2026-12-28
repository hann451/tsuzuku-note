import { formatLocalISO, getDayKey } from '../../domain/daykey.js';
import { detectWeakUnits } from '../../domain/estimate.js';
import { mutateDayLog } from '../../domain/today.js';
import { t } from '../../i18n/ja.js';
import { showToast } from '../components/toast.js';

const WEAK_KEYPOINTS_LIMIT = 10;

/**
 * Render the Exam Eve Keypoints screen (/keypoints) (P0-3).
 * - Shows weak & revisit units first (max 10)
 * - Lists Subject A & Subject B unit titles + keyPoint
 * - "見終わった" marks dayLog.keypointsDoneAt & minLineDone=true and returns to /today
 */
export function renderKeypointsScreen(container, { store, pack, onNavigate }) {
  const snap = store.snapshot();
  const settings = snap.settings || {};
  const dayStartHour = settings.dayStartHour ?? 4;
  const todayKey = getDayKey(new Date(), dayStartHour);
  const unitProgress = snap.unitProgress || [];
  const quizAttempts = snap.quizAttempts || [];
  const units = Array.isArray(pack?.units) ? pack.units : [];

  const header = document.createElement('header');
  header.className = 'screen-header keypoints-header';

  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'text-link-btn pressable';
  backBtn.textContent = '‹ 今日へ戻る';
  backBtn.addEventListener('click', () => onNavigate('/today'));

  const h1 = document.createElement('h1');
  h1.className = 't-title2';
  h1.textContent = t('keypoints.title', { count: units.length });

  const desc = document.createElement('p');
  desc.className = 't-subhead keypoints-desc';
  desc.textContent = t('keypoints.desc');

  header.append(backBtn, h1, desc);
  container.appendChild(header);

  if (units.length === 0) {
    const empty = document.createElement('p');
    empty.className = 't-subhead';
    empty.textContent = t('map.noPackTitle');
    container.appendChild(empty);
    return { destroy() {} };
  }

  const unitById = new Map(units.map((u) => [u.id, u]));

  // Section 1: Weak + Revisit units (max 10)
  const weakDetected = detectWeakUnits({
    pack,
    unitProgress,
    quizAttempts,
    limit: WEAK_KEYPOINTS_LIMIT,
    dayStartHour,
  });
  const weakItems = [];
  const seenWeak = new Set();

  for (const w of weakDetected) {
    const u = unitById.get(w.unitId);
    if (!u || seenWeak.has(u.id)) continue;
    seenWeak.add(u.id);
    weakItems.push({
      unit: u,
      badge: w.reasons.includes('revisit') ? '要再訪' : '弱点',
    });
  }

  for (const up of unitProgress) {
    if (weakItems.length >= WEAK_KEYPOINTS_LIMIT) break;
    if (!up || up.deletedAt || up.revisit !== true) continue;
    if (pack?.packId && up.packId !== pack.packId) continue;
    const u = unitById.get(up.unitId);
    if (!u || seenWeak.has(u.id)) continue;
    seenWeak.add(u.id);
    weakItems.push({ unit: u, badge: '要再訪' });
  }

  function createKeypointCardList(items) {
    const ul = document.createElement('ul');
    ul.className = 'card keypoints-list';
    for (const item of items) {
      const li = document.createElement('li');
      li.className = 'keypoints-item';

      const head = document.createElement('div');
      head.className = 'keypoints-item-head';

      const title = document.createElement('span');
      title.className = 'keypoints-item-title';
      title.textContent = item.unit.title;
      head.appendChild(title);

      if (item.badge) {
        const badge = document.createElement('span');
        badge.className = 'badge badge--outline';
        badge.textContent = item.badge;
        head.appendChild(badge);
      }

      const point = document.createElement('p');
      point.className = 'keypoints-item-point';
      point.textContent = item.unit.keyPoint || '（要点なし）';

      li.append(head, point);
      ul.appendChild(li);
    }
    return ul;
  }

  if (weakItems.length > 0) {
    const weakSec = document.createElement('section');
    weakSec.className = 'section-block';
    const weakH2 = document.createElement('h2');
    weakH2.className = 'section-heading';
    weakH2.textContent = `${t('keypoints.weakHeading')}（${weakItems.length}）`;
    weakSec.append(weakH2, createKeypointCardList(weakItems));
    container.appendChild(weakSec);
  }

  // Section 2: Subject A & Subject B lists
  const subjects = Array.isArray(pack?.subjects) && pack.subjects.length > 0
    ? pack.subjects
    : [
        { id: 'A', label: '科目A' },
        { id: 'B', label: '科目B' },
      ];

  for (const subj of subjects) {
    const subjUnits = units
      .filter((u) => u && u.subject === subj.id)
      .slice()
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    if (subjUnits.length === 0) continue;

    const sec = document.createElement('section');
    sec.className = 'section-block';
    const h2 = document.createElement('h2');
    h2.className = 'section-heading';
    h2.textContent = `${subj.label}（${subjUnits.length}単元）`;
    sec.append(
      h2,
      createKeypointCardList(subjUnits.map((u) => ({ unit: u, badge: null })))
    );
    container.appendChild(sec);
  }

  // Bottom primary button "見終わった"
  const footer = document.createElement('div');
  footer.className = 'keypoints-footer';

  const doneBtn = document.createElement('button');
  doneBtn.type = 'button';
  doneBtn.className = 'btn btn-primary btn-lg pressable';
  doneBtn.style.width = '100%';
  doneBtn.textContent = t('keypoints.doneBtn');
  doneBtn.addEventListener('click', async () => {
    doneBtn.disabled = true;
    try {
      const nowIso = formatLocalISO(new Date());
      await mutateDayLog(store, todayKey, (log) => ({
        ...log,
        keypointsDoneAt: nowIso,
        minLineDone: true,
      }));
      showToast(t('keypoints.toastDone'));
      onNavigate('/today');
    } catch (err) {
      console.error('Failed to mark keypoints done:', err);
      doneBtn.disabled = false;
      showToast(t('common.storageFullError'));
    }
  });
  footer.appendChild(doneBtn);
  container.appendChild(footer);

  return {
    destroy() {},
  };
}
