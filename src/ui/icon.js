const SVG_NS = 'http://www.w3.org/2000/svg';

let spriteLoaded = false;

/**
 * Fetch assets/icons.svg once and inject it into the document so <use href="#...">
 * works reliably offline, in Safari PWA, and during View Transitions.
 */
export async function ensureIconSprite() {
  if (spriteLoaded || document.getElementById('svg-sprite-host')) {
    spriteLoaded = true;
    return;
  }
  try {
    const res = await fetch('./assets/icons.svg');
    if (!res.ok) return;
    const text = await res.text();
    const host = document.createElement('div');
    host.id = 'svg-sprite-host';
    host.setAttribute('aria-hidden', 'true');
    host.style.display = 'none';
    host.innerHTML = text;
    document.body.prepend(host);
    spriteLoaded = true;
  } catch (err) {
    console.warn('Icon sprite load failed:', err);
  }
}

function createUseSvg(symbolId, { size = 20, className = 'icon', ariaLabel = null } = {}) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('class', className);
  if (ariaLabel) {
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', ariaLabel);
  } else {
    svg.setAttribute('aria-hidden', 'true');
  }
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#${symbolId}`);
  svg.appendChild(use);
  return svg;
}

export function createIcon(name, opts = {}) {
  return createUseSvg(`icon-${name}`, opts);
}

/**
 * Render the 12px monochrome geometric track shape (Design 1):
 * exam -> square, research -> circle, assignment -> triangle.
 */
export function createTrackShape(trackIdOrShape, { ariaLabel = null } = {}) {
  let shape = trackIdOrShape;
  if (trackIdOrShape === 'exam') shape = 'square';
  else if (trackIdOrShape === 'research') shape = 'circle';
  else if (trackIdOrShape === 'assignment') shape = 'triangle';
  if (!['square', 'circle', 'triangle'].includes(shape)) {
    shape = 'square';
  }
  return createUseSvg(`shape-${shape}`, {
    size: 12,
    className: 'track-shape',
    ariaLabel,
  });
}

/**
 * Render the 16px unit status SVG (untouched/learning/reviewing/mastered).
 */
export function createUnitStatusIcon(status, { ariaLabel = null } = {}) {
  const valid = ['untouched', 'learning', 'reviewing', 'mastered'].includes(status)
    ? status
    : 'untouched';
  return createUseSvg(`status-${valid}`, {
    size: 16,
    className: 'icon',
    ariaLabel,
  });
}
