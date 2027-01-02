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
  const verified = typeof verifyActiveSession === 'function' ? await verifyActiveSession() : loadStoredUser();
  if (!verified || !verified.id) {
    saveStoredUser(null);
    window.location.replace('/login');
    return;
  }
  currentUser = verified;
  saveStoredUser(verified);
  enterUserPortal();
}

function enterUserPortal() {
  document.getElementById('user-app').classList.remove('hidden');
  document.getElementById('current-user-name').textContent = currentUser.name;
  const avEl = document.getElementById('current-user-avatar');
  if (currentUser.photoUrl) avEl.innerHTML = `<img src="${escapeHtml(currentUser.photoUrl)}" alt="${escapeHtml(currentUser.name)}" />`;
  else avEl.textContent = currentUser.avatar || 'US';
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

  renderProfile();
}

socket.on('state:sync', () => {
  if (currentUser) fetchProfile();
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

  const isSessionEnded = session.status === 'ended';

  const checkBtn = document.getElementById('checkin-toggle-btn');
  checkBtn.className = `btn ${isSessionEnded || isPresent ? 'btn-outline' : 'btn-success'}`;
  checkBtn.classList.toggle('hidden', isObserver);
  checkBtn.disabled = isSessionEnded;
  checkBtn.textContent = isSessionEnded ? 'Session Ended' : isPresent ? 'Mark Absent' : '✔ Check In';
  checkBtn.title = isSessionEnded ? 'Session has ended. Attendance is closed.' : '';

  const attSelfBtn = document.getElementById('att-self-btn');
  attSelfBtn.className = `btn ${isSessionEnded || isPresent ? 'btn-outline' : 'btn-success'}`;
  attSelfBtn.classList.toggle('hidden', isObserver);
  attSelfBtn.disabled = isSessionEnded;
  attSelfBtn.textContent = isSessionEnded ? 'Session Ended' : isPresent ? 'Mark Absent' : '✔ Check In Now';
  attSelfBtn.title = isSessionEnded ? 'Session has ended. Attendance is closed.' : '';

  const submitMotionBtn = document.getElementById('submit-motion-btn');
  submitMotionBtn.classList.toggle('hidden', isObserver);
  submitMotionBtn.disabled = isSessionEnded;
  submitMotionBtn.title = isSessionEnded ? 'Session has ended. Submitting new motions is closed.' : '';

  const tabNewMotionBtn = document.getElementById('tab-new-motion-btn');
  tabNewMotionBtn.classList.toggle('hidden', isObserver);
  tabNewMotionBtn.disabled = isSessionEnded;
  tabNewMotionBtn.title = isSessionEnded ? 'Session has ended. Submitting new motions is closed.' : '';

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
  renderUserActivityLog();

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

  renderUserDashboardExtras();
  renderUserResolutions();
  renderUserReps();
  renderUserContacts();
  renderUserAttendance();
  renderUserQr();
  renderUserVotingResults();
  renderUserSecondMotion();
  renderUserEvaluations();
}

function renderUserDashboardExtras() {
  if (!profileData) return;
  const { user, session, quorum, sessionMotions, resolutions, announcements } = profileData;
  const isObserver = user.role === 'observer';

  // 1. Active Session Live Banner
  const ulsBadge = document.getElementById('uls-status-badge');
  if (ulsBadge) {
    ulsBadge.textContent = (session.status || 'scheduled').toUpperCase();
    ulsBadge.className = `badge ${session.status || 'scheduled'}`;
    document.getElementById('uls-date').textContent = session.date || '';
    document.getElementById('uls-title').textContent = session.title || 'Plenary Session';

    const activeMotion =
      session.activeMotion ||
      (sessionMotions || []).find((m) => m.id === session.activeMotionId) ||
      null;
    document.getElementById('uls-floor-motion').innerHTML = activeMotion
      ? `On the floor: <strong>[${escapeHtml(activeMotion.code)}] ${escapeHtml(activeMotion.title)}</strong> (${escapeHtml((activeMotion.status || '').replace('_', ' ').toUpperCase())})`
      : 'On the floor: No active motion selected yet.';

    const q = quorum || { present: 0, total: 0, needed: 0, met: false };
    document.getElementById('uls-quorum-text').textContent = `Quorum: ${q.present} / ${q.total} present (needs ${q.needed})`;
    const qBadge = document.getElementById('uls-quorum-badge');
    qBadge.textContent = q.met ? 'MET' : 'NOT MET';
    qBadge.className = `badge ${q.met ? 'met' : 'not-met'}`;
    const pct = q.needed > 0 ? Math.min(100, Math.round((q.present / q.needed) * 100)) : 0;
    const fill = document.getElementById('uls-quorum-fill');
    fill.style.width = `${pct}%`;
    fill.classList.toggle('not-met', !q.met);
  }

  // 2. Unfinished Resolution Evaluations Reminder
  const evalBanner = document.getElementById('pending-evals-banner');
  if (evalBanner) {
    const evaluatedSet = new Set(
      profileData.myEvaluatedResolutionIds ||
        (profileData.evaluations || [])
          .filter((e) => e.userId === user.id && e.resolutionId)
          .map((e) => e.resolutionId)
    );
    const pendingRes = (resolutions || []).filter((r) => !evaluatedSet.has(r.id));
    if (!isObserver && pendingRes.length > 0) {
      evalBanner.classList.remove('hidden');
      document.getElementById('pending-evals-count').textContent = `${pendingRes.length} Pending`;
      document.getElementById('pending-evals-list').innerHTML = pendingRes
        .slice(0, 4)
        .map(
          (r) => `
          <div class="list-card" style="background:#fff;">
            <div>
              <span class="code-tag">${escapeHtml(r.code)}</span>
              <span class="badge passed">PASSED</span>
              <div style="margin-top:4px;"><strong>${escapeHtml(r.title)}</strong></div>
              <small class="muted">Passed ${new Date(r.passedAt).toLocaleDateString()} · Share your feedback</small>
            </div>
            <button type="button" class="btn btn-xs btn-primary" onclick="evaluateResolutionFromDashboard('${escapeHtml(r.id)}')">Evaluate Now →</button>
          </div>`
        )
        .join('');
    } else {
      evalBanner.classList.add('hidden');
    }
  }

  // 3. Pending Motions Awaiting a Second
  const secondBanner = document.getElementById('awaiting-second-banner');
  if (secondBanner) {
    const closedStatuses = ['passed', 'rejected', 'tabled', 'cancelled'];
    const awaitingSecond = (sessionMotions || []).filter(
      (m) => (!Array.isArray(m.secondedBy) || m.secondedBy.length === 0) && !closedStatuses.includes(m.status)
    );
    if (awaitingSecond.length > 0) {
      secondBanner.classList.remove('hidden');
      document.getElementById('awaiting-second-count').textContent = `${awaitingSecond.length} Pending`;
      document.getElementById('awaiting-second-list').innerHTML = awaitingSecond
        .slice(0, 4)
        .map((m) => {
          const isAuthor = isMotionAuthor(m, user);
          const actionHtml = isObserver
            ? '<span class="muted" style="font-size:12px;">Observer view</span>'
            : `<button type="button" class="btn btn-xs ${isAuthor ? 'btn-outline' : 'btn-primary'}" ${isAuthor ? 'disabled title="You cannot second a motion that you submitted."' : ''} onclick="secondMotionById('${escapeHtml(m.id)}')">${isAuthor ? 'Author Cannot Second' : '✋ Second Motion'}</button>`;
          return `
          <div class="list-card" style="background:#fff;">
            <div>
              <span class="code-tag">${escapeHtml(m.code)}</span>
              <span class="badge ${escapeHtml(m.status)}">${escapeHtml(m.status.replace('_', ' '))}</span>
              <div style="margin-top:4px;"><strong>${escapeHtml(m.title)}</strong></div>
              <small class="muted">Submitted by ${escapeHtml(m.authorName)}</small>
            </div>
            <div>${actionHtml}</div>
          </div>`;
        })
        .join('');
    } else {
      secondBanner.classList.add('hidden');
    }
  }

  // 4. My Quarterly Attendance Card
  const qMiniGrid = document.getElementById('dash-q-mini-grid');
  if (qMiniGrid) {
    const activeYear = parseSessionYearQuarter(session?.date).year;
    const yearSessions = getUserAllSessions()
      .map((s) => ({ ...s, ...parseSessionYearQuarter(s.date) }))
      .filter((s) => s.year === activeYear);

    const qTotals = { 1: 0, 2: 0, 3: 0, 4: 0 };
    const qPresent = { 1: 0, 2: 0, 3: 0, 4: 0 };
    for (const s of yearSessions) {
      qTotals[s.quarter] += 1;
      if (s.attendance?.[user.id]?.status === 'present') qPresent[s.quarter] += 1;
    }
    const totalPresent = qPresent[1] + qPresent[2] + qPresent[3] + qPresent[4];
    const totalSessions = yearSessions.length;
    const overallRate = totalSessions > 0 ? Math.round((totalPresent / totalSessions) * 100) : 0;

    document.getElementById('dash-q-year-label').textContent = `${activeYear} Quarterly Attendance`;
    document.getElementById('dash-q-overall-sub').textContent = isObserver
      ? 'Observer accounts do not record attendance'
      : `${totalPresent} / ${totalSessions} session(s) attended in ${activeYear}`;
    const rateEl = document.getElementById('dash-q-overall-rate');
    if (isObserver) {
      rateEl.textContent = 'N/A';
      rateEl.className = 'badge';
    } else {
      rateEl.textContent = `${overallRate}%`;
      rateEl.className = `badge ${totalSessions === 0 ? '' : overallRate >= 75 ? 'live' : overallRate >= 50 ? 'paused' : 'rejected'}`;
    }

    qMiniGrid.innerHTML = [1, 2, 3, 4]
      .map((qNum) => {
        const tot = qTotals[qNum];
        const pres = qPresent[qNum];
        const pct = tot > 0 ? `${Math.round((pres / tot) * 100)}%` : 'No sessions';
        return `
        <div class="q-mini-pill">
          <span>Q${qNum}</span>
          <strong>${tot > 0 && !isObserver ? `${pres} / ${tot}` : '—'}</strong>
          <small>${isObserver ? 'Observer' : pct}</small>
        </div>`;
      })
      .join('');
  }

  // 5. Chamber Notice Board (Announcements)
  const noticeList = document.getElementById('user-notices-list');
  if (noticeList) {
    const items = Array.isArray(announcements) ? announcements : [];
    document.getElementById('user-notices-count').textContent = `${items.length} Notice${items.length === 1 ? '' : 's'}`;
    noticeList.innerHTML = items.length
      ? items
          .slice(0, 5)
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
              <span class="badge ${n.priority === 'urgent' ? 'rejected' : n.priority === 'important' ? 'paused' : 'voting_open'}">${escapeHtml((n.priority || 'info').toUpperCase())}</span>
            </div>
            <div class="notice-body">${escapeHtml(n.message)}</div>
            ${attHtml}
            <div class="notice-meta">Posted by <strong>${escapeHtml(n.authorName)}</strong> · ${new Date(n.createdAt).toLocaleString()}</div>
          </div>`;
          })
          .join('')
      : '<div class="muted">No chamber notices posted yet.</div>';
  }

  // 6. Latest Passed Resolutions Preview
  const resPreview = document.getElementById('user-latest-res-list');
  if (resPreview) {
    const latest = (resolutions || []).slice(0, 3);
    resPreview.innerHTML = latest.length
      ? latest
          .map((r) => {
            const votes = r.votes || { yes: 0, no: 0, abstain: 0, approvalRate: 0 };
            return `
            <article class="res-preview-card">
              <div class="btn-group" style="align-items:center;justify-content:space-between;">
                <div>
                  <span class="code-tag">${escapeHtml(r.code)}</span>
                  <span class="badge passed">PASSED</span>
                </div>
                <small class="muted">${votes.approvalRate}% Yes</small>
              </div>
              <h4>${escapeHtml(r.title)}</h4>
              <p>${escapeHtml(r.summary || r.description || '')}</p>
              <small class="muted">Passed ${new Date(r.passedAt).toLocaleDateString()} · Author: ${escapeHtml(r.authorName)}</small>
            </article>`;
          })
          .join('')
      : '<div class="muted">No resolutions have been passed yet. Passed resolutions will appear here automatically.</div>';
  }
}

function evaluateResolutionFromDashboard(resId) {
  switchUserTab('evaluation');
  openUserEvalModal(resId);
}

function renderUserActivityLog() {
  if (!profileData) return;
  const q = (document.getElementById('user-log-search')?.value || '').trim().toLowerCase();
  const logs = (profileData.personalLogs || []).filter(
    (l) =>
      !q ||
      (l.action || '').toLowerCase().includes(q) ||
      (l.details || '').toLowerCase().includes(q)
  );
  const el = document.getElementById('user-logs-list');
  if (!el) return;
  el.innerHTML = logs.length
    ? logs
        .map(
          (l) => `
        <div class="audit-row">
          <span class="muted">[${new Date(l.timestamp).toLocaleString()}]</span>
          <span class="code-tag">${escapeHtml(l.action)}</span> — ${escapeHtml(l.details)}
        </div>`
        )
        .join('')
    : '<div class="muted">No matching activity recorded yet.</div>';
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

let urepOfficeFilter = 'all';

function setUserRepOfficeFilter(office) {
  urepOfficeFilter = office || 'all';
  urepPage = 1;
  renderUserReps();
}

function renderUserReps() {
  if (!profileData) return;
  const q = (document.getElementById('urep-search').value || '').toLowerCase();
  const baseReps = (profileData.directory || [])
    .filter((u) => u.role !== 'observer')
    .map((u, i) => ({ ...u, displayId: i + 1 }));

  const officeCounts = new Map();
  for (const u of baseReps) {
    const label = getMemberOfficeLabel(u);
    officeCounts.set(label, (officeCounts.get(label) || 0) + 1);
  }
  const offices = Array.from(officeCounts.keys()).sort((a, b) => a.localeCompare(b));
  if (urepOfficeFilter !== 'all' && !officeCounts.has(urepOfficeFilter)) {
    urepOfficeFilter = 'all';
  }

  const filterWrap = document.getElementById('user-reps-office-filters');
  if (filterWrap) {
    filterWrap.innerHTML =
      `<button type="button" class="pill-tab ${urepOfficeFilter === 'all' ? 'active' : ''}" data-office="all" onclick="setUserRepOfficeFilter(this.dataset.office)">All Offices (${baseReps.length})</button>` +
      offices
        .map(
          (office) =>
            `<button type="button" class="pill-tab ${urepOfficeFilter === office ? 'active' : ''}" data-office="${escapeHtml(office)}" onclick="setUserRepOfficeFilter(this.dataset.office)">${escapeHtml(office)} (${officeCounts.get(office)})</button>`
        )
        .join('');
  }

  const allReps = baseReps
    .filter((u) => urepOfficeFilter === 'all' || getMemberOfficeLabel(u) === urepOfficeFilter)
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

let uattPage = 1;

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

function getUserAllSessions() {
  if (!profileData) return [];
  if (Array.isArray(profileData.allSessions) && profileData.allSessions.length) {
    return profileData.allSessions;
  }
  const fallbackAtt = {};
  for (const u of profileData.directory || []) {
    if (u.attendance) fallbackAtt[u.id] = u.attendance;
  }
  return [
    {
      id: profileData.session.id,
      title: profileData.session.title,
      date: profileData.session.date,
      status: profileData.session.status,
      isActive: true,
      attendance: fallbackAtt
    }
  ];
}

function getMemberOfficeLabel(u) {
  return (u && u.office && String(u.office).trim()) || 'Unassigned Office';
}

function switchUserAttendancePage(page) {
  uattPage = page === 2 ? 2 : 1;
  document.getElementById('uatt-page-1').classList.toggle('hidden', uattPage !== 1);
  document.getElementById('uatt-page-2').classList.toggle('hidden', uattPage !== 2);
  document.getElementById('uatt-tab-quarterly').classList.toggle('active', uattPage === 1);
  document.getElementById('uatt-tab-current').classList.toggle('active', uattPage === 2);
  document.getElementById('uatt-page-indicator').textContent = `Page ${uattPage} of 2`;
  document.getElementById('uatt-footer-label').textContent =
    uattPage === 1
      ? 'Showing Page 1 of 2 — Quarterly Attendance'
      : 'Showing Page 2 of 2 — Current Session';
  document.getElementById('uatt-subtitle').textContent =
    uattPage === 1
      ? 'Review quarterly attendance summaries across all plenary sessions.'
      : 'Check in for the current session and view live chamber quorum.';

  const prevBtn = document.getElementById('uatt-prev-btn');
  const nextBtn = document.getElementById('uatt-next-btn');
  prevBtn.disabled = uattPage === 1;
  nextBtn.disabled = uattPage === 2;
  prevBtn.textContent = uattPage === 2 ? '← Previous · Quarterly Attendance' : '← Previous';
  nextBtn.textContent = uattPage === 1 ? 'Next · Current Session →' : 'Next →';

  if (uattPage === 1) renderUserQuarterlyAttendance();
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
        <td>
          <div class="user-cell">
            <span class="avatar-chip">${escapeHtml(u.avatar || 'US')}</span>
            <div><strong>${escapeHtml(u.name)}</strong><div class="muted" style="font-size:11px;">${escapeHtml(getMemberOfficeLabel(u))}</div></div>
          </div>
        </td>
        <td><span class="role-tag role-${escapeHtml(u.role)}">${escapeHtml(u.role)}</span></td>
        <td><span class="badge ${isPresent ? 'live' : 'rejected'}">${isPresent ? 'PRESENT' : 'ABSENT'}</span></td>
        <td class="muted" style="font-size:12px;">${u.attendance?.checkInTime ? new Date(u.attendance.checkInTime).toLocaleTimeString() : '—'}</td>
      </tr>`;
    })
    .join('');

  renderUserQuarterlyAttendance();
}

function renderUserQuarterlyAttendance() {
  if (!profileData) return;
  const sessions = getUserAllSessions().map((s) => ({
    ...s,
    ...parseSessionYearQuarter(s.date)
  }));

  const yearSelect = document.getElementById('uatt-q-year');
  const activeYear = parseSessionYearQuarter(profileData.session?.date).year;
  const years = Array.from(new Set([activeYear, ...sessions.map((s) => s.year)])).sort((a, b) => b - a);
  const prevYear = yearSelect.value;
  yearSelect.innerHTML = years.map((y) => `<option value="${y}">${y}</option>`).join('');
  yearSelect.value = prevYear && years.includes(Number(prevYear)) ? prevYear : String(activeYear);

  const eligibleAll = (profileData.directory || []).filter((u) => u.role !== 'observer');
  const officeSelect = document.getElementById('uatt-q-office');
  if (officeSelect) {
    const offices = Array.from(new Set(eligibleAll.map(getMemberOfficeLabel))).sort();
    const prevOffice = officeSelect.value || 'all';
    officeSelect.innerHTML =
      '<option value="all">All Offices</option>' +
      offices.map((o) => `<option value="${escapeHtml(o)}">${escapeHtml(o)}</option>`).join('');
    officeSelect.value = prevOffice === 'all' || offices.includes(prevOffice) ? prevOffice : 'all';
  }

  const selectedYear = Number(yearSelect.value);
  const selectedQuarter = document.getElementById('uatt-q-quarter').value;
  const selectedOffice = officeSelect ? officeSelect.value : 'all';
  const search = (document.getElementById('uatt-q-search').value || '').trim().toLowerCase();

  for (let qNum = 1; qNum <= 4; qNum++) {
    const th = document.getElementById(`uq-th-${qNum}`);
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

  let totalPresentAll = 0;
  for (const u of scopedMembers) {
    for (const s of periodSessions) {
      if (s.attendance?.[u.id]?.status === 'present') totalPresentAll += 1;
    }
  }
  const possibleAll = scopedMembers.length * periodSessions.length;
  const avgRate = possibleAll > 0 ? Math.round((totalPresentAll / possibleAll) * 100) : 0;

  const myPresent = periodSessions.filter((s) => s.attendance?.[profileData.user.id]?.status === 'present').length;
  const myRate = periodSessions.length > 0 ? Math.round((myPresent / periodSessions.length) * 100) : 0;

  document.getElementById('uq-sessions').textContent = periodSessions.length;
  document.getElementById('uq-avg-rate').textContent = `${avgRate}%`;
  document.getElementById('uq-my-rate').textContent = profileData.user.role === 'observer' ? 'N/A' : `${myRate}%`;
  document.getElementById('uq-my-sub').textContent =
    profileData.user.role === 'observer'
      ? 'Observer account'
      : `${myPresent} / ${periodSessions.length} session(s)`;
  document.getElementById('uq-period-label').textContent =
    selectedQuarter === 'all' ? `${selectedYear} · Q1–Q4` : `Q${selectedQuarter} ${selectedYear}`;
  document.getElementById('uq-sessions-badge').textContent =
    `${periodSessions.length} Session${periodSessions.length === 1 ? '' : 's'}`;

  document.getElementById('user-quarterly-tbody').innerHTML = filteredMembers.length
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

  document.getElementById('user-quarterly-sessions-tbody').innerHTML = periodSessions.length
    ? periodSessions
        .map((s) => {
          const presentCount = scopedMembers.filter((u) => s.attendance?.[u.id]?.status === 'present').length;
          const myPresentThis = s.attendance?.[profileData.user.id]?.status === 'present';
          const myBadge =
            profileData.user.role === 'observer'
              ? '<span class="muted">Observer</span>'
              : `<span class="badge ${myPresentThis ? 'live' : 'rejected'}">${myPresentThis ? 'PRESENT' : 'ABSENT'}</span>`;
          return `
          <tr>
            <td style="white-space:nowrap;">${escapeHtml(s.date || '—')}</td>
            <td><span class="code-tag">Q${s.quarter} ${s.year}</span></td>
            <td><strong>${escapeHtml(s.title)}</strong> ${s.isActive ? '<span class="badge voting_open">ACTIVE</span>' : ''}</td>
            <td><span class="badge ${escapeHtml(s.status)}">${escapeHtml(s.status)}</span></td>
            <td><strong>${presentCount}</strong> / ${scopedMembers.length}</td>
            <td>${myBadge}</td>
          </tr>`;
        })
        .join('')
    : '<tr><td colspan="6" class="muted" style="text-align:center;">No sessions recorded for this quarter.</td></tr>';
}

function exportUserQuarterlyAttendanceCsv() {
  if (!profileData) return;
  const sessions = getUserAllSessions().map((s) => ({
    ...s,
    ...parseSessionYearQuarter(s.date)
  }));
  const selectedYear = Number(document.getElementById('uatt-q-year').value);
  const selectedQuarter = document.getElementById('uatt-q-quarter').value;
  const selectedOffice = document.getElementById('uatt-q-office')?.value || 'all';
  const yearSessions = sessions.filter((s) => s.year === selectedYear);
  const periodSessions =
    selectedQuarter === 'all'
      ? yearSessions
      : yearSessions.filter((s) => s.quarter === Number(selectedQuarter));
  const qTotals = { 1: 0, 2: 0, 3: 0, 4: 0 };
  for (const s of yearSessions) qTotals[s.quarter] += 1;

  const eligible = (profileData.directory || [])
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

function renderUserQr() {
  if (!profileData) return;
  const memberCode = `MBR-${String(profileData.user.username || profileData.user.id).toUpperCase()}`;
  const sessionQr = profileData.session.qrCode || `PARL-${String(profileData.session.id).toUpperCase()}`;
  document.getElementById('user-qr-svg').innerHTML = generateQrSvg(memberCode);
  document.getElementById('user-qr-id').textContent = memberCode;
  document.getElementById('user-expected-qr').textContent = sessionQr;
  document.getElementById('user-qr-hint').textContent = `Active session code: ${sessionQr}`;
  const isSessionEnded = profileData.session.status === 'ended';
  const qrSubmit = document.getElementById('user-qr-submit');
  qrSubmit.disabled = profileData.user.role === 'observer' || isSessionEnded;
  qrSubmit.textContent = isSessionEnded ? 'Session Ended' : '✔ Verify & Check In';
  qrSubmit.title = isSessionEnded ? 'Session has ended. QR check-in is closed.' : '';
}

function fillSessionQr() {
  if (!profileData) return;
  document.getElementById('user-qr-input').value = profileData.session.qrCode || '';
}

document.getElementById('user-qr-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (profileData?.session?.status === 'ended') {
    return showToast('Session has ended. Attendance check-in is closed.', 'error');
  }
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

function isMotionAuthor(motion, user) {
  if (!motion || !user) return false;
  return (
    (motion.authorId && user.id && motion.authorId === user.id) ||
    (motion.authorName &&
      user.name &&
      motion.authorName.trim().toLowerCase() === user.name.trim().toLowerCase())
  );
}

function renderUserSecondMotion() {
  if (!profileData) return;
  const motions = profileData.sessionMotions || [];
  const isObserver = profileData.user.role === 'observer';

  document.getElementById('user-second-list').innerHTML = motions.length
    ? motions
        .map((m) => {
          const seconders = Array.isArray(m.secondedBy) ? m.secondedBy : [];
          const alreadySeconded = seconders.length >= 1;
          const isAuthor = isMotionAuthor(m, profileData.user);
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
          const actionBtn = isObserver
            ? '<span class="muted" style="font-size:12px;">Observer view</span>'
            : `<button class="btn btn-sm ${disabled ? 'btn-outline' : 'btn-primary'}" ${disabled ? 'disabled' : ''} title="${escapeHtml(title)}" onclick="secondMotionById('${escapeHtml(m.id)}')">${label}</button>`;
          return `
          <div class="list-card">
            <div>
              <span class="code-tag">${escapeHtml(m.code)}</span>
              <span class="badge ${escapeHtml(m.status)}">${escapeHtml(m.status.replace('_', ' '))}</span>
              <div style="margin-top:4px;"><strong>${escapeHtml(m.title)}</strong></div>
              <small class="muted">Author: ${escapeHtml(m.authorName)} · Seconded by: ${seconders.length ? escapeHtml(seconders[0]) : 'None yet'}</small>
            </div>
            <div>${actionBtn}</div>
          </div>`;
        })
        .join('')
    : '<div class="muted">No motions available to second.</div>';
}

function secondMotionById(motionId) {
  const m = (profileData?.sessionMotions || []).find((item) => item.id === motionId);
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
  if (profileData.session?.status === 'ended') {
    showToast('Session has ended. Attendance cannot be changed.', 'error');
    return;
  }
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
  if (profileData?.session?.status === 'ended') {
    return showToast('Session has ended. New motions cannot be submitted.', 'error');
  }
  const code = document.getElementById('um-code').value.trim();
  const title = document.getElementById('um-title').value.trim();
  const description = document.getElementById('um-desc').value.trim();
  const votingMode = document.getElementById('um-mode').value;
  const rawQuorum = Number(document.getElementById('um-quorum').value);
  const quorumThreshold = !Number.isNaN(rawQuorum) && rawQuorum > 0 ? Math.min(100, rawQuorum) / 100 : 0.5;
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

  socket.emit('motion:create', { actor: currentUser, code, title, description, votingMode, quorumThreshold, attachments });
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
