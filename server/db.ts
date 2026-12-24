import Database from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { TranscriptLine, WhiteboardStroke } from '../shared/types.ts';

export function resolveDataDir(): string {
  const preferred = path.resolve(process.cwd(), 'data');
  try {
    if (!fs.existsSync(preferred)) {
      fs.mkdirSync(preferred, { recursive: true });
    }
    fs.accessSync(preferred, fs.constants.W_OK);
    return preferred;
  } catch {
    const fallback = path.resolve('/tmp', 'openzoom-data');
    if (!fs.existsSync(fallback)) {
      fs.mkdirSync(fallback, { recursive: true });
    }
    return fallback;
  }
}

export const DATA_DIR = resolveDataDir();
const DB_PATH = path.join(DATA_DIR, 'zoom.sqlite');
export const db = new Database(DB_PATH);

// High-performance SQLite WAL pragmas matching OpenWhatsApp stack
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('cache_size = -64000');
db.pragma('temp_store = MEMORY');
db.pragma('mmap_size = 268435456');
db.pragma('busy_timeout = 5000');
db.pragma('foreign_keys = ON');

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function createSessionToken(userId: string): string {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashToken(rawToken);
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24 * 30).toISOString();
  db.prepare(
    'INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)'
  ).run(id, userId, tokenHash, expiresAt);
  return rawToken;
}

export function generateMeetingCode(): string {
  const a = String(Math.floor(200 + Math.random() * 799));
  const b = String(Math.floor(1000 + Math.random() * 8999));
  const c = String(Math.floor(1000 + Math.random() * 8999));
  return `${a} ${b} ${c}`;
}

export function generatePasscode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

export function initSchema(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role_title TEXT NOT NULL DEFAULT 'Team Member',
      department TEXT NOT NULL DEFAULT 'Product',
      avatar_color TEXT NOT NULL DEFAULT '#0B5CFF',
      avatar_url TEXT,
      initials TEXT NOT NULL,
      personal_meeting_id TEXT UNIQUE NOT NULL,
      theme TEXT NOT NULL DEFAULT 'light' CHECK (theme IN ('light', 'dark')),
      default_muted INTEGER NOT NULL DEFAULT 0,
      default_video_off INTEGER NOT NULL DEFAULT 0,
      mirror_video INTEGER NOT NULL DEFAULT 1,
      hd_video INTEGER NOT NULL DEFAULT 1,
      background_blur INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      token_hash TEXT UNIQUE NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS meetings (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      passcode TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      host_id TEXT NOT NULL,
      start_time TEXT NOT NULL,
      duration_min INTEGER NOT NULL DEFAULT 30,
      recurrence TEXT NOT NULL DEFAULT 'none' CHECK (recurrence IN ('none', 'daily', 'weekly')),
      status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'live', 'ended')),
      waiting_room_enabled INTEGER NOT NULL DEFAULT 0,
      allow_chat INTEGER NOT NULL DEFAULT 1,
      is_recording INTEGER NOT NULL DEFAULT 0,
      is_personal_room INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (host_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS meeting_participants (
      meeting_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      is_host INTEGER NOT NULL DEFAULT 0,
      is_co_host INTEGER NOT NULL DEFAULT 0,
      is_muted INTEGER NOT NULL DEFAULT 0,
      is_video_off INTEGER NOT NULL DEFAULT 0,
      hand_raised INTEGER NOT NULL DEFAULT 0,
      is_screen_sharing INTEGER NOT NULL DEFAULT 0,
      is_speaking INTEGER NOT NULL DEFAULT 0,
      in_waiting_room INTEGER NOT NULL DEFAULT 0,
      joined_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (meeting_id, user_id),
      FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS meeting_messages (
      id TEXT PRIMARY KEY,
      meeting_id TEXT NOT NULL,
      sender_id TEXT NOT NULL,
      recipient_id TEXT,
      body TEXT NOT NULL,
      reactions_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE,
      FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS meeting_polls (
      id TEXT PRIMARY KEY,
      meeting_id TEXT NOT NULL,
      question TEXT NOT NULL,
      allow_multiple INTEGER NOT NULL DEFAULT 0,
      is_closed INTEGER NOT NULL DEFAULT 0,
      created_by_id TEXT NOT NULL,
      options_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE,
      FOREIGN KEY (created_by_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS whiteboard_strokes (
      id TEXT PRIMARY KEY,
      meeting_id TEXT NOT NULL,
      author_id TEXT NOT NULL,
      author_name TEXT NOT NULL,
      tool TEXT NOT NULL CHECK (tool IN ('pen', 'highlighter', 'eraser')),
      color TEXT NOT NULL,
      width REAL NOT NULL,
      points_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS recordings (
      id TEXT PRIMARY KEY,
      meeting_id TEXT,
      title TEXT NOT NULL,
      host_name TEXT NOT NULL,
      recorded_at TEXT NOT NULL,
      duration_sec INTEGER NOT NULL DEFAULT 0,
      file_size_mb REAL NOT NULL DEFAULT 0,
      participants_count INTEGER NOT NULL DEFAULT 1,
      thumbnail_url TEXT,
      summary TEXT NOT NULL DEFAULT '',
      action_items_json TEXT NOT NULL DEFAULT '[]',
      transcript_json TEXT NOT NULL DEFAULT '[]',
      FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_meetings_start ON meetings(start_time ASC);
    CREATE INDEX IF NOT EXISTS idx_meetings_code ON meetings(code);
    CREATE INDEX IF NOT EXISTS idx_meeting_messages_time ON meeting_messages(meeting_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_whiteboard_meeting ON whiteboard_strokes(meeting_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_sessions_hash ON sessions(token_hash);
    CREATE INDEX IF NOT EXISTS idx_recordings_time ON recordings(recorded_at DESC);

    -- FTS5 virtual tables for instant (<1ms) global search
    CREATE VIRTUAL TABLE IF NOT EXISTS meetings_fts USING fts5(
      meeting_id UNINDEXED,
      title,
      description,
      code,
      host_name,
      tokenize = 'porter unicode61'
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS recordings_fts USING fts5(
      recording_id UNINDEXED,
      title,
      summary,
      transcript_text,
      host_name,
      tokenize = 'porter unicode61'
    );
  `);
}

export function syncMeetingFts(meetingId: string): void {
  const row = db
    .prepare(
      `SELECT m.id, m.title, m.description, m.code, u.name AS host_name
       FROM meetings m JOIN users u ON u.id = m.host_id
       WHERE m.id = ?`
    )
    .get(meetingId) as
    | { id: string; title: string; description: string; code: string; host_name: string }
    | undefined;

  db.prepare('DELETE FROM meetings_fts WHERE meeting_id = ?').run(meetingId);
  if (row) {
    db.prepare(
      'INSERT INTO meetings_fts (meeting_id, title, description, code, host_name) VALUES (?, ?, ?, ?, ?)'
    ).run(row.id, row.title, row.description, row.code, row.host_name);
  }
}

export function syncRecordingFts(recordingId: string): void {
  const row = db
    .prepare(
      `SELECT id, title, summary, transcript_json, host_name FROM recordings WHERE id = ?`
    )
    .get(recordingId) as
    | { id: string; title: string; summary: string; transcript_json: string; host_name: string }
    | undefined;

  db.prepare('DELETE FROM recordings_fts WHERE recording_id = ?').run(recordingId);
  if (row) {
    let transcriptText = '';
    try {
      const lines = JSON.parse(row.transcript_json) as TranscriptLine[];
      transcriptText = lines.map((l) => `${l.speaker}: ${l.text}`).join(' ');
    } catch {
      transcriptText = '';
    }
    db.prepare(
      'INSERT INTO recordings_fts (recording_id, title, summary, transcript_text, host_name) VALUES (?, ?, ?, ?, ?)'
    ).run(row.id, row.title, row.summary, transcriptText, row.host_name);
  }
}

function seedIfEmpty(): void {
  const count = (db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c;
  if (count > 0) return;

  const demoPassHash = hashPassword(crypto.randomBytes(24).toString('hex'));
  const minsFromNow = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
  const hoursFromNow = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
  const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();

  const tx = db.transaction(() => {
    const insertUser = db.prepare(`
      INSERT INTO users (id, name, email, password_hash, role_title, department, avatar_color, avatar_url, initials, personal_meeting_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const users = [
      {
        id: 'u_demo',
        name: 'Saransh Verma',
        email: 'demo@openzoom.local',
        roleTitle: 'Engineering Lead',
        department: 'Platform',
        color: '#0B5CFF',
        avatarUrl: null,
        initials: 'SV',
        pmi: '842 1930 4412',
      },
      {
        id: 'u_elena',
        name: 'Elena Moretti',
        email: 'elena@openzoom.local',
        roleTitle: 'Creative Director',
        department: 'Design',
        color: '#D97706',
        avatarUrl: '/src/assets/images/zoom_elena_webcam_1798117520032.jpg',
        initials: 'EM',
        pmi: '519 4820 1104',
      },
      {
        id: 'u_kenji',
        name: 'Kenji Takahashi',
        email: 'kenji@openzoom.local',
        roleTitle: 'Staff Systems Engineer',
        department: 'Infrastructure',
        color: '#1E293B',
        avatarUrl: '/src/assets/images/zoom_kenji_webcam_1798117520774.jpg',
        initials: 'KT',
        pmi: '304 8812 6520',
      },
      {
        id: 'u_clara',
        name: 'Clara Holm',
        email: 'clara@openzoom.local',
        roleTitle: 'Principal Architect',
        department: 'Product',
        color: '#475569',
        avatarUrl: '/src/assets/images/zoom_clara_webcam_1798117520633.jpg',
        initials: 'CH',
        pmi: '772 3091 4458',
      },
      {
        id: 'u_mateo',
        name: 'Mateo Rivera',
        email: 'mateo@openzoom.local',
        roleTitle: 'Product Designer',
        department: 'Design',
        color: '#0F766E',
        avatarUrl: '/src/assets/images/zoom_mateo_webcam_1798117517737.jpg',
        initials: 'MR',
        pmi: '618 2245 8901',
      },
      {
        id: 'u_hana',
        name: 'Hana Lindqvist',
        email: 'hana@openzoom.local',
        roleTitle: 'UX Researcher',
        department: 'Research',
        color: '#92400E',
        avatarUrl: '/src/assets/images/zoom_hana_webcam_1798117520530.jpg',
        initials: 'HL',
        pmi: '405 7193 2284',
      },
      {
        id: 'u_arjun',
        name: 'Arjun Patel',
        email: 'arjun@openzoom.local',
        roleTitle: 'Backend Lead',
        department: 'Platform',
        color: '#4F46E5',
        avatarUrl: '/src/assets/images/zoom_arjun_webcam_1798117520068.jpg',
        initials: 'AP',
        pmi: '931 6048 7732',
      },
    ];

    for (const u of users) {
      insertUser.run(
        u.id,
        u.name,
        u.email,
        demoPassHash,
        u.roleTitle,
        u.department,
        u.color,
        u.avatarUrl,
        u.initials,
        u.pmi,
        daysAgo(14)
      );
    }

    const insertMeeting = db.prepare(`
      INSERT INTO meetings (id, code, passcode, title, description, host_id, start_time, duration_min, recurrence, status, waiting_room_enabled, allow_chat, is_recording, is_personal_room, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const meetings = [
      {
        id: 'mt_arch_live',
        code: '842 5180 9921',
        passcode: 'ZOOM42',
        title: 'Product Architecture Review',
        description: 'Weekly deep dive into binary MessagePack WebSocket RPC, SQLite WAL checkpoints, and media relay latency across regions.',
        hostId: 'u_demo',
        startTime: minsFromNow(-18),
        durationMin: 60,
        recurrence: 'weekly',
        status: 'live',
        waitingRoom: 0,
        isRecording: 1,
        isPersonal: 0,
      },
      {
        id: 'mt_design_sync',
        code: '519 7732 4018',
        passcode: 'CRISP7',
        title: 'Design System Critique',
        description: 'Reviewing video gallery aspect ratios, adaptive speaker spotlighting, and dark mode contrast across desktop and mobile.',
        hostId: 'u_elena',
        startTime: minsFromNow(45),
        durationMin: 45,
        recurrence: 'weekly',
        status: 'scheduled',
        waitingRoom: 1,
        isRecording: 0,
        isPersonal: 0,
      },
      {
        id: 'mt_standup',
        code: '304 1190 8824',
        passcode: 'DAILY9',
        title: 'Engineering Daily Standup',
        description: 'Quick 15-minute check-in on current sprint blockers, PR reviews, and release readiness.',
        hostId: 'u_arjun',
        startTime: hoursFromNow(3.5),
        durationMin: 15,
        recurrence: 'daily',
        status: 'scheduled',
        waitingRoom: 0,
        isRecording: 0,
        isPersonal: 0,
      },
      {
        id: 'mt_research',
        code: '405 9012 3377',
        passcode: 'NOTES3',
        title: 'User Interview Synthesis',
        description: 'Walking through findings from 12 enterprise onboarding sessions and prioritizing Q2 workflow improvements.',
        hostId: 'u_hana',
        startTime: hoursFromNow(22),
        durationMin: 60,
        recurrence: 'none',
        status: 'scheduled',
        waitingRoom: 0,
        isRecording: 0,
        isPersonal: 0,
      },
      {
        id: 'mt_pmi',
        code: '842 1930 4412',
        passcode: 'OPEN26',
        title: "Saransh's Personal Meeting Room",
        description: 'Always-on room for quick pairing sessions, impromptu reviews, and 1:1 office hours.',
        hostId: 'u_demo',
        startTime: hoursFromNow(26),
        durationMin: 30,
        recurrence: 'none',
        status: 'scheduled',
        waitingRoom: 1,
        isRecording: 0,
        isPersonal: 1,
      },
    ];

    for (const m of meetings) {
      insertMeeting.run(
        m.id,
        m.code,
        m.passcode,
        m.title,
        m.description,
        m.hostId,
        m.startTime,
        m.durationMin,
        m.recurrence,
        m.status,
        m.waitingRoom,
        1,
        m.isRecording,
        m.isPersonal,
        daysAgo(3)
      );
      syncMeetingFts(m.id);
    }

    // Seed active participants inside the live flagship meeting
    const insertPart = db.prepare(`
      INSERT INTO meeting_participants (meeting_id, user_id, is_host, is_co_host, is_muted, is_video_off, hand_raised, is_screen_sharing, is_speaking, in_waiting_room, joined_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertPart.run('mt_arch_live', 'u_elena', 0, 1, 0, 0, 0, 0, 1, 0, minsFromNow(-17));
    insertPart.run('mt_arch_live', 'u_kenji', 0, 0, 1, 0, 0, 0, 0, 0, minsFromNow(-16));
    insertPart.run('mt_arch_live', 'u_clara', 0, 0, 1, 0, 1, 0, 0, 0, minsFromNow(-14));
    insertPart.run('mt_arch_live', 'u_mateo', 0, 0, 0, 0, 0, 0, 0, 0, minsFromNow(-12));
    insertPart.run('mt_arch_live', 'u_arjun', 0, 0, 1, 0, 0, 0, 0, 0, minsFromNow(-10));
    insertPart.run('mt_arch_live', 'u_hana', 0, 0, 1, 0, 0, 0, 0, 1, minsFromNow(-2)); // Waiting room guest to showcase host admit!

    // Seed live meeting chat
    const insertMsg = db.prepare(`
      INSERT INTO meeting_messages (id, meeting_id, sender_id, recipient_id, body, reactions_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    insertMsg.run(
      'mm_1',
      'mt_arch_live',
      'u_kenji',
      null,
      'Benchmarks are up — MessagePack framing cut signaling payload size by 39% compared to raw JSON.',
      JSON.stringify([{ emoji: '👍', userId: 'u_elena' }, { emoji: '🔥', userId: 'u_arjun' }]),
      minsFromNow(-15)
    );
    insertMsg.run(
      'mm_2',
      'mt_arch_live',
      'u_elena',
      null,
      'Love how snappy the gallery transitions feel. Can we check mobile layout before shipping?',
      JSON.stringify([]),
      minsFromNow(-11)
    );
    insertMsg.run(
      'mm_3',
      'mt_arch_live',
      'u_clara',
      null,
      'Raising my hand to share a quick diagram on the whiteboard right after Elena wraps up.',
      JSON.stringify([{ emoji: '👏', userId: 'u_mateo' }]),
      minsFromNow(-6)
    );
    insertMsg.run(
      'mm_4',
      'mt_arch_live',
      'u_mateo',
      null,
      'Updated the gallery tile spacing tokens in Figma so speaker borders never clip names.',
      JSON.stringify([]),
      minsFromNow(-3)
    );

    // Seed a live poll inside Product Architecture Review
    db.prepare(`
      INSERT INTO meeting_polls (id, meeting_id, question, allow_multiple, is_closed, created_by_id, options_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'poll_1',
      'mt_arch_live',
      'Which feature should we ship first after launch?',
      0,
      0,
      'u_elena',
      JSON.stringify([
        { id: 'po_1', label: 'Breakout rooms with timer', voterIds: ['u_elena', 'u_mateo'] },
        { id: 'po_2', label: 'Live captions & transcript export', voterIds: ['u_kenji', 'u_arjun'] },
        { id: 'po_3', label: 'Persistent whiteboard templates', voterIds: ['u_clara'] },
      ]),
      minsFromNow(-8)
    );

    // Seed a clean starter architecture diagram on the collaborative whiteboard
    const insertStroke = db.prepare(`
      INSERT INTO whiteboard_strokes (id, meeting_id, author_id, author_name, tool, color, width, points_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const sampleStrokes: Pick<WhiteboardStroke, 'id' | 'authorId' | 'authorName' | 'tool' | 'color' | 'width' | 'points'>[] = [
      {
        id: 'ws_1',
        authorId: 'u_clara',
        authorName: 'Clara Holm',
        tool: 'pen',
        color: '#0B5CFF',
        width: 3,
        points: [
          { x: 0.14, y: 0.28 }, { x: 0.30, y: 0.28 }, { x: 0.30, y: 0.44 },
          { x: 0.14, y: 0.44 }, { x: 0.14, y: 0.28 },
        ],
      },
      {
        id: 'ws_2',
        authorId: 'u_clara',
        authorName: 'Clara Holm',
        tool: 'pen',
        color: '#171D26',
        width: 2.5,
        points: [
          { x: 0.31, y: 0.36 }, { x: 0.42, y: 0.36 },
        ],
      },
      {
        id: 'ws_3',
        authorId: 'u_clara',
        authorName: 'Clara Holm',
        tool: 'pen',
        color: '#16A34A',
        width: 3,
        points: [
          { x: 0.43, y: 0.24 }, { x: 0.61, y: 0.24 }, { x: 0.61, y: 0.48 },
          { x: 0.43, y: 0.48 }, { x: 0.43, y: 0.24 },
        ],
      },
      {
        id: 'ws_4',
        authorId: 'u_kenji',
        authorName: 'Kenji Takahashi',
        tool: 'pen',
        color: '#171D26',
        width: 2.5,
        points: [
          { x: 0.62, y: 0.36 }, { x: 0.72, y: 0.36 },
        ],
      },
      {
        id: 'ws_5',
        authorId: 'u_kenji',
        authorName: 'Kenji Takahashi',
        tool: 'pen',
        color: '#F26D21',
        width: 3,
        points: [
          { x: 0.73, y: 0.28 }, { x: 0.88, y: 0.28 }, { x: 0.88, y: 0.44 },
          { x: 0.73, y: 0.44 }, { x: 0.73, y: 0.28 },
        ],
      },
      {
        id: 'ws_6',
        authorId: 'u_elena',
        authorName: 'Elena Moretti',
        tool: 'highlighter',
        color: '#FACC15',
        width: 14,
        points: [
          { x: 0.42, y: 0.64 }, { x: 0.62, y: 0.64 },
        ],
      },
    ];
    for (const s of sampleStrokes) {
      insertStroke.run(s.id, 'mt_arch_live', s.authorId, s.authorName, s.tool, s.color, s.width, JSON.stringify(s.points), minsFromNow(-9));
    }

    // Seed cloud Recordings with rich summaries & transcripts
    const insertRec = db.prepare(`
      INSERT INTO recordings (id, meeting_id, title, host_name, recorded_at, duration_sec, file_size_mb, participants_count, thumbnail_url, summary, action_items_json, transcript_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const recs = [
      {
        id: 'rec_1',
        meetingId: null,
        title: 'Q1 Roadmap & Binary RPC Migration',
        hostName: 'Saransh Verma',
        recordedAt: hoursAgo(26),
        durationSec: 2840,
        fileSizeMb: 412.6,
        participantsCount: 6,
        thumbnailUrl: '/src/assets/images/zoom_arjun_webcam_1798117520068.jpg',
        summary: 'Team finalized the move from REST JSON endpoints to persistent MessagePack WebSocket RPC paired with SQLite WAL storage and FTS5 search indexes.',
        actionItems: [
          'Arjun to finish reconnection backoff tests on mobile networks.',
          'Kenji to publish p99 serialization benchmark deck by Friday.',
          'Elena to finalize dark mode stage contrast tokens.',
        ],
        transcript: [
          { time: '00:02:14', speaker: 'Saransh Verma', text: 'Let us kick off with the WebSocket binary transport numbers from staging.' },
          { time: '00:04:38', speaker: 'Kenji Takahashi', text: 'Payload sizes dropped 39 percent with MessagePack and SQLite FTS5 search returns in under a millisecond locally.' },
          { time: '00:11:05', speaker: 'Elena Moretti', text: 'We should keep the in-meeting stage dark by default so portraits stay comfortable during long calls.' },
          { time: '00:24:52', speaker: 'Arjun Patel', text: 'I will wire room-scoped broadcasts so chat, polls, and whiteboard strokes stay completely isolated per meeting ID.' },
        ],
      },
      {
        id: 'rec_2',
        meetingId: null,
        title: 'Design Critique — Video Gallery & Controls',
        hostName: 'Elena Moretti',
        recordedAt: daysAgo(3),
        durationSec: 1935,
        fileSizeMb: 289.4,
        participantsCount: 4,
        thumbnailUrl: '/src/assets/images/zoom_elena_webcam_1798117520032.jpg',
        summary: 'Reviewed responsive grid rules for 1–9 participants, active speaker borders, bottom control bar spacing, and accessible button labels.',
        actionItems: [
          'Mateo to adjust bottom toolbar icon grouping for 390px mobile viewports.',
          'Clara to share whiteboard eraser cursor specs.',
        ],
        transcript: [
          { time: '00:01:20', speaker: 'Elena Moretti', text: 'Notice how the dark scrim at the bottom left of each video tile guarantees 4.5 to 1 readability over bright windows.' },
          { time: '00:08:44', speaker: 'Mateo Rivera', text: 'Putting Leave Meeting on the far right in crisp crimson matches muscle memory from desktop conferencing tools.' },
          { time: '00:16:10', speaker: 'Clara Holm', text: 'For speaker mode, pinning the active talker above a slim thumbnail filmstrip gives maximum breathing room.' },
        ],
      },
      {
        id: 'rec_3',
        meetingId: null,
        title: 'Enterprise Onboarding Research Readout',
        hostName: 'Hana Lindqvist',
        recordedAt: daysAgo(6),
        durationSec: 2310,
        fileSizeMb: 344.1,
        participantsCount: 5,
        thumbnailUrl: '/src/assets/images/zoom_hana_webcam_1798117520530.jpg',
        summary: 'Synthesized 12 customer interviews highlighting instant one-click invite links, reliable audio mute indicators, and searchable meeting transcripts as top priorities.',
        actionItems: [
          'Saransh to add one-click Copy Invite Link across Home and Meetings tabs.',
          'Hana to schedule follow-up usability session next Thursday.',
        ],
        transcript: [
          { time: '00:03:02', speaker: 'Hana Lindqvist', text: 'Nine out of twelve hosts said they copy the meeting ID and passcode immediately after scheduling.' },
          { time: '00:14:19', speaker: 'Clara Holm', text: 'Full-text transcript search across recordings will save teams hours every Monday morning.' },
        ],
      },
    ];

    for (const r of recs) {
      insertRec.run(
        r.id,
        r.meetingId,
        r.title,
        r.hostName,
        r.recordedAt,
        r.durationSec,
        r.fileSizeMb,
        r.participantsCount,
        r.thumbnailUrl,
        r.summary,
        JSON.stringify(r.actionItems),
        JSON.stringify(r.transcript)
      );
      syncRecordingFts(r.id);
    }
  });

  tx();
}

initSchema();
seedIfEmpty();
