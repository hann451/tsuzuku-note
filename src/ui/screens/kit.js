import { resolveTrackLabel } from '../../content/loader.js';
import { t } from '../../i18n/ja.js';
import { createTrackShape, createUnitStatusIcon } from '../icon.js';
import { createRow } from '../components/row.js';
import { createChip, createChipGroup } from '../components/chip.js';
import { createSegmented } from '../components/segmented.js';
import { openSheet } from '../components/sheet.js';
import { showToast } from '../components/toast.js';

const TOKEN_LIST = [
  { name: '--bg', label: '画面の地' },
  { name: '--surface', label: 'カード・シート' },
  { name: '--surface-press', label: '押下中の面' },
  { name: '--ink', label: '本文・主ボタン' },
  { name: '--ink-2', label: '補足（7:1+）' },
  { name: '--ink-3', label: '薄い補足（4.5:1+）' },
  { name: '--line', label: '区切り線' },
  { name: '--line-strong', label: '未完了枠・課題棒' },
  { name: '--on-ink', label: '反転ボタン文字' },
  { name: '--danger', label: '削除確認のみ' },
];

/**
 * Component catalog screen (#/dev/kit) for visual inspection of tokens & core UI parts.
 */
export function renderKitScreen(container, { settings, pack, onThemeChange, onNavigate }) {
  const page = document.createElement('div');
  page.className = 'kit-page';

  // Header
  const header = document.createElement('header');
  header.className = 'screen-header';
  const titleWrap = document.createElement('div');
  const h1 = document.createElement('h1');
  h1.className = 't-title2';
  h1.textContent = t('kit.title');
  const sub = document.createElement('p');
  sub.className = 't-subhead';
  sub.textContent = t('kit.subtitle');
  titleWrap.append(h1, sub);
  header.appendChild(titleWrap);

  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'btn btn-secondary btn-sm pressable';
  backBtn.textContent = t('kit.backToday');
  backBtn.addEventListener('click', () => onNavigate('/today'));
  header.appendChild(backBtn);
  page.appendChild(header);

  // Theme switch
  const themeSection = document.createElement('section');
  const themeLabel = document.createElement('h2');
  themeLabel.className = 'section-title';
  themeLabel.style.marginBottom = '8px';
  themeLabel.textContent = t('kit.themeLabel');
  const themeSeg = createSegmented({
    ariaLabel: t('kit.themeLabel'),
    value: settings?.theme || 'system',
    options: [
      { value: 'system', label: t('kit.themeSystem') },
      { value: 'light', label: t('kit.themeLight') },
      { value: 'dark', label: t('kit.themeDark') },
    ],
    onChange: (val) => onThemeChange(val),
  });
  themeSection.append(themeLabel, themeSeg.el);
  page.appendChild(themeSection);

  // 1. Color Tokens
  const tokSec = document.createElement('section');
  const tokH = document.createElement('h2');
  tokH.className = 'section-title';
  tokH.style.marginBottom = '8px';
  tokH.textContent = t('kit.sectionTokens');
  const swatchGrid = document.createElement('div');
  swatchGrid.className = 'kit-swatch-grid';
  for (const tok of TOKEN_LIST) {
    const sw = document.createElement('div');
    sw.className = 'kit-swatch';
    const box = document.createElement('div');
    box.className = 'kit-swatch-color';
    box.style.backgroundColor = `var(${tok.name})`;
    const meta = document.createElement('div');
    meta.className = 'kit-swatch-meta';
    const nameEl = document.createElement('div');
    nameEl.className = 'kit-swatch-name';
    nameEl.textContent = tok.name;
    const descEl = document.createElement('div');
    descEl.className = 't-footnote';
    descEl.textContent = tok.label;
    meta.append(nameEl, descEl);
    sw.append(box, meta);
    swatchGrid.appendChild(sw);
  }
  tokSec.append(tokH, swatchGrid);
  page.appendChild(tokSec);

  // 2. Typography
  const typeSec = document.createElement('section');
  const typeH = document.createElement('h2');
  typeH.className = 'section-title';
  typeH.style.marginBottom = '8px';
  typeH.textContent = t('kit.sectionTypography');
  const typeCard = document.createElement('div');
  typeCard.className = 'card kit-type-stack';
  const samples = [
    ['t-title1 tabular', 'Title1 · 1時間20分（28/34 600）'],
    ['t-title2', 'Title2 · 12月26日（土）（22/28 600）'],
    ['t-headline', 'Headline · レポート第3回（17/24 600）'],
    ['t-body', 'Body · 本文と入力欄は17px以上を守る（17/26 400）'],
    ['t-subhead tabular', 'Subhead · あと2日 · 合計45分（15/22 400）'],
    ['t-footnote tabular', 'Footnote · 昨日 22:40（13/18 400）'],
  ];
  for (const [cls, text] of samples) {
    const p = document.createElement('p');
    p.className = cls;
    p.textContent = text;
    typeCard.appendChild(p);
  }
  typeSec.append(typeH, typeCard);
  page.appendChild(typeSec);

  // 3. Shapes & Unit Status
  const shapeSec = document.createElement('section');
  const shapeH = document.createElement('h2');
  shapeH.className = 'section-title';
  shapeH.style.marginBottom = '8px';
  shapeH.textContent = t('kit.sectionShapes');
  const shapeCard = document.createElement('div');
  shapeCard.className = 'card kit-type-stack';

  const trackRow = document.createElement('div');
  trackRow.className = 'kit-inline-row';
  for (const id of ['exam', 'research', 'assignment']) {
    const pill = document.createElement('span');
    pill.className = 'kit-shape-pill';
    pill.append(createTrackShape(id), document.createTextNode(resolveTrackLabel(id, settings, pack)));
    trackRow.appendChild(pill);
  }

  const statusRow = document.createElement('div');
  statusRow.className = 'kit-inline-row';
  for (const st of ['untouched', 'learning', 'reviewing', 'mastered']) {
    const pill = document.createElement('span');
    pill.className = 'kit-shape-pill';
    pill.append(
      createUnitStatusIcon(st),
      document.createTextNode(t(`detail.unitStatus.${st}`))
    );
    statusRow.appendChild(pill);
  }
  shapeCard.append(trackRow, statusRow);
  shapeSec.append(shapeH, shapeCard);
  page.appendChild(shapeSec);

  // 4. Rows
  const rowSec = document.createElement('section');
  const rowH = document.createElement('h2');
  rowH.className = 'section-title';
  rowH.style.marginBottom = '8px';
  rowH.textContent = t('kit.sectionRows');
  const ul = document.createElement('ul');
  ul.className = 'row-list';
  ul.append(
    createRow({
      title: 'レポート第3回',
      trackId: 'assignment',
      metaText: 'あと2日',
      onClick: () => showToast('行タップ: レポート第3回'),
      onCheck: ({ rowEl, checkBtn }) => {
        const next = !checkBtn.classList.contains('is-checked');
        checkBtn.classList.toggle('is-checked', next);
        rowEl.classList.toggle('is-completed', next);
      },
    }),
    createRow({
      title: '復習：論理演算と集合',
      trackId: 'exam',
      metaText: '期限今日',
      metaIsBadge: true,
      onClick: () => showToast('行タップ: 論理演算と集合'),
      onCheck: ({ rowEl, checkBtn }) => {
        const next = !checkBtn.classList.contains('is-checked');
        checkBtn.classList.toggle('is-checked', next);
        rowEl.classList.toggle('is-completed', next);
      },
    }),
    createRow({
      title: '長い架空タイトルの折り返し確認用サンプル課題（2行で省略されて右の補足が押し出されないことを確認する）',
      trackId: 'research',
      metaText: '期限切れ',
      metaIsBadge: true,
      onClick: () => showToast('行タップ: 長いタイトル'),
      onCheck: ({ rowEl, checkBtn }) => {
        const next = !checkBtn.classList.contains('is-checked');
        checkBtn.classList.toggle('is-checked', next);
        rowEl.classList.toggle('is-completed', next);
      },
    })
  );
  rowSec.append(rowH, ul);
  page.appendChild(rowSec);

  // 5. Chips
  const chipSec = document.createElement('section');
  const chipH = document.createElement('h2');
  chipH.className = 'section-title';
  chipH.style.marginBottom = '8px';
  chipH.textContent = t('kit.sectionChips');
  let selectedChip = '明日';
  const chipLabels = ['なし', '明日', '金曜', '来週'];
  const chipBtns = [];
  const chipGroup = createChipGroup(
    chipLabels.map((lbl) => {
      const btn = createChip({
        label: lbl,
        selected: lbl === selectedChip,
        onClick: () => {
          selectedChip = lbl;
          for (const b of chipBtns) {
            const on = b.textContent === selectedChip;
            b.classList.toggle('is-selected', on);
            b.setAttribute('aria-pressed', on ? 'true' : 'false');
          }
        },
      });
      chipBtns.push(btn);
      return btn;
    })
  );
  chipSec.append(chipH, chipGroup);
  page.appendChild(chipSec);

  // 6. Segmented
  const segSec = document.createElement('section');
  const segH = document.createElement('h2');
  segH.className = 'section-title';
  segH.style.marginBottom = '8px';
  segH.textContent = t('kit.sectionSegmented');
  const seg = createSegmented({
    ariaLabel: 'デモ切替',
    value: 'assignment',
    options: [
      { value: 'assignment', label: '課題' },
      { value: 'research', label: '研究' },
    ],
    onChange: (v) => showToast(`選択: ${v}`),
  });
  segSec.append(segH, seg.el);
  page.appendChild(segSec);

  // 7. Sheet & Toast
  const actSec = document.createElement('section');
  const actH = document.createElement('h2');
  actH.className = 'section-title';
  actH.style.marginBottom = '8px';
  actH.textContent = t('kit.sectionActions');
  const actRow = document.createElement('div');
  actRow.className = 'chip-group';

  const sheetBtn = document.createElement('button');
  sheetBtn.type = 'button';
  sheetBtn.className = 'btn btn-primary btn-sm pressable';
  sheetBtn.textContent = t('kit.openSheetBtn');
  sheetBtn.addEventListener('click', () => {
    openSheet({
      title: 'シートの動作テスト',
      content: ({ close }) => {
        const wrap = document.createElement('div');
        wrap.className = 'sheet-actions-col';
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'text-input';
        input.placeholder = '17px入力欄（ズームしない）';
        const done = document.createElement('button');
        done.type = 'button';
        done.className = 'btn btn-primary pressable';
        done.textContent = '閉じる';
        done.addEventListener('click', () => close('done'));
        wrap.append(input, done);
        return wrap;
      },
    });
  });

  const toastBtn = document.createElement('button');
  toastBtn.type = 'button';
  toastBtn.className = 'btn btn-secondary btn-sm pressable';
  toastBtn.textContent = t('kit.showToastBtn');
  toastBtn.addEventListener('click', () => showToast('45分を記録しました'));

  const undoBtn = document.createElement('button');
  undoBtn.type = 'button';
  undoBtn.className = 'btn btn-secondary btn-sm pressable';
  undoBtn.textContent = t('kit.showUndoToastBtn');
  undoBtn.addEventListener('click', () =>
    showToast('完了しました', {
      actionLabel: t('today.toastUndo'),
      onAction: () => showToast('取り消しました'),
      durationMs: 4000,
    })
  );

  actRow.append(sheetBtn, toastBtn, undoBtn);
  actSec.append(actH, actRow);
  page.appendChild(actSec);

  container.appendChild(page);
}
