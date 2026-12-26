const VALID_ROUTES = new Set([
  '/today',
  '/plan',
  '/map',
  '/record',
  '/settings',
  '/session',
  '/dev/kit',
]);

export function parseRoute(hash = window.location.hash) {
  const raw = (hash || '').replace(/^#/, '');
  const path = raw.split('?')[0] || '/today';
  if (VALID_ROUTES.has(path)) return path;
  return '/today';
}

export function navigate(path, { transition = false } = {}) {
  const targetHash = `#${path.startsWith('/') ? path : `/${path}`}`;
  if (window.location.hash === targetHash) return;

  const reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  if (transition && !reduced && typeof document.startViewTransition === 'function') {
    document.startViewTransition(() => {
      window.location.hash = targetHash;
    });
  } else {
    window.location.hash = targetHash;
  }
}

export function createRouter(onRoute) {
  let current = null;

  function handleChange() {
    const next = parseRoute(window.location.hash);
    if (!window.location.hash || window.location.hash === '#' || window.location.hash === '#/') {
      window.history.replaceState(null, '', '#/today');
    }
    const prev = current;
    current = next;
    onRoute(next, prev);
  }

  window.addEventListener('hashchange', handleChange);

  return {
    start() {
      handleChange();
    },
    getCurrent() {
      return current || parseRoute(window.location.hash);
    },
    destroy() {
      window.removeEventListener('hashchange', handleChange);
    },
  };
}
