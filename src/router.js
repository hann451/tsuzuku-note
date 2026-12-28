const PUBLIC_ROUTES = new Set([
  '/today',
  '/plan',
  '/map',
  '/record',
  '/settings',
  '/session',
  '/keypoints',
]);

export function isDevMode(
  search = typeof window !== 'undefined' ? window.location.search : '',
  hash = typeof window !== 'undefined' ? window.location.hash : ''
) {
  try {
    const searchParams = new URLSearchParams(search || '');
    if (searchParams.get('dev') === '1') return true;
    const hashQuery = (hash || '').split('?')[1] || '';
    const hashParams = new URLSearchParams(hashQuery);
    return hashParams.get('dev') === '1';
  } catch {
    return false;
  }
}

export function parseRoute(
  hash = typeof window !== 'undefined' ? window.location.hash : '',
  { devMode = isDevMode() } = {}
) {
  const raw = (hash || '').replace(/^#/, '');
  const path = raw.split('?')[0] || '/today';
  if (PUBLIC_ROUTES.has(path)) return path;
  if (path === '/dev/kit' && devMode) return path;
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
