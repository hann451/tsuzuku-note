import { formatDayKeyJa, formatDurationJa } from '../../domain/daykey.js';
import { computeHeatmapData } from '../../domain/streak.js';
import { t } from '../../i18n/ja.js';

const WEEKDAY_LABELS = ['月', '', '水', '', '金', '', ''];

/**
 * Monochrome 5-level heatmap component (Design 1-6, 3-2, 4-3).
 * - Compact (<600px): 12 weeks
 * - Regular/Wide (>=600px): 26 weeks
 * - Tapping any cell displays that day's total in the tooltip line.
 */
export function createHeatmap({
  sessions = [],
  dayLogs = [],
  todayKey,
  selectedDayKey: initialSelectedDayKey = todayKey,
  onSelectDay = null,
}) {
  const root = document.createElement('div');
  root.className = 'heatmap-wrap';

  const mq = globalThis.matchMedia?.('(min-width: 600px)');
  let selectedDayKey = initialSelectedDayKey || todayKey;

  function render() {
    root.innerHTML = '';
    const isWide = mq?.matches ?? false;
    const weeks = isWide ? 26 : 12;
    const data = computeHeatmapData({ sessions, dayLogs, todayKey, weeks });

    const header = document.createElement('div');
    header.className = 'heatmap-header';

    const title = document.createElement('span');
    title.className = 'section-title';
    title.textContent = t('record.heatmapHeading');

    const legend = document.createElement('div');
    legend.className = 'heatmap-legend';
    legend.setAttribute('aria-hidden', 'true');
    const less = document.createElement('span');
    less.textContent = t('record.heatmapLegendLess');
    legend.appendChild(less);
    for (let lv = 0; lv <= 4; lv += 1) {
      const sw = document.createElement('span');
      sw.className = 'heatmap-legend-cell';
      sw.dataset.level = String(lv);
      legend.appendChild(sw);
    }
    const more = document.createElement('span');
    more.textContent = t('record.heatmapLegendMore');
    legend.appendChild(more);

    header.append(title, legend);
    root.appendChild(header);

    const body = document.createElement('div');
    body.className = 'heatmap-body';

    const dayLabels = document.createElement('div');
    dayLabels.className = 'heatmap-weekdays';
    dayLabels.setAttribute('aria-hidden', 'true');
    for (const lbl of WEEKDAY_LABELS) {
      const span = document.createElement('span');
      span.className = 'heatmap-weekday';
      span.textContent = lbl;
      dayLabels.appendChild(span);
    }
    body.appendChild(dayLabels);

    const grid = document.createElement('div');
    grid.className = 'heatmap-grid';
    grid.style.setProperty('--hm-weeks', String(weeks));
    grid.setAttribute('role', 'grid');
    grid.setAttribute('aria-label', t('record.heatmapHeading'));

    const tooltip = document.createElement('div');
    tooltip.className = 'heatmap-tooltip tabular';
    tooltip.setAttribute('role', 'status');
    tooltip.setAttribute('aria-live', 'polite');

    const cellButtons = new Map();
    const cellCoords = new Map();
    const coordToCell = new Map();
    const nonFutureKeys = [];

    function setRovingTabIndex(activeKey) {
      for (const [dk, btn] of cellButtons.entries()) {
        btn.tabIndex = dk === activeKey ? 0 : -1;
      }
    }

    function updateTooltip(cell) {
      for (const [dk, btn] of cellButtons.entries()) {
        btn.classList.toggle('is-selected', dk === cell?.dayKey);
      }
      if (!cell) {
        tooltip.textContent = t('record.heatmapHint');
        return;
      }
      setRovingTabIndex(cell.dayKey);
      const dateStr = formatDayKeyJa(cell.dayKey);
      const durStr = formatDurationJa(cell.minutes);
      tooltip.textContent = cell.minLineDone
        ? t('record.heatmapTooltipMinLine', { date: dateStr, duration: durStr })
        : t('record.heatmapTooltip', { date: dateStr, duration: durStr });
    }

    // Render row-major (7 rows x `weeks` cols) so CSS grid fills cleanly
    for (let row = 0; row < 7; row += 1) {
      for (let col = 0; col < weeks; col += 1) {
        const cell = data.columns[col][row];
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = cell.isFuture ? 'heatmap-cell' : 'heatmap-cell pressable';
        btn.dataset.level = String(cell.level);
        btn.dataset.dayKey = cell.dayKey;
        if (cell.isFuture) {
          btn.classList.add('is-future');
          btn.disabled = true;
          btn.setAttribute('aria-hidden', 'true');
          btn.tabIndex = -1;
        } else {
          if (cell.isToday) btn.classList.add('is-today');
          if (cell.minLineDone && cell.level === 0) {
            btn.classList.add('is-minline');
            btn.dataset.minline = 'true';
          }
          btn.tabIndex = -1;
          const dateStr = formatDayKeyJa(cell.dayKey);
          const durStr = formatDurationJa(cell.minutes);
          const aria = cell.minLineDone
            ? `${dateStr} ${durStr} 最小ライン達成`
            : `${dateStr} ${durStr}`;
          btn.setAttribute('aria-label', aria);
          btn.addEventListener('click', () => {
            selectedDayKey = cell.dayKey;
            updateTooltip(cell);
            if (onSelectDay) onSelectDay(cell.dayKey);
          });
          btn.addEventListener('keydown', (e) => {
            let nextRow = row;
            let nextCol = col;
            if (e.key === 'ArrowRight') nextCol += 1;
            else if (e.key === 'ArrowLeft') nextCol -= 1;
            else if (e.key === 'ArrowDown') nextRow += 1;
            else if (e.key === 'ArrowUp') nextRow -= 1;
            else if (e.key === 'Home') nextCol = 0;
            else if (e.key === 'End') nextCol = weeks - 1;
            else return;
            e.preventDefault();
            const targetCell = coordToCell.get(`${nextCol}:${nextRow}`);
            if (targetCell && !targetCell.isFuture) {
              const targetBtn = cellButtons.get(targetCell.dayKey);
              if (targetBtn) {
                selectedDayKey = targetCell.dayKey;
                updateTooltip(targetCell);
                targetBtn.focus();
                if (onSelectDay) onSelectDay(targetCell.dayKey);
              }
            }
          });
          cellButtons.set(cell.dayKey, btn);
          cellCoords.set(cell.dayKey, { col, row });
          coordToCell.set(`${col}:${row}`, cell);
          nonFutureKeys.push(cell.dayKey);
        }
        grid.appendChild(btn);
      }
    }

    body.appendChild(grid);
    root.appendChild(body);
    root.appendChild(tooltip);

    const initialCell = selectedDayKey
      ? data.cells.find((c) => c.dayKey === selectedDayKey) || null
      : null;
    const fallbackTabKey =
      (initialCell && initialCell.dayKey) ||
      (cellButtons.has(todayKey) ? todayKey : nonFutureKeys[nonFutureKeys.length - 1] || null);
    if (fallbackTabKey) {
      setRovingTabIndex(fallbackTabKey);
    }
    updateTooltip(initialCell);
  }

  render();

  const onMqChange = () => render();
  mq?.addEventListener?.('change', onMqChange);

  return {
    el: root,
    destroy() {
      mq?.removeEventListener?.('change', onMqChange);
    },
  };
}
