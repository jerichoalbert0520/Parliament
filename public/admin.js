const socket = io();
const ADMIN_ROLES = ['admin', 'speaker', 'clerk'];

let currentUser = null;
let overviewData = null;
let pendingAdminMotionFiles = [];
let existingAdminAttachments = [];
let arepPage = 1;
const ADMIN_REPS_PER_PAGE = 8;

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
  const verified = typeof verifyActiveSession === 'function' ? await verifyActiveSession() : loadStoredUser();
  if (!verified || !verified.id) {
    saveStoredUser(null);
    window.location.replace('/login');
    return;
  }
  currentUser = verified;
  saveStoredUser(verified);
  enterBasedOnRole();
}

function enterBasedOnRole() {
  if (!ADMIN_ROLES.includes(currentUser.role)) {
    window.location.replace('/user');
    return;
  }

  document.getElementById('restricted-screen').classList.add('hidden');
  document.getElementById('admin-app').classList.remove('hidden');
  document.getElementById('current-user-name').textContent = currentUser.name;
  const avEl = document.getElementById('current-user-avatar');
  if (currentUser.photoUrl) avEl.innerHTML = `<img src="${escapeHtml(currentUser.photoUrl)}" alt="${escapeHtml(currentUser.name)}" />`;
  else avEl.textContent = currentUser.avatar || 'SA';
  const tabParam = new URLSearchParams(window.location.search).get('tab');
  if (tabParam && document.getElementById(`tab-${tabParam}`)) {
    switchTab(tabParam);
  }
  restoreSidebarState();
  fetchOverview();
}

function toggleUserMenu(e) {
  if (e) e.stopPropagation();
  if (typeof closeNotifMenu === 'function') closeNotifMenu();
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
  if (typeof secureLogout === 'function') {
    secureLogout(socket);
  } else {
    saveStoredUser(null);
    window.location.replace('/login');
  }
}

async function fetchOverview() {
  if (!currentUser || !ADMIN_ROLES.includes(currentUser.role)) return;
  const res = await fetch('/api/admin/overview', { headers: authHeaders() });
  if (!res.ok) {
    showToast('Failed to load admin data', 'error');
    return;
  }
  overviewData = await res.json();
  const freshMe = overviewData.users.find((u) => u.id === currentUser.id);
  if (freshMe) {
    currentUser = freshMe;
    saveStoredUser(freshMe);
    document.getElementById('current-user-name').textContent = freshMe.name;
    document.getElementById('current-user-avatar').textContent = freshMe.avatar || 'SA';
  }
  renderAll();
}

socket.on('state:sync', () => {
  if (currentUser && ADMIN_ROLES.includes(currentUser.role)) {
    fetchOverview();
  }
});

socket.on('motion:second:error', ({ error }) => {
  if (error) showToast(error, 'error');
});

socket.on('attendance:error', ({ error }) => {
  if (error) showToast(error, 'error');
});

socket.on('motion:create:error', ({ error }) => {
  if (error) showToast(error, 'error');
});

function toggleSidebar() {
  const shell = document.getElementById('admin-page-shell');
  if (!shell) return;
  const collapsed = shell.classList.toggle('sidebar-collapsed');
  localStorage.setItem('parliament_sidebar_collapsed', collapsed ? '1' : '0');
}

function restoreSidebarState() {
  const shell = document.getElementById('admin-page-shell');
  if (!shell) return;
  if (localStorage.getItem('parliament_sidebar_collapsed') === '1') {
    shell.classList.add('sidebar-collapsed');
  }
}

function toggleGroup(groupId) {
  const el = document.getElementById(groupId);
  if (el) el.classList.toggle('collapsed');
}

function switchTab(tabName) {
  document.querySelectorAll('.sidebar-nav .nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-section').forEach((sec) => {
    sec.classList.toggle('hidden', sec.id !== `tab-${tabName}`);
  });
}

function renderAll() {
  if (!overviewData) return;
  const { session, quorum, metrics, liveFloor, auditLogs } = overviewData;

  document.getElementById('admin-session-name').textContent = `${session.title} (${session.date})`;
  const sBadge = document.getElementById('admin-session-badge');
  sBadge.textContent = session.status.toUpperCase();
  sBadge.className = `badge ${session.status}`;

  // 1. Dashboard KPIs
  document.getElementById('kpi-users').textContent = metrics.totalUsers;
  document.getElementById('kpi-users-sub').textContent =
    `${metrics.roleCounts.member || 0} Members · ${metrics.roleCounts.speaker || 0} Speaker · ${metrics.roleCounts.clerk || 0} Clerk · ${metrics.roleCounts.admin || 0} Admin`;

  document.getElementById('kpi-quorum').textContent = `${quorum.present} / ${quorum.total}`;
  document.getElementById('kpi-quorum-sub').textContent = quorum.met
    ? `Quorum MET (needs ${quorum.needed})`
    : `Quorum NOT MET (needs ${quorum.needed})`;

  document.getElementById('kpi-motions').textContent = metrics.activeMotionsCount;
  document.getElementById('kpi-motions-sub').textContent =
    `${metrics.passedMotionsCount} Passed · ${metrics.rejectedMotionsCount} Rejected · ${metrics.openVotingCount} Open Vote`;

  document.getElementById('kpi-votes').textContent = metrics.sessionVotesCount;
  document.getElementById('kpi-audit-sub').textContent = `${metrics.totalAuditEvents} total audit events`;

  const activeMotion = overviewData.motions.find((m) => m.id === session.activeMotionId);
  const mins = String(Math.floor(liveFloor.timer.remaining / 60)).padStart(2, '0');
  const secs = String(liveFloor.timer.remaining % 60).padStart(2, '0');
  document.getElementById('overview-floor-info').innerHTML = `
    <div class="info-row"><span>Current Speaker</span><strong>${escapeHtml(liveFloor.currentSpeaker ? liveFloor.currentSpeaker.name : 'Floor is Open')}</strong></div>
    <div class="info-row"><span>Speaker Queue</span><strong>${liveFloor.speakerQueue.length} waiting</strong></div>
    <div class="info-row"><span>Speaking Timer</span><strong>${mins}:${secs} (${liveFloor.timer.running ? 'Running' : 'Paused'})</strong></div>
    <div class="info-row"><span>Active Motion</span><strong>${activeMotion ? escapeHtml(`[${activeMotion.code}] ${activeMotion.title}`) : 'None selected'}</strong></div>
  `;

  document.getElementById('overview-audit-list').innerHTML = auditLogs
    .slice(0, 12)
    .map(
      (l) => `
      <div class="audit-row">
        <span class="muted">[${new Date(l.timestamp).toLocaleTimeString()}]</span>
        <strong>${escapeHtml(l.actor)}</strong>
        <span class="code-tag">${escapeHtml(l.action)}</span> — ${escapeHtml(l.details)}
      </div>`
    )
    .join('') || '<div class="muted">No audit events recorded yet.</div>';

  renderAdminDashboardExtras();
  renderResolutions();
  renderRepresentatives();
  renderContacts();
  renderAttendanceTab();
  renderSessionSettings();
  renderMotionsTable();
  renderQrTab();
  renderVotingResults();
  renderSecondMotion();
  renderEvaluations();
  renderUsersTable();
  populateAuditActions();
  renderAuditTable();
}

function renderAdminDashboardExtras() {
  if (!overviewData) return;

  // 1. Chamber Notice Board
  const noticesEl = document.getElementById('admin-notices-list');
  if (noticesEl) {
    const items = Array.isArray(overviewData.announcements) ? overviewData.announcements : [];
    noticesEl.innerHTML = items.length
      ? items
          .map((n) => {
            const attHtml = (n.attachments || []).length
              ? `<div class="attachment-chips" style="margin-top:4px;">${n.attachments
                  .map(
                    (f) =>
                      `<a class="attachment-chip" href="${escapeHtml(f.url)}" data-file-name="${escapeHtml(f.name)}" data-file-size="${escapeHtml(formatBytes(f.size))}" data-file-mime="${escapeHtml(f.mimeType || '')}">📎 ${escapeHtml(f.name)} <small>(${formatBytes(f.size)})</small></a>`
                  )
                  .join('')}</div>`
              : '';
            return `
          <div class="notice-card priority-${escapeHtml(n.priority || 'info')}">
            <div class="notice-head">
              <div class="notice-title">${n.pinned ? '📌 ' : ''}${escapeHtml(n.title)}</div>
              <div class="btn-group" style="align-items:center;">
                <span class="badge ${n.priority === 'urgent' ? 'rejected' : n.priority === 'important' ? 'paused' : 'voting_open'}">${escapeHtml((n.priority || 'info').toUpperCase())}</span>
                <button type="button" class="btn-icon-remove" onclick="deleteAnnouncement('${escapeHtml(n.id)}')" title="Delete notice">✕</button>
              </div>
            </div>
            <div class="notice-body">${escapeHtml(n.message)}</div>
            ${attHtml}
            <div class="notice-meta">Posted by <strong>${escapeHtml(n.authorName)}</strong> · ${new Date(n.createdAt).toLocaleString()}</div>
          </div>`;
          })
          .join('')
      : '<div class="muted">No announcements posted yet. Click "+ Post Notice" to notify all members.</div>';
  }

  // 2. Motions Awaiting a Second
  const awaitingEl = document.getElementById('admin-awaiting-second-list');
  if (awaitingEl) {
    const closedStatuses = ['passed', 'rejected', 'tabled', 'cancelled'];
    const awaiting = (overviewData.motions || []).filter(
      (m) => (!Array.isArray(m.secondedBy) || m.secondedBy.length === 0) && !closedStatuses.includes(m.status)
    );
    document.getElementById('admin-awaiting-second-badge').textContent = `${awaiting.length} Pending`;
    awaitingEl.innerHTML = awaiting.length
      ? awaiting
          .map((m) => {
            const isAuthor = isMotionAuthor(m, currentUser);
            return `
            <div class="list-card">
              <div>
                <span class="code-tag">${escapeHtml(m.code)}</span>
                <span class="badge ${escapeHtml(m.status)}">${escapeHtml(m.status.replace('_', ' '))}</span>
                <div style="margin-top:4px;"><strong>${escapeHtml(m.title)}</strong></div>
                <small class="muted">Submitted by ${escapeHtml(m.authorName)}</small>
              </div>
              <button type="button" class="btn btn-xs ${isAuthor ? 'btn-outline' : 'btn-primary'}" ${isAuthor ? 'disabled title="You cannot second a motion that you submitted."' : ''} onclick="secondMotionById('${escapeHtml(m.id)}')">
                ${isAuthor ? 'Author Cannot Second' : '✋ Second Motion'}
              </button>
            </div>`;
          })
          .join('')
      : '<div class="muted">All active motions have been seconded.</div>';
  }
}

let pendingAnnouncementFiles = [];

function handleAnnouncementFileSelect(event) {
  const files = Array.from(event.target.files || []);
  for (const f of files) {
    if (f.size > 10 * 1024 * 1024) {
      showToast(`"${f.name}" exceeds 10 MB limit`, 'error');
      continue;
    }
    pendingAnnouncementFiles.push(f);
  }
  event.target.value = '';
  renderAnnouncementFilesPreview();
}

function removeAnnouncementPendingFile(idx) {
  pendingAnnouncementFiles.splice(idx, 1);
  renderAnnouncementFilesPreview();
}

function renderAnnouncementFilesPreview() {
  const wrap = document.getElementById('ann-files-preview');
  if (!wrap) return;
  wrap.innerHTML = pendingAnnouncementFiles
    .map(
      (f, i) => `
      <div class="attach-preview-item">
        <span>📎 ${escapeHtml(f.name)} <small class="muted">(${formatBytes(f.size)})</small></span>
        <button type="button" class="btn-icon-remove" onclick="removeAnnouncementPendingFile(${i})" title="Remove">✕</button>
      </div>`
    )
    .join('');
}

function openAnnouncementModal() {
  document.getElementById('ann-title').value = '';
  document.getElementById('ann-message').value = '';
  document.getElementById('ann-priority').value = 'info';
  document.getElementById('ann-pinned').checked = true;
  pendingAnnouncementFiles = [];
  renderAnnouncementFilesPreview();
  openModal('announcement-modal');
}

function closeAnnouncementModal() {
  pendingAnnouncementFiles = [];
  renderAnnouncementFilesPreview();
  closeModal('announcement-modal');
}

async function saveAnnouncement() {
  const title = document.getElementById('ann-title').value.trim();
  const message = document.getElementById('ann-message').value.trim();
  const priority = document.getElementById('ann-priority').value;
  const pinned = document.getElementById('ann-pinned').checked;
  if (!title || !message) return showToast('Title and message are required', 'error');

  const btn = document.getElementById('ann-submit-btn');
  let attachments = [];
  if (pendingAnnouncementFiles.length) {
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Uploading...';
    }
    try {
      attachments = await uploadSelectedFiles(pendingAnnouncementFiles);
    } catch (err) {
      showToast(err.message || 'File upload failed', 'error');
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Post Notice';
      }
      return;
    }
  }

  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Posting...';
  }
  const res = await fetch('/api/announcements', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ title, message, priority, pinned, attachments })
  });
  const data = await res.json().catch(() => ({}));
  if (btn) {
    btn.disabled = false;
    btn.textContent = 'Post Notice';
  }
  if (!res.ok) return showToast(data.error || 'Failed to post notice (restart server if needed)', 'error');
  closeAnnouncementModal();
  if (attachments.length && (!Array.isArray(data.attachments) || !data.attachments.length)) {
    showToast('Notice posted, but please restart the Node server so attachments are saved.', 'error');
  } else {
    showToast('Chamber notice posted');
  }
  fetchOverview();
}

async function deleteAnnouncement(id) {
  if (!confirm('Remove this announcement from the Chamber Notice Board?')) return;
  const res = await fetch(`/api/announcements/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: authHeaders()
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return showToast(data.error || 'Failed to remove notice', 'error');
  showToast('Announcement removed');
  fetchOverview();
}

function renderResolutions() {
  if (!overviewData) return;
  const q = (document.getElementById('res-search').value || '').toLowerCase();
  const resolutions = (overviewData.resolutions || []).filter(
    (r) =>
      !q ||
      (r.code || '').toLowerCase().includes(q) ||
      (r.title || '').toLowerCase().includes(q) ||
      (r.authorName || '').toLowerCase().includes(q) ||
      (r.summary || '').toLowerCase().includes(q)
  );

  document.getElementById('admin-resolutions-list').innerHTML = resolutions.length
    ? resolutions
        .map((r) => {
          const votes = r.votes || { yes: 0, no: 0, abstain: 0, total: 0, approvalRate: 0 };
          const denom = votes.total || 1;
          const attHtml = (r.attachments || []).length
            ? `<div class="res-section">
                <h5>Attached Files (${r.attachments.length})</h5>
                <div class="attachment-chips">${r.attachments
                  .map((f) => `<a class="attachment-chip" href="${escapeHtml(f.url)}" data-file-name="${escapeHtml(f.name)}" data-file-size="${escapeHtml(formatBytes(f.size))}" data-file-mime="${escapeHtml(f.mimeType || '')}">📎 ${escapeHtml(f.name)} <small>(${formatBytes(f.size)})</small></a>`)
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
              <div class="btn-group">
                <button type="button" class="btn btn-xs btn-outline" onclick="copyResolutionSummary('${escapeHtml(r.id)}')">📋 Copy Summary</button>
                <button type="button" class="btn btn-xs btn-danger" data-id="${escapeHtml(r.id)}" data-code="${escapeHtml(r.code)}" data-title="${escapeHtml(r.title)}" onclick="deleteResolution(this.dataset.id, this.dataset.code, this.dataset.title)">Delete</button>
              </div>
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
    : '<div class="muted">No resolutions have been passed yet. Once voting closes with a majority Yes vote, an official summary is automatically posted here.</div>';
}

function copyResolutionSummary(resId) {
  const resObj = (overviewData?.resolutions || []).find((r) => r.id === resId);
  if (!resObj) return;
  const text = `[${resObj.code}] ${resObj.title}\nPASSED — ${new Date(resObj.passedAt).toLocaleString()}\n\n${resObj.summary}`;
  if (navigator.clipboard) {
    navigator.clipboard.writeText(text).then(() => showToast('Resolution summary copied to clipboard'));
  } else {
    showToast('Summary ready to copy');
  }
}

async function deleteResolution(id, code, title) {
  if (!confirm(`Delete passed resolution [${code}] "${title}" from the archive? This cannot be undone.`)) return;
  const res = await fetch(`/api/admin/resolutions/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: authHeaders()
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return showToast(data.error || 'Failed to delete resolution (restart server if needed)', 'error');
  showToast(`Deleted resolution [${code}]`);
  fetchOverview();
}

let arepOfficeFilter = 'all';

function setAdminRepOfficeFilter(office) {
  arepOfficeFilter = office || 'all';
  arepPage = 1;
  renderRepresentatives();
}

function renderRepresentatives() {
  if (!overviewData) return;
  const q = (document.getElementById('rep-search').value || '').toLowerCase();
  const attMap = overviewData.session.attendance || {};
  const baseReps = overviewData.users
    .filter((u) => u.role !== 'observer')
    .map((u, i) => ({ ...u, displayId: i + 1 }));

  const officeCounts = new Map();
  for (const u of baseReps) {
    const label = getMemberOfficeLabel(u);
    officeCounts.set(label, (officeCounts.get(label) || 0) + 1);
  }
  const offices = Array.from(officeCounts.keys()).sort((a, b) => a.localeCompare(b));
  if (arepOfficeFilter !== 'all' && !officeCounts.has(arepOfficeFilter)) {
    arepOfficeFilter = 'all';
  }

  const filterWrap = document.getElementById('admin-reps-office-filters');
  if (filterWrap) {
    filterWrap.innerHTML =
      `<button type="button" class="pill-tab ${arepOfficeFilter === 'all' ? 'active' : ''}" data-office="all" onclick="setAdminRepOfficeFilter(this.dataset.office)">All Offices (${baseReps.length})</button>` +
      offices
        .map(
          (office) =>
            `<button type="button" class="pill-tab ${arepOfficeFilter === office ? 'active' : ''}" data-office="${escapeHtml(office)}" onclick="setAdminRepOfficeFilter(this.dataset.office)">${escapeHtml(office)} (${officeCounts.get(office)})</button>`
        )
        .join('');
  }

  const allReps = baseReps
    .filter((u) => arepOfficeFilter === 'all' || getMemberOfficeLabel(u) === arepOfficeFilter)
    .filter(
      (u) =>
        !q ||
        u.name.toLowerCase().includes(q) ||
        (u.position || u.title || '').toLowerCase().includes(q) ||
        (u.office || '').toLowerCase().includes(q) ||
        (u.committee || '').toLowerCase().includes(q) ||
        (u.email || '').toLowerCase().includes(q)
    );

  const totalPages = Math.max(1, Math.ceil(allReps.length / ADMIN_REPS_PER_PAGE));
  if (arepPage > totalPages) arepPage = totalPages;
  if (arepPage < 1) arepPage = 1;
  const start = (arepPage - 1) * ADMIN_REPS_PER_PAGE;
  const pageReps = allReps.slice(start, start + ADMIN_REPS_PER_PAGE);

  document.getElementById('admin-reps-grid').innerHTML = pageReps.length
    ? pageReps
        .map((u) => {
          const isPresent = attMap[u.id]?.status === 'present';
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
                <button type="button" class="btn btn-dark" style="margin-top:0;padding:8px 16px;" onclick="seeAdminRepProfile('${escapeHtml(u.id)}', ${u.displayId})">See Profile</button>
              </div>
            </div>
          </article>`;
        })
        .join('')
    : '<div class="muted">No matching representatives found.</div>';

  document.getElementById('admin-reps-pagination').innerHTML = `
    <span>${allReps.length} record(s), page ${arepPage} of ${totalPages}</span>
    <button type="button" class="rep-page-btn" ${arepPage <= 1 ? 'disabled' : ''} onclick="changeAdminRepPage(-1)">Previous</button>
    <button type="button" class="rep-page-btn" ${arepPage >= totalPages ? 'disabled' : ''} onclick="changeAdminRepPage(1)">Next</button>
  `;
}

function changeAdminRepPage(delta) {
  arepPage += delta;
  renderRepresentatives();
}

function seeAdminRepProfile(userId, displayId) {
  const rep = (overviewData?.users || []).find((u) => u.id === userId);
  if (!rep) return;
  const attMap = overviewData.session.attendance || {};
  const allMotions = overviewData.allMotions || overviewData.motions || [];
  const authored = allMotions.filter((m) => m.authorName === rep.name || m.authorId === rep.id).length;
  openRepProfileModal(rep, {
    displayId,
    isPresent: attMap[rep.id]?.status === 'present',
    authoredCount: authored,
    canEdit: true
  });
}

function renderContacts() {
  if (!overviewData) return;
  const q = (document.getElementById('contact-search').value || '').toLowerCase();
  const list = overviewData.users.filter(
    (u) =>
      !q ||
      u.name.toLowerCase().includes(q) ||
      (u.email || '').toLowerCase().includes(q) ||
      (u.phone || '').toLowerCase().includes(q) ||
      (u.office || '').toLowerCase().includes(q)
  );

  document.getElementById('admin-contacts-tbody').innerHTML = list.length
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
          <td style="text-align:right;">
            <button class="btn btn-xs btn-outline" onclick="openUserModal('${escapeHtml(u.id)}')">Edit</button>
          </td>
        </tr>`
        )
        .join('')
    : '<tr><td colspan="5" class="muted" style="text-align:center;">No matching contact records.</td></tr>';
}

let adminAttPage = 1;

function parseSessionYearQuarter(dateStr) {
  const m = String(dateStr || '').match(/^(\d{4})-(\d{2})/);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    return { year, quarter: Math.min(4, Math.max(1, Math.ceil(month / 3))) };
  }
  const d = new Date(dateStr || Date.now());
  const valid = !Number.isNaN(d.getTime());
  const year = valid ? d.getFullYear() : new Date().getFullYear();
  const month = valid ? d.getMonth() + 1 : new Date().getMonth() + 1;
  return { year, quarter: Math.min(4, Math.max(1, Math.ceil(month / 3))) };
}

function getMemberOfficeLabel(u) {
  return (u && u.office && String(u.office).trim()) || 'Unassigned Office';
}

function switchAdminAttendancePage(page) {
  adminAttPage = page === 2 ? 2 : 1;
  document.getElementById('att-page-1').classList.toggle('hidden', adminAttPage !== 1);
  document.getElementById('att-page-2').classList.toggle('hidden', adminAttPage !== 2);
  document.getElementById('att-current-actions').classList.toggle('hidden', adminAttPage !== 2);
  document.getElementById('att-tab-quarterly').classList.toggle('active', adminAttPage === 1);
  document.getElementById('att-tab-current').classList.toggle('active', adminAttPage === 2);
  document.getElementById('att-page-indicator').textContent = `Page ${adminAttPage} of 2`;
  document.getElementById('att-footer-label').textContent =
    adminAttPage === 1
      ? 'Showing Page 1 of 2 — Quarterly Attendance'
      : 'Showing Page 2 of 2 — Current Session';
  document.getElementById('att-subtitle').textContent =
    adminAttPage === 1
      ? 'Review quarterly attendance summaries and export reports across all plenary sessions.'
      : 'Monitor real-time quorum and manage member check-ins for the active session.';

  const prevBtn = document.getElementById('att-prev-btn');
  const nextBtn = document.getElementById('att-next-btn');
  prevBtn.disabled = adminAttPage === 1;
  nextBtn.disabled = adminAttPage === 2;
  prevBtn.textContent = adminAttPage === 2 ? '← Previous · Quarterly Attendance' : '← Previous';
  nextBtn.textContent = adminAttPage === 1 ? 'Next · Current Session →' : 'Next →';

  if (adminAttPage === 1) renderAdminQuarterlyAttendance();
}

function renderAttendanceTab() {
  if (!overviewData) return;
  const { quorum, session, users } = overviewData;
  document.getElementById('att-kpi-present').textContent = quorum.present;
  document.getElementById('att-kpi-absent').textContent = quorum.absent;
  document.getElementById('att-kpi-needed').textContent = quorum.needed;
  document.getElementById('att-kpi-status').textContent = quorum.met ? 'MET' : 'NOT MET';

  const isSessionEnded = session.status === 'ended';
  document.querySelectorAll('button[onclick^="bulkAttendance"]').forEach((btn) => {
    btn.disabled = isSessionEnded;
    btn.title = isSessionEnded ? 'Session has ended. Attendance is locked.' : '';
  });
  document.querySelectorAll('button[onclick="openMotionModal()"]').forEach((btn) => {
    btn.disabled = isSessionEnded;
    btn.title = isSessionEnded ? 'Session has ended. Submitting new motions is closed.' : '';
  });

  const attMap = session.attendance || {};
  const eligible = users.filter((u) => u.role !== 'observer');
  document.getElementById('admin-attendance-tbody').innerHTML = eligible
    .map((u) => {
      const att = attMap[u.id] || { status: 'absent', checkInTime: null };
      const isPresent = att.status === 'present';
      return `
      <tr>
        <td>
          <div class="user-cell">
            <span class="avatar-chip">${escapeHtml(u.avatar || 'US')}</span>
            <div><strong>${escapeHtml(u.name)}</strong><div class="muted" style="font-size:11px;">${escapeHtml(getMemberOfficeLabel(u))}</div></div>
          </div>
        </td>
        <td><span class="role-tag role-${escapeHtml(u.role)}">${escapeHtml(u.role)}</span></td>
        <td><span class="badge ${isPresent ? 'live' : 'rejected'}">${isPresent ? 'PRESENT' : 'ABSENT'}</span></td>
        <td class="muted" style="font-size:12px;">${att.checkInTime ? new Date(att.checkInTime).toLocaleTimeString() : '—'}</td>
        <td style="text-align:right;">
          <button class="btn btn-xs ${isPresent ? 'btn-outline' : 'btn-success'}" ${isSessionEnded ? 'disabled title="Session has ended. Attendance is locked."' : ''} onclick="toggleUserAttendance('${escapeHtml(u.id)}', '${isPresent ? 'absent' : 'present'}')">${isPresent ? 'Mark Absent' : 'Mark Present'}</button>
        </td>
      </tr>`;
    })
    .join('');

  renderAdminQuarterlyAttendance();
}

function renderAdminQuarterlyAttendance() {
  if (!overviewData) return;
  const rawSessions = Array.isArray(overviewData.allSessions) && overviewData.allSessions.length
    ? overviewData.allSessions
    : [overviewData.session];
  const sessions = rawSessions.map((s) => ({
    ...s,
    ...parseSessionYearQuarter(s.date)
  }));

  const yearSelect = document.getElementById('att-q-year');
  const activeYear = parseSessionYearQuarter(overviewData.session?.date).year;
  const years = Array.from(new Set([activeYear, ...sessions.map((s) => s.year)])).sort((a, b) => b - a);
  const prevYear = yearSelect.value;
  yearSelect.innerHTML = years.map((y) => `<option value="${y}">${y}</option>`).join('');
  yearSelect.value = prevYear && years.includes(Number(prevYear)) ? prevYear : String(activeYear);

  const eligibleAll = (overviewData.users || []).filter((u) => u.role !== 'observer');
  const officeSelect = document.getElementById('att-q-office');
  if (officeSelect) {
    const offices = Array.from(new Set(eligibleAll.map(getMemberOfficeLabel))).sort();
    const prevOffice = officeSelect.value || 'all';
    officeSelect.innerHTML =
      '<option value="all">All Offices</option>' +
      offices.map((o) => `<option value="${escapeHtml(o)}">${escapeHtml(o)}</option>`).join('');
    officeSelect.value = prevOffice === 'all' || offices.includes(prevOffice) ? prevOffice : 'all';
  }

  const selectedYear = Number(yearSelect.value);
  const selectedQuarter = document.getElementById('att-q-quarter').value;
  const selectedOffice = officeSelect ? officeSelect.value : 'all';
  const search = (document.getElementById('att-q-search').value || '').trim().toLowerCase();

  for (let qNum = 1; qNum <= 4; qNum++) {
    const th = document.getElementById(`aq-th-${qNum}`);
    if (th) th.classList.toggle('q-cell-active', selectedQuarter === String(qNum));
  }

  const yearSessions = sessions
    .filter((s) => s.year === selectedYear)
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  const periodSessions =
    selectedQuarter === 'all'
      ? yearSessions
      : yearSessions.filter((s) => s.quarter === Number(selectedQuarter));

  const qTotals = { 1: 0, 2: 0, 3: 0, 4: 0 };
  for (const s of yearSessions) qTotals[s.quarter] += 1;

  const scopedMembers =
    selectedOffice === 'all'
      ? eligibleAll
      : eligibleAll.filter((u) => getMemberOfficeLabel(u) === selectedOffice);

  const filteredMembers = scopedMembers.filter(
    (u) =>
      !search ||
      u.name.toLowerCase().includes(search) ||
      (u.role || '').toLowerCase().includes(search) ||
      getMemberOfficeLabel(u).toLowerCase().includes(search)
  );

  let totalCheckins = 0;
  for (const u of scopedMembers) {
    for (const s of periodSessions) {
      if (s.attendance?.[u.id]?.status === 'present') totalCheckins += 1;
    }
  }
  const possibleAll = scopedMembers.length * periodSessions.length;
  const avgRate = possibleAll > 0 ? Math.round((totalCheckins / possibleAll) * 100) : 0;

  document.getElementById('aq-sessions').textContent = periodSessions.length;
  document.getElementById('aq-avg-rate').textContent = `${avgRate}%`;
  document.getElementById('aq-total-checkins').textContent = totalCheckins;
  document.getElementById('aq-period-label').textContent =
    selectedQuarter === 'all' ? `${selectedYear} · Q1–Q4` : `Q${selectedQuarter} ${selectedYear}`;
  document.getElementById('aq-sessions-badge').textContent =
    `${periodSessions.length} Session${periodSessions.length === 1 ? '' : 's'}`;

  document.getElementById('admin-quarterly-tbody').innerHTML = filteredMembers.length
    ? filteredMembers
        .map((u) => {
          const qPresent = { 1: 0, 2: 0, 3: 0, 4: 0 };
          for (const s of yearSessions) {
            if (s.attendance?.[u.id]?.status === 'present') qPresent[s.quarter] += 1;
          }
          const pCount =
            selectedQuarter === 'all'
              ? qPresent[1] + qPresent[2] + qPresent[3] + qPresent[4]
              : qPresent[Number(selectedQuarter)];
          const pDenom = periodSessions.length;
          const rate = pDenom > 0 ? Math.round((pCount / pDenom) * 100) : null;
          const rateClass = rate === null ? '' : rate >= 75 ? 'live' : rate >= 50 ? 'paused' : 'rejected';

          const qCell = (qNum) => {
            const activeCls = selectedQuarter === String(qNum) ? 'q-cell-active' : '';
            if (qTotals[qNum] === 0) return `<td class="${activeCls} q-cell-muted">—</td>`;
            return `<td class="${activeCls}">${qPresent[qNum]} / ${qTotals[qNum]}</td>`;
          };

          return `
          <tr>
            <td>
              <div class="user-cell">
                <span class="avatar-chip">${escapeHtml(u.avatar || 'US')}</span>
                <div><strong>${escapeHtml(u.name)}</strong><div class="muted" style="font-size:11px;">${escapeHtml(getMemberOfficeLabel(u))}</div></div>
              </div>
            </td>
            <td><span class="role-tag role-${escapeHtml(u.role)}">${escapeHtml(u.role)}</span></td>
            ${qCell(1)}
            ${qCell(2)}
            ${qCell(3)}
            ${qCell(4)}
            <td><strong>${pCount} / ${pDenom}</strong></td>
            <td>${rate === null ? '<span class="muted">—</span>' : `<span class="badge ${rateClass}">${rate}%</span>`}</td>
          </tr>`;
        })
        .join('')
    : '<tr><td colspan="8" class="muted" style="text-align:center;">No matching members found.</td></tr>';

  document.getElementById('admin-quarterly-sessions-tbody').innerHTML = periodSessions.length
    ? periodSessions
        .map((s) => {
          const presentCount = scopedMembers.filter((u) => s.attendance?.[u.id]?.status === 'present').length;
          const isCurrent = s.id === overviewData.session.id;
          return `
          <tr>
            <td style="white-space:nowrap;">${escapeHtml(s.date || '—')}</td>
            <td><span class="code-tag">Q${s.quarter} ${s.year}</span></td>
            <td><strong>${escapeHtml(s.title)}</strong> ${isCurrent ? '<span class="badge voting_open">ACTIVE</span>' : ''}</td>
            <td><span class="badge ${escapeHtml(s.status)}">${escapeHtml(s.status)}</span></td>
            <td><strong>${presentCount}</strong> / ${scopedMembers.length}</td>
          </tr>`;
        })
        .join('')
    : '<tr><td colspan="5" class="muted" style="text-align:center;">No sessions recorded for this quarter.</td></tr>';
}

function exportAdminQuarterlyAttendanceCsv() {
  if (!overviewData) return;
  const rawSessions = Array.isArray(overviewData.allSessions) && overviewData.allSessions.length
    ? overviewData.allSessions
    : [overviewData.session];
  const sessions = rawSessions.map((s) => ({
    ...s,
    ...parseSessionYearQuarter(s.date)
  }));
  const selectedYear = Number(document.getElementById('att-q-year').value);
  const selectedQuarter = document.getElementById('att-q-quarter').value;
  const selectedOffice = document.getElementById('att-q-office')?.value || 'all';
  const yearSessions = sessions.filter((s) => s.year === selectedYear);
  const periodSessions =
    selectedQuarter === 'all'
      ? yearSessions
      : yearSessions.filter((s) => s.quarter === Number(selectedQuarter));
  const qTotals = { 1: 0, 2: 0, 3: 0, 4: 0 };
  for (const s of yearSessions) qTotals[s.quarter] += 1;

  const eligible = (overviewData.users || [])
    .filter((u) => u.role !== 'observer')
    .filter((u) => selectedOffice === 'all' || getMemberOfficeLabel(u) === selectedOffice);
  const rows = [
    ['Member', 'Office', 'Role', 'Q1', 'Q2', 'Q3', 'Q4', 'Period Present', 'Period Sessions', 'Attendance Rate']
  ];
  for (const u of eligible) {
    const qP = { 1: 0, 2: 0, 3: 0, 4: 0 };
    for (const s of yearSessions) {
      if (s.attendance?.[u.id]?.status === 'present') qP[s.quarter] += 1;
    }
    const pCount =
      selectedQuarter === 'all' ? qP[1] + qP[2] + qP[3] + qP[4] : qP[Number(selectedQuarter)];
    const rate = periodSessions.length > 0 ? `${Math.round((pCount / periodSessions.length) * 100)}%` : '0%';
    rows.push([
      `"${String(u.name).replace(/"/g, '""')}"`,
      `"${getMemberOfficeLabel(u).replace(/"/g, '""')}"`,
      u.role,
      `${qP[1]}/${qTotals[1]}`,
      `${qP[2]}/${qTotals[2]}`,
      `${qP[3]}/${qTotals[3]}`,
      `${qP[4]}/${qTotals[4]}`,
      pCount,
      periodSessions.length,
      rate
    ]);
  }
  const csv = rows.map((r) => r.join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `quarterly_attendance_${selectedYear}_${selectedQuarter === 'all' ? 'all' : 'Q' + selectedQuarter}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
  showToast('Quarterly attendance CSV exported');
}

function renderQrTab() {
  if (!overviewData) return;
  const code = overviewData.session.qrCode || `PARL-${String(overviewData.session.id).toUpperCase()}`;
  document.getElementById('admin-qr-code-text').textContent = code;
  document.getElementById('admin-qr-svg').innerHTML = generateQrSvg(code);

  const select = document.getElementById('qr-member-select');
  const prev = select.value;
  select.innerHTML = overviewData.users
    .filter((u) => u.role !== 'observer')
    .map((u) => `<option value="${escapeHtml(u.id)}">${escapeHtml(u.name)} (${escapeHtml(u.role)})</option>`)
    .join('');
  if (prev) select.value = prev;

  const input = document.getElementById('admin-qr-input');
  if (!input.value) input.value = code;

  const isSessionEnded = overviewData.session.status === 'ended';
  const adminQrBtn = document.querySelector('#admin-qr-form button[type="submit"]');
  if (adminQrBtn) {
    adminQrBtn.disabled = isSessionEnded;
    adminQrBtn.title = isSessionEnded ? 'Session has ended. QR check-in is closed.' : '';
  }
}

function copyQrCode() {
  const code = document.getElementById('admin-qr-code-text').textContent;
  if (navigator.clipboard) {
    navigator.clipboard.writeText(code).then(() => showToast(`Copied ${code}`));
  } else {
    showToast(`Code: ${code}`);
  }
}

document.getElementById('admin-qr-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (overviewData?.session?.status === 'ended') {
    return showToast('Session has ended. Attendance check-in is closed.', 'error');
  }
  const targetUserId = document.getElementById('qr-member-select').value;
  const code = document.getElementById('admin-qr-input').value.trim();
  const res = await fetch('/api/qr/checkin', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ code, targetUserId })
  });
  const data = await res.json();
  if (!res.ok) return showToast(data.error || 'QR Check-In failed', 'error');
  showToast(`${data.user.name} checked in via QR!`);
  fetchOverview();
});

function renderVotingResults() {
  if (!overviewData) return;
  const votes = overviewData.votes || [];
  const container = document.getElementById('admin-voting-results-list');
  container.innerHTML = overviewData.motions.length
    ? overviewData.motions
        .map((m) => {
          const mVotes = votes.filter((v) => v.motionId === m.id);
          const aye = m.result ? m.result.aye : mVotes.filter((v) => v.choice === 'aye').length;
          const nay = m.result ? m.result.nay : mVotes.filter((v) => v.choice === 'nay').length;
          const abs = m.result ? m.result.abstain : mVotes.filter((v) => v.choice === 'abstain').length;
          const total = aye + nay + abs || 1;
          const rollCall =
            m.votingMode === 'secret'
              ? '<em class="muted">Secret ballot — individual votes hidden.</em>'
              : mVotes.length
                ? mVotes.map((v) => `<span class="vote-chip">${escapeHtml(v.userName)}: <strong>${escapeHtml(formatVoteLabel(v.choice))}</strong></span>`).join('')
                : '<em class="muted">No votes recorded yet.</em>';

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
              ${m.status === 'voting_open' ? `<div class="btn-group"><button class="btn btn-xs btn-danger" onclick="adminCloseVote('${escapeHtml(m.id)}')">Close Vote</button></div>` : ''}
            </div>
            <div class="tally-bars">
              <div class="bar-row"><span>Yes</span><div class="bar"><div class="fill aye" style="width:${(aye / total) * 100}%"></div></div><strong>${aye}</strong></div>
              <div class="bar-row"><span>No</span><div class="bar"><div class="fill nay" style="width:${(nay / total) * 100}%"></div></div><strong>${nay}</strong></div>
              <div class="bar-row"><span>Abstain</span><div class="bar"><div class="fill abstain" style="width:${(abs / total) * 100}%"></div></div><strong>${abs}</strong></div>
            </div>
            <div class="roll-call-list">${rollCall}</div>
          </div>`;
        })
        .join('')
    : '<div class="muted">No motions available in this session.</div>';
}

function adminMotionVoteStatus(motionId, status) {
  socket.emit('motion:status', { actor: currentUser, motionId, status });
  showToast('Voting opened');
}

function adminCloseVote(motionId) {
  socket.emit('vote:close', { actor: currentUser, motionId });
  showToast('Voting closed & tallied');
}

function isMotionAuthor(motion, user) {
  if (!motion || !user) return false;
  return (
    (motion.authorId && user.id && motion.authorId === user.id) ||
    (motion.authorName &&
      user.name &&
      motion.authorName.trim().toLowerCase() === user.name.trim().toLowerCase())
  );
}

function renderSecondMotion() {
  if (!overviewData) return;
  const container = document.getElementById('admin-second-list');
  container.innerHTML = overviewData.motions.length
    ? overviewData.motions
        .map((m) => {
          const seconders = Array.isArray(m.secondedBy) ? m.secondedBy : [];
          const alreadySeconded = seconders.length >= 1;
          const isAuthor = isMotionAuthor(m, currentUser);
          const disabled = alreadySeconded || isAuthor;
          const label = alreadySeconded
            ? '✔ Seconded'
            : isAuthor
              ? 'Author Cannot Second'
              : '✋ Second Motion';
          const title = alreadySeconded
            ? `Already seconded by ${seconders[0]}`
            : isAuthor
              ? 'You cannot second a motion that you submitted.'
              : '';
          return `
          <div class="list-card">
            <div>
              <span class="code-tag">${escapeHtml(m.code)}</span>
              <span class="badge ${escapeHtml(m.status)}">${escapeHtml(m.status.replace('_', ' '))}</span>
              <div style="margin-top:4px;"><strong>${escapeHtml(m.title)}</strong></div>
              <small class="muted">Author: ${escapeHtml(m.authorName)} · Seconded by: ${seconders.length ? escapeHtml(seconders[0]) : 'None yet'}</small>
            </div>
            <div>
              <button class="btn btn-sm ${disabled ? 'btn-outline' : 'btn-primary'}" ${disabled ? 'disabled' : ''} title="${escapeHtml(title)}" onclick="secondMotionById('${escapeHtml(m.id)}')">
                ${label}
              </button>
            </div>
          </div>`;
        })
        .join('')
    : '<div class="muted">No motions available to second.</div>';
}

function secondMotionById(motionId) {
  const m = (overviewData?.motions || []).find((item) => item.id === motionId);
  if (m) {
    if (isMotionAuthor(m, currentUser)) {
      showToast('You cannot second a motion that you submitted.', 'error');
      return;
    }
    if (Array.isArray(m.secondedBy) && m.secondedBy.length >= 1) {
      showToast(`This motion has already been seconded by ${m.secondedBy[0]}.`, 'error');
      return;
    }
  }
  socket.emit('motion:second', { actor: currentUser, motionId });
  showToast('Motion seconded');
}

function renderEvaluations() {
  if (!overviewData) return;
  const list = overviewData.evaluations || [];
  const resolutions = overviewData.resolutions || [];
  const count = list.length;
  const avg = (key) => (count ? (list.reduce((s, e) => s + Number(e[key] || 0), 0) / count).toFixed(1) : '0.0');

  document.getElementById('eval-count').textContent = count;
  document.getElementById('eval-overall').textContent = avg('overallRating');
  document.getElementById('eval-fairness').textContent = avg('fairnessRating');
  document.getElementById('eval-tech').textContent = avg('techRating');
  document.getElementById('admin-eval-res-count').textContent = `${resolutions.length} Passed`;

  // Populate passed resolutions list for evaluation
  document.getElementById('admin-eval-resolutions-list').innerHTML = resolutions.length
    ? resolutions
        .map((r) => {
          const rEvals = list.filter((e) => e.resolutionId === r.id);
          const rAvg = rEvals.length
            ? (rEvals.reduce((s, e) => s + Number(e.overallRating || 0), 0) / rEvals.length).toFixed(1)
            : null;
          return `
          <div class="list-card">
            <div style="flex:1;">
              <span class="code-tag">${escapeHtml(r.code)}</span>
              <span class="badge passed">PASSED</span>
              ${rAvg ? `<span class="eval-stars" style="margin-left:6px;font-size:12px;">★ ${rAvg}/5 (${rEvals.length})</span>` : '<small class="muted" style="margin-left:6px;">No evaluations yet</small>'}
              <div style="margin-top:4px;"><strong>${escapeHtml(r.title)}</strong></div>
              <small class="muted">${escapeHtml(r.summary || r.description || '')}</small>
            </div>
            <button type="button" class="btn btn-xs btn-primary" onclick="openAdminEvalModal('${escapeHtml(r.id)}')">Evaluate</button>
          </div>`;
        })
        .join('')
    : '<div class="muted">No passed resolutions available for evaluation yet.</div>';

  // Populate resolution dropdown in evaluation modal
  const resSelect = document.getElementById('ae-resolution');
  const prevRes = resSelect.value;
  resSelect.innerHTML =
    '<option value="">General Session Evaluation</option>' +
    resolutions.map((r) => `<option value="${escapeHtml(r.id)}">[${escapeHtml(r.code)}] ${escapeHtml(r.title)}</option>`).join('');
  if (prevRes && resolutions.some((r) => r.id === prevRes)) {
    resSelect.value = prevRes;
  }

  // Populate filter dropdown
  const filterSelect = document.getElementById('admin-eval-filter');
  const prevFilter = filterSelect.value;
  filterSelect.innerHTML =
    '<option value="all">All Evaluations</option><option value="general">General Session</option>' +
    resolutions.map((r) => `<option value="${escapeHtml(r.id)}">[${escapeHtml(r.code)}] ${escapeHtml(r.title)}</option>`).join('');
  if (prevFilter) filterSelect.value = prevFilter;

  renderEvaluationsListOnly();
}

function openAdminEvalModal(resId = '') {
  const sel = document.getElementById('ae-resolution');
  if (sel) sel.value = resId || '';
  const existing = (overviewData?.evaluations || []).find(
    (e) => e.userId === currentUser.id && (e.resolutionId || '') === (resId || '')
  );
  document.getElementById('ae-overall').value = existing ? String(existing.overallRating) : '5';
  document.getElementById('ae-fairness').value = existing ? String(existing.fairnessRating) : '5';
  document.getElementById('ae-tech').value = existing ? String(existing.techRating) : '5';
  document.getElementById('ae-comments').value = existing ? existing.comments || '' : '';
  openModal('admin-eval-modal');
}

function renderEvaluationsListOnly() {
  if (!overviewData) return;
  const filter = document.getElementById('admin-eval-filter').value;
  const list = (overviewData.evaluations || []).filter((e) => {
    if (filter === 'all') return true;
    if (filter === 'general') return !e.resolutionId;
    return e.resolutionId === filter;
  });

  document.getElementById('admin-eval-list').innerHTML = list.length
    ? list
        .map(
          (e) => `
        <div class="eval-card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong>${escapeHtml(e.userName)} <span class="role-tag role-${escapeHtml(e.role)}">${escapeHtml(e.role)}</span></strong>
            <span class="eval-stars">${'★'.repeat(e.overallRating)}${'☆'.repeat(5 - e.overallRating)}</span>
          </div>
          <div>
            ${
              e.resolutionCode
                ? `<span class="badge passed">📜 [${escapeHtml(e.resolutionCode)}] ${escapeHtml(e.resolutionTitle)}</span>`
                : '<span class="role-tag">General Session</span>'
            }
          </div>
          <small class="muted">Overall: ${e.overallRating}/5 · Fairness: ${e.fairnessRating}/5 · Portal: ${e.techRating}/5 · ${new Date(e.createdAt).toLocaleString()}</small>
          <div>${escapeHtml(e.comments || 'No additional comments.')}</div>
        </div>`
        )
        .join('')
    : '<div class="muted">No meeting evaluations submitted yet.</div>';
}

document.getElementById('admin-eval-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = {
    resolutionId: document.getElementById('ae-resolution').value,
    overallRating: Number(document.getElementById('ae-overall').value),
    fairnessRating: Number(document.getElementById('ae-fairness').value),
    techRating: Number(document.getElementById('ae-tech').value),
    comments: document.getElementById('ae-comments').value.trim()
  };
  const res = await fetch('/api/evaluations', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify(payload)
  });
  if (!res.ok) return showToast('Failed to submit evaluation', 'error');
  closeModal('admin-eval-modal');
  document.getElementById('ae-comments').value = '';
  showToast('Evaluation submitted');
  fetchOverview();
});

function renderUsersTable() {
  if (!overviewData) return;
  const search = (document.getElementById('user-search').value || '').toLowerCase();
  const roleFilter = document.getElementById('user-role-filter').value;
  const attendanceMap = overviewData.session.attendance || {};

  const filtered = overviewData.users.filter((u) => {
    const matchesRole = roleFilter === 'all' || u.role === roleFilter;
    const matchesSearch =
      u.name.toLowerCase().includes(search) ||
      (u.title || '').toLowerCase().includes(search) ||
      (u.email || '').toLowerCase().includes(search);
    return matchesRole && matchesSearch;
  });

  const isSessionEnded = overviewData.session.status === 'ended';
  const tbody = document.getElementById('admin-users-tbody');
  tbody.innerHTML = filtered
    .map((u) => {
      const att = attendanceMap[u.id] || { status: 'absent' };
      const isPresent = att.status === 'present';
      const isSelf = u.id === currentUser.id;
      const attCell =
        u.role === 'observer'
          ? '<span class="muted">N/A</span>'
          : `<button class="btn btn-xs ${isPresent ? 'btn-success' : 'btn-outline'}" ${isSessionEnded ? 'disabled title="Session has ended. Attendance is locked."' : ''} onclick="toggleUserAttendance('${escapeHtml(u.id)}', '${isPresent ? 'absent' : 'present'}')">${isPresent ? 'Present' : 'Absent'}</button>`;

      return `
      <tr>
        <td>
          <div class="user-cell">
            <span class="avatar-chip">${escapeHtml(u.avatar || 'US')}</span>
            <div>
              <strong>${escapeHtml(u.name)}</strong> ${isSelf ? '<span class="badge live">YOU</span>' : ''}
              <div class="muted" style="font-size: 11px;">${escapeHtml(u.email || u.username || u.id)}</div>
            </div>
          </div>
        </td>
        <td>${escapeHtml(u.title)}</td>
        <td><span class="role-tag role-${escapeHtml(u.role)}">${escapeHtml(u.role)}</span></td>
        <td>${attCell}</td>
        <td style="text-align: right;">
          <div class="btn-group" style="justify-content: flex-end;">
            <button class="btn btn-xs btn-outline" onclick="openUserModal('${escapeHtml(u.id)}')">Edit</button>
            <button class="btn btn-xs btn-danger" ${isSelf ? 'disabled title="Cannot delete active account"' : ''} onclick="deleteUser('${escapeHtml(u.id)}', '${escapeHtml(u.name)}')">Delete</button>
          </div>
        </td>
      </tr>`;
    })
    .join('') || '<tr><td colspan="5" class="muted" style="text-align:center;">No matching users found.</td></tr>';
}

function renderSessionSettings() {
  if (!overviewData) return;
  const s = overviewData.session;
  document.getElementById('set-title').value = s.title || '';
  document.getElementById('set-date').value = s.date || '';
  document.getElementById('set-status').value = s.status || 'scheduled';
  document.getElementById('set-quorum').value = Math.round((s.quorumThreshold || 0.5) * 100);
  document.getElementById('set-timer').value = s.defaultSpeakingSeconds || 120;
  document.getElementById('set-minutes').value = s.minutes || '';

  const allSessions = overviewData.allSessions || [];
  const canDeleteSession = allSessions.length > 1;
  const list = document.getElementById('admin-sessions-list');
  list.innerHTML = allSessions
    .map((sess) => {
      const isActive = sess.id === s.id;
      return `
      <div class="list-card ${isActive ? 'active' : ''}">
        <div>
          <strong>${escapeHtml(sess.title)}</strong>
          <div class="muted" style="font-size: 12px;">${escapeHtml(sess.date)} · <span class="badge ${escapeHtml(sess.status)}">${escapeHtml(sess.status)}</span></div>
        </div>
        <div class="btn-group" style="align-items: center;">
          ${
            isActive
              ? '<span class="badge live">ACTIVE</span>'
              : `<button type="button" class="btn btn-xs btn-primary" onclick="activateSession('${escapeHtml(sess.id)}')">Set Active</button>`
          }
          <button type="button" class="btn btn-xs btn-outline" onclick="viewSessionDetails('${escapeHtml(sess.id)}')">View</button>
          <button type="button" class="btn btn-xs btn-danger" ${canDeleteSession ? '' : 'disabled title="Cannot delete the only remaining session"'} data-id="${escapeHtml(sess.id)}" data-title="${escapeHtml(sess.title)}" onclick="deleteSession(this.dataset.id, this.dataset.title)">Delete</button>
        </div>
      </div>`;
    })
    .join('');
}

function renderMotionsTable() {
  if (!overviewData) return;
  const activeId = overviewData.session.activeMotionId;
  const votes = overviewData.votes || [];
  const tbody = document.getElementById('admin-motions-tbody');

  tbody.innerHTML = overviewData.motions
    .map((m) => {
      const mVotes = votes.filter((v) => v.motionId === m.id);
      const aye = m.result ? m.result.aye : mVotes.filter((v) => v.choice === 'aye').length;
      const nay = m.result ? m.result.nay : mVotes.filter((v) => v.choice === 'nay').length;
      const abs = m.result ? m.result.abstain : mVotes.filter((v) => v.choice === 'abstain').length;
      const isOnFloor = m.id === activeId;

      return `
      <tr>
        <td>
          <span class="code-tag">${escapeHtml(m.code)}</span>
          ${isOnFloor ? '<div><span class="badge voting_open">ACTIVE</span></div>' : ''}
        </td>
        <td>
          <strong>${escapeHtml(m.title)}</strong>
          <div class="muted" style="font-size: 12px;">By ${escapeHtml(m.authorName)} · ${(m.amendments || []).length} amendment(s)${(m.attachments || []).length ? ` · 📎 ${m.attachments.length} file(s)` : ''}</div>
        </td>
        <td><span class="role-tag">${escapeHtml(m.votingMode)}</span></td>
        <td><span class="badge ${escapeHtml(m.status)}">${escapeHtml(m.status.replace('_', ' '))}</span></td>
        <td style="font-size: 12px;">Yes <strong>${aye}</strong> · No <strong>${nay}</strong> · Abs <strong>${abs}</strong></td>
        <td style="text-align: right;">
          <div class="btn-group" style="justify-content: flex-end;">
            ${!isOnFloor ? `<button class="btn btn-xs btn-primary" onclick="bringMotionToFloor('${escapeHtml(m.id)}')">Floor</button>` : ''}
            <button class="btn btn-xs btn-warning" onclick="restartMotion('${escapeHtml(m.id)}', '${escapeHtml(m.code)}')">Restart</button>
            <button class="btn btn-xs btn-outline" onclick="openMotionModal('${escapeHtml(m.id)}')">Edit</button>
            <button class="btn btn-xs btn-danger" onclick="deleteMotion('${escapeHtml(m.id)}', '${escapeHtml(m.code)}')">Delete</button>
          </div>
        </td>
      </tr>`;
    })
    .join('') || '<tr><td colspan="6" class="muted" style="text-align:center;">No motions in this session yet.</td></tr>';
}

function populateAuditActions() {
  if (!overviewData) return;
  const select = document.getElementById('audit-action-filter');
  const currentVal = select.value;
  const actions = Array.from(new Set(overviewData.auditLogs.map((l) => l.action))).sort();
  select.innerHTML =
    '<option value="all">All Actions</option>' +
    actions.map((a) => `<option value="${escapeHtml(a)}">${escapeHtml(a)}</option>`).join('');
  if (actions.includes(currentVal)) select.value = currentVal;
}

function renderAuditTable() {
  if (!overviewData) return;
  const q = (document.getElementById('audit-search').value || '').toLowerCase();
  const actionFilter = document.getElementById('audit-action-filter').value;

  const filtered = overviewData.auditLogs.filter((l) => {
    const matchAction = actionFilter === 'all' || l.action === actionFilter;
    const matchQuery =
      !q ||
      (l.actor || '').toLowerCase().includes(q) ||
      (l.action || '').toLowerCase().includes(q) ||
      (l.details || '').toLowerCase().includes(q);
    return matchAction && matchQuery;
  });

  const tbody = document.getElementById('admin-audit-tbody');
  tbody.innerHTML = filtered
    .slice(0, 150)
    .map(
      (l) => `
      <tr>
        <td style="white-space: nowrap; font-size: 12px;">${new Date(l.timestamp).toLocaleString()}</td>
        <td><strong>${escapeHtml(l.actor)}</strong></td>
        <td><span class="role-tag role-${escapeHtml(l.role)}">${escapeHtml(l.role)}</span></td>
        <td><span class="code-tag">${escapeHtml(l.action)}</span></td>
        <td>${escapeHtml(l.details)}</td>
      </tr>`
    )
    .join('') || '<tr><td colspan="5" class="muted" style="text-align:center;">No matching audit logs.</td></tr>';
}

// --------------------
// Admin Actions
// --------------------
function quickSessionStatus(status) {
  socket.emit('session:status', { actor: currentUser, status });
  showToast(`Session marked ${status.toUpperCase()}`);
}

function toggleUserAttendance(targetUserId, status) {
  if (overviewData?.session?.status === 'ended') {
    showToast('Session has ended. Attendance is locked.', 'error');
    return;
  }
  socket.emit('attendance:mark', { actor: currentUser, targetUserId, status });
  showToast(`Attendance updated to ${status.toUpperCase()}`);
}

async function bulkAttendance(action) {
  if (overviewData?.session?.status === 'ended') {
    return showToast('Session has ended. Attendance is locked.', 'error');
  }
  const res = await fetch('/api/admin/attendance/bulk', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ action })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return showToast(data.error || 'Action failed', 'error');
  showToast(action === 'mark_all_present' ? 'All eligible members marked present' : 'Attendance reset');
  fetchOverview();
}

async function clearFloor() {
  const res = await fetch('/api/admin/floor/clear', {
    method: 'POST',
    headers: authHeaders()
  });
  if (!res.ok) return showToast('Failed to clear floor', 'error');
  showToast('Speaker queue and floor cleared');
  fetchOverview();
}

async function clearChat() {
  if (!confirm('Clear all chamber chat messages for the active session?')) return;
  const res = await fetch('/api/admin/chat', {
    method: 'DELETE',
    headers: authHeaders()
  });
  if (!res.ok) return showToast('Failed to clear chat', 'error');
  showToast('Chamber chat cleared');
  fetchOverview();
}

// User Modal CRUD
function openUserModal(userId = null) {
  const isEdit = Boolean(userId);
  document.getElementById('user-modal-title').textContent = isEdit ? 'Edit User Account' : 'Add New User';
  document.getElementById('um-id').value = userId || '';
  document.getElementById('um-pass-hint').textContent = isEdit ? '(leave blank to keep current)' : '(default: demo)';

  if (isEdit) {
    const u = overviewData.users.find((item) => item.id === userId);
    if (!u) return;
    document.getElementById('um-name').value = u.name || '';
    document.getElementById('um-title').value = u.title || '';
    document.getElementById('um-email').value = u.email || '';
    document.getElementById('um-phone').value = u.phone || '';
    document.getElementById('um-office').value = u.office || '';
    document.getElementById('um-role').value = u.role || 'member';
    document.getElementById('um-avatar').value = u.avatar || '';
    document.getElementById('um-password').value = '';
  } else {
    document.getElementById('um-name').value = '';
    document.getElementById('um-title').value = '';
    document.getElementById('um-email').value = '';
    document.getElementById('um-phone').value = '';
    document.getElementById('um-office').value = '';
    document.getElementById('um-role').value = 'member';
    document.getElementById('um-avatar').value = '';
    document.getElementById('um-password').value = 'demo';
  }
  openModal('user-modal');
}

async function saveUser() {
  const id = document.getElementById('um-id').value;
  const payload = {
    name: document.getElementById('um-name').value.trim(),
    title: document.getElementById('um-title').value.trim(),
    email: document.getElementById('um-email').value.trim(),
    phone: document.getElementById('um-phone').value.trim(),
    office: document.getElementById('um-office').value.trim(),
    role: document.getElementById('um-role').value,
    avatar: document.getElementById('um-avatar').value.trim(),
    password: document.getElementById('um-password').value
  };
  if (!payload.name) return showToast('Name is required', 'error');

  const url = id ? `/api/admin/users/${id}` : '/api/admin/users';
  const method = id ? 'PUT' : 'POST';
  const res = await fetch(url, {
    method,
    headers: authHeaders(),
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  if (!res.ok) return showToast(data.error || 'Failed to save user', 'error');

  closeModal('user-modal');
  showToast(id ? 'User updated' : 'User created');
  fetchOverview();
}

async function deleteUser(id, name) {
  if (!confirm(`Delete user "${name}"? This cannot be undone.`)) return;
  const res = await fetch(`/api/admin/users/${id}`, {
    method: 'DELETE',
    headers: authHeaders()
  });
  const data = await res.json();
  if (!res.ok) return showToast(data.error || 'Failed to delete user', 'error');
  showToast(`Deleted user ${name}`);
  fetchOverview();
}

document.getElementById('session-settings-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = {
    title: document.getElementById('set-title').value.trim(),
    date: document.getElementById('set-date').value,
    status: document.getElementById('set-status').value,
    quorumThreshold: Number(document.getElementById('set-quorum').value) / 100,
    defaultSpeakingSeconds: Number(document.getElementById('set-timer').value),
    minutes: document.getElementById('set-minutes').value
  };

  const res = await fetch('/api/admin/session', {
    method: 'PUT',
    headers: authHeaders(),
    body: JSON.stringify(payload)
  });
  if (!res.ok) return showToast('Failed to update session', 'error');
  showToast('Session settings saved');
  fetchOverview();
});

function openSessionModal() {
  document.getElementById('sm-title').value = '';
  document.getElementById('sm-date').value = new Date().toISOString().split('T')[0];
  document.getElementById('sm-quorum').value = 50;
  document.getElementById('sm-timer').value = 120;
  document.getElementById('sm-active').checked = true;
  openModal('session-modal');
}

async function createSession() {
  const payload = {
    title: document.getElementById('sm-title').value.trim(),
    date: document.getElementById('sm-date').value,
    quorumThreshold: Number(document.getElementById('sm-quorum').value) / 100,
    defaultSpeakingSeconds: Number(document.getElementById('sm-timer').value),
    makeActive: document.getElementById('sm-active').checked
  };
  if (!payload.title) return showToast('Session title is required', 'error');

  const res = await fetch('/api/admin/sessions', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  if (!res.ok) return showToast(data.error || 'Failed to create session', 'error');
  closeModal('session-modal');
  showToast('New session created');
  fetchOverview();
}

async function activateSession(id) {
  const res = await fetch(`/api/admin/sessions/${id}/activate`, {
    method: 'POST',
    headers: authHeaders()
  });
  if (!res.ok) return showToast('Failed to switch session', 'error');
  showToast('Active session switched');
  fetchOverview();
}

let viewedSessionId = null;

async function viewSessionDetails(id) {
  viewedSessionId = id;
  let detail = null;
  try {
    const res = await fetch(`/api/admin/sessions/${encodeURIComponent(id)}`, {
      headers: authHeaders()
    });
    if (res.ok) {
      detail = await res.json();
    }
  } catch {}

  if (!detail && overviewData) {
    const sess = (overviewData.allSessions || []).find((s) => s.id === id);
    if (!sess) return showToast('Session not found', 'error');
    const attMap = sess.attendance || {};
    const attendanceList = (overviewData.users || [])
      .filter((u) => u.role !== 'observer')
      .map((u) => ({
        id: u.id,
        name: u.name,
        role: u.role,
        office: u.office || '',
        avatar: u.avatar || 'US',
        status: attMap[u.id]?.status === 'present' ? 'present' : 'absent',
        checkInTime: attMap[u.id]?.checkInTime || null
      }));
    const motions = (overviewData.allMotions || overviewData.motions || [])
      .filter((m) => m.sessionId === id)
      .map((m) => ({
        ...m,
        tally: {
          aye: m.result?.aye ?? 0,
          nay: m.result?.nay ?? 0,
          abstain: m.result?.abstain ?? 0
        }
      }));
    detail = { session: sess, attendanceList, motions, evaluations: [] };
  }

  if (!detail) return showToast('Unable to load session details', 'error');

  const { session, attendanceList, motions } = detail;
  const isActive = overviewData?.session?.id === session.id;
  const presentCount = attendanceList.filter((a) => a.status === 'present').length;
  const absentCount = attendanceList.length - presentCount;

  document.getElementById('sd-title').textContent = session.title || 'Plenary Session';
  document.getElementById('sd-meta').innerHTML = `
    ${escapeHtml(session.date || '—')} ·
    <span class="badge ${escapeHtml(session.status)}">${escapeHtml((session.status || '').toUpperCase())}</span>
    ${isActive ? ' <span class="badge live">ACTIVE</span>' : ''} ·
    Quorum: ${Math.round((session.quorumThreshold || 0.5) * 100)}% ·
    Timer: ${session.defaultSpeakingSeconds || 120}s
  `;

  const attRows = attendanceList.length
    ? attendanceList
        .map(
          (a) => `
          <tr>
            <td><div class="user-cell"><span class="avatar-chip">${escapeHtml(a.avatar || 'US')}</span><div><strong>${escapeHtml(a.name)}</strong><div class="muted" style="font-size:11px;">${escapeHtml(a.office || 'Unassigned Office')}</div></div></div></td>
            <td><span class="role-tag role-${escapeHtml(a.role)}">${escapeHtml(a.role)}</span></td>
            <td><span class="badge ${a.status === 'present' ? 'live' : 'rejected'}">${a.status.toUpperCase()}</span></td>
            <td class="muted" style="font-size:12px;">${a.checkInTime ? new Date(a.checkInTime).toLocaleTimeString() : '—'}</td>
          </tr>`
        )
        .join('')
    : '<tr><td colspan="4" class="muted" style="text-align:center;">No attendance records.</td></tr>';

  const motionRows = motions.length
    ? motions
        .map(
          (m) => `
          <tr>
            <td><span class="code-tag">${escapeHtml(m.code)}</span></td>
            <td><strong>${escapeHtml(m.title)}</strong><div class="muted" style="font-size:11px;">By ${escapeHtml(m.authorName || 'Unknown')}</div></td>
            <td><span class="badge ${escapeHtml(m.status)}">${escapeHtml((m.status || '').replace('_', ' '))}</span></td>
            <td style="font-size:12px;white-space:nowrap;">Yes <strong>${m.tally?.aye ?? 0}</strong> · No <strong>${m.tally?.nay ?? 0}</strong> · Abs <strong>${m.tally?.abstain ?? 0}</strong></td>
          </tr>`
        )
        .join('')
    : '<tr><td colspan="4" class="muted" style="text-align:center;">No motions recorded in this session.</td></tr>';

  document.getElementById('sd-body').innerHTML = `
    <div class="info-row">
      <span><strong>Official Minutes</strong></span>
      <span class="muted" style="text-align:right;max-width:72%;">${escapeHtml(session.minutes || 'No minutes recorded.')}</span>
    </div>

    <div>
      <div class="panel-header" style="margin-bottom:6px;">
        <h4 style="margin:0;">Attendance (${presentCount} Present · ${absentCount} Absent)</h4>
      </div>
      <div class="table-wrap" style="max-height:200px;overflow-y:auto;border:1px solid var(--border);border-radius:8px;">
        <table class="data-table">
          <thead>
            <tr><th>Member</th><th>Role</th><th>Status</th><th>Check-In</th></tr>
          </thead>
          <tbody>${attRows}</tbody>
        </table>
      </div>
    </div>

    <div>
      <div class="panel-header" style="margin-bottom:6px;">
        <h4 style="margin:0;">Session Motions (${motions.length})</h4>
      </div>
      <div class="table-wrap" style="max-height:220px;overflow-y:auto;border:1px solid var(--border);border-radius:8px;">
        <table class="data-table">
          <thead>
            <tr><th>Code</th><th>Motion</th><th>Status</th><th>Tally</th></tr>
          </thead>
          <tbody>${motionRows}</tbody>
        </table>
      </div>
    </div>
  `;

  const actBtn = document.getElementById('sd-activate-btn');
  actBtn.classList.toggle('hidden', isActive);
  openModal('session-detail-modal');
}

async function activateViewedSession() {
  if (!viewedSessionId) return;
  closeModal('session-detail-modal');
  await activateSession(viewedSessionId);
}

async function deleteSession(id, title) {
  if (!confirm(`Delete session "${title}"? This will also remove its motions, votes, chat, and evaluations and cannot be undone.`)) return;
  const res = await fetch(`/api/admin/sessions/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: authHeaders()
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return showToast(data.error || 'Failed to delete session (restart server if needed)', 'error');
  showToast(`Deleted session "${title}"`);
  fetchOverview();
}

function handleAdminFileSelect(event) {
  const files = Array.from(event.target.files || []);
  for (const f of files) {
    if (f.size > 10 * 1024 * 1024) {
      showToast(`"${f.name}" exceeds 10 MB limit`, 'error');
      continue;
    }
    pendingAdminMotionFiles.push(f);
  }
  event.target.value = '';
  renderAdminFilesPreview();
}

function removeAdminExistingAttachment(idx) {
  existingAdminAttachments.splice(idx, 1);
  renderAdminFilesPreview();
}

function removeAdminPendingFile(idx) {
  pendingAdminMotionFiles.splice(idx, 1);
  renderAdminFilesPreview();
}

function renderAdminFilesPreview() {
  const wrap = document.getElementById('mm-files-preview');
  const existingHtml = existingAdminAttachments
    .map(
      (f, i) => `
      <div class="attach-preview-item">
        <a href="${escapeHtml(f.url)}" data-file-name="${escapeHtml(f.name)}" data-file-size="${escapeHtml(formatBytes(f.size))}" data-file-mime="${escapeHtml(f.mimeType || '')}">📎 ${escapeHtml(f.name)} <small class="muted">(${formatBytes(f.size)})</small></a>
        <button type="button" class="btn-icon-remove" onclick="removeAdminExistingAttachment(${i})" title="Remove">✕</button>
      </div>`
    )
    .join('');
  const pendingHtml = pendingAdminMotionFiles
    .map(
      (f, i) => `
      <div class="attach-preview-item">
        <span>📎 ${escapeHtml(f.name)} <small class="muted">(${formatBytes(f.size)} · new)</small></span>
        <button type="button" class="btn-icon-remove" onclick="removeAdminPendingFile(${i})" title="Remove">✕</button>
      </div>`
    )
    .join('');
  wrap.innerHTML = existingHtml + pendingHtml;
}

function closeAdminMotionModal() {
  pendingAdminMotionFiles = [];
  existingAdminAttachments = [];
  renderAdminFilesPreview();
  closeModal('admin-motion-modal');
}

function openMotionModal(motionId = null) {
  const isEdit = Boolean(motionId);
  if (!isEdit && overviewData?.session?.status === 'ended') {
    showToast('Session has ended. New motions cannot be submitted.', 'error');
    return;
  }
  document.getElementById('motion-modal-title').textContent = isEdit ? 'Edit Motion' : 'Add New Motion';
  document.getElementById('mm-id').value = motionId || '';
  document.getElementById('mm-status-wrap').classList.toggle('hidden', !isEdit);
  pendingAdminMotionFiles = [];

  if (isEdit) {
    const m = overviewData.motions.find((item) => item.id === motionId);
    if (!m) return;
    document.getElementById('mm-code').value = m.code;
    document.getElementById('mm-title').value = m.title;
    document.getElementById('mm-desc').value = m.description || '';
    document.getElementById('mm-mode').value = m.votingMode || 'open';
    document.getElementById('mm-quorum').value = Math.round((m.quorumThreshold ?? overviewData?.session?.quorumThreshold ?? 0.5) * 100);
    document.getElementById('mm-status').value = m.status || 'scheduled';
    existingAdminAttachments = Array.isArray(m.attachments) ? [...m.attachments] : [];
  } else {
    document.getElementById('mm-code').value = '';
    document.getElementById('mm-title').value = '';
    document.getElementById('mm-desc').value = '';
    document.getElementById('mm-mode').value = 'open';
    document.getElementById('mm-quorum').value = Math.round((overviewData?.session?.quorumThreshold ?? 0.5) * 100);
    document.getElementById('mm-status').value = 'scheduled';
    existingAdminAttachments = [];
  }
  renderAdminFilesPreview();
  openModal('admin-motion-modal');
}

async function saveMotion() {
  const id = document.getElementById('mm-id').value;
  const code = document.getElementById('mm-code').value.trim();
  const title = document.getElementById('mm-title').value.trim();
  const description = document.getElementById('mm-desc').value.trim();
  const votingMode = document.getElementById('mm-mode').value;
  const rawQuorum = Number(document.getElementById('mm-quorum').value);
  const quorumThreshold = !Number.isNaN(rawQuorum) && rawQuorum > 0 ? Math.min(100, rawQuorum) / 100 : (overviewData?.session?.quorumThreshold ?? 0.5);
  const status = document.getElementById('mm-status').value;

  if (!title) return showToast('Motion title is required', 'error');

  const btn = document.getElementById('mm-submit-btn');
  let uploaded = [];
  if (pendingAdminMotionFiles.length) {
    btn.disabled = true;
    btn.textContent = 'Uploading...';
    try {
      uploaded = await uploadSelectedFiles(pendingAdminMotionFiles);
    } catch (err) {
      showToast(err.message || 'File upload failed', 'error');
      btn.disabled = false;
      btn.textContent = 'Save Motion';
      return;
    }
  }
  const attachments = [...existingAdminAttachments, ...uploaded];

  if (id) {
    const res = await fetch(`/api/admin/motions/${id}`, {
      method: 'PUT',
      headers: authHeaders(),
      body: JSON.stringify({ code, title, description, votingMode, quorumThreshold, status, attachments })
    });
    if (!res.ok) {
      btn.disabled = false;
      btn.textContent = 'Save Motion';
      return showToast('Failed to update motion', 'error');
    }
    showToast('Motion updated');
  } else {
    if (overviewData?.session?.status === 'ended') {
      btn.disabled = false;
      btn.textContent = 'Save Motion';
      return showToast('Session has ended. New motions cannot be submitted.', 'error');
    }
    socket.emit('motion:create', { actor: currentUser, code, title, description, votingMode, quorumThreshold, attachments });
    showToast('Motion submitted');
  }
  btn.disabled = false;
  btn.textContent = 'Save Motion';
  closeAdminMotionModal();
  fetchOverview();
}

function bringMotionToFloor(motionId) {
  socket.emit('motion:select', { actor: currentUser, motionId });
  showToast('Motion brought to the floor');
}

function restartMotion(motionId, code) {
  if (!confirm(`Restart motion [${code}]? This will reset it to ON FLOOR and clear its votes, seconders, and amendments.`)) return;
  socket.emit('motion:restart', { actor: currentUser, motionId });
  showToast(`Motion [${code}] restarted`);
}

async function deleteMotion(id, code) {
  if (!confirm(`Delete motion [${code}] and its votes?`)) return;
  const res = await fetch(`/api/admin/motions/${id}`, {
    method: 'DELETE',
    headers: authHeaders()
  });
  if (!res.ok) return showToast('Failed to delete motion', 'error');
  showToast(`Deleted motion [${code}]`);
  fetchOverview();
}

function openModal(id) { document.getElementById(id).classList.remove('hidden'); }
function closeModal(id) { document.getElementById(id).classList.add('hidden'); }

init();
