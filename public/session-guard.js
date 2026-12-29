// Shared Secure Logout & Browser Back-Button / bfcache Protection
(function initSessionGuard() {
  const STORAGE_KEY = 'parliament_user';

  function getStoredUser() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function hideProtectedRoots() {
    ['app', 'admin-app', 'user-app'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.classList.add('hidden');
    });
  }

  function forceRedirectToLogin() {
    hideProtectedRoots();
    try {
      localStorage.removeItem(STORAGE_KEY);
      sessionStorage.clear();
    } catch {}
    window.location.replace('/login');
  }

  async function verifyActiveSession() {
    const stored = getStoredUser();
    try {
      const res = await fetch(`/api/me?_t=${Date.now()}`, {
        method: 'GET',
        cache: 'no-store',
        credentials: 'same-origin'
      });

      // Server explicitly confirmed session is invalid / logged out
      if (res.status === 401) {
        forceRedirectToLogin();
        return null;
      }

      // If /api/me is 404 (older server process not yet restarted), fall back to stored user
      if (res.status === 404) {
        if (!stored || !stored.id) {
          forceRedirectToLogin();
          return null;
        }
        return stored;
      }

      if (res.ok) {
        const ct = res.headers.get('content-type') || '';
        if (ct.includes('application/json')) {
          const data = await res.json();
          if (data && data.authenticated && data.user) {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(data.user));
            return data.user;
          }
          forceRedirectToLogin();
          return null;
        }
      }
    } catch {
      // Transient network error: fall back to stored user if available
    }

    if (!stored || !stored.id) {
      forceRedirectToLogin();
      return null;
    }
    return stored;
  }

  // Secure Logout: invalidates server HttpOnly cookie, disconnects socket, clears local/session storage, replaces history
  window.secureLogout = async function (socketInstance) {
    hideProtectedRoots();
    try {
      if (socketInstance && typeof socketInstance.disconnect === 'function') {
        socketInstance.disconnect();
      }
    } catch {}

    try {
      await fetch('/api/logout', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store'
      });
    } catch {}

    try {
      localStorage.removeItem(STORAGE_KEY);
      sessionStorage.clear();
    } catch {}

    window.location.replace('/login?loggedOut=1');
  };

  window.verifyActiveSession = verifyActiveSession;

  // Guard against Browser Back/Forward cache (bfcache) restoration after logout
  window.addEventListener('pageshow', (event) => {
    if (event.persisted || !getStoredUser()) {
      verifyActiveSession();
    }
  });

  // Guard when returning to a previously open tab
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      if (!getStoredUser()) {
        forceRedirectToLogin();
      } else {
        verifyActiveSession();
      }
    }
  });

  // Instant cross-tab logout: if user logs out in another tab, redirect immediately
  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEY && !event.newValue) {
      forceRedirectToLogin();
    }
  });
})();
