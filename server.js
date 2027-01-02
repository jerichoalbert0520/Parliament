const express = require('express');
const http = require('http');
const fs = require('fs');
const crypto = require('crypto');
const { Server } = require('socket.io');
const path = require('path');
const { readJSON, writeJSON, seedData, generateId } = require('./services/storage');

seedData();

const UPLOADS_DIR = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const VALID_ROLES = ['admin', 'speaker', 'clerk', 'member', 'observer'];
const ADMIN_ROLES = ['admin', 'speaker', 'clerk'];
const SESSION_COOKIE = 'parliament_sid';
const activeSessions = new Map();

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

function createServerSession(res, user) {
  const token = crypto.randomBytes(32).toString('hex');
  activeSessions.set(token, {
    userId: user.id,
    createdAt: Date.now()
  });
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/`
  );
  return token;
}

function destroyServerSession(req, res) {
  const cookies = parseCookies(req);
  const token = cookies[SESSION_COOKIE];
  if (token) activeSessions.delete(token);
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`
  );
}

function getSessionUser(req) {
  const cookies = parseCookies(req);
  const token = cookies[SESSION_COOKIE];
  if (!token || !activeSessions.has(token)) return null;
  const sess = activeSessions.get(token);
  const users = readJSON('users');
  const user = users.find((u) => u.id === sess.userId) || null;
  if (!user) {
    activeSessions.delete(token);
    return null;
  }
  return user;
}

function setNoCache(res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
}

app.use(express.json({ limit: '25mb' }));
app.use('/api', (req, res, next) => {
  setNoCache(res);
  next();
});

// Protected & Auth Page Routes (declared BEFORE express.static so index.html is guarded)
app.get('/login', (req, res) => {
  setNoCache(res);
  const user = getSessionUser(req);
  if (user) {
    return res.redirect(ADMIN_ROLES.includes(user.role) ? '/admin' : '/user');
  }
  res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

app.get('/register', (req, res) => {
  setNoCache(res);
  const user = getSessionUser(req);
  if (user) {
    return res.redirect(ADMIN_ROLES.includes(user.role) ? '/admin' : '/user');
  }
  res.sendFile(path.join(__dirname, 'public', 'register.html'));
});

app.get(['/', '/index.html', '/chamber'], (req, res) => {
  setNoCache(res);
  const user = getSessionUser(req);
  if (!user) return res.redirect('/login');
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get(['/admin', '/admin.html'], (req, res) => {
  setNoCache(res);
  const user = getSessionUser(req);
  if (!user) return res.redirect('/login');
  if (!ADMIN_ROLES.includes(user.role)) return res.redirect('/user');
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

app.get(['/user', '/user.html'], (req, res) => {
  setNoCache(res);
  const user = getSessionUser(req);
  if (!user) return res.redirect('/login');
  res.sendFile(path.join(__dirname, 'public', 'user.html'));
});

app.use(express.static(path.join(__dirname, 'public'), { etag: false, maxAge: 0, index: false }));
app.use('/uploads', express.static(UPLOADS_DIR));

// In-memory live floor state (synced across clients)
const liveFloor = {
  speakerQueue: [],
  currentSpeaker: null,
  timer: {
    duration: 120,
    remaining: 120,
    running: false
  },
  pointOfOrderAlert: null
};

function getActiveSession(sessionsArg) {
  const sessions = sessionsArg || readJSON('sessions');
  return sessions.find((s) => s.isActive) || sessions[0];
}

function sanitizeUser(u) {
  const { password, ...safe } = u;
  return safe;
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

function normalizeQuorumThreshold(val, fallback = 0.5) {
  if (val === undefined || val === null || val === '') return fallback;
  const n = Number(val);
  if (Number.isNaN(n) || n <= 0) return fallback;
  const ratio = n > 1 ? n / 100 : n;
  return Math.max(0.01, Math.min(1, ratio));
}

function getRequestUser(req) {
  const sessionUser = getSessionUser(req);
  if (sessionUser) return sessionUser;
  const userId = req.headers['x-user-id'];
  if (!userId) return null;
  const users = readJSON('users');
  return users.find((u) => u.id === userId) || null;
}

function requireAuth(req, res, next) {
  const user = getRequestUser(req);
  if (!user) return res.status(401).json({ error: 'Authentication required' });
  req.authUser = user;
  next();
}

function requireAdmin(req, res, next) {
  const user = getRequestUser(req);
  if (!user) return res.status(401).json({ error: 'Authentication required' });
  if (!ADMIN_ROLES.includes(user.role)) {
    return res.status(403).json({ error: 'Admin, Speaker, or Clerk privileges required' });
  }
  req.authUser = user;
  next();
}

// Synchronized speaking timer tick
setInterval(() => {
  if (liveFloor.timer.running && liveFloor.timer.remaining > 0) {
    liveFloor.timer.remaining -= 1;
    if (liveFloor.timer.remaining === 0) {
      liveFloor.timer.running = false;
      const activeSession = getActiveSession();
      addSystemMessage(activeSession.id, 'Speaking time has expired.');
    }
    io.emit('timer:update', liveFloor.timer);
  }
}, 1000);

function logAudit(sessionId, user, action, details) {
  const logs = readJSON('audit_logs');
  const entry = {
    id: generateId('log'),
    sessionId,
    actor: user ? user.name : 'System',
    role: user ? user.role : 'system',
    action,
    details,
    timestamp: new Date().toISOString()
  };
  logs.unshift(entry);
  writeJSON('audit_logs', logs);
  return entry;
}

function addSystemMessage(sessionId, text) {
  const chat = readJSON('chat');
  const msg = {
    id: generateId('msg'),
    sessionId,
    type: 'system',
    sender: 'Official Record',
    role: 'system',
    text,
    timestamp: new Date().toISOString()
  };
  chat.push(msg);
  writeJSON('chat', chat);
  io.emit('chat:new', msg);
}

function getSessionQrCode(session) {
  return `PARL-${String(session.id || 'SESS').toUpperCase()}`;
}

function buildResolutionSummary(resRecord) {
  const modeLabel = resRecord.votingMode === 'secret' ? 'Secret Ballot' : 'Open Roll-Call Vote';
  const { yes, no, abstain, total, approvalRate } = resRecord.votes;
  const secondersText = resRecord.secondedBy.length
    ? `Seconded by ${resRecord.secondedBy.join(', ')}.`
    : 'No formal seconders recorded.';
  const amendCount = resRecord.amendments.length;
  const amendText = amendCount
    ? `${amendCount} proposed amendment${amendCount === 1 ? '' : 's'} recorded on the floor.`
    : 'Adopted as originally submitted with no amendments.';
  const descSnippet = resRecord.description
    ? ` Summary of measure: ${resRecord.description}`
    : '';

  return (
    `During the ${resRecord.sessionTitle} (${resRecord.sessionDate}), motion [${resRecord.code}] "${resRecord.title}" ` +
    `authored by ${resRecord.authorName} was PASSED via ${modeLabel} with ${yes} Yes, ${no} No, and ${abstain} Abstain ` +
    `(${total > 0 ? `${approvalRate}% Yes out of ${total} vote${total === 1 ? '' : 's'} cast` : 'unanimous / chair adoption'}). ` +
    `${secondersText} ${amendText}${descSnippet}`
  );
}

function publishPassedResolution(motion, session, allVotes, actor) {
  const resolutions = readJSON('resolutions', []);
  const motionVotes = (allVotes || readJSON('votes')).filter((v) => v.motionId === motion.id);
  const yes = motion.result?.aye ?? motionVotes.filter((v) => v.choice === 'aye' || v.choice === 'yes').length;
  const no = motion.result?.nay ?? motionVotes.filter((v) => v.choice === 'nay' || v.choice === 'no').length;
  const abstain = motion.result?.abstain ?? motionVotes.filter((v) => v.choice === 'abstain').length;
  const total = yes + no + abstain;
  const approvalRate = total > 0 ? Math.round((yes / total) * 100) : 100;

  const existingIdx = resolutions.findIndex((r) => r.motionId === motion.id);
  const record = {
    id: existingIdx >= 0 ? resolutions[existingIdx].id : generateId('res'),
    motionId: motion.id,
    sessionId: session.id,
    sessionTitle: session.title,
    sessionDate: session.date,
    code: motion.code,
    title: motion.title,
    description: motion.description || '',
    authorName: motion.authorName || 'Unknown',
    secondedBy: Array.isArray(motion.secondedBy) ? [...motion.secondedBy] : [],
    amendments: Array.isArray(motion.amendments) ? [...motion.amendments] : [],
    attachments: Array.isArray(motion.attachments) ? [...motion.attachments] : [],
    votingMode: motion.votingMode || 'open',
    votes: { yes, no, abstain, total, approvalRate },
    rollCall:
      motion.votingMode === 'secret'
        ? []
        : motionVotes.map((v) => ({
            userName: v.userName,
            choice: v.choice === 'aye' || v.choice === 'yes' ? 'YES' : v.choice === 'nay' || v.choice === 'no' ? 'NO' : 'ABSTAIN'
          })),
    presidingActor: actor ? actor.name : 'Presiding Officer',
    passedAt: motion.result?.closedAt || new Date().toISOString()
  };
  record.summary = buildResolutionSummary(record);

  if (existingIdx >= 0) {
    resolutions[existingIdx] = record;
  } else {
    resolutions.unshift(record);
  }
  writeJSON('resolutions', resolutions);
  return record;
}

function syncExistingPassedResolutions() {
  const motions = readJSON('motions', []);
  const sessions = readJSON('sessions', []);
  const votes = readJSON('votes', []);
  const existing = readJSON('resolutions', []);
  const existingMotionIds = new Set(existing.map((r) => r.motionId));

  for (const m of motions) {
    if (m.status === 'passed' && !m.resolutionDeleted && !existingMotionIds.has(m.id)) {
      const sess = sessions.find((s) => s.id === m.sessionId) || getActiveSession(sessions);
      if (sess) publishPassedResolution(m, sess, votes, null);
    }
  }
}

syncExistingPassedResolutions();

function sortAnnouncements(list) {
  return [...(Array.isArray(list) ? list : [])].sort((a, b) => {
    if (Boolean(b.pinned) !== Boolean(a.pinned)) return b.pinned ? 1 : -1;
    return new Date(b.createdAt || 0) - new Date(a.createdAt || 0);
  });
}

function getFullState() {
  const users = readJSON('users').map(sanitizeUser);
  const sessions = readJSON('sessions');
  const motions = readJSON('motions');
  const votes = readJSON('votes');
  const auditLogs = readJSON('audit_logs');
  const chat = readJSON('chat');
  const evaluations = readJSON('evaluations');
  const resolutions = readJSON('resolutions', []);
  const announcements = sortAnnouncements(readJSON('announcements', []));

  const activeSession = getActiveSession(sessions);
  const votingMembers = users.filter((u) => u.role === 'member' || u.role === 'speaker');
  const attendanceMap = activeSession.attendance || {};
  const presentCount = votingMembers.filter((u) => attendanceMap[u.id]?.status === 'present').length;
  const totalVoting = votingMembers.length;
  const quorumNeeded = totalVoting > 0 ? Math.floor(totalVoting * activeSession.quorumThreshold) + 1 : 0;

  return {
    users,
    session: {
      ...activeSession,
      qrCode: activeSession.qrCode || getSessionQrCode(activeSession)
    },
    sessions: sessions.map((s) => ({
      id: s.id,
      title: s.title,
      date: s.date,
      status: s.status,
      isActive: s.id === activeSession.id
    })),
    quorum: {
      present: presentCount,
      absent: totalVoting - presentCount,
      total: totalVoting,
      needed: quorumNeeded,
      met: totalVoting > 0 && presentCount >= quorumNeeded
    },
    motions: motions.filter((m) => m.sessionId === activeSession.id),
    allMotions: motions,
    votes: votes.filter((v) => v.sessionId === activeSession.id),
    evaluations: evaluations.filter((e) => e.sessionId === activeSession.id),
    resolutions,
    announcements,
    auditLogs: auditLogs.slice(0, 150),
    chat: chat.filter((c) => c.sessionId === activeSession.id).slice(-100),
    liveFloor
  };
}

function broadcastState() {
  io.emit('state:sync', getFullState());
}

// --------------------
// Public & Auth REST Endpoints
// --------------------
app.get('/api/users', (req, res) => {
  const users = readJSON('users').map(sanitizeUser);
  res.json(users);
});

app.post('/api/login', (req, res) => {
  const { userId, identifier, email, username, password } = req.body;
  const users = readJSON('users');
  const lookup = String(identifier || email || username || '').trim().toLowerCase();

  let user = null;
  if (userId) {
    user = users.find((u) => u.id === userId);
  } else if (lookup) {
    user = users.find(
      (u) =>
        (u.email && u.email.toLowerCase() === lookup) ||
        (u.username && u.username.toLowerCase() === lookup) ||
        u.id.toLowerCase() === lookup
    );
  }

  if (!user || !password || user.password !== String(password)) {
    return res.status(401).json({ error: 'Invalid username/email or password' });
  }
  createServerSession(res, user);
  const activeSession = getActiveSession();
  logAudit(activeSession.id, user, 'USER_LOGIN', `${user.name} signed in.`);
  res.json(sanitizeUser(user));
});

app.post('/api/logout', (req, res) => {
  const user = getSessionUser(req) || getRequestUser(req);
  destroyServerSession(req, res);
  if (user) {
    const activeSession = getActiveSession();
    logAudit(activeSession.id, user, 'USER_LOGOUT', `${user.name} logged out securely.`);
  }
  res.json({ ok: true });
});

app.get('/api/me', (req, res) => {
  const user = getSessionUser(req);
  if (!user) return res.status(401).json({ authenticated: false });
  res.json({ authenticated: true, user: sanitizeUser(user) });
});

app.post('/api/register', (req, res) => {
  const {
    name,
    username,
    email,
    position,
    title,
    office,
    committee,
    contactNumber,
    phone,
    role,
    password,
    avatar
  } = req.body;

  const trimmedName = String(name || '').trim();
  const trimmedEmail = String(email || '').trim().toLowerCase();
  const trimmedUsername = String(username || '').trim().toLowerCase();
  const trimmedPosition = String(position || title || '').trim();
  const trimmedOffice = String(office || '').trim();
  const trimmedCommittee = String(committee || '').trim();
  const trimmedPhone = String(contactNumber || phone || '').trim();
  const requestedRole = ['member', 'observer'].includes(role) ? role : 'member';

  if (!trimmedUsername || trimmedUsername.length < 2) {
    return res.status(400).json({ error: 'Username must be at least 2 characters' });
  }
  if (!password || String(password).length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters' });
  }
  if (!trimmedName) {
    return res.status(400).json({ error: 'Full name is required' });
  }
  if (!trimmedPosition) {
    return res.status(400).json({ error: 'Position / Designation is required' });
  }
  if (!trimmedOffice) {
    return res.status(400).json({ error: 'Office is required' });
  }
  if (!trimmedPhone) {
    return res.status(400).json({ error: 'Contact number is required' });
  }
  if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
    return res.status(400).json({ error: 'A valid email address is required' });
  }

  const users = readJSON('users');
  if (users.some((u) => u.email && u.email.toLowerCase() === trimmedEmail)) {
    return res.status(409).json({ error: 'An account with this email already exists' });
  }
  if (users.some((u) => u.username && u.username.toLowerCase() === trimmedUsername)) {
    return res.status(409).json({ error: 'This username is already taken' });
  }

  const initials =
    String(avatar || '').trim().slice(0, 3).toUpperCase() ||
    trimmedName
      .replace(/^(hon\.|rep\.)\s*/i, '')
      .split(/\s+/)
      .map((w) => w[0])
      .join('')
      .slice(0, 2)
      .toUpperCase() ||
    'US';

  const newUser = {
    id: generateId('u'),
    username: trimmedUsername,
    email: trimmedEmail,
    name: trimmedName,
    position: trimmedPosition,
    title: trimmedPosition,
    office: trimmedOffice,
    committee: trimmedCommittee,
    phone: trimmedPhone,
    role: requestedRole,
    password: String(password),
    avatar: initials,
    createdAt: new Date().toISOString()
  };

  users.push(newUser);
  writeJSON('users', users);

  const activeSession = getActiveSession();
  logAudit(
    activeSession.id,
    newUser,
    'USER_REGISTERED',
    `Registered ${newUser.name} (${newUser.position}, ${newUser.office}${newUser.committee ? `, ${newUser.committee}` : ''}).`
  );
  addSystemMessage(activeSession.id, `${newUser.name} (${newUser.position}) registered and joined the parliament portal.`);
  broadcastState();
  createServerSession(res, newUser);
  res.status(201).json(sanitizeUser(newUser));
});

app.get('/api/state', (req, res) => {
  res.json(getFullState());
});

// --------------------
// User Page REST Endpoints
// --------------------
app.get('/api/users/:id/profile', (req, res) => {
  const users = readJSON('users');
  const user = users.find((u) => u.id === req.params.id);
  if (!user) return res.status(404).json({ error: 'User not found' });

  const sessions = readJSON('sessions');
  const activeSession = getActiveSession(sessions);
  const allMotions = readJSON('motions');
  const allVotes = readJSON('votes');
  const allAuditLogs = readJSON('audit_logs');
  const allEvaluations = readJSON('evaluations');
  const allResolutions = readJSON('resolutions', []);
  const announcements = sortAnnouncements(readJSON('announcements', []));
  const activeMotionObj = allMotions.find((m) => m.id === activeSession.activeMotionId) || null;
  const myEvaluatedResolutionIds = allEvaluations
    .filter((e) => e.userId === user.id && e.resolutionId)
    .map((e) => e.resolutionId);

  const safeUser = sanitizeUser(user);
  const attendance = activeSession.attendance?.[user.id] || { status: 'absent', checkInTime: null };

  const votingMembers = users.filter((u) => u.role === 'member' || u.role === 'speaker');
  const attendanceMap = activeSession.attendance || {};
  const presentCount = votingMembers.filter((u) => attendanceMap[u.id]?.status === 'present').length;
  const totalVoting = votingMembers.length;
  const quorumNeeded = totalVoting > 0 ? Math.floor(totalVoting * activeSession.quorumThreshold) + 1 : 0;
  const sessionMotions = allMotions.filter((m) => m.sessionId === activeSession.id);
  const sessionVotes = allVotes.filter((v) => v.sessionId === activeSession.id);
  const sessionEvaluations = allEvaluations.filter((e) => e.sessionId === activeSession.id);

  const authoredMotions = allMotions.filter((m) => m.authorName === user.name || m.authorId === user.id);
  const secondedMotions = allMotions.filter((m) => Array.isArray(m.secondedBy) && m.secondedBy.includes(user.name));

  const proposedAmendments = [];
  for (const m of allMotions) {
    for (const amd of m.amendments || []) {
      if (amd.authorName === user.name || amd.authorId === user.id) {
        proposedAmendments.push({
          ...amd,
          motionId: m.id,
          motionCode: m.code,
          motionTitle: m.title
        });
      }
    }
  }

  const userVotes = allVotes
    .filter((v) => v.userId === user.id)
    .map((v) => {
      const motion = allMotions.find((m) => m.id === v.motionId);
      return {
        ...v,
        motionCode: motion?.code || 'N/A',
        motionTitle: motion?.title || 'Deleted Motion',
        motionStatus: motion?.status || 'unknown',
        votingMode: motion?.votingMode || 'open',
        outcome: motion?.result?.outcome || null
      };
    })
    .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

  const openVotes = allMotions
    .filter((m) => m.sessionId === activeSession.id && m.status === 'voting_open')
    .map((m) => {
      const existingVote = allVotes.find((v) => v.motionId === m.id && v.userId === user.id);
      return {
        id: m.id,
        code: m.code,
        title: m.title,
        votingMode: m.votingMode,
        myChoice: existingVote ? existingVote.choice : null
      };
    });

  const personalLogs = allAuditLogs
    .filter((l) => l.actor === user.name)
    .slice(0, 50);

  const voteBreakdown = {
    total: userVotes.length,
    aye: userVotes.filter((v) => v.choice === 'aye').length,
    nay: userVotes.filter((v) => v.choice === 'nay').length,
    abstain: userVotes.filter((v) => v.choice === 'abstain').length
  };

  res.json({
    user: safeUser,
    session: {
      id: activeSession.id,
      title: activeSession.title,
      date: activeSession.date,
      status: activeSession.status,
      minutes: activeSession.minutes || '',
      qrCode: activeSession.qrCode || getSessionQrCode(activeSession),
      activeMotionId: activeSession.activeMotionId || null,
      activeMotion: activeMotionObj
        ? {
            id: activeMotionObj.id,
            code: activeMotionObj.code,
            title: activeMotionObj.title,
            status: activeMotionObj.status
          }
        : null
    },
    allSessions: sessions.map((s) => ({
      id: s.id,
      title: s.title,
      date: s.date,
      status: s.status,
      isActive: s.id === activeSession.id,
      attendance: s.attendance || {}
    })),
    quorum: {
      present: presentCount,
      absent: totalVoting - presentCount,
      total: totalVoting,
      needed: quorumNeeded,
      met: totalVoting > 0 && presentCount >= quorumNeeded
    },
    attendance,
    stats: {
      authoredCount: authoredMotions.length,
      secondedCount: secondedMotions.length,
      amendmentsCount: proposedAmendments.length,
      votesCast: voteBreakdown.total,
      voteBreakdown
    },
    openVotes,
    votingHistory: userVotes,
    authoredMotions,
    secondedMotions,
    proposedAmendments,
    sessionMotions,
    allMotions,
    sessionVotes,
    evaluations: sessionEvaluations,
    myEvaluatedResolutionIds,
    resolutions: allResolutions,
    announcements,
    personalLogs,
    directory: users.map((u) => ({
      ...sanitizeUser(u),
      attendance: activeSession.attendance?.[u.id] || { status: 'absent', checkInTime: null },
      authoredCount: allMotions.filter((m) => m.authorName === u.name || m.authorId === u.id).length
    }))
  });
});

app.put('/api/users/me', requireAuth, (req, res) => {
  const { name, username, position, title, avatar, email, phone, office, committee, photoUrl } = req.body;
  const users = readJSON('users');
  const idx = users.findIndex((u) => u.id === req.authUser.id);
  if (idx === -1) return res.status(404).json({ error: 'User not found' });

  const trimmedName = (name || '').trim();
  const trimmedUsername = username !== undefined ? String(username).trim().toLowerCase() : users[idx].username;
  const trimmedPos = (position !== undefined ? String(position) : title !== undefined ? String(title) : '').trim();

  if (!trimmedName) return res.status(400).json({ error: 'Full name is required' });
  if (username !== undefined) {
    if (!trimmedUsername || trimmedUsername.length < 2) {
      return res.status(400).json({ error: 'Username must be at least 2 characters' });
    }
    if (users.some((u, i) => i !== idx && u.username && u.username.toLowerCase() === trimmedUsername)) {
      return res.status(409).json({ error: 'Username is already taken by another account' });
    }
    users[idx].username = trimmedUsername;
  }

  if (email !== undefined && String(email).trim()) {
    const cleanEmail = String(email).trim().toLowerCase();
    if (users.some((u, i) => i !== idx && u.email && u.email.toLowerCase() === cleanEmail)) {
      return res.status(409).json({ error: 'Email is already in use by another account' });
    }
    users[idx].email = cleanEmail;
  }

  const oldName = users[idx].name;
  users[idx].name = trimmedName;
  if (trimmedPos) {
    users[idx].position = trimmedPos;
    users[idx].title = trimmedPos;
  }
  if (phone !== undefined) users[idx].phone = String(phone).trim();
  if (office !== undefined) users[idx].office = String(office).trim();
  if (committee !== undefined) users[idx].committee = String(committee).trim();
  if (photoUrl !== undefined) users[idx].photoUrl = String(photoUrl).trim();
  if (avatar !== undefined && String(avatar).trim()) {
    users[idx].avatar = String(avatar).trim().slice(0, 3).toUpperCase();
  } else if (trimmedName !== oldName) {
    users[idx].avatar = trimmedName
      .replace(/^(hon\.|rep\.)\s*/i, '')
      .split(/\s+/)
      .map((w) => w[0])
      .join('')
      .slice(0, 2)
      .toUpperCase() || users[idx].avatar || 'US';
  }
  writeJSON('users', users);

  const activeSession = getActiveSession();
  logAudit(activeSession.id, users[idx], 'PROFILE_UPDATED', `Updated profile (${oldName} -> ${users[idx].name}, ${users[idx].title}).`);
  broadcastState();
  res.json(sanitizeUser(users[idx]));
});

// QR Check-In endpoint (validates session QR code and marks user present)
app.post('/api/qr/checkin', requireAuth, (req, res) => {
  const { code, targetUserId } = req.body;
  const sessions = readJSON('sessions');
  const session = getActiveSession(sessions);
  if (session.status === 'ended') {
    return res.status(403).json({ error: 'Session has ended. Attendance check-in is closed.' });
  }
  const expectedCode = (session.qrCode || getSessionQrCode(session)).toUpperCase();
  const submitted = String(code || '').trim().toUpperCase();

  if (!submitted || submitted !== expectedCode) {
    return res.status(400).json({ error: `Invalid QR check-in code. Expected active session code (${expectedCode}).` });
  }

  const users = readJSON('users');
  const resolvedId = ADMIN_ROLES.includes(req.authUser.role) && targetUserId ? targetUserId : req.authUser.id;
  const targetUser = users.find((u) => u.id === resolvedId);
  if (!targetUser) return res.status(404).json({ error: 'User not found' });

  if (!session.attendance) session.attendance = {};
  session.attendance[targetUser.id] = {
    status: 'present',
    checkInTime: new Date().toISOString(),
    method: 'qr'
  };
  writeJSON('sessions', sessions);

  const details = `${targetUser.name} checked in via QR code (${expectedCode}).`;
  logAudit(session.id, req.authUser, 'QR_CHECKIN', details);
  addSystemMessage(session.id, details);
  broadcastState();
  res.json({ ok: true, user: sanitizeUser(targetUser), attendance: session.attendance[targetUser.id] });
});

// File Upload endpoint (saves uploaded motion attachment to /uploads)
app.post('/api/uploads', requireAuth, (req, res) => {
  const { fileName, mimeType, dataBase64 } = req.body || {};
  if (!fileName || !dataBase64) {
    return res.status(400).json({ error: 'File name and data are required' });
  }
  const cleanBase64 = String(dataBase64).includes(',') ? String(dataBase64).split(',')[1] : String(dataBase64);
  const buffer = Buffer.from(cleanBase64, 'base64');
  const MAX_BYTES = 10 * 1024 * 1024; // 10 MB
  if (!buffer.length) {
    return res.status(400).json({ error: 'Uploaded file is empty' });
  }
  if (buffer.length > MAX_BYTES) {
    return res.status(413).json({ error: 'File exceeds 10 MB limit' });
  }

  const safeBase = path.basename(String(fileName)).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'attachment';
  const id = generateId('file');
  const storedName = `${id}_${safeBase}`;
  const destPath = path.join(UPLOADS_DIR, storedName);
  fs.writeFileSync(destPath, buffer);

  res.status(201).json({
    id,
    name: path.basename(String(fileName)),
    storedName,
    mimeType: String(mimeType || 'application/octet-stream'),
    size: buffer.length,
    url: `/uploads/${encodeURIComponent(storedName)}`,
    uploadedBy: req.authUser.name,
    uploadedAt: new Date().toISOString()
  });
});

// Passed Resolutions endpoint
app.get('/api/resolutions', (req, res) => {
  const resolutions = readJSON('resolutions', []);
  res.json(resolutions);
});

app.delete('/api/admin/resolutions/:id', requireAdmin, (req, res) => {
  const resolutions = readJSON('resolutions', []);
  const target = resolutions.find((r) => r.id === req.params.id);
  if (!target) return res.status(404).json({ error: 'Resolution not found' });

  writeJSON(
    'resolutions',
    resolutions.filter((r) => r.id !== req.params.id)
  );

  // Mark linked motion so syncExistingPassedResolutions does not re-create it on restart
  if (target.motionId) {
    const motions = readJSON('motions', []);
    const linked = motions.find((m) => m.id === target.motionId);
    if (linked) {
      linked.resolutionDeleted = true;
      writeJSON('motions', motions);
    }
  }

  // Remove evaluations tied specifically to this deleted resolution
  const evaluations = readJSON('evaluations', []);
  writeJSON(
    'evaluations',
    evaluations.filter((e) => e.resolutionId !== req.params.id)
  );

  const activeSession = getActiveSession();
  logAudit(activeSession.id, req.authUser, 'RESOLUTION_DELETED', `Deleted passed resolution [${target.code}] "${target.title}".`);
  broadcastState();
  res.json({ ok: true });
});

// Chamber Announcements / Notice Board endpoints
app.get('/api/announcements', (req, res) => {
  res.json(sortAnnouncements(readJSON('announcements', [])));
});

app.post('/api/announcements', requireAdmin, (req, res) => {
  const { title, message, priority, pinned, attachments } = req.body || {};
  const cleanTitle = String(title || '').trim();
  const cleanMessage = String(message || '').trim();
  if (!cleanTitle) return res.status(400).json({ error: 'Announcement title is required' });
  if (!cleanMessage) return res.status(400).json({ error: 'Announcement message is required' });

  const cleanPriority = ['info', 'important', 'urgent'].includes(priority) ? priority : 'info';
  const cleanAttachments = Array.isArray(attachments) ? attachments : [];
  const announcements = readJSON('announcements', []);
  const entry = {
    id: generateId('ann'),
    title: cleanTitle,
    message: cleanMessage,
    priority: cleanPriority,
    pinned: Boolean(pinned),
    attachments: cleanAttachments,
    authorId: req.authUser.id,
    authorName: req.authUser.name,
    authorRole: req.authUser.role,
    createdAt: new Date().toISOString()
  };
  announcements.unshift(entry);
  writeJSON('announcements', announcements);

  const activeSession = getActiveSession();
  const attSuffix = cleanAttachments.length
    ? ` (${cleanAttachments.length} file${cleanAttachments.length === 1 ? '' : 's'} attached)`
    : '';
  logAudit(activeSession.id, req.authUser, 'ANNOUNCEMENT_POSTED', `Posted notice: "${entry.title}"${attSuffix}`);
  addSystemMessage(activeSession.id, `📢 Notice posted by ${req.authUser.name}: "${entry.title}"${attSuffix}`);
  broadcastState();
  res.status(201).json(entry);
});

app.delete('/api/announcements/:id', requireAdmin, (req, res) => {
  const announcements = readJSON('announcements', []);
  const target = announcements.find((a) => a.id === req.params.id);
  if (!target) return res.status(404).json({ error: 'Announcement not found' });

  writeJSON(
    'announcements',
    announcements.filter((a) => a.id !== req.params.id)
  );
  const activeSession = getActiveSession();
  logAudit(activeSession.id, req.authUser, 'ANNOUNCEMENT_DELETED', `Removed notice: "${target.title}"`);
  broadcastState();
  res.json({ ok: true });
});

// Meeting Evaluations endpoints
app.get('/api/evaluations', (req, res) => {
  const activeSession = getActiveSession();
  const evaluations = readJSON('evaluations').filter((e) => e.sessionId === activeSession.id);
  res.json(evaluations);
});

app.post('/api/evaluations', requireAuth, (req, res) => {
  const { resolutionId, overallRating, fairnessRating, techRating, comments } = req.body;
  const clamp = (v) => Math.max(1, Math.min(5, Number(v) || 5));
  const activeSession = getActiveSession();
  const evaluations = readJSON('evaluations');
  const resolutions = readJSON('resolutions', []);

  const targetResId = resolutionId ? String(resolutionId).trim() : '';
  const matchedRes = targetResId ? resolutions.find((r) => r.id === targetResId) : null;

  const existingIdx = evaluations.findIndex(
    (e) =>
      e.sessionId === activeSession.id &&
      e.userId === req.authUser.id &&
      (e.resolutionId || '') === (matchedRes ? matchedRes.id : '')
  );
  const entry = {
    id: existingIdx >= 0 ? evaluations[existingIdx].id : generateId('eval'),
    sessionId: activeSession.id,
    resolutionId: matchedRes ? matchedRes.id : '',
    resolutionCode: matchedRes ? matchedRes.code : '',
    resolutionTitle: matchedRes ? matchedRes.title : '',
    userId: req.authUser.id,
    userName: req.authUser.name,
    role: req.authUser.role,
    overallRating: clamp(overallRating),
    fairnessRating: clamp(fairnessRating),
    techRating: clamp(techRating),
    comments: String(comments || '').trim(),
    createdAt: new Date().toISOString()
  };

  if (existingIdx >= 0) {
    evaluations[existingIdx] = entry;
  } else {
    evaluations.unshift(entry);
  }
  writeJSON('evaluations', evaluations);
  const targetLabel = matchedRes ? `[${matchedRes.code}] ${matchedRes.title}` : 'General Session';
  logAudit(activeSession.id, req.authUser, 'EVALUATION_SUBMITTED', `Evaluated ${targetLabel} (${entry.overallRating}/5).`);
  broadcastState();
  res.status(201).json(entry);
});

app.put('/api/users/me/password', requireAuth, (req, res) => {
  const { currentPassword, newPassword } = req.body;
  const users = readJSON('users');
  const idx = users.findIndex((u) => u.id === req.authUser.id);
  if (idx === -1) return res.status(404).json({ error: 'User not found' });

  if (users[idx].password !== currentPassword) {
    return res.status(400).json({ error: 'Current password is incorrect' });
  }
  if (!newPassword || String(newPassword).length < 3) {
    return res.status(400).json({ error: 'New password must be at least 3 characters' });
  }

  users[idx].password = String(newPassword);
  writeJSON('users', users);

  const activeSession = getActiveSession();
  logAudit(activeSession.id, users[idx], 'PASSWORD_CHANGED', 'Account password was updated.');
  res.json({ ok: true });
});

// --------------------
// Admin Dashboard REST Endpoints
// --------------------
app.get('/api/admin/overview', requireAdmin, (req, res) => {
  const state = getFullState();
  const allSessions = readJSON('sessions');
  const allMotions = readJSON('motions');
  const allVotes = readJSON('votes');
  const allAuditLogs = readJSON('audit_logs');

  const roleCounts = VALID_ROLES.reduce((acc, r) => {
    acc[r] = state.users.filter((u) => u.role === r).length;
    return acc;
  }, {});

  res.json({
    ...state,
    allSessions,
    allMotionsCount: allMotions.length,
    allVotesCount: allVotes.length,
    auditLogs: allAuditLogs.slice(0, 250),
    metrics: {
      totalUsers: state.users.length,
      roleCounts,
      activeMotionsCount: state.motions.length,
      passedMotionsCount: state.motions.filter((m) => m.status === 'passed').length,
      rejectedMotionsCount: state.motions.filter((m) => m.status === 'rejected').length,
      openVotingCount: state.motions.filter((m) => m.status === 'voting_open').length,
      sessionVotesCount: state.votes.length,
      totalAuditEvents: allAuditLogs.length,
      queueLength: liveFloor.speakerQueue.length
    }
  });
});

app.post('/api/admin/users', requireAdmin, (req, res) => {
  const { name, username, email, phone, office, title, role, password, avatar } = req.body;
  const trimmedName = (name || '').trim();
  const trimmedTitle = (title || '').trim();
  if (!trimmedName) return res.status(400).json({ error: 'Name is required' });
  if (!VALID_ROLES.includes(role)) return res.status(400).json({ error: 'Invalid role' });

  const users = readJSON('users');
  const baseSlug = trimmedName
    .toLowerCase()
    .replace(/^(hon\.|rep\.)\s*/i, '')
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '') || 'user';
  const finalUsername = String(username || '').trim().toLowerCase() || `${baseSlug}.${Date.now().toString(36).slice(-3)}`;
  const finalEmail = String(email || '').trim().toLowerCase() || `${finalUsername}@parliament.local`;

  if (users.some((u) => u.email && u.email.toLowerCase() === finalEmail)) {
    return res.status(409).json({ error: 'Email already in use' });
  }
  if (users.some((u) => u.username && u.username.toLowerCase() === finalUsername)) {
    return res.status(409).json({ error: 'Username already in use' });
  }

  const initials =
    (avatar || '').trim().slice(0, 3).toUpperCase() ||
    trimmedName.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase() ||
    'US';

  const newUser = {
    id: generateId('u'),
    username: finalUsername,
    email: finalEmail,
    phone: String(phone || '').trim() || '+63 917 555 0199',
    office: String(office || '').trim() || (role === 'observer' ? 'Public Gallery' : 'Provincial Statistical Office (PSO)'),
    name: trimmedName,
    title: trimmedTitle || role.charAt(0).toUpperCase() + role.slice(1),
    role,
    password: (password && String(password).trim()) || 'demo',
    avatar: initials
  };

  users.push(newUser);
  writeJSON('users', users);

  const activeSession = getActiveSession();
  logAudit(activeSession.id, req.authUser, 'USER_CREATED', `Created user ${newUser.name} (${newUser.role}).`);
  addSystemMessage(activeSession.id, `Admin ${req.authUser.name} added ${newUser.name} (${newUser.role}) to the parliament roster.`);
  broadcastState();
  res.status(201).json(sanitizeUser(newUser));
});

app.put('/api/admin/users/:id', requireAdmin, (req, res) => {
  const { name, title, email, phone, office, committee, photoUrl, role, password, avatar } = req.body;
  const users = readJSON('users');
  const idx = users.findIndex((u) => u.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'User not found' });

  if (role && !VALID_ROLES.includes(role)) {
    return res.status(400).json({ error: 'Invalid role' });
  }
  const trimmedName = name !== undefined ? String(name).trim() : users[idx].name;
  if (!trimmedName) return res.status(400).json({ error: 'Name is required' });

  users[idx].name = trimmedName;
  if (title !== undefined) users[idx].title = String(title).trim();
  if (email !== undefined && String(email).trim()) users[idx].email = String(email).trim().toLowerCase();
  if (phone !== undefined) users[idx].phone = String(phone).trim();
  if (office !== undefined) users[idx].office = String(office).trim();
  if (committee !== undefined) users[idx].committee = String(committee).trim();
  if (photoUrl !== undefined) users[idx].photoUrl = String(photoUrl).trim();
  if (role) users[idx].role = role;
  if (avatar !== undefined && String(avatar).trim()) {
    users[idx].avatar = String(avatar).trim().slice(0, 3).toUpperCase();
  }
  if (password && String(password).trim()) {
    users[idx].password = String(password).trim();
  }

  writeJSON('users', users);

  const activeSession = getActiveSession();
  logAudit(activeSession.id, req.authUser, 'USER_UPDATED', `Updated user ${users[idx].name} (${users[idx].role}).`);
  broadcastState();
  res.json(sanitizeUser(users[idx]));
});

app.delete('/api/admin/users/:id', requireAdmin, (req, res) => {
  if (req.params.id === req.authUser.id) {
    return res.status(400).json({ error: 'You cannot delete your own active account' });
  }
  const users = readJSON('users');
  const target = users.find((u) => u.id === req.params.id);
  if (!target) return res.status(404).json({ error: 'User not found' });

  const remaining = users.filter((u) => u.id !== req.params.id);
  writeJSON('users', remaining);

  const sessions = readJSON('sessions');
  for (const s of sessions) {
    if (s.attendance && s.attendance[req.params.id]) {
      delete s.attendance[req.params.id];
    }
  }
  writeJSON('sessions', sessions);

  const activeSession = getActiveSession(sessions);
  logAudit(activeSession.id, req.authUser, 'USER_DELETED', `Deleted user ${target.name} (${target.role}).`);
  broadcastState();
  res.json({ ok: true });
});

app.put('/api/admin/session', requireAdmin, (req, res) => {
  const { title, date, status, quorumThreshold, defaultSpeakingSeconds, minutes } = req.body;
  const sessions = readJSON('sessions');
  const session = getActiveSession(sessions);
  if (!session) return res.status(404).json({ error: 'Active session not found' });

  if (title !== undefined && String(title).trim()) session.title = String(title).trim();
  if (date !== undefined && String(date).trim()) session.date = String(date).trim();
  if (status && ['scheduled', 'live', 'paused', 'ended'].includes(status)) session.status = status;
  if (quorumThreshold !== undefined) {
    const q = Number(quorumThreshold);
    if (!Number.isNaN(q) && q > 0 && q <= 1) session.quorumThreshold = q;
  }
  if (defaultSpeakingSeconds !== undefined) {
    const sec = Math.max(15, Math.min(3600, Number(defaultSpeakingSeconds)));
    if (!Number.isNaN(sec)) {
      session.defaultSpeakingSeconds = sec;
      liveFloor.timer.duration = sec;
      if (!liveFloor.timer.running) {
        liveFloor.timer.remaining = sec;
      }
      io.emit('timer:update', liveFloor.timer);
    }
  }
  if (minutes !== undefined) session.minutes = String(minutes);

  writeJSON('sessions', sessions);
  logAudit(session.id, req.authUser, 'SESSION_UPDATED', `Updated session configuration for "${session.title}".`);
  addSystemMessage(session.id, `Session configuration updated by ${req.authUser.name}.`);
  broadcastState();
  res.json(session);
});

app.post('/api/admin/sessions', requireAdmin, (req, res) => {
  const { title, date, quorumThreshold, defaultSpeakingSeconds, makeActive } = req.body;
  const trimmedTitle = (title || '').trim();
  if (!trimmedTitle) return res.status(400).json({ error: 'Session title is required' });

  const sessions = readJSON('sessions');
  const newSession = {
    id: generateId('sess'),
    title: trimmedTitle,
    date: (date || '').trim() || new Date().toISOString().split('T')[0],
    status: 'scheduled',
    quorumThreshold: Number(quorumThreshold) > 0 && Number(quorumThreshold) <= 1 ? Number(quorumThreshold) : 0.5,
    defaultSpeakingSeconds: Math.max(15, Number(defaultSpeakingSeconds) || 120),
    activeMotionId: null,
    attendance: {},
    minutes: '',
    isActive: false
  };

  if (makeActive) {
    sessions.forEach((s) => { s.isActive = false; });
    newSession.isActive = true;
    liveFloor.speakerQueue = [];
    liveFloor.currentSpeaker = null;
    liveFloor.pointOfOrderAlert = null;
    liveFloor.timer = {
      duration: newSession.defaultSpeakingSeconds,
      remaining: newSession.defaultSpeakingSeconds,
      running: false
    };
  }

  sessions.push(newSession);
  writeJSON('sessions', sessions);
  logAudit(newSession.id, req.authUser, 'SESSION_CREATED', `Created new session "${newSession.title}".`);
  broadcastState();
  res.status(201).json(newSession);
});

app.post('/api/admin/sessions/:id/activate', requireAdmin, (req, res) => {
  const sessions = readJSON('sessions');
  const target = sessions.find((s) => s.id === req.params.id);
  if (!target) return res.status(404).json({ error: 'Session not found' });

  sessions.forEach((s) => { s.isActive = s.id === target.id; });
  writeJSON('sessions', sessions);

  liveFloor.speakerQueue = [];
  liveFloor.currentSpeaker = null;
  liveFloor.pointOfOrderAlert = null;
  liveFloor.timer = {
    duration: target.defaultSpeakingSeconds || 120,
    remaining: target.defaultSpeakingSeconds || 120,
    running: false
  };

  logAudit(target.id, req.authUser, 'SESSION_ACTIVATED', `Switched active session to "${target.title}".`);
  addSystemMessage(target.id, `Active session switched to "${target.title}" by ${req.authUser.name}.`);
  broadcastState();
  res.json(target);
});

app.get('/api/admin/sessions/:id', requireAdmin, (req, res) => {
  const sessions = readJSON('sessions');
  const session = sessions.find((s) => s.id === req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });

  const users = readJSON('users').map(sanitizeUser);
  const allVotes = readJSON('votes');
  const motions = readJSON('motions')
    .filter((m) => m.sessionId === session.id)
    .map((m) => {
      const mVotes = allVotes.filter((v) => v.motionId === m.id);
      const aye = m.result ? m.result.aye : mVotes.filter((v) => v.choice === 'aye').length;
      const nay = m.result ? m.result.nay : mVotes.filter((v) => v.choice === 'nay').length;
      const abstain = m.result ? m.result.abstain : mVotes.filter((v) => v.choice === 'abstain').length;
      return { ...m, tally: { aye, nay, abstain } };
    });
  const evaluations = readJSON('evaluations').filter((e) => e.sessionId === session.id);
  const attMap = session.attendance || {};
  const attendanceList = users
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

  res.json({
    session,
    attendanceList,
    motions,
    evaluations
  });
});

app.delete('/api/admin/sessions/:id', requireAdmin, (req, res) => {
  const sessions = readJSON('sessions');
  const target = sessions.find((s) => s.id === req.params.id);
  if (!target) return res.status(404).json({ error: 'Session not found' });
  if (sessions.length <= 1) {
    return res.status(400).json({ error: 'Cannot delete the only remaining session' });
  }

  const remaining = sessions.filter((s) => s.id !== req.params.id);
  if (target.isActive || !remaining.some((s) => s.isActive)) {
    remaining.forEach((s, idx) => { s.isActive = idx === 0; });
    const nextActive = remaining[0];
    liveFloor.speakerQueue = [];
    liveFloor.currentSpeaker = null;
    liveFloor.pointOfOrderAlert = null;
    liveFloor.timer = {
      duration: nextActive.defaultSpeakingSeconds || 120,
      remaining: nextActive.defaultSpeakingSeconds || 120,
      running: false
    };
  }
  writeJSON('sessions', remaining);

  writeJSON('motions', readJSON('motions').filter((m) => m.sessionId !== req.params.id));
  writeJSON('votes', readJSON('votes').filter((v) => v.sessionId !== req.params.id));
  writeJSON('chat', readJSON('chat').filter((c) => c.sessionId !== req.params.id));
  writeJSON('evaluations', readJSON('evaluations').filter((e) => e.sessionId !== req.params.id));
  writeJSON('resolutions', readJSON('resolutions', []).filter((r) => r.sessionId !== req.params.id));

  const activeSession = getActiveSession(remaining);
  logAudit(activeSession.id, req.authUser, 'SESSION_DELETED', `Deleted session "${target.title}" (${target.date}).`);
  broadcastState();
  res.json({ ok: true });
});

app.post('/api/admin/attendance/bulk', requireAdmin, (req, res) => {
  const { action } = req.body;
  const sessions = readJSON('sessions');
  const session = getActiveSession(sessions);
  if (session.status === 'ended') {
    return res.status(403).json({ error: 'Session has ended. Attendance is locked.' });
  }
  const users = readJSON('users');
  if (!session.attendance) session.attendance = {};

  const now = new Date().toISOString();
  for (const u of users) {
    if (u.role === 'observer') continue;
    if (action === 'mark_all_present') {
      session.attendance[u.id] = { status: 'present', checkInTime: now };
    } else if (action === 'reset_all') {
      session.attendance[u.id] = { status: 'absent', checkInTime: null };
    }
  }
  writeJSON('sessions', sessions);

  const msg = action === 'mark_all_present' ? 'All eligible members marked PRESENT.' : 'All attendance statuses reset to ABSENT.';
  logAudit(session.id, req.authUser, 'ATTENDANCE_BULK', msg);
  addSystemMessage(session.id, `${msg} (by ${req.authUser.name})`);
  broadcastState();
  res.json({ ok: true });
});

app.post('/api/admin/floor/clear', requireAdmin, (req, res) => {
  const activeSession = getActiveSession();
  liveFloor.speakerQueue = [];
  liveFloor.currentSpeaker = null;
  liveFloor.pointOfOrderAlert = null;
  liveFloor.timer.running = false;
  liveFloor.timer.remaining = liveFloor.timer.duration;

  logAudit(activeSession.id, req.authUser, 'FLOOR_CLEARED', 'Cleared speaker queue and reset floor timer.');
  addSystemMessage(activeSession.id, `Speaker queue and floor were cleared by ${req.authUser.name}.`);
  broadcastState();
  res.json({ ok: true });
});

app.put('/api/motions/:id', requireAuth, (req, res) => {
  const { code, title, description, votingMode, quorumThreshold, attachments } = req.body || {};
  const motions = readJSON('motions');
  const motion = motions.find((m) => m.id === req.params.id);
  if (!motion) return res.status(404).json({ error: 'Motion not found' });
  if (motion.status === 'passed' || motion.status === 'cancelled') {
    return res.status(403).json({ error: `This motion is ${motion.status} and is locked.` });
  }

  const isAllowed = ADMIN_ROLES.includes(req.authUser.role) || isMotionAuthor(motion, req.authUser);
  if (!isAllowed) {
    return res.status(403).json({ error: 'Only admins, presiding officers, or the motion author can edit this motion' });
  }

  const activeSession = getActiveSession();
  if (code !== undefined && String(code).trim()) motion.code = String(code).trim();
  if (title !== undefined && String(title).trim()) motion.title = String(title).trim();
  if (description !== undefined) motion.description = String(description).trim();
  if (votingMode && ['open', 'secret'].includes(votingMode)) motion.votingMode = votingMode;
  if (quorumThreshold !== undefined && quorumThreshold !== '') {
    motion.quorumThreshold = normalizeQuorumThreshold(
      quorumThreshold,
      motion.quorumThreshold ?? activeSession.quorumThreshold ?? 0.5
    );
  }
  if (Array.isArray(attachments)) {
    motion.attachments = attachments;
  }

  writeJSON('motions', motions);
  if (motion.status === 'passed') {
    publishPassedResolution(motion, activeSession, readJSON('votes'), req.authUser);
  }
  logAudit(activeSession.id, req.authUser, 'MOTION_UPDATED', `Updated [${motion.code}] ${motion.title}`);
  addSystemMessage(activeSession.id, `✎ Motion [${motion.code}] "${motion.title}" was edited by ${req.authUser.name}.`);
  broadcastState();
  res.json(motion);
});

app.put('/api/admin/motions/:id', requireAdmin, (req, res) => {
  const { code, title, description, votingMode, quorumThreshold, status, attachments } = req.body;
  const motions = readJSON('motions');
  const motion = motions.find((m) => m.id === req.params.id);
  if (!motion) return res.status(404).json({ error: 'Motion not found' });

  const activeSession = getActiveSession();
  if (code !== undefined && String(code).trim()) motion.code = String(code).trim();
  if (title !== undefined && String(title).trim()) motion.title = String(title).trim();
  if (description !== undefined) motion.description = String(description).trim();
  if (votingMode && ['open', 'secret'].includes(votingMode)) motion.votingMode = votingMode;
  if (quorumThreshold !== undefined && quorumThreshold !== '') {
    motion.quorumThreshold = normalizeQuorumThreshold(
      quorumThreshold,
      motion.quorumThreshold ?? activeSession.quorumThreshold ?? 0.5
    );
  }
  if (status && ['scheduled', 'on_floor', 'under_debate', 'voting_open', 'passed', 'rejected', 'tabled', 'cancelled'].includes(status)) {
    motion.status = status;
  }
  if (Array.isArray(attachments)) {
    motion.attachments = attachments;
  }

  writeJSON('motions', motions);
  if (motion.status === 'passed') {
    publishPassedResolution(motion, activeSession, readJSON('votes'), req.authUser);
    addSystemMessage(activeSession.id, `📜 Official summary for [${motion.code}] "${motion.title}" posted to Resolutions Passed.`);
  }
  logAudit(activeSession.id, req.authUser, 'MOTION_UPDATED', `Updated [${motion.code}] ${motion.title}`);
  broadcastState();
  res.json(motion);
});

app.delete('/api/admin/motions/:id', requireAdmin, (req, res) => {
  const motions = readJSON('motions');
  const target = motions.find((m) => m.id === req.params.id);
  if (!target) return res.status(404).json({ error: 'Motion not found' });

  const remaining = motions.filter((m) => m.id !== req.params.id);
  writeJSON('motions', remaining);

  const votes = readJSON('votes').filter((v) => v.motionId !== req.params.id);
  writeJSON('votes', votes);

  const resolutions = readJSON('resolutions', []).filter((r) => r.motionId !== req.params.id);
  writeJSON('resolutions', resolutions);

  const sessions = readJSON('sessions');
  const activeSession = getActiveSession(sessions);
  if (activeSession.activeMotionId === req.params.id) {
    const nextMotion = remaining.find((m) => m.sessionId === activeSession.id);
    activeSession.activeMotionId = nextMotion ? nextMotion.id : null;
    writeJSON('sessions', sessions);
  }

  logAudit(activeSession.id, req.authUser, 'MOTION_DELETED', `Deleted motion [${target.code}] ${target.title}`);
  broadcastState();
  res.json({ ok: true });
});

app.delete('/api/admin/chat', requireAdmin, (req, res) => {
  const activeSession = getActiveSession();
  const chat = readJSON('chat').filter((c) => c.sessionId !== activeSession.id);
  writeJSON('chat', chat);
  logAudit(activeSession.id, req.authUser, 'CHAT_CLEARED', 'Cleared chamber chat feed for active session.');
  addSystemMessage(activeSession.id, `Chamber chat feed was cleared by ${req.authUser.name}.`);
  broadcastState();
  res.json({ ok: true });
});

// --------------------
// Minutes Export
// --------------------
app.get('/api/export/minutes', (req, res) => {
  const format = req.query.format || 'json';
  const state = getFullState();
  const s = state.session;

  if (format === 'csv') {
    const rows = [
      ['Motion Code', 'Title', 'Status', 'Voting Mode', 'Yes', 'No', 'Abstain', 'Outcome'],
      ...state.motions.map((m) => [
        m.code,
        `"${m.title.replace(/"/g, '""')}"`,
        m.status,
        m.votingMode,
        m.result?.aye ?? 0,
        m.result?.nay ?? 0,
        m.result?.abstain ?? 0,
        m.result?.outcome ?? 'Pending'
      ])
    ];
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="minutes_${s.id}.csv"`);
    return res.send(rows.map((r) => r.join(',')).join('\n'));
  }

  if (format === 'txt') {
    const lines = [
      `========================================`,
      `OFFICIAL SESSION MINUTES`,
      `========================================`,
      `Session: ${s.title}`,
      `Date: ${s.date}`,
      `Status: ${s.status.toUpperCase()}`,
      `Quorum: ${state.quorum.present}/${state.quorum.total} (${state.quorum.met ? 'MET' : 'NOT MET'})`,
      ``,
      `MINUTES NOTES:`,
      s.minutes || 'None recorded.',
      ``,
      `ATTENDANCE TRACKER:`,
      ...state.users
        .filter((u) => u.role !== 'observer')
        .map((u) => {
          const att = s.attendance[u.id] || { status: 'absent' };
          return `- ${u.name} (${u.role}): ${att.status.toUpperCase()} ${att.checkInTime ? `at ${new Date(att.checkInTime).toLocaleTimeString()}` : ''}`;
        }),
      ``,
      `MOTIONS & VOTE RESULTS:`,
      ...state.motions.map(
        (m) =>
          `* [${m.code}] ${m.title}\n  Status: ${m.status.toUpperCase()} | Mode: ${m.votingMode} | Votes: Yes ${m.result?.aye ?? 0}, No ${m.result?.nay ?? 0}, Abstain ${m.result?.abstain ?? 0} | Amendments: ${m.amendments.length}`
      ),
      ``,
      `AUDIT LOG (Latest 30):`,
      ...state.auditLogs.slice(0, 30).map((l) => `[${new Date(l.timestamp).toLocaleTimeString()}] ${l.actor} - ${l.action}: ${l.details}`)
    ];
    res.setHeader('Content-Type', 'text/plain');
    res.setHeader('Content-Disposition', `attachment; filename="minutes_${s.id}.txt"`);
    return res.send(lines.join('\n'));
  }

  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="minutes_${s.id}.json"`);
  res.json(state);
});

// JSON 404 & Error Handlers for /api routes
app.use('/api', (req, res) => {
  res.status(404).json({ error: `API endpoint not found: ${req.method} ${req.originalUrl}` });
});

app.use('/api', (err, req, res, next) => {
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Uploaded file is too large (max 10 MB).' });
  }
  console.error('API Error:', err);
  res.status(err.status || 500).json({ error: err.message || 'Internal server error' });
});

// --------------------
// Socket.IO Real-time Interaction
// --------------------
io.on('connection', (socket) => {
  socket.emit('state:sync', getFullState());

  socket.on('attendance:mark', ({ actor, targetUserId, status }) => {
    const sessions = readJSON('sessions');
    const session = getActiveSession(sessions);
    if (session.status === 'ended') {
      socket.emit('attendance:error', {
        error: 'Session has ended. Attendance cannot be changed.'
      });
      return;
    }
    if (!session.attendance) session.attendance = {};

    const users = readJSON('users');
    const targetUser = users.find((u) => u.id === targetUserId);
    if (!targetUser) return;

    session.attendance[targetUserId] = {
      status,
      checkInTime: status === 'present' ? new Date().toISOString() : null
    };
    writeJSON('sessions', sessions);

    const details = `${targetUser.name} marked as ${status.toUpperCase()} (by ${actor.name}).`;
    logAudit(session.id, actor, 'ATTENDANCE_UPDATED', details);
    addSystemMessage(session.id, details);
    broadcastState();
  });

  socket.on('session:status', ({ actor, status }) => {
    if (!ADMIN_ROLES.includes(actor.role)) return;
    const sessions = readJSON('sessions');
    const session = getActiveSession(sessions);
    session.status = status;
    writeJSON('sessions', sessions);
    logAudit(session.id, actor, 'SESSION_STATUS', `Session status changed to ${status.toUpperCase()}.`);
    addSystemMessage(session.id, `Session is now ${status.toUpperCase()} (by ${actor.name}).`);
    broadcastState();
  });

  socket.on('minutes:save', ({ actor, text }) => {
    if (!ADMIN_ROLES.includes(actor.role)) return;
    const sessions = readJSON('sessions');
    const session = getActiveSession(sessions);
    session.minutes = text;
    writeJSON('sessions', sessions);
    logAudit(session.id, actor, 'MINUTES_UPDATED', 'Official session minutes were updated.');
    broadcastState();
  });

  socket.on('motion:create', ({ actor, code, title, description, votingMode, quorumThreshold, attachments }) => {
    const motions = readJSON('motions');
    const sessions = readJSON('sessions');
    const session = getActiveSession(sessions);
    if (session.status === 'ended') {
      socket.emit('motion:create:error', {
        error: 'Session has ended. New motions cannot be submitted.'
      });
      return;
    }
    const cleanAttachments = Array.isArray(attachments) ? attachments : [];
    const normalizedQuorum = normalizeQuorumThreshold(quorumThreshold, session.quorumThreshold || 0.5);
    const newMotion = {
      id: generateId('mot'),
      sessionId: session.id,
      code: code || `MOT-${new Date().getFullYear()}-${motions.length + 1}`,
      title,
      description,
      authorId: actor.id,
      authorName: actor.name,
      status: 'scheduled',
      secondedBy: [],
      amendments: [],
      attachments: cleanAttachments,
      votingMode: votingMode || 'open',
      quorumThreshold: normalizedQuorum,
      result: null,
      createdAt: new Date().toISOString()
    };
    motions.push(newMotion);
    writeJSON('motions', motions);
    if (!session.activeMotionId) {
      session.activeMotionId = newMotion.id;
      writeJSON('sessions', sessions);
    }
    const attSuffix = cleanAttachments.length ? ` (${cleanAttachments.length} file${cleanAttachments.length === 1 ? '' : 's'} attached)` : '';
    logAudit(session.id, actor, 'MOTION_CREATED', `Submitted [${newMotion.code}] ${newMotion.title}${attSuffix}`);
    addSystemMessage(session.id, `New motion submitted by ${actor.name}: [${newMotion.code}] ${newMotion.title}${attSuffix}`);
    broadcastState();
  });

  socket.on('motion:select', ({ actor, motionId }) => {
    if (!ADMIN_ROLES.includes(actor.role)) return;
    const sessions = readJSON('sessions');
    const session = getActiveSession(sessions);
    const motions = readJSON('motions');
    const target = motions.find((m) => m.id === motionId);
    if (!target) return;

    session.activeMotionId = motionId;
    if (target.status === 'scheduled') target.status = 'on_floor';
    writeJSON('sessions', sessions);
    writeJSON('motions', motions);

    logAudit(session.id, actor, 'MOTION_ON_FLOOR', `Brought [${target.code}] to the floor.`);
    addSystemMessage(session.id, `[${target.code}] "${target.title}" is now on the floor.`);
    broadcastState();
  });

  socket.on('motion:status', ({ actor, motionId, status, votingMode }) => {
    if (!actor) return;
    const motions = readJSON('motions');
    const sessions = readJSON('sessions');
    const session = getActiveSession(sessions);
    const motion = motions.find((m) => m.id === motionId);
    if (!motion || motion.status === 'passed' || motion.status === 'cancelled') return;
    if (!isMotionAuthor(motion, actor) && !ADMIN_ROLES.includes(actor.role)) return;

    motion.status = status;
    if (votingMode) motion.votingMode = votingMode;

    if (status === 'voting_open') {
      const votes = readJSON('votes').filter((v) => v.motionId !== motionId);
      writeJSON('votes', votes);
      motion.result = null;
      addSystemMessage(session.id, `Voting OPENED (${motion.votingMode.toUpperCase()}) on [${motion.code}] by ${actor.name}.`);
    } else if (status === 'under_debate') {
      addSystemMessage(session.id, `[${motion.code}] is now UNDER DEBATE.`);
    } else if (status === 'cancelled') {
      const resolutions = readJSON('resolutions', []).filter((r) => r.motionId !== motionId);
      writeJSON('resolutions', resolutions);
      addSystemMessage(session.id, `✖ Motion [${motion.code}] "${motion.title}" was CANCELLED by ${actor.name}.`);
    } else {
      addSystemMessage(session.id, `[${motion.code}] status changed to ${status.toUpperCase()}.`);
    }

    writeJSON('motions', motions);
    if (status === 'passed') {
      publishPassedResolution(motion, session, readJSON('votes'), actor);
      addSystemMessage(session.id, `📜 Official summary for [${motion.code}] "${motion.title}" posted to Resolutions Passed.`);
    }
    logAudit(session.id, actor, 'MOTION_STATUS', `[${motion.code}] -> ${status.toUpperCase()}`);
    broadcastState();
  });

  socket.on('motion:second', ({ actor, motionId }) => {
    if (!actor || actor.role === 'observer') return;
    const motions = readJSON('motions');
    const sessions = readJSON('sessions');
    const session = getActiveSession(sessions);
    const motion = motions.find((m) => m.id === motionId);
    if (!motion || motion.status === 'passed' || motion.status === 'cancelled') return;

    if (!Array.isArray(motion.secondedBy)) motion.secondedBy = [];

    if (isMotionAuthor(motion, actor)) {
      socket.emit('motion:second:error', {
        motionId,
        error: 'You cannot second a motion that you submitted.'
      });
      return;
    }

    if (motion.secondedBy.length >= 1) {
      socket.emit('motion:second:error', {
        motionId,
        error: `This motion has already been seconded by ${motion.secondedBy[0]}.`
      });
      return;
    }

    motion.secondedBy = [actor.name];
    writeJSON('motions', motions);
    logAudit(session.id, actor, 'MOTION_SECONDED', `Seconded [${motion.code}].`);
    addSystemMessage(session.id, `${actor.name} SECONDED motion [${motion.code}].`);
    broadcastState();
  });

  socket.on('motion:amend', ({ actor, motionId, text }) => {
    const motions = readJSON('motions');
    const sessions = readJSON('sessions');
    const session = getActiveSession(sessions);
    const motion = motions.find((m) => m.id === motionId);
    if (!motion || motion.status === 'passed' || motion.status === 'cancelled' || !text.trim()) return;
    motion.amendments.push({
      id: generateId('amd'),
      authorId: actor.id,
      authorName: actor.name,
      text: text.trim(),
      createdAt: new Date().toISOString()
    });
    writeJSON('motions', motions);
    logAudit(session.id, actor, 'AMENDMENT_PROPOSED', `On [${motion.code}]: ${text.trim()}`);
    addSystemMessage(session.id, `Amendment proposed by ${actor.name} on [${motion.code}]: "${text.trim()}"`);
    broadcastState();
  });

  socket.on('motion:update', ({ actor, motionId, code, title, description, votingMode, quorumThreshold, attachments }) => {
    const motions = readJSON('motions');
    const sessions = readJSON('sessions');
    const session = getActiveSession(sessions);
    const motion = motions.find((m) => m.id === motionId);
    if (!motion || !actor || motion.status === 'passed' || motion.status === 'cancelled') return;

    const isAllowed = ADMIN_ROLES.includes(actor.role) || isMotionAuthor(motion, actor);
    if (!isAllowed) return;

    if (code !== undefined && String(code).trim()) motion.code = String(code).trim();
    if (title !== undefined && String(title).trim()) motion.title = String(title).trim();
    if (description !== undefined) motion.description = String(description).trim();
    if (votingMode && ['open', 'secret'].includes(votingMode)) motion.votingMode = votingMode;
    if (quorumThreshold !== undefined && quorumThreshold !== '') {
      motion.quorumThreshold = normalizeQuorumThreshold(
        quorumThreshold,
        motion.quorumThreshold ?? session.quorumThreshold ?? 0.5
      );
    }
    if (Array.isArray(attachments)) motion.attachments = attachments;

    writeJSON('motions', motions);
    if (motion.status === 'passed') {
      publishPassedResolution(motion, session, readJSON('votes'), actor);
    }

    logAudit(session.id, actor, 'MOTION_UPDATED', `Updated [${motion.code}] ${motion.title}`);
    addSystemMessage(session.id, `✎ Motion [${motion.code}] "${motion.title}" was edited by ${actor.name}.`);
    broadcastState();
  });

  socket.on('motion:restart', ({ actor, motionId }) => {
    const motions = readJSON('motions');
    const sessions = readJSON('sessions');
    const session = getActiveSession(sessions);
    const motion = motions.find((m) => m.id === motionId);
    if (!motion || !actor || motion.status === 'passed' || motion.status === 'cancelled') return;

    const isAllowed = ADMIN_ROLES.includes(actor.role) || isMotionAuthor(motion, actor);
    if (!isAllowed) return;

    motion.status = 'on_floor';
    motion.result = null;
    motion.secondedBy = [];
    motion.amendments = [];
    writeJSON('motions', motions);

    const votes = readJSON('votes').filter((v) => v.motionId !== motionId);
    writeJSON('votes', votes);

    const resolutions = readJSON('resolutions', []).filter((r) => r.motionId !== motionId);
    writeJSON('resolutions', resolutions);

    logAudit(session.id, actor, 'MOTION_RESTARTED', `Restarted [${motion.code}] "${motion.title}" (votes, seconders, and amendments cleared).`);
    addSystemMessage(session.id, `↻ Motion [${motion.code}] "${motion.title}" was RESTARTED by ${actor.name}. Votes, seconders, and amendments were reset.`);
    broadcastState();
  });

  socket.on('vote:cast', ({ actor, motionId, choice }) => {
    if (!['member', 'speaker'].includes(actor.role)) return;
    const motions = readJSON('motions');
    const sessions = readJSON('sessions');
    const session = getActiveSession(sessions);
    const motion = motions.find((m) => m.id === motionId);
    if (!motion || motion.status !== 'voting_open') return;

    const votes = readJSON('votes');
    const existing = votes.find((v) => v.motionId === motionId && v.userId === actor.id);
    if (existing) {
      existing.choice = choice;
      existing.timestamp = new Date().toISOString();
    } else {
      votes.push({
        id: generateId('vote'),
        sessionId: session.id,
        motionId,
        userId: actor.id,
        userName: actor.name,
        choice,
        timestamp: new Date().toISOString()
      });
    }
    writeJSON('votes', votes);
    const voteWord = choice === 'aye' || choice === 'yes' ? 'YES' : choice === 'nay' || choice === 'no' ? 'NO' : 'ABSTAIN';
    logAudit(
      session.id,
      actor,
      'VOTE_CAST',
      motion.votingMode === 'secret' ? `Cast secret ballot on [${motion.code}].` : `Voted ${voteWord} on [${motion.code}].`
    );
    broadcastState();
  });

  socket.on('vote:close', ({ actor, motionId }) => {
    if (!actor) return;
    const motions = readJSON('motions');
    const sessions = readJSON('sessions');
    const session = getActiveSession(sessions);
    const votes = readJSON('votes').filter((v) => v.motionId === motionId);
    const motion = motions.find((m) => m.id === motionId);
    if (!motion || motion.status === 'passed' || motion.status === 'cancelled') return;
    if (!isMotionAuthor(motion, actor) && !['speaker', 'admin'].includes(actor.role)) return;

    const users = readJSON('users');
    const votingMembersCount = users.filter((u) => u.role === 'member' || u.role === 'speaker').length;
    const threshold = normalizeQuorumThreshold(motion.quorumThreshold, session.quorumThreshold || 0.5);
    const quorumNeeded = votingMembersCount > 0 ? Math.ceil(votingMembersCount * threshold) : 0;

    const aye = votes.filter((v) => v.choice === 'aye').length;
    const nay = votes.filter((v) => v.choice === 'nay').length;
    const abstain = votes.filter((v) => v.choice === 'abstain').length;
    const totalCast = aye + nay + abstain;
    const quorumMet = totalCast >= quorumNeeded;
    const outcome = quorumMet && aye > nay ? 'passed' : 'rejected';

    motion.status = outcome;
    motion.result = {
      aye,
      nay,
      abstain,
      quorumThreshold: threshold,
      quorumNeeded,
      quorumMet,
      outcome: outcome.toUpperCase(),
      closedAt: new Date().toISOString()
    };
    writeJSON('motions', motions);

    const quorumNote = quorumMet
      ? ''
      : ` (Quorum threshold ${Math.round(threshold * 100)}% not met: ${totalCast}/${quorumNeeded} votes)`;
    const summary = `Voting CLOSED on [${motion.code}]. Yes: ${aye}, No: ${nay}, Abstain: ${abstain} — Result: ${outcome.toUpperCase()}${quorumNote}.`;
    logAudit(session.id, actor, 'VOTE_CLOSED', summary);
    addSystemMessage(session.id, summary);

    if (outcome === 'passed') {
      publishPassedResolution(motion, session, votes, actor);
      logAudit(session.id, actor, 'RESOLUTION_POSTED', `Posted official summary for [${motion.code}] "${motion.title}" to Resolutions Passed.`);
      addSystemMessage(session.id, `📜 Official summary for [${motion.code}] "${motion.title}" has been posted to the Resolutions Passed page.`);
    }
    broadcastState();
  });

  socket.on('floor:request', ({ actor, type, note }) => {
    const activeSession = getActiveSession();
    const exists = liveFloor.speakerQueue.find((q) => q.userId === actor.id && q.type === type);
    if (exists) return;

    const item = {
      id: generateId('q'),
      userId: actor.id,
      name: actor.name,
      role: actor.role,
      type: type || 'speak',
      note: note || '',
      timestamp: new Date().toISOString()
    };

    if (type === 'point_of_order') {
      liveFloor.speakerQueue.unshift(item);
      liveFloor.pointOfOrderAlert = item;
      addSystemMessage(activeSession.id, `⚠️ POINT OF ORDER raised by ${actor.name}${note ? `: "${note}"` : ''}`);
    } else {
      liveFloor.speakerQueue.push(item);
      addSystemMessage(activeSession.id, `${actor.name} requested the floor to speak.`);
    }
    logAudit(activeSession.id, actor, type === 'point_of_order' ? 'POINT_OF_ORDER' : 'REQUEST_FLOOR', note || 'Queued');
    broadcastState();
  });

  socket.on('floor:approve', ({ actor, queueId }) => {
    if (!['speaker', 'admin'].includes(actor.role)) return;
    const activeSession = getActiveSession();
    const idx = liveFloor.speakerQueue.findIndex((q) => q.id === queueId);
    if (idx === -1) return;
    const [next] = liveFloor.speakerQueue.splice(idx, 1);
    liveFloor.currentSpeaker = next;
    liveFloor.pointOfOrderAlert = null;
    liveFloor.timer.remaining = liveFloor.timer.duration;
    liveFloor.timer.running = true;
    addSystemMessage(activeSession.id, `Speaker recognizes ${next.name} (${next.type === 'point_of_order' ? 'Point of Order' : 'Floor'}).`);
    broadcastState();
  });

  socket.on('floor:dismiss', ({ actor, queueId }) => {
    if (!['speaker', 'admin'].includes(actor.role)) return;
    liveFloor.speakerQueue = liveFloor.speakerQueue.filter((q) => q.id !== queueId);
    if (liveFloor.pointOfOrderAlert?.id === queueId) liveFloor.pointOfOrderAlert = null;
    broadcastState();
  });

  socket.on('floor:yield', ({ actor }) => {
    const activeSession = getActiveSession();
    if (
      ['speaker', 'admin'].includes(actor.role) ||
      (liveFloor.currentSpeaker && liveFloor.currentSpeaker.userId === actor.id)
    ) {
      const name = liveFloor.currentSpeaker?.name || actor.name;
      liveFloor.currentSpeaker = null;
      liveFloor.timer.running = false;
      addSystemMessage(activeSession.id, `${name} yielded the floor.`);
      broadcastState();
    }
  });

  socket.on('timer:control', ({ actor, action, duration }) => {
    if (!['speaker', 'admin'].includes(actor.role)) return;
    if (action === 'start') liveFloor.timer.running = true;
    if (action === 'pause') liveFloor.timer.running = false;
    if (action === 'reset') {
      if (duration) liveFloor.timer.duration = Number(duration);
      liveFloor.timer.remaining = liveFloor.timer.duration;
      liveFloor.timer.running = false;
    }
    io.emit('timer:update', liveFloor.timer);
  });

  socket.on('chat:send', ({ actor, text }) => {
    if (!text || !text.trim()) return;
    const activeSession = getActiveSession();
    const chat = readJSON('chat');
    const msg = {
      id: generateId('msg'),
      sessionId: activeSession.id,
      type: 'debate',
      sender: actor.name,
      role: actor.role,
      text: text.trim(),
      timestamp: new Date().toISOString()
    };
    chat.push(msg);
    writeJSON('chat', chat);
    io.emit('chat:new', msg);
  });
});

let activePort = Number(process.env.PORT) || 3000;

server.on('listening', () => {
  const addr = server.address();
  activePort = typeof addr === 'object' && addr ? addr.port : activePort;
  console.log(`Online Office Parliament running at http://localhost:${activePort}`);
});

function startServer(port, retriesLeft = 10) {
  server.once('error', (err) => {
    if (err.code === 'EADDRINUSE' && retriesLeft > 0) {
      const nextPort = port + 1;
      console.warn(`Port ${port} is already in use. Trying port ${nextPort}...`);
      startServer(nextPort, retriesLeft - 1);
    } else {
      console.error('Failed to start server:', err);
      process.exit(1);
    }
  });

  server.listen(port);
}

startServer(activePort);
