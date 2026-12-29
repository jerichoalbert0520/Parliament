const ADMIN_ROLES = ['admin', 'speaker', 'clerk'];

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getNextUrl(user) {
  const params = new URLSearchParams(window.location.search);
  const next = params.get('next');
  if (next && next.startsWith('/') && !next.startsWith('//')) {
    return next;
  }
  if (user && user.role === 'admin') return '/admin';
  return '/';
}

function showError(msg) {
  const box = document.getElementById('auth-error');
  if (!box) return;
  if (!msg) {
    box.classList.add('hidden');
    box.textContent = '';
    return;
  }
  box.textContent = msg;
  box.classList.remove('hidden');
}

function showSuccess(msg) {
  const box = document.getElementById('auth-success');
  if (!box) return;
  if (!msg) {
    box.classList.add('hidden');
    box.textContent = '';
    return;
  }
  box.textContent = msg;
  box.classList.remove('hidden');
}

const EYE_OPEN_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';

function togglePassword(inputId, btn) {
  const input = document.getElementById(inputId);
  if (!input) return;
  const isHidden = input.type === 'password';
  input.type = isHidden ? 'text' : 'password';
  if (btn) {
    if (btn.classList.contains('pw-eye-btn')) {
      btn.innerHTML = isHidden ? EYE_OFF_SVG : EYE_OPEN_SVG;
    } else {
      btn.textContent = isHidden ? 'Hide' : 'Show';
    }
  }
}

function loadStoredUser() {
  try {
    const raw = localStorage.getItem('parliament_user');
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveStoredUser(user) {
  if (user) localStorage.setItem('parliament_user', JSON.stringify(user));
  else localStorage.removeItem('parliament_user');
}

function signOutCurrent() {
  saveStoredUser(null);
  const banner = document.getElementById('already-signed-in');
  if (banner) banner.classList.add('hidden');
}

// Preserve ?next=... across /login <-> /register links
(function preserveNextQuery() {
  const params = new URLSearchParams(window.location.search);
  const next = params.get('next');
  if (!next) return;
  const regLink = document.getElementById('to-register-link');
  const loginLink = document.getElementById('to-login-link');
  if (regLink) regLink.href = `/register?next=${encodeURIComponent(next)}`;
  if (loginLink) loginLink.href = `/login?next=${encodeURIComponent(next)}`;
})();

// --------------------
// Login Page Logic
// --------------------
const loginForm = document.getElementById('login-form');
if (loginForm) {
  const stored = loadStoredUser();
  if (stored) {
    const banner = document.getElementById('already-signed-in');
    banner.classList.remove('hidden');
    document.getElementById('signed-in-name').textContent = stored.name;
    const roleEl = document.getElementById('signed-in-role');
    roleEl.textContent = stored.role;
    roleEl.className = `role-tag role-${stored.role}`;
    document.getElementById('signed-in-admin-btn').classList.toggle('hidden', !ADMIN_ROLES.includes(stored.role));
  }

  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    showError('');
    const identifier = document.getElementById('login-identifier').value.trim();
    const password = document.getElementById('login-password').value;
    const submitBtn = document.getElementById('login-submit-btn');

    if (!identifier || !password) {
      return showError('Please enter your username/email and password.');
    }

    submitBtn.disabled = true;
    submitBtn.textContent = 'Signing in...';
    try {
      const res = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier, password })
      });
      const data = await res.json();
      if (!res.ok) {
        showError(data.error || 'Invalid credentials');
        submitBtn.disabled = false;
        submitBtn.textContent = 'Sign In';
        return;
      }
      saveStoredUser(data);
      window.location.href = getNextUrl(data);
    } catch {
      showError('Unable to reach server. Please try again.');
      submitBtn.disabled = false;
      submitBtn.textContent = 'Sign In';
    }
  });
}

// --------------------
// Register Page Logic
// --------------------
const registerForm = document.getElementById('register-form');
if (registerForm) {
  registerForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    showError('');
    showSuccess('');

    const username = document.getElementById('reg-username').value.trim();
    const password = document.getElementById('reg-password').value;
    const confirm = document.getElementById('reg-confirm').value;
    const name = document.getElementById('reg-name').value.trim();
    const position = document.getElementById('reg-position').value;
    const office = document.getElementById('reg-office').value;
    const committee = document.getElementById('reg-committee').value;
    const contactNumber = document.getElementById('reg-phone').value.trim();
    const email = document.getElementById('reg-email').value.trim();
    const submitBtn = document.getElementById('register-submit-btn');

    if (password.length < 8) {
      return showError('Password must be at least 8 characters.');
    }
    if (password !== confirm) {
      return showError('Passwords do not match.');
    }
    if (!position) {
      return showError('Please select a Position / Designation.');
    }
    if (!office) {
      return showError('Please select an Office.');
    }

    submitBtn.disabled = true;
    submitBtn.textContent = 'Creating Account...';
    try {
      const res = await fetch('/api/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username,
          password,
          name,
          position,
          office,
          committee,
          contactNumber,
          email
        })
      });
      const data = await res.json();
      if (!res.ok) {
        showError(data.error || 'Registration failed');
        submitBtn.disabled = false;
        submitBtn.textContent = 'Create Account';
        return;
      }

      saveStoredUser(data);
      showSuccess('Account created! Redirecting...');
      const params = new URLSearchParams(window.location.search);
      const next = params.get('next');
      const target = next && next.startsWith('/') && !next.startsWith('//') ? next : '/user';
      setTimeout(() => {
        window.location.href = target;
      }, 600);
    } catch {
      showError('Unable to reach server. Please try again.');
      submitBtn.disabled = false;
      submitBtn.textContent = 'Create Account';
    }
  });
}
