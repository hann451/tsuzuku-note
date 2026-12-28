/**
 * Create a Segmented Control component (Design 3-2, keyboard & touch accessible).
 */
export function createSegmented({ options = [], value = null, ariaLabel = '', onChange = null }) {
  const wrap = document.createElement('div');
  wrap.className = 'segmented';
  wrap.setAttribute('role', 'tablist');
  if (ariaLabel) wrap.setAttribute('aria-label', ariaLabel);

  let current = value ?? options[0]?.value;
  const buttons = [];

  function select(nextVal, emit = true) {
    current = nextVal;
    for (const btn of buttons) {
      const active = btn.dataset.value === String(current);
      btn.classList.toggle('is-selected', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
      btn.tabIndex = active ? 0 : -1;
    }
    if (emit && onChange) onChange(current);
  }

  options.forEach((opt, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'segmented-btn pressable';
    btn.setAttribute('role', 'tab');
    btn.dataset.value = String(opt.value);
    btn.textContent = opt.label;
    const active = opt.value === current;
    const isDisabled = Boolean(opt.disabled);
    btn.disabled = isDisabled;
    if (isDisabled) btn.setAttribute('aria-disabled', 'true');
    btn.classList.toggle('is-selected', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
    btn.tabIndex = active && !isDisabled ? 0 : -1;

    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      select(opt.value, true);
    });
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const delta = e.key === 'ArrowRight' ? 1 : -1;
        for (let step = 1; step <= options.length; step += 1) {
          const nextIdx = (idx + delta * step + options.length) % options.length;
          if (!buttons[nextIdx].disabled) {
            select(options[nextIdx].value, true);
            buttons[nextIdx].focus();
            break;
          }
        }
      }
    });

    buttons.push(btn);
    wrap.appendChild(btn);
  });

  return {
    el: wrap,
    setValue(v) {
      select(v, false);
    },
    getValue() {
      return current;
    },
  };
}
