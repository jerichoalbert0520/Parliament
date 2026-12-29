// Shared Edit Profile, Change Password & Representative Profile View Modals
(function initAccountModals() {
  const POSITION_OPTIONS = [
    'Chief Statistical Specialist',
    'Supervising Statistical Specialist',
    'Statistical Specialist II',
    'Statistical Specialist I',
    'Senior Statistical Analyst',
    'Statistical Analyst',
    'Statistical Assistant',
    'Information Officer I',
    'Registration Officer IV',
    'Registration Officer III',
    'Registration Officer II',
    'Registration Officer I',
    'Administrative Officer',
    'Accountant',
    'Administrative Assistant',
    'Clerk',
    'Driver',
    'Utility'
  ];

  const OFFICE_OPTIONS = [
    'Provincial Statistical Office (PSO)',
    'Civil Registry System (CRS)',
    'Philippine Identification System (PhilSys)',
    'Statistical Operations and Coordination',
    'Statistical Information Services'
  ];

  const COMMITTEE_OPTIONS = [
    'Provincial Statistics Committee (PSC)',
    'Regional Statistics Committee (RSC)'
  ];

  let pendingPhotoUrl = '';

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function populateSelectWithValue(selectEl, options, currentVal, placeholder) {
    const val = (currentVal || '').trim();
    selectEl.innerHTML =
      `<option value="">${placeholder}</option>` +
      options.map((opt) => `<option value="${opt.replace(/"/g, '&quot;')}">${opt.replace(/</g, '&lt;')}</option>`).join('');
    selectEl.value = options.includes(val) ? val : '';
  }

  function renderAvatarThumb(el, user) {
    if (!el || !user) return;
    if (user.photoUrl) {
      el.innerHTML = `<img src="${esc(user.photoUrl)}" alt="${esc(user.name)}" />`;
    } else {
      el.textContent = user.avatar || 'US';
    }
  }

  function updatePhotoPreview(photoUrl, initials) {
    const box = document.getElementById('apm-photo-preview');
    if (!box) return;
    if (photoUrl) {
      box.innerHTML = `<img src="${esc(photoUrl)}" alt="Profile photo" />`;
    } else {
      box.textContent = initials || 'US';
    }
  }

  function ensureModals() {
    if (document.getElementById('account-profile-modal')) return;

    const wrapper = document.createElement('div');
    wrapper.innerHTML = `
      <div id="account-profile-modal" class="modal hidden" role="dialog" aria-modal="true" aria-labelledby="apm-heading">
        <div class="modal-card modal-md">
          <div class="panel-header" style="padding-bottom: 10px; border-bottom: 1px solid #e2e8f0;">
            <h3 id="apm-heading" style="margin:0;">Edit Profile</h3>
            <button type="button" class="btn-icon-remove" style="color:#64748b;" onclick="closeAccountModal('account-profile-modal')" aria-label="Close">✕</button>
          </div>
          <div id="apm-msg" class="auth-alert hidden" style="margin:0;"></div>
          <form id="apm-form" class="reg-form-stack" style="margin-top: 4px;">
            <div class="photo-upload-row">
              <div id="apm-photo-preview" class="rep-modal-photo" style="width:56px;height:56px;font-size:18px;border-radius:10px;">US</div>
              <div style="flex:1;">
                <input type="file" id="apm-photo-input" class="hidden" accept="image/*" />
                <div class="btn-group">
                  <button type="button" class="btn btn-xs btn-outline" onclick="document.getElementById('apm-photo-input').click()">📷 Upload Photo</button>
                  <button type="button" class="btn btn-xs btn-outline" onclick="clearProfilePhoto()">Remove</button>
                </div>
                <small class="muted" style="display:block;margin-top:4px;">Shown on your Representative Card & topbar.</small>
              </div>
            </div>

            <div class="form-row">
              <label class="reg-field">
                <span class="reg-label">FULL NAME <span class="req">*</span></span>
                <input type="text" id="apm-name" required />
              </label>
              <label class="reg-field">
                <span class="reg-label">USERNAME <span class="req">*</span></span>
                <input type="text" id="apm-username" required />
              </label>
            </div>

            <div class="form-row">
              <label class="reg-field">
                <span class="reg-label">POSITION / DESIGNATION</span>
                <select id="apm-position"></select>
              </label>
              <label class="reg-field">
                <span class="reg-label">OFFICE</span>
                <select id="apm-office"></select>
              </label>
            </div>

            <div class="form-row">
              <label class="reg-field">
                <span class="reg-label">COMMITTEE</span>
                <select id="apm-committee"></select>
              </label>
              <label class="reg-field">
                <span class="reg-label">CONTACT NUMBER</span>
                <input type="tel" id="apm-phone" placeholder="e.g. 09171234567" />
              </label>
            </div>

            <label class="reg-field">
              <span class="reg-label">EMAIL ADDRESS</span>
              <input type="email" id="apm-email" placeholder="e.g. name@example.com" />
            </label>

            <div class="btn-group" style="margin-top: 6px;">
              <button type="submit" id="apm-save-btn" class="btn btn-dark" style="margin-top:0;">Save Profile</button>
              <button type="button" class="btn btn-outline" onclick="closeAccountModal('account-profile-modal')">Close</button>
            </div>
          </form>
        </div>
      </div>

      <div id="account-password-modal" class="modal hidden" role="dialog" aria-modal="true" aria-labelledby="apw-heading">
        <div class="modal-card">
          <div class="panel-header" style="padding-bottom: 10px; border-bottom: 1px solid #e2e8f0;">
            <h3 id="apw-heading" style="margin:0;">Change Password</h3>
            <button type="button" class="btn-icon-remove" style="color:#64748b;" onclick="closeAccountModal('account-password-modal')" aria-label="Close">✕</button>
          </div>
          <div id="apw-msg" class="auth-alert hidden" style="margin:0;"></div>
          <form id="apw-form" class="reg-form-stack" style="margin-top: 4px;">
            <label class="reg-field">
              <span class="reg-label">CURRENT PASSWORD <span class="req">*</span></span>
              <input type="password" id="apw-current" required placeholder="Enter current password" />
            </label>
            <label class="reg-field">
              <span class="reg-label">NEW PASSWORD <span class="req">*</span></span>
              <input type="password" id="apw-new" required minlength="3" placeholder="Enter new password" />
            </label>
            <label class="reg-field">
              <span class="reg-label">CONFIRM NEW PASSWORD <span class="req">*</span></span>
              <input type="password" id="apw-confirm" required minlength="3" placeholder="Re-enter new password" />
            </label>
            <div class="btn-group" style="margin-top: 6px;">
              <button type="submit" id="apw-save-btn" class="btn btn-dark" style="margin-top:0;">Update Password</button>
              <button type="button" class="btn btn-outline" onclick="closeAccountModal('account-password-modal')">Close</button>
            </div>
          </form>
        </div>
      </div>

      <div id="rep-profile-modal" class="modal hidden" role="dialog" aria-modal="true" aria-labelledby="rpm-name">
        <div class="modal-card modal-md">
          <div class="panel-header" style="padding-bottom: 10px; border-bottom: 1px solid #e2e8f0;">
            <h3 style="margin:0;">Representative Profile</h3>
            <button type="button" class="btn-icon-remove" style="color:#64748b;" onclick="closeAccountModal('rep-profile-modal')" aria-label="Close">✕</button>
          </div>
          <div class="rep-modal-hero">
            <div id="rpm-photo" class="rep-modal-photo">US</div>
            <div>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <h2 id="rpm-name" style="margin:0;font-size:20px;">Name</h2>
                <span id="rpm-status" class="badge live">ACTIVE</span>
              </div>
              <div id="rpm-pos-office" class="rep-role-line" style="margin-top:4px;"></div>
              <div id="rpm-committee" class="rep-sub-line"></div>
            </div>
          </div>
          <div id="rpm-details" class="info-list"></div>
          <div class="modal-actions" id="rpm-actions">
            <button type="button" class="btn btn-dark" style="margin-top:0;" onclick="closeAccountModal('rep-profile-modal')">Close</button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(wrapper);

    ['account-profile-modal', 'account-password-modal', 'rep-profile-modal'].forEach((id) => {
      const modal = document.getElementById(id);
      modal.addEventListener('click', (e) => {
        if (e.target === modal) closeAccountModal(id);
      });
    });

    // Profile photo file input handler
    document.getElementById('apm-photo-input').addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      if (file.size > 5 * 1024 * 1024) {
        const msgBox = document.getElementById('apm-msg');
        msgBox.textContent = 'Profile photo must be under 5 MB.';
        msgBox.className = 'auth-alert';
        return;
      }
      const user = getStoredAccountUser();
      if (!user) return;
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const res = await fetch('/api/uploads', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-user-id': user.id
            },
            body: JSON.stringify({
              fileName: file.name,
              mimeType: file.type || 'image/png',
              dataBase64: reader.result
            })
          });
          const ct = res.headers.get('content-type') || '';
          if (!ct.includes('application/json')) throw new Error('Please restart the server to enable photo uploads.');
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || 'Upload failed');
          pendingPhotoUrl = data.url;
          updatePhotoPreview(pendingPhotoUrl, user.avatar);
        } catch (err) {
          const msgBox = document.getElementById('apm-msg');
          msgBox.textContent = err.message || 'Failed to upload photo.';
          msgBox.className = 'auth-alert';
        }
      };
      reader.readAsDataURL(file);
    });

    document.getElementById('apm-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const user = getStoredAccountUser();
      if (!user) return;
      const msgBox = document.getElementById('apm-msg');
      msgBox.classList.add('hidden');

      const btn = document.getElementById('apm-save-btn');
      btn.disabled = true;
      btn.textContent = 'Saving...';

      const payload = {
        name: document.getElementById('apm-name').value.trim(),
        username: document.getElementById('apm-username').value.trim(),
        position: document.getElementById('apm-position').value,
        office: document.getElementById('apm-office').value,
        committee: document.getElementById('apm-committee').value,
        phone: document.getElementById('apm-phone').value.trim(),
        email: document.getElementById('apm-email').value.trim(),
        photoUrl: pendingPhotoUrl
      };

      try {
        const res = await fetch('/api/users/me', {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'x-user-id': user.id
          },
          body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (!res.ok) {
          msgBox.textContent = data.error || 'Failed to update profile';
          msgBox.className = 'auth-alert';
          btn.disabled = false;
          btn.textContent = 'Save Profile';
          return;
        }

        localStorage.setItem('parliament_user', JSON.stringify(data));
        const nameEl = document.getElementById('current-user-name');
        const avatarEl = document.getElementById('current-user-avatar');
        if (nameEl) nameEl.textContent = data.name;
        renderAvatarThumb(avatarEl, data);

        closeAccountModal('account-profile-modal');
        if (typeof showToast === 'function') {
          showToast('Profile updated successfully');
        }
        if (typeof fetchProfile === 'function') fetchProfile();
        if (typeof fetchOverview === 'function') fetchOverview();
      } catch {
        msgBox.textContent = 'Unable to save profile. Please try again.';
        msgBox.className = 'auth-alert';
      } finally {
        btn.disabled = false;
        btn.textContent = 'Save Profile';
      }
    });

    document.getElementById('apw-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const user = getStoredAccountUser();
      if (!user) return;
      const msgBox = document.getElementById('apw-msg');
      msgBox.classList.add('hidden');

      const currentPassword = document.getElementById('apw-current').value;
      const newPassword = document.getElementById('apw-new').value;
      const confirmPassword = document.getElementById('apw-confirm').value;

      if (newPassword !== confirmPassword) {
        msgBox.textContent = 'New passwords do not match.';
        msgBox.className = 'auth-alert';
        return;
      }

      const btn = document.getElementById('apw-save-btn');
      btn.disabled = true;
      btn.textContent = 'Updating...';

      try {
        const res = await fetch('/api/users/me/password', {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'x-user-id': user.id
          },
          body: JSON.stringify({ currentPassword, newPassword })
        });
        const data = await res.json();
        if (!res.ok) {
          msgBox.textContent = data.error || 'Failed to update password';
          msgBox.className = 'auth-alert';
          btn.disabled = false;
          btn.textContent = 'Update Password';
          return;
        }

        document.getElementById('apw-current').value = '';
        document.getElementById('apw-new').value = '';
        document.getElementById('apw-confirm').value = '';
        closeAccountModal('account-password-modal');
        if (typeof showToast === 'function') {
          showToast('Password updated successfully');
        } else {
          alert('Password updated successfully.');
        }
      } catch {
        msgBox.textContent = 'Unable to update password. Please try again.';
        msgBox.className = 'auth-alert';
      } finally {
        btn.disabled = false;
        btn.textContent = 'Update Password';
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeAccountModal('account-profile-modal');
        closeAccountModal('account-password-modal');
        closeAccountModal('rep-profile-modal');
      }
    });
  }

  function getStoredAccountUser() {
    try {
      const raw = localStorage.getItem('parliament_user');
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  window.clearProfilePhoto = function () {
    pendingPhotoUrl = '';
    const user = getStoredAccountUser();
    updatePhotoPreview('', user?.avatar || 'US');
  };

  window.closeAccountModal = function (id) {
    const el = document.getElementById(id);
    if (el) el.classList.add('hidden');
  };

  window.openEditProfileModal = async function () {
    ensureModals();
    const user = getStoredAccountUser();
    if (!user) return;
    let latest = user;
    try {
      const res = await fetch('/api/users');
      if (res.ok) {
        const list = await res.json();
        const found = list.find((u) => u.id === user.id);
        if (found) latest = found;
      }
    } catch {}

    pendingPhotoUrl = latest.photoUrl || '';
    updatePhotoPreview(pendingPhotoUrl, latest.avatar || 'US');
    document.getElementById('apm-msg').classList.add('hidden');
    document.getElementById('apm-name').value = latest.name || '';
    document.getElementById('apm-username').value = latest.username || '';
    populateSelectWithValue(
      document.getElementById('apm-position'),
      POSITION_OPTIONS,
      latest.position || latest.title || '',
      'Select Position / Designation'
    );
    populateSelectWithValue(
      document.getElementById('apm-office'),
      OFFICE_OPTIONS,
      latest.office || '',
      'Select Office'
    );
    populateSelectWithValue(
      document.getElementById('apm-committee'),
      COMMITTEE_OPTIONS,
      latest.committee || '',
      'Select Committee'
    );
    document.getElementById('apm-phone').value = latest.phone || '';
    document.getElementById('apm-email').value = latest.email || '';
    document.getElementById('account-profile-modal').classList.remove('hidden');
  };

  window.openChangePasswordModal = function () {
    ensureModals();
    document.getElementById('apw-msg').classList.add('hidden');
    document.getElementById('apw-current').value = '';
    document.getElementById('apw-new').value = '';
    document.getElementById('apw-confirm').value = '';
    document.getElementById('account-password-modal').classList.remove('hidden');
  };

  window.openRepProfileModal = function (rep, extra = {}) {
    ensureModals();
    if (!rep) return;
    const photoEl = document.getElementById('rpm-photo');
    if (rep.photoUrl) {
      photoEl.innerHTML = `<img src="${esc(rep.photoUrl)}" alt="${esc(rep.name)}" />`;
    } else {
      photoEl.textContent = rep.avatar || 'US';
    }
    document.getElementById('rpm-name').textContent = rep.name || 'Representative';
    const isPresent = extra.isPresent;
    const statusEl = document.getElementById('rpm-status');
    statusEl.textContent = isPresent ? 'ACTIVE · PRESENT' : 'ACTIVE';
    statusEl.className = 'badge live';

    const pos = rep.position || rep.title || 'Parliament Member';
    const office = rep.office || '';
    document.getElementById('rpm-pos-office').innerHTML = office
      ? `${esc(pos)} — <strong>${esc(office)}</strong>`
      : esc(pos);
    document.getElementById('rpm-committee').textContent = rep.committee || '';

    document.getElementById('rpm-details').innerHTML = `
      <div class="info-row"><span>ID</span><strong>${esc(extra.displayId ?? rep.id)}</strong></div>
      <div class="info-row"><span>Username</span><strong>@${esc(rep.username || rep.id)}</strong></div>
      <div class="info-row"><span>Role</span><span class="role-tag role-${esc(rep.role)}">${esc(rep.role)}</span></div>
      <div class="info-row"><span>Email Address</span><strong>${esc(rep.email || '—')}</strong></div>
      <div class="info-row"><span>Contact Number</span><strong>${esc(rep.phone || '—')}</strong></div>
      <div class="info-row"><span>Motions Authored</span><strong>${extra.authoredCount ?? 0}</strong></div>
    `;

    const actions = document.getElementById('rpm-actions');
    actions.innerHTML =
      (extra.canEdit && typeof openUserModal === 'function'
        ? `<button type="button" class="btn btn-outline" onclick="closeAccountModal('rep-profile-modal'); openUserModal('${esc(rep.id)}')">Edit Account</button>`
        : '') +
      `<button type="button" class="btn btn-dark" style="margin-top:0;" onclick="closeAccountModal('rep-profile-modal')">Close</button>`;

    document.getElementById('rep-profile-modal').classList.remove('hidden');
  };
})();
