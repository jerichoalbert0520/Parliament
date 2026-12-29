const socket = io();
const ADMIN_ROLES = ['admin', 'speaker', 'clerk'];

let currentUser = null;
let profileData = null;
let pendingUserMotionFiles = [];
let urepPage = 1;
const REPS_PER_PAGE = 8;

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function uploadSelectedFiles(files) {
  const uploaded = [];
  for (const file of files) {
    if (file.size > 10 * 1024 * 1024) throw new Error(`"${file.name}" exceeds the 10 MB limit.`);
    const dataBase64 = await readFileAsDataUrl(file);
    const res = await fetch('/api/uploads', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ fileName: file.name, mimeType: file.type || 'application/octet-stream', dataBase64 })
    });
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('application/json')) {
      throw new Error(
        res.status === 404
          ? 'Upload API not found — please restart the server (Ctrl+C, then npm start) and try again.'
          : `Upload failed (HTTP ${res.status}). Please restart the server and ensure the file is under 10 MB.`
      );
    }
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `Failed to upload ${file.name}`);
    uploaded.push(data);
  }
  return uploaded;
}

function formatVoteLabel(choice) {
  if (choice === 'aye' || choice === 'yes') return 'YES';
  if (choice === 'nay' || choice === 'no') return 'NO';
  return 'ABSTAIN';
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(message, type = 'success') {
  const toast = document.getElementById('toast');
  toast.textContent = message;
  toast.className = `toast ${type}`;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => toast.classList.add('hidden'), 3200);
}

function authHeaders() {
  return {
    'Content-Type': 'application/json',
    'x-user-id': currentUser ? currentUser.id : ''
  };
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

function generateQrSvg(text) {
  const size = 21;
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const cells = [];
  const isFinder = (r, c) =>
    (r < 7 && c < 7) || (r < 7 && c >= size - 7) || (r >= size - 7 && c < 7);

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      let dark = false;
      if (isFinder(r, c)) {
        const lr = r < 7 ? r : r - (size - 7);
        const lc = c < 7 ? c : c - (size - 7);
        dark =
          lr === 0 || lr === 6 || lc === 0 || lc === 6 ||
          (lr >= 2 && lr <= 4 && lc >= 2 && lc <= 4);
      } else {
        const seed = Math.imul(hash ^ (r * 73 + c * 137), 2654435761) >>> 0;
        dark = (seed & 3) === 0 || ((r + c) % 5 === 0 && (seed & 1) === 1);
      }
      if (dark) {
        cells.push(`<rect x="${c * 8}" y="${r * 8}" width="8" height="8" rx="1"/>`);
      }
    }
  }
  return `<svg width="168" height="168" viewBox="0 0 ${size * 8} ${size * 8}" fill="#111827" xmlns="http://www.w3.org/2000/svg">${cells.join('')}</svg>`;
}

async function init() {
  const stored = loadStoredUser();
  if (!stored) {
    window.location.href = '/login?next=/user';
    return;
  }
  const res = await fetch('/api/users');
  const users = await res.json();
  const fresh = users.find((u) => u.id === stored.id);
  if (!fresh) {
    saveStoredUser(null);
    window.location.href = '/login?next=/user';
    return;
  }
  currentUser = fresh;
  saveStoredUser(fresh);
  enterUserPortal();
}

function enterUserPortal() {
  document.getElementById('user-app').classList.remove('hidden');
  document.getElementById('current-user-name').textContent = currentUser.name;
  const avEl = document.getElementById('current-user-avatar');
  if (currentUser.photoUrl) avEl.innerHTML = `<img src="${escapeHtml(currentUser.photoUrl)}" alt="${escapeHtml(currentUser.name)}" />`;
  else avEl.textContent = currentUser.avatar || 'US';
  document.getElementById('nav-admin-link').classList.toggle('hidden', !ADMIN_ROLES.includes(currentUser.role));
  const params = new URLSearchParams(window.location.search);
  const tabParam = params.get('tab');
  const sectionParam = params.get('section');
  if (tabParam && document.getElementById(`utab-${tabParam}`)) {
    switchUserTab(tabParam);
  }
  restoreSidebarState();
  fetchProfile().then(() => {
    if (sectionParam === 'profile' && typeof openEditProfileModal === 'function') openEditProfileModal();
    if (sectionParam === 'password' && typeof openChangePasswordModal === 'function') openChangePasswordModal();
  });
}

function toggleUserMenu(e) {
  if (e) e.stopPropagation();
  const menu = document.getElementById('user-menu');
  const drop = document.getElementById('user-menu-dropdown');
  if (!menu || !drop) return;
  const willOpen = drop.classList.contains('hidden');
  drop.classList.toggle('hidden', !willOpen);
  menu.classList.toggle('open', willOpen);
}

function closeUserMenu() {
  const menu = document.getElementById('user-menu');
  const drop = document.getElementById('user-menu-dropdown');
  if (menu) menu.classList.remove('open');
  if (drop) drop.classList.add('hidden');
}

function openAccountAction(section) {
  closeUserMenu();
  if (section === 'password') openChangePasswordModal();
  else openEditProfileModal();
}

document.addEventListener('click', (e) => {
  const menu = document.getElementById('user-menu');
  if (menu && !menu.contains(e.target)) closeUserMenu();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeUserMenu();
});

function logout() {
  currentUser = null;
  saveStoredUser(null);
  window.location.href = '/login?next=/user';
}

async function fetchProfile() {
  if (!currentUser) return;
  const res = await fetch(`/api/users/${encodeURIComponent(currentUser.id)}/profile`);
  if (!res.ok) return showToast('Failed to load user profile', 'error');
  profileData = await res.json();

  currentUser = profileData.user;
  saveStoredUser(currentUser);
  document.getElementById('current-user-name').textContent = currentUser.name;
  const avEl = document.getElementById('current-user-avatar');
  if (currentUser.photoUrl) avEl.innerHTML = `<img src="${escapeHtml(currentUser.photoUrl)}" alt="${escapeHtml(currentUser.name)}" />`;
  else avEl.textContent = currentUser.avatar || 'US';
  document.getElementById('nav-admin-link').classList.toggle('hidden', !ADMIN_ROLES.includes(currentUser.role));

  renderProfile();
}

socket.on('state:sync', () => {
  if (currentUser) fetchProfile();
});

function toggleSidebar() {
  const shell = document.getElementById('user-page-shell');
  if (!shell) return;
  const collapsed = shell.classList.toggle('sidebar-collapsed');
  localStorage.setItem('parliament_sidebar_collapsed', collapsed ? '1' : '0');
}

function restoreSidebarState() {
  const shell = document.getElementById('user-page-shell');
  if (!shell) return;
  if (localStorage.getItem('parliament_sidebar_collapsed') === '1') {
    shell.classList.add('sidebar-collapsed');
  }
}

function toggleGroup(groupId) {
  const el = document.getElementById(groupId);
  if (el) el.classList.toggle('collapsed');
}

function switchUserTab(tabName) {
  document.querySelectorAll('.sidebar-nav .nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  document.querySelectorAll('.utab-section').forEach((sec) => {
    sec.classList.toggle('hidden', sec.id !== `utab-${tabName}`);
  });
}

function renderProfile() {
  if (!profileData) return;
  const { user, session, attendance, stats, openVotes, votingHistory, authoredMotions, proposedAmendments, personalLogs } = profileData;
  const isObserver = user.role === 'observer';
  const canVote = ['member', 'speaker'].includes(user.role);

  document.getElementById('user-session-name').textContent = `${session.title} (${session.date})`;
  const sBadge = document.getElementById('user-session-badge');
  sBadge.textContent = session.status.toUpperCase();
  sBadge.className = `badge ${session.status}`;

  // Hero card
  const heroAv = document.getElementById('profile-avatar');
  if (user.photoUrl) heroAv.innerHTML = `<img src="${escapeHtml(user.photoUrl)}" alt="${escapeHtml(user.name)}" style="width:100%;height:100%;object-fit:cover;border-radius:50%;" />`;
  else heroAv.textContent = user.avatar || 'US';
  document.getElementById('profile-name').textContent = user.name;
  document.getElementById('profile-title').textContent = user.email ? `${user.title} · ${user.email}` : user.title;
  const roleEl = document.getElementById('profile-role');
  roleEl.textContent = user.role;
  roleEl.className = `role-tag role-${user.role}`;

  const isPresent = attendance.status === 'present';
  const attBadge = document.getElementById('profile-attendance-badge');
  attBadge.textContent = isObserver ? 'OBSERVER' : isPresent ? 'PRESENT' : 'ABSENT';
  attBadge.className = `badge ${isObserver ? '' : isPresent ? 'live' : 'rejected'}`;

  document.getElementById('profile-checkin-time').textContent =
    !isObserver && attendance.checkInTime
      ? `Checked in at ${new Date(attendance.checkInTime).toLocaleTimeString()}`
      : isObserver
        ? 'Public gallery observer access'
        : 'Not checked in for the current session';

  const checkBtn = document.getElementById('checkin-toggle-btn');
  checkBtn.classList.toggle('hidden', isObserver);
  checkBtn.textContent = isPresent ? 'Mark Absent' : '✔ Check In';
  checkBtn.className = `btn ${isPresent ? 'btn-outline' : 'btn-success'}`;

  const attSelfBtn = document.getElementById('att-self-btn');
  attSelfBtn.classList.toggle('hidden', isObserver);
  attSelfBtn.textContent = isPresent ? 'Mark Absent' : '✔ Check In Now';
  attSelfBtn.className = `btn ${isPresent ? 'btn-outline' : 'btn-success'}`;

  document.getElementById('submit-motion-btn').classList.toggle('hidden', isObserver);
  document.getElementById('tab-new-motion-btn').classList.toggle('hidden', isObserver);

  // Open voting banner
  const openBanner = document.getElementById('open-votes-banner');
  if (canVote && openVotes.length > 0) {
    openBanner.classList.remove('hidden');
    document.getElementById('open-votes-list').innerHTML = openVotes
      .map(
        (m) => `
        <div class="list-card">
          <div>
            <span class="code-tag">${escapeHtml(m.code)}</span>
            <strong>${escapeHtml(m.title)}</strong>
            <div class="muted" style="font-size: 12px;">
              Mode: ${escapeHtml(m.votingMode.toUpperCase())} ·
              Your vote: <strong>${m.myChoice ? escapeHtml(formatVoteLabel(m.myChoice)) : 'Not cast yet'}</strong>
            </div>
          </div>
          <div class="btn-group">
            <button class="btn btn-xs btn-success" onclick="castQuickVote('${escapeHtml(m.id)}', 'aye')">✔ Yes</button>
            <button class="btn btn-xs btn-danger" onclick="castQuickVote('${escapeHtml(m.id)}', 'nay')">✖ No</button>
            <button class="btn btn-xs btn-outline" onclick="castQuickVote('${escapeHtml(m.id)}', 'abstain')">○ Abstain</button>
          </div>
        </div>`
      )
      .join('');
  } else {
    openBanner.classList.add('hidden');
  }

  // Stats
  document.getElementById('stat-votes').textContent = stats.votesCast;
  document.getElementById('stat-votes-sub').textContent =
    `Yes ${stats.voteBreakdown.aye} · No ${stats.voteBreakdown.nay} · Abstain ${stats.voteBreakdown.abstain}`;
  document.getElementById('stat-authored').textContent = stats.authoredCount;
  document.getElementById('stat-seconded').textContent = stats.secondedCount;
  document.getElementById('stat-amendments').textContent = stats.amendmentsCount;

  // Voting history
  document.getElementById('user-votes-tbody').innerHTML = votingHistory.length
    ? votingHistory
        .map(
          (v) => `
        <tr>
          <td>
            <span class="code-tag">${escapeHtml(v.motionCode)}</span>
            <div><strong>${escapeHtml(v.motionTitle)}</strong></div>
            <small class="muted">${new Date(v.timestamp).toLocaleString()}</small>
          </td>
          <td><span class="badge ${v.choice === 'aye' || v.choice === 'yes' ? 'live' : v.choice === 'nay' || v.choice === 'no' ? 'rejected' : ''}">${escapeHtml(formatVoteLabel(v.choice))}</span></td>
          <td><span class="badge ${escapeHtml(v.motionStatus)}">${escapeHtml((v.outcome || v.motionStatus).replace('_', ' '))}</span></td>
        </tr>`
        )
        .join('')
    : '<tr><td colspan="3" class="muted" style="text-align:center;">No votes cast yet.</td></tr>';

  // Personal audit logs
  document.getElementById('user-logs-list').innerHTML = personalLogs.length
    ? personalLogs
        .map(
          (l) => `
        <div class="audit-row">
          <span class="muted">[${new Date(l.timestamp).toLocaleTimeString()}]</span>
          <span class="code-tag">${escapeHtml(l.action)}</span> — ${escapeHtml(l.details)}
        </div>`
        )
        .join('')
    : '<div class="muted">No personal activity recorded yet.</div>';

  // Authored motions & amendments (Sessions tab)
  document.getElementById('user-session-details').innerHTML = `
    <div class="info-row"><span>Session</span><strong>${escapeHtml(session.title)}</strong></div>
    <div class="info-row"><span>Date</span><strong>${escapeHtml(session.date)}</strong></div>
    <div class="info-row"><span>Status</span><strong>${escapeHtml(session.status.toUpperCase())}</strong></div>
    <div class="info-row"><span>Minutes</span><span class="muted">${escapeHtml(session.minutes || 'No minutes recorded yet.')}</span></div>
  `;

  document.getElementById('user-authored-list').innerHTML = authoredMotions.length
    ? authoredMotions
        .map(
          (m) => `
        <div class="list-card">
          <div>
            <span class="code-tag">${escapeHtml(m.code)}</span>
            <span class="badge ${escapeHtml(m.status)}">${escapeHtml(m.status.replace('_', ' '))}</span>
            <div style="margin-top:4px;"><strong>${escapeHtml(m.title)}</strong></div>
          </div>
        </div>`
        )
        .join('')
    : '<div class="muted">You have not authored any motions yet.</div>';

  document.getElementById('user-agenda-list').innerHTML = (profileData.sessionMotions || []).length
    ? profileData.sessionMotions
        .map(
          (m) => `
        <div class="list-card">
          <div>
            <span class="code-tag">${escapeHtml(m.code)}</span>
            <span class="badge ${escapeHtml(m.status)}">${escapeHtml(m.status.replace('_', ' '))}</span>
            <div style="margin-top:4px;"><strong>${escapeHtml(m.title)}</strong></div>
            <small class="muted">By ${escapeHtml(m.authorName)}</small>
          </div>
        </div>`
        )
        .join('')
    : '<div class="muted">No agenda motions scheduled yet.</div>';

  document.getElementById('user-amendments-list').innerHTML = proposedAmendments.length
    ? proposedAmendments
        .map(
          (a) => `
        <div class="list-card">
          <div>
            <span class="code-tag">${escapeHtml(a.motionCode)}</span>
            <small class="muted">${escapeHtml(a.motionTitle)}</small>
            <div style="margin-top:4px;">"${escapeHtml(a.text)}"</div>
          </div>
        </div>`
        )
        .join('')
    : '<div class="muted">No amendments proposed yet.</div>';

  renderUserResolutions();
  renderUserReps();
  renderUserContacts();
  renderUserAttendance();
  renderUserQr();
  renderUserVotingResults();
  renderUserSecondMotion();
  renderUserEvaluations();
}

function renderUserResolutions() {
  if (!profileData) return;
  const q = (document.getElementById('ures-search').value || '').toLowerCase();
  const resolutions = (profileData.resolutions || []).filter(
    (r) =>
      !q ||
      (r.code || '').toLowerCase().includes(q) ||
      (r.title || '').toLowerCase().includes(q) ||
      (r.authorName || '').toLowerCase().includes(q) ||
      (r.summary || '').toLowerCase().includes(q)
  );

  document.getElementById('user-resolutions-list').innerHTML = resolutions.length
    ? resolutions
        .map((r) => {
          const votes = r.votes || { yes: 0, no: 0, abstain: 0, total: 0, approvalRate: 0 };
          const denom = votes.total || 1;
          const attHtml = (r.attachments || []).length
            ? `<div class="res-section">
                <h5>Attached Files (${r.attachments.length})</h5>
                <div class="attachment-chips">${r.attachments
                  .map((f) => `<a class="attachment-chip" href="${escapeHtml(f.url)}" target="_blank" rel="noopener">📎 ${escapeHtml(f.name)} <small>(${formatBytes(f.size)})</small></a>`)
                  .join('')}</div>
              </div>`
            : '';
          const amendHtml = (r.amendments || []).length
            ? `<div class="res-section">
                <h5>Recorded Amendments (${r.amendments.length})</h5>
                <ul class="res-amend-list">${r.amendments
                  .map((a) => `<li><strong>${escapeHtml(a.authorName)}:</strong> ${escapeHtml(a.text)}</li>`)
                  .join('')}</ul>
              </div>`
            : '';
          const rollHtml =
            r.votingMode === 'secret'
              ? '<em class="muted" style="font-size:12px;">Secret ballot — individual choices withheld.</em>'
              : (r.rollCall || []).length
                ? `<div class="roll-call-list">${r.rollCall
                    .map((v) => `<span class="vote-chip">${escapeHtml(v.userName)}: <strong>${escapeHtml(v.choice)}</strong></span>`)
                    .join('')}</div>`
                : '';

          return `
          <article class="resolution-card">
            <div class="res-head">
              <div>
                <div class="btn-group" style="align-items:center;">
                  <span class="code-tag">${escapeHtml(r.code)}</span>
                  <span class="badge passed">PASSED</span>
                  <span class="role-tag">${escapeHtml(r.votingMode)}</span>
                </div>
                <h3 class="res-title">${escapeHtml(r.title)}</h3>
                <small class="muted">${escapeHtml(r.sessionTitle)} (${escapeHtml(r.sessionDate)}) · Passed ${new Date(r.passedAt).toLocaleString()}</small>
              </div>
              <button class="btn btn-xs btn-outline" onclick="copyUserResolutionSummary('${escapeHtml(r.id)}')">📋 Copy Summary</button>
            </div>

            <div class="res-summary-box">
              <div class="res-summary-label">Official Resolution Summary</div>
              <p>${escapeHtml(r.summary)}</p>
            </div>

            <div class="res-meta-grid">
              <div><span class="muted">Author</span><strong>${escapeHtml(r.authorName)}</strong></div>
              <div><span class="muted">Seconded By</span><strong>${(r.secondedBy || []).length ? escapeHtml(r.secondedBy.join(', ')) : 'None'}</strong></div>
              <div><span class="muted">Certified By</span><strong>${escapeHtml(r.presidingActor || 'Presiding Officer')}</strong></div>
              <div><span class="muted">Approval</span><strong>${votes.yes} Yes / ${votes.no} No / ${votes.abstain} Abstain (${votes.approvalRate}%)</strong></div>
            </div>

            <div class="tally-bars">
              <div class="bar-row"><span>Yes</span><div class="bar"><div class="fill aye" style="width:${(votes.yes / denom) * 100}%"></div></div><strong>${votes.yes}</strong></div>
              <div class="bar-row"><span>No</span><div class="bar"><div class="fill nay" style="width:${(votes.no / denom) * 100}%"></div></div><strong>${votes.no}</strong></div>
              <div class="bar-row"><span>Abstain</span><div class="bar"><div class="fill abstain" style="width:${(votes.abstain / denom) * 100}%"></div></div><strong>${votes.abstain}</strong></div>
            </div>

            ${attHtml}
            ${amendHtml}
            ${rollHtml}
          </article>`;
        })
        .join('')
    : '<div class="muted">No resolutions have been passed yet. Passed motion summaries will appear here automatically.</div>';
}

function copyUserResolutionSummary(resId) {
  const resObj = (profileData?.resolutions || []).find((r) => r.id === resId);
  if (!resObj) return;
  const text = `[${resObj.code}] ${resObj.title}\nPASSED — ${new Date(resObj.passedAt).toLocaleString()}\n\n${resObj.summary}`;
  if (navigator.clipboard) {
    navigator.clipboard.writeText(text).then(() => showToast('Resolution summary copied to clipboard'));
  } else {
    showToast('Summary ready to copy');
  }
}

function renderUserReps() {
  if (!profileData) return;
  const q = (document.getElementById('urep-search').value || '').toLowerCase();
  const allReps = (profileData.directory || [])
    .filter((u) => u.role !== 'observer')
    .map((u, i) => ({ ...u, displayId: i + 1 }))
    .filter(
      (u) =>
        !q ||
        u.name.toLowerCase().includes(q) ||
        (u.position || u.title || '').toLowerCase().includes(q) ||
        (u.office || '').toLowerCase().includes(q) ||
        (u.committee || '').toLowerCase().includes(q) ||
        (u.email || '').toLowerCase().includes(q)
    );

  const totalPages = Math.max(1, Math.ceil(allReps.length / REPS_PER_PAGE));
  if (urepPage > totalPages) urepPage = totalPages;
  if (urepPage < 1) urepPage = 1;
  const start = (urepPage - 1) * REPS_PER_PAGE;
  const pageReps = allReps.slice(start, start + REPS_PER_PAGE);

  document.getElementById('user-reps-grid').innerHTML = pageReps.length
    ? pageReps
        .map((u) => {
          const isPresent = u.attendance?.status === 'present';
          const pos = u.position || u.title || 'Parliament Member';
          const office = u.office || '';
          const mediaHtml = u.photoUrl
            ? `<img src="${escapeHtml(u.photoUrl)}" alt="${escapeHtml(u.name)}" />`
            : `<div class="rep-card-initials">${escapeHtml(u.avatar || 'US')}</div>`;
          return `
          <article class="rep-card">
            <div class="rep-card-media">
              ${mediaHtml}
              <span class="rep-status-pill">${isPresent ? 'Active' : 'Active'}</span>
            </div>
            <div class="rep-card-body">
              <h3 class="rep-name">${escapeHtml(u.name)}</h3>
              <div class="rep-role-line">
                ${escapeHtml(pos)}${office ? ` — <strong>${escapeHtml(office)}</strong>` : ''}
              </div>
              ${u.committee ? `<div class="rep-sub-line">${escapeHtml(u.committee)}</div>` : ''}
              <div class="rep-meta-lines">
                <span>ID: ${u.displayId}</span>
                <span>${escapeHtml(u.email || '—')}</span>
              </div>
              <div class="rep-card-actions">
                <button type="button" class="btn btn-dark" style="margin-top:0;padding:8px 16px;" onclick="seeUserRepProfile('${escapeHtml(u.id)}', ${u.displayId})">See Profile</button>
              </div>
            </div>
          </article>`;
        })
        .join('')
    : '<div class="muted">No matching representatives found.</div>';

  document.getElementById('user-reps-pagination').innerHTML = `
    <span>${allReps.length} record(s), page ${urepPage} of ${totalPages}</span>
    <button type="button" class="rep-page-btn" ${urepPage <= 1 ? 'disabled' : ''} onclick="changeUserRepPage(-1)">Previous</button>
    <button type="button" class="rep-page-btn" ${urepPage >= totalPages ? 'disabled' : ''} onclick="changeUserRepPage(1)">Next</button>
  `;
}

function changeUserRepPage(delta) {
  urepPage += delta;
  renderUserReps();
}

function seeUserRepProfile(userId, displayId) {
  const rep = (profileData?.directory || []).find((u) => u.id === userId);
  if (!rep) return;
  openRepProfileModal(rep, {
    displayId,
    isPresent: rep.attendance?.status === 'present',
    authoredCount: rep.authoredCount || 0,
    canEdit: false
  });
}

function renderUserContacts() {
  if (!profileData) return;
  const q = (document.getElementById('ucontact-search').value || '').toLowerCase();
  const list = (profileData.directory || []).filter(
    (u) =>
      !q ||
      u.name.toLowerCase().includes(q) ||
      (u.email || '').toLowerCase().includes(q) ||
      (u.phone || '').toLowerCase().includes(q) ||
      (u.office || '').toLowerCase().includes(q)
  );

  document.getElementById('user-contacts-tbody').innerHTML = list.length
    ? list
        .map(
          (u) => `
        <tr>
          <td>
            <div class="user-cell">
              <span class="avatar-chip">${escapeHtml(u.avatar || 'US')}</span>
              <div><strong>${escapeHtml(u.name)}</strong><div class="muted" style="font-size:11px;">${escapeHtml(u.title)}</div></div>
            </div>
          </td>
          <td>${escapeHtml(u.email || '—')}</td>
          <td>${escapeHtml(u.phone || '—')}</td>
          <td>${escapeHtml(u.office || '—')}</td>
        </tr>`
        )
        .join('')
    : '<tr><td colspan="4" class="muted" style="text-align:center;">No matching contact records.</td></tr>';
}

function renderUserAttendance() {
  if (!profileData) return;
  const q = profileData.quorum || { present: 0, absent: 0, needed: 0, met: false };
  document.getElementById('uatt-present').textContent = q.present;
  document.getElementById('uatt-absent').textContent = q.absent;
  document.getElementById('uatt-needed').textContent = q.needed;
  document.getElementById('uatt-status').textContent = q.met ? 'MET' : 'NOT MET';

  const eligible = (profileData.directory || []).filter((u) => u.role !== 'observer');
  document.getElementById('user-attendance-tbody').innerHTML = eligible
    .map((u) => {
      const isPresent = u.attendance?.status === 'present';
      return `
      <tr>
        <td><div class="user-cell"><span class="avatar-chip">${escapeHtml(u.avatar || 'US')}</span><strong>${escapeHtml(u.name)}</strong></div></td>
        <td><span class="role-tag role-${escapeHtml(u.role)}">${escapeHtml(u.role)}</span></td>
        <td><span class="badge ${isPresent ? 'live' : 'rejected'}">${isPresent ? 'PRESENT' : 'ABSENT'}</span></td>
        <td class="muted" style="font-size:12px;">${u.attendance?.checkInTime ? new Date(u.attendance.checkInTime).toLocaleTimeString() : '—'}</td>
      </tr>`;
    })
    .join('');
}

function renderUserQr() {
  if (!profileData) return;
  const memberCode = `MBR-${String(profileData.user.username || profileData.user.id).toUpperCase()}`;
  const sessionQr = profileData.session.qrCode || `PARL-${String(profileData.session.id).toUpperCase()}`;
  document.getElementById('user-qr-svg').innerHTML = generateQrSvg(memberCode);
  document.getElementById('user-qr-id').textContent = memberCode;
  document.getElementById('user-expected-qr').textContent = sessionQr;
  document.getElementById('user-qr-hint').textContent = `Active session code: ${sessionQr}`;
  document.getElementById('user-qr-submit').disabled = profileData.user.role === 'observer';
}

function fillSessionQr() {
  if (!profileData) return;
  document.getElementById('user-qr-input').value = profileData.session.qrCode || '';
}

document.getElementById('user-qr-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = document.getElementById('user-qr-input').value.trim();
  const res = await fetch('/api/qr/checkin', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ code })
  });
  const data = await res.json();
  if (!res.ok) return showToast(data.error || 'QR Check-In failed', 'error');
  showToast('Checked in successfully via QR!');
  fetchProfile();
});

function renderUserVotingResults() {
  if (!profileData) return;
  const motions = profileData.sessionMotions || [];
  const votes = profileData.sessionVotes || [];
  const canVote = ['member', 'speaker'].includes(profileData.user.role);

  document.getElementById('user-voting-results-list').innerHTML = motions.length
    ? motions
        .map((m) => {
          const mVotes = votes.filter((v) => v.motionId === m.id);
          const myVote = mVotes.find((v) => v.userId === profileData.user.id);
          const aye = m.result ? m.result.aye : mVotes.filter((v) => v.choice === 'aye').length;
          const nay = m.result ? m.result.nay : mVotes.filter((v) => v.choice === 'nay').length;
          const abs = m.result ? m.result.abstain : mVotes.filter((v) => v.choice === 'abstain').length;
          const total = aye + nay + abs || 1;

          const voteControls =
            canVote && m.status === 'voting_open'
              ? `<div class="btn-group">
                  <button class="btn btn-xs btn-success" onclick="castQuickVote('${escapeHtml(m.id)}', 'aye')">✔ Yes</button>
                  <button class="btn btn-xs btn-danger" onclick="castQuickVote('${escapeHtml(m.id)}', 'nay')">✖ No</button>
                  <button class="btn btn-xs btn-outline" onclick="castQuickVote('${escapeHtml(m.id)}', 'abstain')">○ Abstain</button>
                </div>`
              : myVote
                ? `<span class="badge live">Your Vote: ${escapeHtml(formatVoteLabel(myVote.choice))}</span>`
                : '';

          return `
          <div class="vote-result-card">
            <div class="vote-result-head">
              <div>
                <span class="code-tag">${escapeHtml(m.code)}</span>
                <span class="badge ${escapeHtml(m.status)}">${escapeHtml(m.status.replace('_', ' '))}</span>
                <span class="role-tag">${escapeHtml(m.votingMode)}</span>
                <h3 style="margin:6px 0 2px;">${escapeHtml(m.title)}</h3>
                <small class="muted">Author: ${escapeHtml(m.authorName)} · ${aye + nay + abs} vote(s)</small>
              </div>
              ${voteControls}
            </div>
            <div class="tally-bars">
              <div class="bar-row"><span>Yes</span><div class="bar"><div class="fill aye" style="width:${(aye / total) * 100}%"></div></div><strong>${aye}</strong></div>
              <div class="bar-row"><span>No</span><div class="bar"><div class="fill nay" style="width:${(nay / total) * 100}%"></div></div><strong>${nay}</strong></div>
              <div class="bar-row"><span>Abstain</span><div class="bar"><div class="fill abstain" style="width:${(abs / total) * 100}%"></div></div><strong>${abs}</strong></div>
            </div>
          </div>`;
        })
        .join('')
    : '<div class="muted">No motions available in this session.</div>';
}

function renderUserSecondMotion() {
  if (!profileData) return;
  const motions = profileData.sessionMotions || [];
  const isObserver = profileData.user.role === 'observer';

  document.getElementById('user-second-list').innerHTML = motions.length
    ? motions
        .map((m) => {
          const seconders = m.secondedBy || [];
          const alreadySeconded = seconders.includes(profileData.user.name);
          const actionBtn = isObserver
            ? '<span class="muted" style="font-size:12px;">Observer view</span>'
            : `<button class="btn btn-sm ${alreadySeconded ? 'btn-outline' : 'btn-primary'}" ${alreadySeconded ? 'disabled' : ''} onclick="secondMotionById('${escapeHtml(m.id)}')">${alreadySeconded ? '✔ Seconded' : '✋ Second Motion'}</button>`;
          return `
          <div class="list-card">
            <div>
              <span class="code-tag">${escapeHtml(m.code)}</span>
              <span class="badge ${escapeHtml(m.status)}">${escapeHtml(m.status.replace('_', ' '))}</span>
              <div style="margin-top:4px;"><strong>${escapeHtml(m.title)}</strong></div>
              <small class="muted">Author: ${escapeHtml(m.authorName)} · Seconded by: ${seconders.length ? escapeHtml(seconders.join(', ')) : 'None yet'}</small>
            </div>
            <div>${actionBtn}</div>
          </div>`;
        })
        .join('')
    : '<div class="muted">No motions available to second.</div>';
}

function secondMotionById(motionId) {
  socket.emit('motion:second', { actor: currentUser, motionId });
  showToast('Motion seconded!');
}

function renderUserEvaluations() {
  if (!profileData) return;
  const list = profileData.evaluations || [];
  const resolutions = profileData.resolutions || [];

  document.getElementById('user-eval-res-count').textContent = `${resolutions.length} Passed`;
  document.getElementById('user-eval-resolutions-list').innerHTML = resolutions.length
    ? resolutions
        .map((r) => {
          const rEvals = list.filter((e) => e.resolutionId === r.id);
          const myEval = rEvals.find((e) => e.userId === profileData.user.id);
          const rAvg = rEvals.length
            ? (rEvals.reduce((s, e) => s + Number(e.overallRating || 0), 0) / rEvals.length).toFixed(1)
            : null;
          return `
          <div class="list-card">
            <div style="flex:1;">
              <span class="code-tag">${escapeHtml(r.code)}</span>
              <span class="badge passed">PASSED</span>
              ${rAvg ? `<span class="eval-stars" style="margin-left:6px;font-size:12px;">★ ${rAvg}/5 (${rEvals.length})</span>` : '<small class="muted" style="margin-left:6px;">No evaluations yet</small>'}
              ${myEval ? '<span class="badge live" style="margin-left:6px;">Evaluated by You</span>' : ''}
              <div style="margin-top:4px;"><strong>${escapeHtml(r.title)}</strong></div>
              <small class="muted">${escapeHtml(r.summary || r.description || '')}</small>
            </div>
            <button type="button" class="btn btn-xs btn-primary" onclick="openUserEvalModal('${escapeHtml(r.id)}')">${myEval ? 'Update' : 'Evaluate'}</button>
          </div>`;
        })
        .join('')
    : '<div class="muted">No passed resolutions available for evaluation yet.</div>';

  const resSelect = document.getElementById('ue-resolution');
  const prevRes = resSelect.value;
  resSelect.innerHTML =
    '<option value="">General Session Evaluation</option>' +
    resolutions.map((r) => `<option value="${escapeHtml(r.id)}">[${escapeHtml(r.code)}] ${escapeHtml(r.title)}</option>`).join('');
  if (prevRes && resolutions.some((r) => r.id === prevRes)) {
    resSelect.value = prevRes;
  }

  document.getElementById('user-eval-list').innerHTML = list.length
    ? list
        .map(
          (e) => `
        <div class="eval-card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong>${escapeHtml(e.userName)}</strong>
            <span class="eval-stars">${'★'.repeat(e.overallRating)}${'☆'.repeat(5 - e.overallRating)}</span>
          </div>
          <div>
            ${
              e.resolutionCode
                ? `<span class="badge passed">📜 [${escapeHtml(e.resolutionCode)}] ${escapeHtml(e.resolutionTitle)}</span>`
                : '<span class="role-tag">General Session</span>'
            }
          </div>
          <small class="muted">Overall: ${e.overallRating}/5 · Fairness: ${e.fairnessRating}/5 · Portal: ${e.techRating}/5</small>
          <div>${escapeHtml(e.comments || 'No additional comments.')}</div>
        </div>`
        )
        .join('')
    : '<div class="muted">No evaluations submitted for this session yet.</div>';
}

function openUserEvalModal(resId = '') {
  const sel = document.getElementById('ue-resolution');
  if (sel) sel.value = resId || '';
  const existing = (profileData?.evaluations || []).find(
    (e) => e.userId === currentUser.id && (e.resolutionId || '') === (resId || '')
  );
  document.getElementById('ue-overall').value = existing ? String(existing.overallRating) : '5';
  document.getElementById('ue-fairness').value = existing ? String(existing.fairnessRating) : '5';
  document.getElementById('ue-tech').value = existing ? String(existing.techRating) : '5';
  document.getElementById('ue-comments').value = existing ? existing.comments || '' : '';
  openModal('user-eval-modal');
}

document.getElementById('user-eval-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = {
    resolutionId: document.getElementById('ue-resolution').value,
    overallRating: Number(document.getElementById('ue-overall').value),
    fairnessRating: Number(document.getElementById('ue-fairness').value),
    techRating: Number(document.getElementById('ue-tech').value),
    comments: document.getElementById('ue-comments').value.trim()
  };
  const res = await fetch('/api/evaluations', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify(payload)
  });
  if (!res.ok) return showToast('Failed to submit evaluation', 'error');
  closeModal('user-eval-modal');
  document.getElementById('ue-comments').value = '';
  showToast('Meeting evaluation submitted!');
  fetchProfile();
});

// --------------------
// User Actions
// --------------------
function toggleSelfAttendance() {
  if (!profileData) return;
  const isPresent = profileData.attendance.status === 'present';
  const nextStatus = isPresent ? 'absent' : 'present';
  socket.emit('attendance:mark', { actor: currentUser, targetUserId: currentUser.id, status: nextStatus });
  showToast(`Marked as ${nextStatus.toUpperCase()}`);
}

function castQuickVote(motionId, choice) {
  socket.emit('vote:cast', { actor: currentUser, motionId, choice });
  showToast(`Vote recorded: ${formatVoteLabel(choice)}`);
}

function handleUserFileSelect(event) {
  const files = Array.from(event.target.files || []);
  for (const f of files) {
    if (f.size > 10 * 1024 * 1024) {
      showToast(`"${f.name}" exceeds 10 MB limit`, 'error');
      continue;
    }
    pendingUserMotionFiles.push(f);
  }
  event.target.value = '';
  renderUserFilesPreview();
}

function removeUserPendingFile(idx) {
  pendingUserMotionFiles.splice(idx, 1);
  renderUserFilesPreview();
}

function renderUserFilesPreview() {
  const wrap = document.getElementById('um-files-preview');
  wrap.innerHTML = pendingUserMotionFiles
    .map(
      (f, i) => `
      <div class="attach-preview-item">
        <span>📎 ${escapeHtml(f.name)} <small class="muted">(${formatBytes(f.size)})</small></span>
        <button type="button" class="btn-icon-remove" onclick="removeUserPendingFile(${i})" title="Remove">✕</button>
      </div>`
    )
    .join('');
}

function closeUserMotionModal() {
  pendingUserMotionFiles = [];
  renderUserFilesPreview();
  closeModal('user-motion-modal');
}

async function submitUserMotion() {
  const code = document.getElementById('um-code').value.trim();
  const title = document.getElementById('um-title').value.trim();
  const description = document.getElementById('um-desc').value.trim();
  const votingMode = document.getElementById('um-mode').value;
  if (!title) return showToast('Please enter a motion title', 'error');

  const btn = document.getElementById('um-submit-btn');
  let attachments = [];
  if (pendingUserMotionFiles.length) {
    btn.disabled = true;
    btn.textContent = 'Uploading...';
    try {
      attachments = await uploadSelectedFiles(pendingUserMotionFiles);
    } catch (err) {
      showToast(err.message || 'File upload failed', 'error');
      btn.disabled = false;
      btn.textContent = 'Submit Motion';
      return;
    }
  }

  socket.emit('motion:create', { actor: currentUser, code, title, description, votingMode, attachments });
  btn.disabled = false;
  btn.textContent = 'Submit Motion';
  closeUserMotionModal();
  document.getElementById('um-code').value = '';
  document.getElementById('um-title').value = '';
  document.getElementById('um-desc').value = '';
  showToast('Motion submitted to session agenda');
}

function openModal(id) { document.getElementById(id).classList.remove('hidden'); }
function closeModal(id) { document.getElementById(id).classList.add('hidden'); }

init();
