import { addDays, getCalendarDayKey } from '../../domain/daykey.js';
import { createChip, createChipGroup } from '../components/chip.js';

/**
 * P0-1: 3-tap / 30-second Onboarding flow
 * ① Welcome: "今日やる1つを、1タップで始める" + [始める] (black) + small "サンプルを見る"
 * ② Exam date: 3 chips (1か月後・3か月後・未定) + date picker (1 tap -> step ③)
 * ③ First unit: 1 card + [5分だけ始める] -> M-expand directly into Session timer
 */
export function renderOnboardingScreen(
  container,
  {
    pack = null,
    initialStep = 1,
    onSelectSample,
    onFinishAndStart,
    onSkipToToday,
  }
) {
  let step = initialStep;
  let chosenExamDate = null;
  const todayCal = getCalendarDayKey(new Date());
  const firstUnit = pack?.units?.[0] || null;

  const root = document.createElement('div');
  root.className = 'onboarding-screen';
  container.appendChild(root);

  function render() {
    root.innerHTML = '';
    const card = document.createElement('section');
    card.className = 'onboarding-card';
    card.setAttribute('aria-live', 'polite');

    const dots = document.createElement('div');
    dots.className = 'onboarding-dots';
    dots.setAttribute('aria-label', `ステップ ${step} / 3`);
    for (let i = 1; i <= 3; i += 1) {
      const d = document.createElement('span');
      d.className = `onboarding-dot${i === step ? ' is-active' : i < step ? ' is-done' : ''}`;
      dots.appendChild(d);
    }
    card.appendChild(dots);

    if (step === 1) {
      const kicker = document.createElement('p');
      kicker.className = 'onboarding-kicker';
      kicker.textContent = 'つづくノート';

      const h1 = document.createElement('h1');
      h1.className = 'onboarding-title';
      h1.textContent = '今日やる1つを、1タップで始める';

      const startBtn = document.createElement('button');
      startBtn.type = 'button';
      startBtn.className = 'btn btn-primary btn-lg pressable onboarding-cta';
      startBtn.textContent = '始める';
      startBtn.addEventListener('click', () => {
        step = 2;
        render();
      });

      const sampleBtn = document.createElement('button');
      sampleBtn.type = 'button';
      sampleBtn.className = 'text-link-btn pressable onboarding-sublink';
      sampleBtn.textContent = 'サンプルを見る';
      sampleBtn.addEventListener('click', () => {
        if (onSelectSample) onSelectSample();
      });

      card.append(kicker, h1, startBtn, sampleBtn);
    } else if (step === 2) {
      const h1 = document.createElement('h1');
      h1.className = 'onboarding-title';
      h1.textContent = '試験日はいつごろですか？';

      const sub = document.createElement('p');
      sub.className = 'onboarding-sub';
      sub.textContent = 'あとから設定でいつでも変えられます。';

      const dateInput = document.createElement('input');
      dateInput.type = 'date';
      dateInput.className = 'text-input onboarding-date-input';
      dateInput.hidden = true;
      dateInput.setAttribute('aria-label', '試験日を選ぶ');

      const advance = (dateVal) => {
        chosenExamDate = dateVal;
        step = 3;
        render();
      };

      const chips = createChipGroup([
        createChip({
          label: '1か月後',
          onClick: () => advance(addDays(todayCal, 30)),
        }),
        createChip({
          label: '3か月後',
          onClick: () => advance(addDays(todayCal, 90)),
        }),
        createChip({
          label: '未定',
          onClick: () => advance(null),
        }),
        createChip({
          label: '日付を選ぶ',
          onClick: () => {
            dateInput.hidden = false;
            dateInput.value = addDays(todayCal, 60);
            dateInput.focus();
          },
        }),
      ]);

      dateInput.addEventListener('change', () => {
        if (dateInput.value) advance(dateInput.value);
      });

      card.append(h1, sub, chips, dateInput);
    } else {
      const h1 = document.createElement('h1');
      h1.className = 'onboarding-title';
      h1.textContent = 'まずはこの1つから';

      const unitCard = document.createElement('div');
      unitCard.className = 'onboarding-unit-card';
      unitCard.dataset.expandOrigin = 'true';

      const unitMeta = document.createElement('div');
      unitMeta.className = 'onboarding-unit-meta';
      unitMeta.textContent = firstUnit
        ? `${pack?.shortName || '学習'} · 最初の単元`
        : '最初のセッション';

      const unitTitle = document.createElement('div');
      unitTitle.className = 'onboarding-unit-title';
      unitTitle.textContent = firstUnit?.title || 'まずは5分だけ進める';

      const startBtn = document.createElement('button');
      startBtn.type = 'button';
      startBtn.className = 'btn btn-primary btn-lg pressable onboarding-cta';
      startBtn.textContent = '▶ 5分だけ始める';
      startBtn.addEventListener('click', () => {
        const rect = unitCard.getBoundingClientRect();
        if (onFinishAndStart) {
          onFinishAndStart({
            examDate: chosenExamDate,
            unit: firstUnit,
            expandRect: {
              top: rect.top,
              left: rect.left,
              width: rect.width,
              height: rect.height,
            },
          });
        }
      });

      unitCard.append(unitMeta, unitTitle, startBtn);

      const laterBtn = document.createElement('button');
      laterBtn.type = 'button';
      laterBtn.className = 'text-link-btn pressable onboarding-sublink';
      laterBtn.textContent = 'あとで始める（今日画面へ）';
      laterBtn.addEventListener('click', () => {
        if (onSkipToToday) onSkipToToday({ examDate: chosenExamDate });
      });

      card.append(h1, unitCard, laterBtn);
    }

    root.appendChild(card);
  }

  render();
  return {
    destroy() {
      root.remove();
    },
  };
}
