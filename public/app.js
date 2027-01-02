const socket = io();
const ADMIN_ROLES = ['admin', 'speaker', 'clerk'];
let currentUser = null;
let appState = null;
let viewedMotionId = null;
let lastSessionActiveMotionId = null;
let pendingMotionFiles = [];
let existingMotionAttachments = [];

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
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

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function uploadSelectedFiles(files, userId) {
  const uploaded = [];
  for (const file of files) {
    if (file.size > 10 * 1024 * 1024) {
      throw new Error(`"${file.name}" exceeds the 10 MB limit.`);
    }
    const dataBase64 = await readFileAsDataUrl(file);
    const res = await fetch('/api/uploads', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-user-id': userId
      },
      body: JSON.stringify({
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        dataBase64
      })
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

function getDisplayedMotionId() {
  if (!appState) return null;
  const motions = appState.motions || [];
  if (viewedMotionId && motions.some((m) => m.id === viewedMotionId)) {
    return viewedMotionId;
  }
  return appState.session.activeMotionId || (motions[0] ? motions[0].id : null);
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

function enterChamber(user) {
  currentUser = user;
  saveStoredUser(user);
  document.getElementById('app').classList.remove('hidden');
  document.getElementById('current-user-name').textContent = currentUser.name;
  const avEl = document.getElementById('current-user-avatar');
  if (currentUser.photoUrl) avEl.innerHTML = `<img src="${escapeHtml(currentUser.photoUrl)}" alt="${escapeHtml(currentUser.name)}" />`;
  else avEl.textContent = currentUser.avatar || 'US';
  document.getElementById('chamber-nav-users').classList.toggle('hidden', !ADMIN_ROLES.includes(currentUser.role));
  restoreSidebarState();
  if (appState) render();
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

function toggleSidebar() {
  const shell = document.getElementById('chamber-page-shell');
  if (!shell) return;
  const collapsed = shell.classList.toggle('sidebar-collapsed');
  localStorage.setItem('parliament_sidebar_collapsed', collapsed ? '1' : '0');
}

function restoreSidebarState() {
  const shell = document.getElementById('chamber-page-shell');
  if (!shell) return;
  if (localStorage.getItem('parliament_sidebar_collapsed') === '1') {
    shell.classList.add('sidebar-collapsed');
  }
}

function toggleGroup(groupId) {
  const el = document.getElementById(groupId);
  if (el) el.classList.toggle('collapsed');
}

function goToPortalTab(tab) {
  const base = currentUser && ADMIN_ROLES.includes(currentUser.role) ? '/admin' : '/user';
  window.location.href = `${base}?tab=${encodeURIComponent(tab)}`;
}

(async function initChamberAuth() {
  const verified = typeof verifyActiveSession === 'function' ? await verifyActiveSession() : loadStoredUser();
  if (!verified || !verified.id) {
    saveStoredUser(null);
    window.location.replace('/login');
    return;
  }
  enterChamber(verified);
})();

function logout() {
  currentUser = null;
  if (typeof secureLogout === 'function') {
    secureLogout(socket);
  } else {
    saveStoredUser(null);
    window.location.replace('/login');
  }
}

socket.on('state:sync', (state) => {
  const incomingActiveId = state.session?.activeMotionId || null;
  if (incomingActiveId !== lastSessionActiveMotionId) {
    viewedMotionId = incomingActiveId;
    lastSessionActiveMotionId = incomingActiveId;
  }
  appState = state;
  if (currentUser) render();
});

socket.on('timer:update', (timer) => {
  if (appState) appState.liveFloor.timer = timer;
  renderTimer(timer);
});

socket.on('chat:new', (msg) => {
  if (!appState) return;
  appState.chat.push(msg);
  renderChat();
});

socket.on('motion:second:error', ({ error }) => {
  if (error) alert(error);
});

socket.on('attendance:error', ({ error }) => {
  if (error) alert(error);
});

socket.on('motion:create:error', ({ error }) => {
  if (error) alert(error);
});

function render() {
  const { session, quorum, users, motions, votes, liveFloor, auditLogs } = appState;
  const freshMe = users.find((u) => u.id === currentUser.id);
  if (freshMe) {
    currentUser = freshMe;
    saveStoredUser(freshMe);
    document.getElementById('current-user-name').textContent = currentUser.name;
    const avEl = document.getElementById('current-user-avatar');
    if (currentUser.photoUrl) avEl.innerHTML = `<img src="${escapeHtml(currentUser.photoUrl)}" alt="${escapeHtml(currentUser.name)}" />`;
    else avEl.textContent = currentUser.avatar || 'US';
    document.getElementById('chamber-nav-users').classList.toggle('hidden', !ADMIN_ROLES.includes(currentUser.role));
  }
  const role = currentUser.role;
  const isSpeaker = role === 'speaker' || role === 'admin';
  const isClerk = role === 'clerk';
  const isObserver = role === 'observer';

  document.getElementById('session-title').textContent = session.title;
  const sBadge = document.getElementById('session-status-badge');
  sBadge.textContent = session.status.toUpperCase();
  sBadge.className = `badge ${session.status}`;

  const qBadge = document.getElementById('quorum-badge');
  qBadge.textContent = `Quorum: ${quorum.present}/${quorum.total} (${quorum.met ? 'MET' : 'NOT MET'})`;
  qBadge.className = `badge ${quorum.met ? 'met' : 'not-met'}`;

  const isSessionEnded = session.status === 'ended';

  document.getElementById('speaker-session-controls').classList.toggle('hidden', !(isSpeaker || isClerk));
  document.getElementById('speaker-timer-controls').classList.toggle('hidden', !isSpeaker);
  document.getElementById('member-floor-actions').classList.toggle('hidden', isObserver);
  const newMotionBtn = document.getElementById('new-motion-btn');
  newMotionBtn.classList.toggle('hidden', isObserver);
  newMotionBtn.disabled = isSessionEnded;
  newMotionBtn.title = isSessionEnded ? 'Session has ended. Submitting new motions is closed.' : '';
  const selfCheckinBtn = document.getElementById('self-checkin-btn');
  selfCheckinBtn.classList.toggle('hidden', isObserver);
  selfCheckinBtn.disabled = isSessionEnded;
  selfCheckinBtn.textContent = isSessionEnded ? 'Session Ended' : 'Check In';
  selfCheckinBtn.title = isSessionEnded ? 'Session has ended. Check-in is closed.' : '';
  document.getElementById('second-btn').classList.toggle('hidden', isObserver);
  document.getElementById('amend-toggle-btn').classList.toggle('hidden', isObserver);

  const pooBanner = document.getElementById('poo-banner');
  if (liveFloor.pointOfOrderAlert) {
    pooBanner.classList.remove('hidden');
    document.getElementById('poo-text').textContent = `${liveFloor.pointOfOrderAlert.name}: ${liveFloor.pointOfOrderAlert.note || 'Requests immediate ruling'}`;
    document.getElementById('poo-dismiss-btn').classList.toggle('hidden', !isSpeaker);
  } else {
    pooBanner.classList.add('hidden');
  }

  document.getElementById('att-present').textContent = quorum.present;
  document.getElementById('att-absent').textContent = quorum.absent;
  document.getElementById('att-needed').textContent = quorum.needed;

  const attList = document.getElementById('attendance-list');
  attList.innerHTML = users
    .filter((u) => u.role !== 'observer')
    .map((u) => {
      const att = session.attendance[u.id] || { status: 'absent' };
      const isPresent = att.status === 'present';
      const toggleBtn =
        isClerk || isSpeaker
          ? `<button class="btn btn-xs btn-outline" ${isSessionEnded ? 'disabled title="Session has ended. Attendance is locked."' : ''} onclick="toggleAttendance('${u.id}', '${isPresent ? 'absent' : 'present'}')">${isPresent ? 'Mark Absent' : 'Present'}</button>`
          : `<span>${isPresent ? 'Present' : 'Absent'}</span>`;
      return `
        <div class="att-item">
          <div><span class="att-dot ${att.status}"></span><strong>${u.name}</strong><br/><small>${u.role}</small></div>
          ${toggleBtn}
        </div>`;
    })
    .join('');

  const displayedId = getDisplayedMotionId();
  const motionsList = document.getElementById('motions-list');
  motionsList.innerHTML = motions
    .map(
      (m) => `
    <div class="motion-item ${m.id === displayedId ? 'active' : ''}" onclick="selectMotion('${m.id}')">
      <div class="code-tag">${m.code} <span class="badge ${m.status}">${m.status.replace('_', ' ')}</span></div>
      <h4>${m.title}</h4>
    </div>`
    )
    .join('');

  document.getElementById('current-speaker-name').textContent = liveFloor.currentSpeaker
    ? `${liveFloor.currentSpeaker.name} (${liveFloor.currentSpeaker.type === 'point_of_order' ? 'Point of Order' : 'Speaking'})`
    : 'Floor is Open';
  const canYield =
    isSpeaker || (liveFloor.currentSpeaker && liveFloor.currentSpeaker.userId === currentUser.id);
  document.getElementById('yield-btn').classList.toggle('hidden', !liveFloor.currentSpeaker || !canYield);
  renderTimer(liveFloor.timer);

  const active = motions.find((m) => m.id === displayedId) || motions[0];
  if (active) {
    document.getElementById('active-motion-code').textContent = active.code;
    const ms = document.getElementById('active-motion-status');
    ms.textContent = active.status.replace('_', ' ').toUpperCase();
    ms.className = `badge ${active.status}`;
    document.getElementById('active-motion-title').textContent = active.title;
    document.getElementById('active-motion-desc').textContent = active.description;
    document.getElementById('active-motion-author').textContent = active.authorName;
    const seconders = Array.isArray(active.secondedBy) ? active.secondedBy : [];
    document.getElementById('active-motion-seconded').textContent = seconders.length
      ? seconders[0]
      : 'None';
    document.getElementById('active-motion-mode').textContent = active.votingMode.toUpperCase();
    const quorumEl = document.getElementById('active-motion-quorum');
    if (quorumEl) {
      const qPct = Math.round((active.quorumThreshold ?? session.quorumThreshold ?? 0.5) * 100);
      quorumEl.textContent = `${qPct}%`;
    }

    const isPassed = active.status === 'passed';
    const isCancelled = active.status === 'cancelled';
    const actionBar = document.getElementById('motion-action-bar');
    if (actionBar) actionBar.classList.toggle('hidden', isPassed);
    if (isPassed || isCancelled) {
      document.getElementById('amendment-form').classList.add('hidden');
    }

    const secondBtn = document.getElementById('second-btn');
    secondBtn.classList.toggle('hidden', isObserver || isPassed);
    const amendToggleBtn = document.getElementById('amend-toggle-btn');
    amendToggleBtn.classList.toggle('hidden', isObserver || isPassed);
    const alreadySeconded = seconders.length >= 1;
    const isAuthor = isMotionAuthor(active, currentUser);
    secondBtn.disabled = isPassed || isCancelled || alreadySeconded || isAuthor;
    if (alreadySeconded) {
      secondBtn.textContent = '✔ Seconded';
      secondBtn.title = `Already seconded by ${seconders[0]}`;
    } else if (isCancelled) {
      secondBtn.textContent = 'Second Motion';
      secondBtn.title = 'This motion has been cancelled.';
    } else if (isAuthor) {
      secondBtn.textContent = 'Second Motion';
      secondBtn.title = 'You cannot second a motion that you submitted.';
    } else {
      secondBtn.textContent = 'Second Motion';
      secondBtn.title = '';
    }

    const passedBanner = document.getElementById('passed-summary-banner');
    const passedRes = (appState.resolutions || []).find((r) => r.motionId === active.id);
    if (isPassed && passedRes) {
      passedBanner.classList.remove('hidden');
      document.getElementById('passed-summary-text').textContent = passedRes.summary;
      document.getElementById('passed-summary-link').href = ADMIN_ROLES.includes(role)
        ? '/admin?tab=resolutions'
        : '/user?tab=resolutions';
    } else {
      passedBanner.classList.add('hidden');
    }

    const showAuthorControls = !isPassed && isAuthor && alreadySeconded;
    const editBtn = document.getElementById('edit-motion-btn');
    const restartBtn = document.getElementById('restart-motion-btn');
    const speakerControls = document.getElementById('speaker-motion-controls');
    editBtn.classList.toggle('hidden', !showAuthorControls);
    restartBtn.classList.toggle('hidden', !showAuthorControls);
    speakerControls.classList.toggle('hidden', !showAuthorControls);

    amendToggleBtn.disabled = isCancelled;
    editBtn.disabled = isCancelled;
    restartBtn.disabled = isCancelled;
    speakerControls.querySelectorAll('button').forEach((btn) => {
      btn.disabled = isCancelled;
      btn.title = isCancelled ? 'This motion has been cancelled.' : '';
    });
    const cancelBtn = document.getElementById('cancel-motion-btn');
    if (cancelBtn) {
      cancelBtn.disabled = isCancelled;
      cancelBtn.textContent = isCancelled ? 'Cancelled' : '✕ Cancel Motion';
    }

    const canVote = (role === 'member' || role === 'speaker') && active.status === 'voting_open';
    document.getElementById('vote-buttons').classList.toggle('hidden', !canVote);

    const mVotes = votes.filter((v) => v.motionId === active.id);
    const aye = active.result ? active.result.aye : mVotes.filter((v) => v.choice === 'aye').length;
    const nay = active.result ? active.result.nay : mVotes.filter((v) => v.choice === 'nay').length;
    const abstain = active.result ? active.result.abstain : mVotes.filter((v) => v.choice === 'abstain').length;
    const total = aye + nay + abstain || 1;

    document.getElementById('vote-count-label').textContent = `${aye + nay + abstain} vote(s) cast`;
    document.getElementById('count-aye').textContent = aye;
    document.getElementById('count-nay').textContent = nay;
    document.getElementById('count-abstain').textContent = abstain;
    document.getElementById('bar-aye').style.width = `${(aye / total) * 100}%`;
    document.getElementById('bar-nay').style.width = `${(nay / total) * 100}%`;
    document.getElementById('bar-abstain').style.width = `${(abstain / total) * 100}%`;

    const formatVote = (c) => (c === 'aye' || c === 'yes' ? 'YES' : c === 'nay' || c === 'no' ? 'NO' : 'ABSTAIN');
    const rollCall = document.getElementById('roll-call-list');
    if (active.votingMode === 'secret') {
      rollCall.innerHTML = '<em>Secret ballot enabled — individual choices are hidden.</em>';
    } else {
      rollCall.innerHTML = mVotes
        .map((v) => `<span class="vote-chip">${v.userName}: <strong>${formatVote(v.choice)}</strong></span>`)
        .join('');
    }

    const mAttachments = active.attachments || [];
    const attBox = document.getElementById('active-motion-attachments');
    if (mAttachments.length) {
      attBox.classList.remove('hidden');
      document.getElementById('attachments-list').innerHTML = mAttachments
        .map(
          (f) => `<a class="attachment-chip" href="${escapeHtml(f.url)}" data-file-name="${escapeHtml(f.name)}" data-file-size="${escapeHtml(formatBytes(f.size))}" data-file-mime="${escapeHtml(f.mimeType || '')}">📎 ${escapeHtml(f.name)} <small>(${formatBytes(f.size)})</small></a>`
        )
        .join('');
    } else {
      attBox.classList.add('hidden');
      document.getElementById('attachments-list').innerHTML = '';
    }

    document.getElementById('amendments-list').innerHTML = active.amendments.length
      ? active.amendments.map((a) => `<li><strong>${a.authorName}:</strong> ${a.text}</li>`).join('')
      : '<li><em>No amendments proposed yet.</em></li>';
  } else {
    const actionBar = document.getElementById('motion-action-bar');
    if (actionBar) actionBar.classList.add('hidden');
    document.getElementById('edit-motion-btn').classList.add('hidden');
    document.getElementById('restart-motion-btn').classList.add('hidden');
    document.getElementById('speaker-motion-controls').classList.add('hidden');
  }

  const qList = document.getElementById('speaker-queue-list');
  qList.innerHTML = liveFloor.speakerQueue.length
    ? liveFloor.speakerQueue
        .map(
          (q) => `
      <div class="queue-item ${q.type === 'point_of_order' ? 'poo' : ''}">
        <div><strong>${q.name}</strong><br/><small>${q.type === 'point_of_order' ? 'Point of Order' : 'Request to Speak'}</small></div>
        ${
          isSpeaker
            ? `<div class="btn-group">
                <button class="btn btn-xs btn-success" onclick="approveFloor('${q.id}')">Call</button>
                <button class="btn btn-xs btn-outline" onclick="dismissFloor('${q.id}')">✕</button>
               </div>`
            : ''
        }
      </div>`
        )
        .join('')
    : '<small style="color:#64748b">Queue is empty.</small>';

  document.getElementById('minutes-textarea').value = session.minutes || '';
  document.getElementById('minutes-textarea').disabled = !(isClerk || isSpeaker);
  document.getElementById('save-minutes-btn').classList.toggle('hidden', !(isClerk || isSpeaker));
  document.getElementById('audit-log-list').innerHTML = auditLogs
    .slice(0, 40)
    .map(
      (l) => `<div class="audit-row">[${new Date(l.timestamp).toLocaleTimeString()}] <strong>${l.actor}</strong> (${l.action}): ${l.details}</div>`
    )
    .join('');

  renderChat();
}

function renderTimer(timer) {
  const mins = String(Math.floor(timer.remaining / 60)).padStart(2, '0');
  const secs = String(timer.remaining % 60).padStart(2, '0');
  document.getElementById('timer-display').textContent = `${mins}:${secs}`;
}

function renderChat() {
  const feed = document.getElementById('chat-feed');
  feed.innerHTML = appState.chat
    .map(
      (m) => `
    <div class="chat-msg ${m.type === 'system' ? 'system' : ''}">
      <strong>${m.sender}</strong> <small style="color:#64748b">${new Date(m.timestamp).toLocaleTimeString()}</small>
      <div>${m.text}</div>
    </div>`
    )
    .join('');
  feed.scrollTop = feed.scrollHeight;
}

function markSelfPresent() {
  if (appState?.session?.status === 'ended') {
    alert('Session has ended. Attendance check-in is closed.');
    return;
  }
  socket.emit('attendance:mark', { actor: currentUser, targetUserId: currentUser.id, status: 'present' });
}
function toggleAttendance(targetUserId, status) {
  if (appState?.session?.status === 'ended') {
    alert('Session has ended. Attendance cannot be changed.');
    return;
  }
  socket.emit('attendance:mark', { actor: currentUser, targetUserId, status });
}
function setSessionStatus(status) {
  socket.emit('session:status', { actor: currentUser, status });
}
function selectMotion(motionId) {
  viewedMotionId = motionId;
  if (ADMIN_ROLES.includes(currentUser.role)) {
    socket.emit('motion:select', { actor: currentUser, motionId });
  }
  render();
}
function setMotionStatus(status, votingMode) {
  const motionId = getDisplayedMotionId();
  if (!motionId) return;
  socket.emit('motion:status', { actor: currentUser, motionId, status, votingMode });
}
function secondActiveMotion() {
  const motionId = getDisplayedMotionId();
  if (!motionId || !appState) return;
  const active = (appState.motions || []).find((m) => m.id === motionId);
  if (!active) return;
  if (isMotionAuthor(active, currentUser)) {
    alert('You cannot second a motion that you submitted.');
    return;
  }
  if (Array.isArray(active.secondedBy) && active.secondedBy.length >= 1) {
    alert(`This motion has already been seconded by ${active.secondedBy[0]}.`);
    return;
  }
  socket.emit('motion:second', { actor: currentUser, motionId });
}
function restartActiveMotion() {
  const motionId = getDisplayedMotionId();
  if (!motionId) return;
  if (!confirm('Restart this motion? This will reset its status to ON FLOOR and clear all votes, seconders, and amendments.')) return;
  socket.emit('motion:restart', { actor: currentUser, motionId });
}
function cancelActiveMotion() {
  const motionId = getDisplayedMotionId();
  if (!motionId) return;
  if (!confirm('Cancel this motion? Its status will be set to CANCELLED.')) return;
  socket.emit('motion:status', { actor: currentUser, motionId, status: 'cancelled' });
}
function toggleAmendmentForm() {
  document.getElementById('amendment-form').classList.toggle('hidden');
}
function cancelAmendmentForm() {
  document.getElementById('amendment-input').value = '';
  document.getElementById('amendment-form').classList.add('hidden');
}
function submitAmendment() {
  const input = document.getElementById('amendment-input');
  const motionId = getDisplayedMotionId();
  if (!input.value.trim() || !motionId) return;
  socket.emit('motion:amend', { actor: currentUser, motionId, text: input.value });
  input.value = '';
  document.getElementById('amendment-form').classList.add('hidden');
}
function castVote(choice) {
  const motionId = getDisplayedMotionId();
  if (!motionId) return;
  socket.emit('vote:cast', { actor: currentUser, motionId, choice });
}
function closeVoting() {
  const motionId = getDisplayedMotionId();
  if (!motionId) return;
  socket.emit('vote:close', { actor: currentUser, motionId });
}
function requestFloor(type) {
  const note = type === 'point_of_order' ? prompt('Briefly state your Point of Order:') || '' : '';
  socket.emit('floor:request', { actor: currentUser, type, note });
}
function approveFloor(queueId) {
  socket.emit('floor:approve', { actor: currentUser, queueId });
}
function approveCurrentPoo() {
  if (appState.liveFloor.pointOfOrderAlert) {
    socket.emit('floor:approve', { actor: currentUser, queueId: appState.liveFloor.pointOfOrderAlert.id });
  }
}
function dismissFloor(queueId) {
  socket.emit('floor:dismiss', { actor: currentUser, queueId });
}
function yieldFloor() {
  socket.emit('floor:yield', { actor: currentUser });
}
function timerControl(action) {
  socket.emit('timer:control', { actor: currentUser, action });
}
function handleChamberFileSelect(event) {
  const files = Array.from(event.target.files || []);
  for (const f of files) {
    if (f.size > 10 * 1024 * 1024) {
      alert(`"${f.name}" is larger than 10 MB.`);
      continue;
    }
    pendingMotionFiles.push(f);
  }
  event.target.value = '';
  renderChamberFilesPreview();
}

function removeChamberExistingAttachment(idx) {
  existingMotionAttachments.splice(idx, 1);
  renderChamberFilesPreview();
}

function removeChamberPendingFile(idx) {
  pendingMotionFiles.splice(idx, 1);
  renderChamberFilesPreview();
}

function renderChamberFilesPreview() {
  const wrap = document.getElementById('m-files-preview');
  const existingHtml = existingMotionAttachments
    .map(
      (f, i) => `
      <div class="attach-preview-item">
        <a href="${escapeHtml(f.url)}" data-file-name="${escapeHtml(f.name)}" data-file-size="${escapeHtml(formatBytes(f.size))}" data-file-mime="${escapeHtml(f.mimeType || '')}">📎 ${escapeHtml(f.name)} <small class="muted">(${formatBytes(f.size)})</small></a>
        <button type="button" class="btn-icon-remove" onclick="removeChamberExistingAttachment(${i})" title="Remove">✕</button>
      </div>`
    )
    .join('');
  const pendingHtml = pendingMotionFiles
    .map(
      (f, i) => `
      <div class="attach-preview-item">
        <span>📎 ${escapeHtml(f.name)} <small class="muted">(${formatBytes(f.size)}${existingMotionAttachments.length ? ' · new' : ''})</small></span>
        <button type="button" class="btn-icon-remove" onclick="removeChamberPendingFile(${i})" title="Remove">✕</button>
      </div>`
    )
    .join('');
  wrap.innerHTML = existingHtml + pendingHtml;
}

function openNewMotionModal() {
  if (appState?.session?.status === 'ended') {
    alert('Session has ended. New motions cannot be submitted.');
    return;
  }
  const defaultQuorum = Math.round((appState?.session?.quorumThreshold ?? 0.5) * 100);
  document.getElementById('motion-modal-title').textContent = 'Submit New Motion / Resolution';
  document.getElementById('m-id').value = '';
  document.getElementById('m-code').value = '';
  document.getElementById('m-title').value = '';
  document.getElementById('m-desc').value = '';
  document.getElementById('m-mode').value = 'open';
  document.getElementById('m-quorum').value = defaultQuorum;
  document.getElementById('m-submit-btn').textContent = 'Submit';
  pendingMotionFiles = [];
  existingMotionAttachments = [];
  renderChamberFilesPreview();
  openModal('motion-modal');
}

function openEditActiveMotionModal() {
  const motionId = getDisplayedMotionId();
  if (!motionId || !appState) return;
  const active = (appState.motions || []).find((m) => m.id === motionId);
  if (!active) return;

  const currentQuorum = Math.round((active.quorumThreshold ?? appState?.session?.quorumThreshold ?? 0.5) * 100);
  document.getElementById('motion-modal-title').textContent = 'Edit Motion / Resolution';
  document.getElementById('m-id').value = active.id;
  document.getElementById('m-code').value = active.code || '';
  document.getElementById('m-title').value = active.title || '';
  document.getElementById('m-desc').value = active.description || '';
  document.getElementById('m-mode').value = active.votingMode || 'open';
  document.getElementById('m-quorum').value = currentQuorum;
  document.getElementById('m-submit-btn').textContent = 'Save Changes';
  pendingMotionFiles = [];
  existingMotionAttachments = Array.isArray(active.attachments) ? [...active.attachments] : [];
  renderChamberFilesPreview();
  openModal('motion-modal');
}

function closeMotionModal() {
  pendingMotionFiles = [];
  existingMotionAttachments = [];
  document.getElementById('m-id').value = '';
  renderChamberFilesPreview();
  closeModal('motion-modal');
}

async function saveChamberMotion() {
  const id = document.getElementById('m-id').value.trim();
  const isEdit = Boolean(id);
  if (!isEdit && appState?.session?.status === 'ended') {
    return alert('Session has ended. New motions cannot be submitted.');
  }
  const code = document.getElementById('m-code').value.trim();
  const title = document.getElementById('m-title').value.trim();
  const description = document.getElementById('m-desc').value.trim();
  const votingMode = document.getElementById('m-mode').value;
  const rawQuorum = Number(document.getElementById('m-quorum').value);
  const quorumThreshold = !Number.isNaN(rawQuorum) && rawQuorum > 0 ? Math.min(100, rawQuorum) / 100 : (appState?.session?.quorumThreshold ?? 0.5);
  if (!title) return alert('Please enter a motion title.');

  const submitBtn = document.getElementById('m-submit-btn');
  const defaultBtnLabel = isEdit ? 'Save Changes' : 'Submit';
  let uploaded = [];
  if (pendingMotionFiles.length) {
    submitBtn.disabled = true;
    submitBtn.textContent = 'Uploading...';
    try {
      uploaded = await uploadSelectedFiles(pendingMotionFiles, currentUser.id);
    } catch (err) {
      alert(err.message || 'File upload failed');
      submitBtn.disabled = false;
      submitBtn.textContent = defaultBtnLabel;
      return;
    }
  }

  if (isEdit) {
    const attachments = [...existingMotionAttachments, ...uploaded];
    submitBtn.disabled = true;
    submitBtn.textContent = 'Saving...';
    try {
      const headers = {
        'Content-Type': 'application/json',
        'x-user-id': currentUser.id
      };
      const payload = JSON.stringify({ code, title, description, votingMode, quorumThreshold, attachments });
      let res = await fetch(`/api/motions/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers,
        body: payload
      });
      if (res.status === 404 && ADMIN_ROLES.includes(currentUser.role)) {
        res = await fetch(`/api/admin/motions/${encodeURIComponent(id)}`, {
          method: 'PUT',
          headers,
          body: payload
        });
      }
      const ct = res.headers.get('content-type') || '';
      const data = ct.includes('application/json') ? await res.json() : {};
      if (!res.ok) {
        throw new Error(
          data.error ||
            (res.status === 404
              ? 'Edit API not found — please restart the server (Ctrl+C, then npm start) and try again.'
              : 'Failed to update motion')
        );
      }
    } catch (err) {
      alert(err.message || 'Failed to update motion');
      submitBtn.disabled = false;
      submitBtn.textContent = defaultBtnLabel;
      return;
    }
  } else {
    socket.emit('motion:create', { actor: currentUser, code, title, description, votingMode, quorumThreshold, attachments: uploaded });
  }

  submitBtn.disabled = false;
  submitBtn.textContent = defaultBtnLabel;
  closeMotionModal();
  document.getElementById('m-code').value = '';
  document.getElementById('m-title').value = '';
  document.getElementById('m-desc').value = '';
}
function saveMinutes() {
  socket.emit('minutes:save', { actor: currentUser, text: document.getElementById('minutes-textarea').value });
  alert('Minutes saved.');
}

document.getElementById('chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = document.getElementById('chat-input');
  if (!input.value.trim()) return;
  socket.emit('chat:send', { actor: currentUser, text: input.value });
  input.value = '';
});

function openModal(id) { document.getElementById(id).classList.remove('hidden'); }
function closeModal(id) { document.getElementById(id).classList.add('hidden'); }
