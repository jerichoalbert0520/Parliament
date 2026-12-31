const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');

const FILES = {
  users: path.join(DATA_DIR, 'users.json'),
  sessions: path.join(DATA_DIR, 'sessions.json'),
  motions: path.join(DATA_DIR, 'motions.json'),
  votes: path.join(DATA_DIR, 'votes.json'),
  audit_logs: path.join(DATA_DIR, 'audit_logs.json'),
  chat: path.join(DATA_DIR, 'chat.json'),
  evaluations: path.join(DATA_DIR, 'evaluations.json'),
  resolutions: path.join(DATA_DIR, 'resolutions.json'),
  announcements: path.join(DATA_DIR, 'announcements.json')
};

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function readJSON(name, fallback = []) {
  ensureDir();
  const filePath = FILES[name];
  if (!fs.existsSync(filePath)) {
    writeJSON(name, fallback);
    return fallback;
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(raw);
  } catch (err) {
    console.error(`Error reading ${name}.json:`, err);
    return fallback;
  }
}

function writeJSON(name, data) {
  ensureDir();
  const filePath = FILES[name];
  const tempPath = `${filePath}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tempPath, filePath);
}

function generateId(prefix = 'id') {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function makeDefaultEmail(name, id) {
  const slug = String(name || id || 'user')
    .toLowerCase()
    .replace(/^(hon\.|rep\.)\s*/i, '')
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '');
  return `${slug || id}@parliament.local`;
}

function makeDefaultUsername(name, id) {
  const slug = String(name || id || 'user')
    .toLowerCase()
    .replace(/^(hon\.|rep\.)\s*/i, '')
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '');
  return slug || id;
}

function seedData() {
  ensureDir();

  if (!fs.existsSync(FILES.users)) {
    writeJSON('users', [
      { id: 'u_admin', username: 'admin', email: 'admin@parliament.local', name: 'System Administrator', title: 'Parliament Systems Admin', role: 'admin', password: '12345678', avatar: 'SA' },
      { id: 'u_speaker', username: 'elena.santos', email: 'elena.santos@parliament.local', name: 'Hon. Elena Santos', title: 'Speaker of the House', role: 'speaker', password: 'demo', avatar: 'ES' },
      { id: 'u_clerk', username: 'marcus.reyes', email: 'marcus.reyes@parliament.local', name: 'Marcus Reyes', title: 'Chief Clerk / Secretariat', role: 'clerk', password: 'demo', avatar: 'MR' },
      { id: 'u_mem1', username: 'clara.cruz', email: 'clara.cruz@parliament.local', name: 'Rep. Clara Cruz', title: 'District 1 Representative', role: 'member', password: 'demo', avatar: 'CC' },
      { id: 'u_mem2', username: 'david.lim', email: 'david.lim@parliament.local', name: 'Rep. David Lim', title: 'District 2 Representative', role: 'member', password: 'demo', avatar: 'DL' },
      { id: 'u_mem3', username: 'sofia.mendoza', email: 'sofia.mendoza@parliament.local', name: 'Rep. Sofia Mendoza', title: 'District 3 Representative', role: 'member', password: 'demo', avatar: 'SM' },
      { id: 'u_mem4', username: 'rafael.garcia', email: 'rafael.garcia@parliament.local', name: 'Rep. Rafael Garcia', title: 'District 4 Representative', role: 'member', password: 'demo', avatar: 'RG' },
      { id: 'u_mem5', username: 'hanna.tan', email: 'hanna.tan@parliament.local', name: 'Rep. Hanna Tan', title: 'District 5 Representative', role: 'member', password: 'demo', avatar: 'HT' },
      { id: 'u_obs', username: 'observer', email: 'observer@parliament.local', name: 'Public Gallery', title: 'Observer / Citizen', role: 'observer', password: 'demo', avatar: 'PG' }
    ]);
  } else {
    const existingUsers = readJSON('users', []);
    let changed = false;
    if (!existingUsers.some((u) => u.role === 'admin')) {
      existingUsers.unshift({
        id: 'u_admin',
        username: 'admin',
        email: 'admin@parliament.local',
        name: 'System Administrator',
        title: 'Parliament Systems Admin',
        role: 'admin',
        password: '12345678',
        avatar: 'SA'
      });
      changed = true;
    }
    for (let i = 0; i < existingUsers.length; i++) {
      const u = existingUsers[i];
      if (!u.username) {
        u.username = u.id === 'u_admin' ? 'admin' : u.id === 'u_obs' ? 'observer' : makeDefaultUsername(u.name, u.id);
        changed = true;
      }
      if (!u.email) {
        u.email = u.id === 'u_admin' ? 'admin@parliament.local' : u.id === 'u_obs' ? 'observer@parliament.local' : makeDefaultEmail(u.name, u.id);
        changed = true;
      }
      if (!u.phone) {
        u.phone = `+63 917 555 01${String(i + 10).slice(-2)}`;
        changed = true;
      }
      if (!u.office) {
        u.office = u.role === 'observer' ? 'Public Gallery' : 'Provincial Statistical Office (PSO)';
        changed = true;
      }
    }
    if (changed) {
      writeJSON('users', existingUsers);
    }
  }

  if (!fs.existsSync(FILES.sessions)) {
    writeJSON('sessions', [
      {
        id: 'sess_101',
        title: '12th Regular Plenary Session',
        date: new Date().toISOString().split('T')[0],
        status: 'scheduled',
        quorumThreshold: 0.5,
        defaultSpeakingSeconds: 120,
        activeMotionId: 'mot_1',
        attendance: {
          u_speaker: { status: 'present', checkInTime: new Date().toISOString() },
          u_clerk: { status: 'present', checkInTime: new Date().toISOString() },
          u_mem1: { status: 'present', checkInTime: new Date().toISOString() },
          u_mem2: { status: 'absent', checkInTime: null },
          u_mem3: { status: 'absent', checkInTime: null },
          u_mem4: { status: 'absent', checkInTime: null },
          u_mem5: { status: 'absent', checkInTime: null }
        },
        minutes: 'Session convened for regular legislative business. Agenda items include Office Digitalization, Hybrid Work Policy, and Annual Wellness Grant.'
      }
    ]);
  }

  if (!fs.existsSync(FILES.motions)) {
    writeJSON('motions', [
      {
        id: 'mot_1',
        sessionId: 'sess_101',
        code: 'RES-2026-001',
        title: 'Resolution on Paperless Office & E-Parliament Adoption',
        description: 'Mandates that all committee reports, resolutions, and memoranda be submitted digitally through the online parliament portal starting next quarter.',
        authorName: 'Rep. Clara Cruz',
        status: 'on_floor',
        secondedBy: [],
        amendments: [
          {
            id: 'amd_1',
            authorName: 'Rep. David Lim',
            text: 'Provide a 60-day transition window for archived physical records.',
            createdAt: new Date().toISOString()
          }
        ],
        votingMode: 'open',
        result: null,
        createdAt: new Date().toISOString()
      },
      {
        id: 'mot_2',
        sessionId: 'sess_101',
        code: 'BILL-2026-014',
        title: 'Updated Hybrid Work & Flexible Hours Framework',
        description: 'Establishes a standardized 3-day onsite and 2-day remote schedule for eligible administrative staff, subject to quarterly productivity reviews.',
        authorName: 'Rep. Sofia Mendoza',
        status: 'scheduled',
        secondedBy: [],
        amendments: [],
        votingMode: 'open',
        result: null,
        createdAt: new Date().toISOString()
      },
      {
        id: 'mot_3',
        sessionId: 'sess_101',
        code: 'RES-2026-002',
        title: 'Annual Employee Wellness & Mental Health Grant',
        description: 'Allocates an annual stipend per employee for ergonomic equipment, counseling, or preventive health checkups.',
        authorName: 'Rep. Rafael Garcia',
        status: 'scheduled',
        secondedBy: [],
        amendments: [],
        votingMode: 'secret',
        result: null,
        createdAt: new Date().toISOString()
      }
    ]);
  }

  if (!fs.existsSync(FILES.votes)) {
    writeJSON('votes', []);
  }

  if (!fs.existsSync(FILES.audit_logs)) {
    writeJSON('audit_logs', [
      {
        id: generateId('log'),
        sessionId: 'sess_101',
        actor: 'System',
        role: 'system',
        action: 'SYSTEM_SEED',
        details: 'Initialized 12th Regular Plenary Session with 3 motions and 8 user accounts.',
        timestamp: new Date().toISOString()
      }
    ]);
  }

  if (!fs.existsSync(FILES.chat)) {
    writeJSON('chat', [
      {
        id: generateId('msg'),
        sessionId: 'sess_101',
        type: 'system',
        sender: 'System',
        role: 'system',
        text: 'Welcome to the Online Office Parliament Chamber. Please mark your attendance to establish quorum.',
        timestamp: new Date().toISOString()
      }
    ]);
  }

  if (!fs.existsSync(FILES.evaluations)) {
    writeJSON('evaluations', [
      {
        id: generateId('eval'),
        sessionId: 'sess_101',
        userId: 'u_mem1',
        userName: 'Rep. Clara Cruz',
        role: 'member',
        overallRating: 5,
        fairnessRating: 5,
        techRating: 4,
        comments: 'Smooth floor transitions and clear live vote tallies.',
        createdAt: new Date().toISOString()
      }
    ]);
  }

  if (!fs.existsSync(FILES.resolutions)) {
    writeJSON('resolutions', []);
  }

  if (!fs.existsSync(FILES.announcements)) {
    writeJSON('announcements', []);
  }
}

module.exports = { readJSON, writeJSON, seedData, generateId };
