(function initNotificationBell() {
  const ADMIN_ROLES = ['admin', 'speaker', 'clerk'];
  let latestState = null;
  let currentItems = [];
  let activeFilter = 'all';

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getUser() {
    if (typeof currentUser !== 'undefined' && currentUser && currentUser.id) return currentUser;
    try {
      const raw = localStorage.getItem('parliament_user');
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function getReadKey(user) {
    return `parliament_notif_read_${user ? user.id : 'guest'}`;
  }

  function loadReadSet(user) {
    try {
      const raw = localStorage.getItem(getReadKey(user));
      const arr = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(arr) ? arr : []);
    } catch {
      return new Set();
    }
  }

  function saveReadSet(user, set) {
    try {
      const trimmed = Array.from(set).slice(-250);
      localStorage.setItem(getReadKey(user), JSON.stringify(trimmed));
    } catch {}
  }

  function isAuthorOf(motion, user) {
    if (!motion || !user) return false;
    return (
      (motion.authorId && user.id && motion.authorId === user.id) ||
      (motion.authorName &&
        user.name &&
        motion.authorName.trim().toLowerCase() === user.name.trim().toLowerCase())
    );
  }

  function formatRelativeTime(iso) {
    if (!iso) return 'Just now';
    const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
    if (diffSec < 60) return 'Just now';
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
    return new Date(iso).toLocaleDateString();
  }

  function buildNotifications(state, user) {
    if (!state || !user) return [];
    const items = [];
    const isObserver = user.role === 'observer';
    const canVote = ['member', 'speaker'].includes(user.role);
    const motions = Array.isArray(state.motions) ? state.motions : [];
    const votes = Array.isArray(state.votes) ? state.votes : [];
    const announcements = Array.isArray(state.announcements) ? state.announcements : [];
    const resolutions = Array.isArray(state.resolutions) ? state.resolutions : [];
    const evaluations = Array.isArray(state.evaluations) ? state.evaluations : [];
    const auditLogs = Array.isArray(state.auditLogs) ? state.auditLogs : [];
    const poo = state.liveFloor?.pointOfOrderAlert || null;

    // 1. Active Point of Order
    if (poo) {
      items.push({
        id: `poo_${poo.id}`,
        icon: '⚠️',
        category: 'alert',
        title: `Point of Order — ${poo.name}`,
        body: poo.note || 'Requests immediate ruling on the floor.',
        time: poo.timestamp,
        target: { tab: 'chamber' }
      });
    }

    // 2. Active Open Voting
    for (const m of motions) {
      if (m.status === 'voting_open') {
        const myVote = votes.find((v) => v.motionId === m.id && v.userId === user.id);
        if (canVote && !myVote) {
          items.push({
            id: `vote_open_${m.id}`,
            icon: '🗳️',
            category: 'action',
            title: `Voting Open: ${m.code}`,
            body: `Cast your vote on "${m.title}" (${(m.votingMode || 'open').toUpperCase()}).`,
            time: m.createdAt,
            target: { tab: 'chamber', motionId: m.id }
          });
        } else if (ADMIN_ROLES.includes(user.role)) {
          items.push({
            id: `vote_live_${m.id}`,
            icon: '🗳️',
            category: 'info',
            title: `Live Voting Active: ${m.code}`,
            body: `"${m.title}" is currently open for voting.`,
            time: m.createdAt,
            target: { tab: 'voting-results' }
          });
        }
      }
    }

    // 3. Chamber Announcements / Notices
    for (const n of announcements.slice(0, 6)) {
      items.push({
        id: `ann_${n.id}`,
        icon: n.priority === 'urgent' ? '🚨' : '📢',
        category: n.priority === 'urgent' ? 'alert' : 'notice',
        title: `${n.pinned ? '📌 ' : ''}${n.title}`,
        body: `${n.message} — ${n.authorName}`,
        time: n.createdAt,
        target: { tab: 'dashboard' }
      });
    }

    // 4. Motions Awaiting a Second (that this user can second)
    if (!isObserver) {
      const closed = ['passed', 'rejected', 'tabled', 'cancelled'];
      for (const m of motions) {
        const seconders = Array.isArray(m.secondedBy) ? m.secondedBy : [];
        if (seconders.length === 0 && !closed.includes(m.status) && !isAuthorOf(m, user)) {
          items.push({
            id: `second_${m.id}`,
            icon: '✋',
            category: 'action',
            title: `Needs a Second: ${m.code}`,
            body: `"${m.title}" by ${m.authorName} is waiting to be seconded.`,
            time: m.createdAt,
            target: { tab: 'second-motion', motionId: m.id }
          });
        }
      }
    }

    // 5. Unfinished Resolution Evaluations
    if (!isObserver) {
      const myEvalResIds = new Set(
        evaluations.filter((e) => e.userId === user.id && e.resolutionId).map((e) => e.resolutionId)
      );
      for (const r of resolutions.slice(0, 5)) {
        if (!myEvalResIds.has(r.id)) {
          items.push({
            id: `eval_${r.id}`,
            icon: '📝',
            category: 'action',
            title: `Evaluation Pending: ${r.code}`,
            body: `Please evaluate passed resolution "${r.title}".`,
            time: r.passedAt,
            target: { tab: 'evaluation', resId: r.id }
          });
        }
      }
    }

    // 6. Recent Passed Resolutions
    for (const r of resolutions.slice(0, 3)) {
      items.push({
        id: `res_${r.id}`,
        icon: '📜',
        category: 'success',
        title: `Resolution Passed: ${r.code}`,
        body: `"${r.title}" passed (${r.votes?.approvalRate ?? 100}% Yes).`,
        time: r.passedAt,
        target: { tab: 'resolutions' }
      });
    }

    // 7. Recent Key Session / Motion Audit Events
    const keyActions = new Set([
      'SESSION_STATUS',
      'MOTION_CREATED',
      'MOTION_SECONDED',
      'VOTE_CLOSED',
      'MOTION_RESTARTED'
    ]);
    for (const log of auditLogs.filter((l) => keyActions.has(l.action)).slice(0, 6)) {
      items.push({
        id: `log_${log.id}`,
        icon: '🔔',
        category: 'activity',
        title: `${log.action.replace(/_/g, ' ')}`,
        body: `${log.actor}: ${log.details}`,
        time: log.timestamp,
        target: { tab: 'chamber' }
      });
    }

    return items.slice(0, 25);
  }

  function renderNotifications() {
    const user = getUser();
    const badge = document.getElementById('notif-badge');
    const listEl = document.getElementById('notif-list');
    const countLabel = document.getElementById('notif-unread-label');
    if (!badge || !listEl) return;

    currentItems = buildNotifications(latestState, user);
    const readSet = loadReadSet(user);
    const unreadCount = currentItems.filter((item) => !readSet.has(item.id)).length;

    if (unreadCount > 0) {
      badge.textContent = unreadCount > 99 ? '99+' : String(unreadCount);
      badge.classList.remove('hidden');
    } else {
      badge.textContent = '0';
      badge.classList.add('hidden');
    }

    if (countLabel) {
      countLabel.textContent = unreadCount > 0 ? `${unreadCount} unread` : 'All caught up';
    }

    const visibleItems =
      activeFilter === 'unread'
        ? currentItems.filter((item) => !readSet.has(item.id))
        : currentItems;

    if (!visibleItems.length) {
      listEl.innerHTML = `<div class="notif-empty">${
        activeFilter === 'unread' ? 'No unread notifications.' : 'No notifications yet.'
      }</div>`;
      return;
    }

    listEl.innerHTML = visibleItems
      .map((item) => {
        const unread = !readSet.has(item.id);
        return `
        <button type="button" class="notif-item ${unread ? 'unread' : ''} cat-${esc(item.category)}" onclick="handleNotifClick('${esc(item.id)}')">
          <span class="notif-item-icon">${item.icon}</span>
          <div class="notif-item-content">
            <div class="notif-item-title">${esc(item.title)}</div>
            <div class="notif-item-body">${esc(item.body)}</div>
            <div class="notif-item-time">${esc(formatRelativeTime(item.time))}</div>
          </div>
          ${unread ? '<span class="notif-unread-dot" aria-label="Unread"></span>' : ''}
        </button>`;
      })
      .join('');
  }

  function navigateToTarget(target) {
    if (!target) return;
    if (target.tab === 'chamber') {
      if (window.location.pathname === '/' || window.location.pathname === '/index.html' || window.location.pathname === '/chamber') {
        if (target.motionId && typeof selectMotion === 'function') {
          selectMotion(target.motionId);
        }
      } else {
        window.location.href = '/';
      }
      return;
    }

    if (typeof switchTab === 'function') {
      switchTab(target.tab);
      if (target.tab === 'evaluation' && target.resId && typeof openAdminEvalModal === 'function') {
        openAdminEvalModal(target.resId);
      }
      return;
    }

    if (typeof switchUserTab === 'function') {
      switchUserTab(target.tab);
      if (target.tab === 'evaluation' && target.resId && typeof openUserEvalModal === 'function') {
        openUserEvalModal(target.resId);
      }
      return;
    }

    if (typeof goToPortalTab === 'function') {
      goToPortalTab(target.tab);
      return;
    }

    const user = getUser();
    const base = user && ADMIN_ROLES.includes(user.role) ? '/admin' : '/user';
    window.location.href = `${base}?tab=${encodeURIComponent(target.tab)}`;
  }

  window.toggleNotifMenu = function (e) {
    if (e) e.stopPropagation();
    const menu = document.getElementById('notif-menu');
    const drop = document.getElementById('notif-dropdown');
    if (!menu || !drop) return;
    if (typeof closeUserMenu === 'function') closeUserMenu();
    const willOpen = drop.classList.contains('hidden');
    drop.classList.toggle('hidden', !willOpen);
    menu.classList.toggle('open', willOpen);
    if (willOpen) renderNotifications();
  };

  window.closeNotifMenu = function () {
    const menu = document.getElementById('notif-menu');
    const drop = document.getElementById('notif-dropdown');
    if (menu) menu.classList.remove('open');
    if (drop) drop.classList.add('hidden');
  };

  window.setNotifFilter = function (filter) {
    activeFilter = filter === 'unread' ? 'unread' : 'all';
    const allBtn = document.getElementById('notif-filter-all');
    const unreadBtn = document.getElementById('notif-filter-unread');
    if (allBtn) allBtn.classList.toggle('active', activeFilter === 'all');
    if (unreadBtn) unreadBtn.classList.toggle('active', activeFilter === 'unread');
    renderNotifications();
  };

  window.markAllNotificationsRead = function () {
    const user = getUser();
    const readSet = loadReadSet(user);
    for (const item of currentItems) readSet.add(item.id);
    saveReadSet(user, readSet);
    renderNotifications();
  };

  window.handleNotifClick = function (id) {
    const user = getUser();
    const item = currentItems.find((x) => x.id === id);
    const readSet = loadReadSet(user);
    readSet.add(id);
    saveReadSet(user, readSet);
    renderNotifications();
    window.closeNotifMenu();
    if (item && item.target) navigateToTarget(item.target);
  };

  document.addEventListener('click', (e) => {
    const menu = document.getElementById('notif-menu');
    if (menu && !menu.contains(e.target)) window.closeNotifMenu();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') window.closeNotifMenu();
  });

  function updateFromState(state) {
    latestState = state;
    renderNotifications();
  }

  if (typeof socket !== 'undefined' && socket && typeof socket.on === 'function') {
    socket.on('state:sync', (state) => {
      updateFromState(state);
    });
  }

  fetch('/api/state')
    .then((r) => (r.ok ? r.json() : null))
    .then((state) => {
      if (state) updateFromState(state);
    })
    .catch(() => {});
})();
