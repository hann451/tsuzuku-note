/**
 * Usable2 O-1 & O-2: 1-screen Onboarding (0 -> timer in 1 tap).
 * Shows the first unit immediately with [▶ 5分だけ始める].
 * Exam date is asked once after finishing the first session (O-3).
 */
export function renderOnboardingScreen(
  container,
  {
    pack = null,
    onSelectSample,
    onFinishAndStart,
    onChooseFromMap,
    onSkipToToday,
  }
) {
  const firstUnit = pack?.units?.[0] || null;

  const root = document.createElement('div');
  root.className = 'onboarding-screen';
  container.appendChild(root);

  const card = document.createElement('section');
  card.className = 'onboarding-card';
  card.setAttribute('aria-live', 'polite');

  const kicker = document.createElement('p');
  kicker.className = 'onboarding-kicker';
  kicker.textContent = 'つづくノート';

  const h1 = document.createElement('h1');
  h1.className = 'onboarding-title';
  h1.textContent = '今日やる1つ';

  const lead = document.createElement('p');
  lead.className = 'onboarding-lead';
  lead.textContent = '基本情報技術者試験の55単元を、1日5分から順に進めます';

  const unitCard = document.createElement('div');
  unitCard.className = 'onboarding-unit-card';
  unitCard.dataset.expandOrigin = 'true';

  const unitMeta = document.createElement('div');
  unitMeta.className = 'onboarding-unit-meta';
  unitMeta.textContent = firstUnit ? 'いちばん最初の単元' : '最初のセッション';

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
        examDate: undefined,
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

  const subLinks = document.createElement('div');
  subLinks.className = 'onboarding-sublinks';

  const mapBtn = document.createElement('button');
  mapBtn.type = 'button';
  mapBtn.className = 'text-link-btn pressable onboarding-sublink';
  mapBtn.textContent = '自分で選ぶ（単元マップ）';
  mapBtn.addEventListener('click', () => {
    if (onChooseFromMap) {
      onChooseFromMap();
    } else if (onSkipToToday) {
      onSkipToToday({ examDate: undefined });
    }
  });

  const sep = document.createElement('span');
  sep.className = 'onboarding-sublink-sep';
  sep.setAttribute('aria-hidden', 'true');
  sep.textContent = '·';

  const sampleBtn = document.createElement('button');
  sampleBtn.type = 'button';
  sampleBtn.className = 'text-link-btn pressable onboarding-sublink';
  sampleBtn.textContent = 'サンプルを見る';
  sampleBtn.addEventListener('click', () => {
    if (onSelectSample) onSelectSample();
  });

  subLinks.append(mapBtn, sep, sampleBtn);
  card.append(kicker, h1, lead, unitCard, subLinks);
  root.appendChild(card);

  return {
    destroy() {
      root.remove();
    },
  };
}
