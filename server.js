// server.ts
import compression from "compression";
import express from "express";
import http from "http";
import path2 from "path";
import fs2 from "fs";
import { decode, encode } from "@msgpack/msgpack";
import { WebSocketServer, WebSocket } from "ws";

// server/handlers.ts
import crypto2 from "crypto";

// server/db.ts
import Database from "better-sqlite3";
import crypto from "crypto";
import fs from "fs";
import path from "path";
function resolveDataDir() {
  const preferred = path.resolve(process.cwd(), "data");
  try {
    if (!fs.existsSync(preferred)) {
      fs.mkdirSync(preferred, { recursive: true });
    }
    fs.accessSync(preferred, fs.constants.W_OK);
    return preferred;
  } catch {
    const fallback = path.resolve("/tmp", "openzoom-data");
    if (!fs.existsSync(fallback)) {
      fs.mkdirSync(fallback, { recursive: true });
    }
    return fallback;
  }
}
var DATA_DIR = resolveDataDir();
var DB_PATH = path.join(DATA_DIR, "zoom.sqlite");
var db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");
db.pragma("synchronous = NORMAL");
db.pragma("cache_size = -64000");
db.pragma("temp_store = MEMORY");
db.pragma("mmap_size = 268435456");
db.pragma("busy_timeout = 5000");
db.pragma("foreign_keys = ON");
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}
function verifyPassword(password, stored) {
  const parts = stored.split(":");
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(keyHex, "hex");
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}
function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}
function createSessionToken(userId) {
  const rawToken = crypto.randomBytes(32).toString("base64url");
  const tokenHash = hashToken(rawToken);
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + 1e3 * 60 * 60 * 24 * 30).toISOString();
  db.prepare(
    "INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)"
  ).run(id, userId, tokenHash, expiresAt);
  return rawToken;
}
function generateMeetingCode() {
  const a = String(Math.floor(200 + Math.random() * 799));
  const b = String(Math.floor(1e3 + Math.random() * 8999));
  const c = String(Math.floor(1e3 + Math.random() * 8999));
  return `${a} ${b} ${c}`;
}
function generatePasscode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 6; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}
function initSchema() {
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
function syncMeetingFts(meetingId) {
  const row = db.prepare(
    `SELECT m.id, m.title, m.description, m.code, u.name AS host_name
       FROM meetings m JOIN users u ON u.id = m.host_id
       WHERE m.id = ?`
  ).get(meetingId);
  db.prepare("DELETE FROM meetings_fts WHERE meeting_id = ?").run(meetingId);
  if (row) {
    db.prepare(
      "INSERT INTO meetings_fts (meeting_id, title, description, code, host_name) VALUES (?, ?, ?, ?, ?)"
    ).run(row.id, row.title, row.description, row.code, row.host_name);
  }
}
function syncRecordingFts(recordingId) {
  const row = db.prepare(
    `SELECT id, title, summary, transcript_json, host_name FROM recordings WHERE id = ?`
  ).get(recordingId);
  db.prepare("DELETE FROM recordings_fts WHERE recording_id = ?").run(recordingId);
  if (row) {
    let transcriptText = "";
    try {
      const lines = JSON.parse(row.transcript_json);
      transcriptText = lines.map((l) => `${l.speaker}: ${l.text}`).join(" ");
    } catch {
      transcriptText = "";
    }
    db.prepare(
      "INSERT INTO recordings_fts (recording_id, title, summary, transcript_text, host_name) VALUES (?, ?, ?, ?, ?)"
    ).run(row.id, row.title, row.summary, transcriptText, row.host_name);
  }
}
function seedIfEmpty() {
  const count = db.prepare("SELECT COUNT(*) AS c FROM users").get().c;
  if (count > 0) return;
  const demoPassHash = hashPassword(crypto.randomBytes(24).toString("hex"));
  const minsFromNow = (m) => new Date(Date.now() + m * 6e4).toISOString();
  const hoursFromNow = (h) => new Date(Date.now() + h * 36e5).toISOString();
  const hoursAgo = (h) => new Date(Date.now() - h * 36e5).toISOString();
  const daysAgo = (d) => new Date(Date.now() - d * 864e5).toISOString();
  const tx = db.transaction(() => {
    const insertUser = db.prepare(`
      INSERT INTO users (id, name, email, password_hash, role_title, department, avatar_color, avatar_url, initials, personal_meeting_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const users = [
      {
        id: "u_demo",
        name: "Saransh Verma",
        email: "demo@openzoom.local",
        roleTitle: "Engineering Lead",
        department: "Platform",
        color: "#0B5CFF",
        avatarUrl: null,
        initials: "SV",
        pmi: "842 1930 4412"
      },
      {
        id: "u_elena",
        name: "Elena Moretti",
        email: "elena@openzoom.local",
        roleTitle: "Creative Director",
        department: "Design",
        color: "#D97706",
        avatarUrl: "/src/assets/images/zoom_elena_webcam_1798117520032.jpg",
        initials: "EM",
        pmi: "519 4820 1104"
      },
      {
        id: "u_kenji",
        name: "Kenji Takahashi",
        email: "kenji@openzoom.local",
        roleTitle: "Staff Systems Engineer",
        department: "Infrastructure",
        color: "#1E293B",
        avatarUrl: "/src/assets/images/zoom_kenji_webcam_1798117520774.jpg",
        initials: "KT",
        pmi: "304 8812 6520"
      },
      {
        id: "u_clara",
        name: "Clara Holm",
        email: "clara@openzoom.local",
        roleTitle: "Principal Architect",
        department: "Product",
        color: "#475569",
        avatarUrl: "/src/assets/images/zoom_clara_webcam_1798117520633.jpg",
        initials: "CH",
        pmi: "772 3091 4458"
      },
      {
        id: "u_mateo",
        name: "Mateo Rivera",
        email: "mateo@openzoom.local",
        roleTitle: "Product Designer",
        department: "Design",
        color: "#0F766E",
        avatarUrl: "/src/assets/images/zoom_mateo_webcam_1798117517737.jpg",
        initials: "MR",
        pmi: "618 2245 8901"
      },
      {
        id: "u_hana",
        name: "Hana Lindqvist",
        email: "hana@openzoom.local",
        roleTitle: "UX Researcher",
        department: "Research",
        color: "#92400E",
        avatarUrl: "/src/assets/images/zoom_hana_webcam_1798117520530.jpg",
        initials: "HL",
        pmi: "405 7193 2284"
      },
      {
        id: "u_arjun",
        name: "Arjun Patel",
        email: "arjun@openzoom.local",
        roleTitle: "Backend Lead",
        department: "Platform",
        color: "#4F46E5",
        avatarUrl: "/src/assets/images/zoom_arjun_webcam_1798117520068.jpg",
        initials: "AP",
        pmi: "931 6048 7732"
      }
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
        id: "mt_arch_live",
        code: "842 5180 9921",
        passcode: "ZOOM42",
        title: "Product Architecture Review",
        description: "Weekly deep dive into binary MessagePack WebSocket RPC, SQLite WAL checkpoints, and media relay latency across regions.",
        hostId: "u_demo",
        startTime: minsFromNow(-18),
        durationMin: 60,
        recurrence: "weekly",
        status: "live",
        waitingRoom: 0,
        isRecording: 1,
        isPersonal: 0
      },
      {
        id: "mt_design_sync",
        code: "519 7732 4018",
        passcode: "CRISP7",
        title: "Design System Critique",
        description: "Reviewing video gallery aspect ratios, adaptive speaker spotlighting, and dark mode contrast across desktop and mobile.",
        hostId: "u_elena",
        startTime: minsFromNow(45),
        durationMin: 45,
        recurrence: "weekly",
        status: "scheduled",
        waitingRoom: 1,
        isRecording: 0,
        isPersonal: 0
      },
      {
        id: "mt_standup",
        code: "304 1190 8824",
        passcode: "DAILY9",
        title: "Engineering Daily Standup",
        description: "Quick 15-minute check-in on current sprint blockers, PR reviews, and release readiness.",
        hostId: "u_arjun",
        startTime: hoursFromNow(3.5),
        durationMin: 15,
        recurrence: "daily",
        status: "scheduled",
        waitingRoom: 0,
        isRecording: 0,
        isPersonal: 0
      },
      {
        id: "mt_research",
        code: "405 9012 3377",
        passcode: "NOTES3",
        title: "User Interview Synthesis",
        description: "Walking through findings from 12 enterprise onboarding sessions and prioritizing Q2 workflow improvements.",
        hostId: "u_hana",
        startTime: hoursFromNow(22),
        durationMin: 60,
        recurrence: "none",
        status: "scheduled",
        waitingRoom: 0,
        isRecording: 0,
        isPersonal: 0
      },
      {
        id: "mt_pmi",
        code: "842 1930 4412",
        passcode: "OPEN26",
        title: "Saransh's Personal Meeting Room",
        description: "Always-on room for quick pairing sessions, impromptu reviews, and 1:1 office hours.",
        hostId: "u_demo",
        startTime: hoursFromNow(26),
        durationMin: 30,
        recurrence: "none",
        status: "scheduled",
        waitingRoom: 1,
        isRecording: 0,
        isPersonal: 1
      }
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
    const insertPart = db.prepare(`
      INSERT INTO meeting_participants (meeting_id, user_id, is_host, is_co_host, is_muted, is_video_off, hand_raised, is_screen_sharing, is_speaking, in_waiting_room, joined_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertPart.run("mt_arch_live", "u_elena", 0, 1, 0, 0, 0, 0, 1, 0, minsFromNow(-17));
    insertPart.run("mt_arch_live", "u_kenji", 0, 0, 1, 0, 0, 0, 0, 0, minsFromNow(-16));
    insertPart.run("mt_arch_live", "u_clara", 0, 0, 1, 0, 1, 0, 0, 0, minsFromNow(-14));
    insertPart.run("mt_arch_live", "u_mateo", 0, 0, 0, 0, 0, 0, 0, 0, minsFromNow(-12));
    insertPart.run("mt_arch_live", "u_arjun", 0, 0, 1, 0, 0, 0, 0, 0, minsFromNow(-10));
    insertPart.run("mt_arch_live", "u_hana", 0, 0, 1, 0, 0, 0, 0, 1, minsFromNow(-2));
    const insertMsg = db.prepare(`
      INSERT INTO meeting_messages (id, meeting_id, sender_id, recipient_id, body, reactions_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    insertMsg.run(
      "mm_1",
      "mt_arch_live",
      "u_kenji",
      null,
      "Benchmarks are up \u2014 MessagePack framing cut signaling payload size by 39% compared to raw JSON.",
      JSON.stringify([{ emoji: "\u{1F44D}", userId: "u_elena" }, { emoji: "\u{1F525}", userId: "u_arjun" }]),
      minsFromNow(-15)
    );
    insertMsg.run(
      "mm_2",
      "mt_arch_live",
      "u_elena",
      null,
      "Love how snappy the gallery transitions feel. Can we check mobile layout before shipping?",
      JSON.stringify([]),
      minsFromNow(-11)
    );
    insertMsg.run(
      "mm_3",
      "mt_arch_live",
      "u_clara",
      null,
      "Raising my hand to share a quick diagram on the whiteboard right after Elena wraps up.",
      JSON.stringify([{ emoji: "\u{1F44F}", userId: "u_mateo" }]),
      minsFromNow(-6)
    );
    insertMsg.run(
      "mm_4",
      "mt_arch_live",
      "u_mateo",
      null,
      "Updated the gallery tile spacing tokens in Figma so speaker borders never clip names.",
      JSON.stringify([]),
      minsFromNow(-3)
    );
    db.prepare(`
      INSERT INTO meeting_polls (id, meeting_id, question, allow_multiple, is_closed, created_by_id, options_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      "poll_1",
      "mt_arch_live",
      "Which feature should we ship first after launch?",
      0,
      0,
      "u_elena",
      JSON.stringify([
        { id: "po_1", label: "Breakout rooms with timer", voterIds: ["u_elena", "u_mateo"] },
        { id: "po_2", label: "Live captions & transcript export", voterIds: ["u_kenji", "u_arjun"] },
        { id: "po_3", label: "Persistent whiteboard templates", voterIds: ["u_clara"] }
      ]),
      minsFromNow(-8)
    );
    const insertStroke = db.prepare(`
      INSERT INTO whiteboard_strokes (id, meeting_id, author_id, author_name, tool, color, width, points_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const sampleStrokes = [
      {
        id: "ws_1",
        authorId: "u_clara",
        authorName: "Clara Holm",
        tool: "pen",
        color: "#0B5CFF",
        width: 3,
        points: [
          { x: 0.14, y: 0.28 },
          { x: 0.3, y: 0.28 },
          { x: 0.3, y: 0.44 },
          { x: 0.14, y: 0.44 },
          { x: 0.14, y: 0.28 }
        ]
      },
      {
        id: "ws_2",
        authorId: "u_clara",
        authorName: "Clara Holm",
        tool: "pen",
        color: "#171D26",
        width: 2.5,
        points: [
          { x: 0.31, y: 0.36 },
          { x: 0.42, y: 0.36 }
        ]
      },
      {
        id: "ws_3",
        authorId: "u_clara",
        authorName: "Clara Holm",
        tool: "pen",
        color: "#16A34A",
        width: 3,
        points: [
          { x: 0.43, y: 0.24 },
          { x: 0.61, y: 0.24 },
          { x: 0.61, y: 0.48 },
          { x: 0.43, y: 0.48 },
          { x: 0.43, y: 0.24 }
        ]
      },
      {
        id: "ws_4",
        authorId: "u_kenji",
        authorName: "Kenji Takahashi",
        tool: "pen",
        color: "#171D26",
        width: 2.5,
        points: [
          { x: 0.62, y: 0.36 },
          { x: 0.72, y: 0.36 }
        ]
      },
      {
        id: "ws_5",
        authorId: "u_kenji",
        authorName: "Kenji Takahashi",
        tool: "pen",
        color: "#F26D21",
        width: 3,
        points: [
          { x: 0.73, y: 0.28 },
          { x: 0.88, y: 0.28 },
          { x: 0.88, y: 0.44 },
          { x: 0.73, y: 0.44 },
          { x: 0.73, y: 0.28 }
        ]
      },
      {
        id: "ws_6",
        authorId: "u_elena",
        authorName: "Elena Moretti",
        tool: "highlighter",
        color: "#FACC15",
        width: 14,
        points: [
          { x: 0.42, y: 0.64 },
          { x: 0.62, y: 0.64 }
        ]
      }
    ];
    for (const s of sampleStrokes) {
      insertStroke.run(s.id, "mt_arch_live", s.authorId, s.authorName, s.tool, s.color, s.width, JSON.stringify(s.points), minsFromNow(-9));
    }
    const insertRec = db.prepare(`
      INSERT INTO recordings (id, meeting_id, title, host_name, recorded_at, duration_sec, file_size_mb, participants_count, thumbnail_url, summary, action_items_json, transcript_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const recs = [
      {
        id: "rec_1",
        meetingId: null,
        title: "Q1 Roadmap & Binary RPC Migration",
        hostName: "Saransh Verma",
        recordedAt: hoursAgo(26),
        durationSec: 2840,
        fileSizeMb: 412.6,
        participantsCount: 6,
        thumbnailUrl: "/src/assets/images/zoom_arjun_webcam_1798117520068.jpg",
        summary: "Team finalized the move from REST JSON endpoints to persistent MessagePack WebSocket RPC paired with SQLite WAL storage and FTS5 search indexes.",
        actionItems: [
          "Arjun to finish reconnection backoff tests on mobile networks.",
          "Kenji to publish p99 serialization benchmark deck by Friday.",
          "Elena to finalize dark mode stage contrast tokens."
        ],
        transcript: [
          { time: "00:02:14", speaker: "Saransh Verma", text: "Let us kick off with the WebSocket binary transport numbers from staging." },
          { time: "00:04:38", speaker: "Kenji Takahashi", text: "Payload sizes dropped 39 percent with MessagePack and SQLite FTS5 search returns in under a millisecond locally." },
          { time: "00:11:05", speaker: "Elena Moretti", text: "We should keep the in-meeting stage dark by default so portraits stay comfortable during long calls." },
          { time: "00:24:52", speaker: "Arjun Patel", text: "I will wire room-scoped broadcasts so chat, polls, and whiteboard strokes stay completely isolated per meeting ID." }
        ]
      },
      {
        id: "rec_2",
        meetingId: null,
        title: "Design Critique \u2014 Video Gallery & Controls",
        hostName: "Elena Moretti",
        recordedAt: daysAgo(3),
        durationSec: 1935,
        fileSizeMb: 289.4,
        participantsCount: 4,
        thumbnailUrl: "/src/assets/images/zoom_elena_webcam_1798117520032.jpg",
        summary: "Reviewed responsive grid rules for 1\u20139 participants, active speaker borders, bottom control bar spacing, and accessible button labels.",
        actionItems: [
          "Mateo to adjust bottom toolbar icon grouping for 390px mobile viewports.",
          "Clara to share whiteboard eraser cursor specs."
        ],
        transcript: [
          { time: "00:01:20", speaker: "Elena Moretti", text: "Notice how the dark scrim at the bottom left of each video tile guarantees 4.5 to 1 readability over bright windows." },
          { time: "00:08:44", speaker: "Mateo Rivera", text: "Putting Leave Meeting on the far right in crisp crimson matches muscle memory from desktop conferencing tools." },
          { time: "00:16:10", speaker: "Clara Holm", text: "For speaker mode, pinning the active talker above a slim thumbnail filmstrip gives maximum breathing room." }
        ]
      },
      {
        id: "rec_3",
        meetingId: null,
        title: "Enterprise Onboarding Research Readout",
        hostName: "Hana Lindqvist",
        recordedAt: daysAgo(6),
        durationSec: 2310,
        fileSizeMb: 344.1,
        participantsCount: 5,
        thumbnailUrl: "/src/assets/images/zoom_hana_webcam_1798117520530.jpg",
        summary: "Synthesized 12 customer interviews highlighting instant one-click invite links, reliable audio mute indicators, and searchable meeting transcripts as top priorities.",
        actionItems: [
          "Saransh to add one-click Copy Invite Link across Home and Meetings tabs.",
          "Hana to schedule follow-up usability session next Thursday."
        ],
        transcript: [
          { time: "00:03:02", speaker: "Hana Lindqvist", text: "Nine out of twelve hosts said they copy the meeting ID and passcode immediately after scheduling." },
          { time: "00:14:19", speaker: "Clara Holm", text: "Full-text transcript search across recordings will save teams hours every Monday morning." }
        ]
      }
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

// server/handlers.ts
function getInitials(name) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "U";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}
function mapUserSummary(row, isOnlineFn) {
  const id = String(row.id);
  return {
    id,
    name: String(row.name),
    email: String(row.email || ""),
    roleTitle: String(row.role_title || "Team Member"),
    department: String(row.department || "Product"),
    avatarColor: String(row.avatar_color || "#0B5CFF"),
    avatarUrl: row.avatar_url ? String(row.avatar_url) : null,
    initials: String(row.initials || getInitials(String(row.name))),
    isOnline: isOnlineFn(id)
  };
}
function getUserFromToken(token, isOnlineFn = () => false) {
  if (!token || typeof token !== "string") return null;
  const tokenHash = hashToken(token);
  const row = db.prepare(
    `SELECT u.*
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > datetime('now')`
  ).get(tokenHash);
  if (!row) return null;
  return {
    ...mapUserSummary(row, isOnlineFn),
    personalMeetingId: String(row.personal_meeting_id),
    theme: row.theme === "dark" ? "dark" : "light",
    defaultMuted: Boolean(row.default_muted),
    defaultVideoOff: Boolean(row.default_video_off),
    mirrorVideo: Boolean(row.mirror_video),
    hdVideo: Boolean(row.hd_video),
    backgroundBlur: Boolean(row.background_blur)
  };
}
function requireUser(token, isOnlineFn) {
  const user = getUserFromToken(token, isOnlineFn);
  if (!user) throw new Error("Please sign in to continue.");
  return user;
}
function mapMeetingRow(row) {
  return {
    id: String(row.id),
    code: String(row.code),
    passcode: String(row.passcode),
    title: String(row.title),
    description: String(row.description || ""),
    hostId: String(row.host_id),
    hostName: String(row.host_name || "Host"),
    hostAvatarUrl: row.host_avatar_url ? String(row.host_avatar_url) : null,
    hostInitials: String(row.host_initials || "H"),
    hostColor: String(row.host_color || "#0B5CFF"),
    startTime: String(row.start_time),
    durationMin: Number(row.duration_min || 30),
    recurrence: ["none", "daily", "weekly"].includes(String(row.recurrence)) ? String(row.recurrence) : "none",
    status: ["scheduled", "live", "ended"].includes(String(row.status)) ? String(row.status) : "scheduled",
    waitingRoomEnabled: Boolean(row.waiting_room_enabled),
    allowChat: Boolean(row.allow_chat),
    isRecording: Boolean(row.is_recording),
    activeParticipantCount: Number(row.active_count || 0),
    isPersonalRoom: Boolean(row.is_personal_room),
    createdAt: String(row.created_at)
  };
}
function listMeetings() {
  const rows = db.prepare(
    `SELECT m.*,
              u.name AS host_name, u.avatar_url AS host_avatar_url, u.initials AS host_initials, u.avatar_color AS host_color,
              (SELECT COUNT(*) FROM meeting_participants mp WHERE mp.meeting_id = m.id AND mp.in_waiting_room = 0) AS active_count
       FROM meetings m
       JOIN users u ON u.id = m.host_id
       ORDER BY CASE WHEN m.status = 'live' THEN 0 WHEN m.status = 'scheduled' THEN 1 ELSE 2 END, m.start_time ASC`
  ).all();
  return rows.map(mapMeetingRow);
}
function getMeetingById(meetingId) {
  const row = db.prepare(
    `SELECT m.*,
              u.name AS host_name, u.avatar_url AS host_avatar_url, u.initials AS host_initials, u.avatar_color AS host_color,
              (SELECT COUNT(*) FROM meeting_participants mp WHERE mp.meeting_id = m.id AND mp.in_waiting_room = 0) AS active_count
       FROM meetings m
       JOIN users u ON u.id = m.host_id
       WHERE m.id = ?`
  ).get(meetingId);
  return row ? mapMeetingRow(row) : null;
}
function listContacts(viewerId, isOnlineFn) {
  const rows = db.prepare(
    `SELECT id, name, email, role_title, department, avatar_color, avatar_url, initials
       FROM users
       WHERE id != ?
       ORDER BY name ASC`
  ).all(viewerId);
  return rows.map((r) => mapUserSummary(r, isOnlineFn));
}
function mapRecordingRow(row) {
  let actionItems = [];
  let transcript = [];
  try {
    actionItems = JSON.parse(String(row.action_items_json || "[]"));
  } catch {
    actionItems = [];
  }
  try {
    transcript = JSON.parse(String(row.transcript_json || "[]"));
  } catch {
    transcript = [];
  }
  return {
    id: String(row.id),
    meetingId: row.meeting_id ? String(row.meeting_id) : null,
    title: String(row.title),
    hostName: String(row.host_name),
    recordedAt: String(row.recorded_at),
    durationSec: Number(row.duration_sec || 0),
    fileSizeMb: Number(row.file_size_mb || 0),
    participantsCount: Number(row.participants_count || 1),
    thumbnailUrl: row.thumbnail_url ? String(row.thumbnail_url) : null,
    summary: String(row.summary || ""),
    actionItems,
    transcript
  };
}
function listRecordings() {
  const rows = db.prepare("SELECT * FROM recordings ORDER BY recorded_at DESC").all();
  return rows.map(mapRecordingRow);
}
function getParticipants(meetingId) {
  const rows = db.prepare(
    `SELECT mp.*, u.name, u.role_title, u.avatar_color, u.avatar_url, u.initials
       FROM meeting_participants mp
       JOIN users u ON u.id = mp.user_id
       WHERE mp.meeting_id = ?
       ORDER BY mp.in_waiting_room ASC, mp.is_host DESC, mp.is_speaking DESC, mp.joined_at ASC`
  ).all(meetingId);
  return rows.map((r) => ({
    userId: String(r.user_id),
    name: String(r.name),
    roleTitle: String(r.role_title || "Participant"),
    avatarColor: String(r.avatar_color || "#0B5CFF"),
    avatarUrl: r.avatar_url ? String(r.avatar_url) : null,
    initials: String(r.initials || "U"),
    isHost: Boolean(r.is_host),
    isCoHost: Boolean(r.is_co_host),
    isMuted: Boolean(r.is_muted),
    isVideoOff: Boolean(r.is_video_off),
    handRaised: Boolean(r.hand_raised),
    isScreenSharing: Boolean(r.is_screen_sharing),
    isSpeaking: Boolean(r.is_speaking),
    inWaitingRoom: Boolean(r.in_waiting_room),
    joinedAt: String(r.joined_at)
  }));
}
function getMessages(meetingId) {
  const rows = db.prepare(
    `SELECT mm.*, u.name AS sender_name, u.avatar_color AS sender_color, u.initials AS sender_initials,
              ru.name AS recipient_name
       FROM meeting_messages mm
       JOIN users u ON u.id = mm.sender_id
       LEFT JOIN users ru ON ru.id = mm.recipient_id
       WHERE mm.meeting_id = ?
       ORDER BY mm.created_at ASC`
  ).all(meetingId);
  return rows.map((r) => {
    let reactions = [];
    try {
      reactions = JSON.parse(String(r.reactions_json || "[]"));
    } catch {
      reactions = [];
    }
    return {
      id: String(r.id),
      meetingId: String(r.meeting_id),
      senderId: String(r.sender_id),
      senderName: String(r.sender_name),
      senderColor: String(r.sender_color || "#0B5CFF"),
      senderInitials: String(r.sender_initials || "U"),
      recipientId: r.recipient_id ? String(r.recipient_id) : null,
      recipientName: r.recipient_name ? String(r.recipient_name) : null,
      body: String(r.body),
      reactions,
      createdAt: String(r.created_at)
    };
  });
}
function getPolls(meetingId) {
  const rows = db.prepare(
    `SELECT mp.*, u.name AS created_by_name
       FROM meeting_polls mp
       JOIN users u ON u.id = mp.created_by_id
       WHERE mp.meeting_id = ?
       ORDER BY mp.created_at DESC`
  ).all(meetingId);
  return rows.map((r) => {
    let options = [];
    try {
      options = JSON.parse(String(r.options_json || "[]"));
    } catch {
      options = [];
    }
    return {
      id: String(r.id),
      meetingId: String(r.meeting_id),
      question: String(r.question),
      allowMultiple: Boolean(r.allow_multiple),
      isClosed: Boolean(r.is_closed),
      createdById: String(r.created_by_id),
      createdByName: String(r.created_by_name),
      options,
      createdAt: String(r.created_at)
    };
  });
}
function getStrokes(meetingId) {
  const rows = db.prepare("SELECT * FROM whiteboard_strokes WHERE meeting_id = ? ORDER BY created_at ASC").all(meetingId);
  return rows.map((r) => {
    let points = [];
    try {
      points = JSON.parse(String(r.points_json || "[]"));
    } catch {
      points = [];
    }
    return {
      id: String(r.id),
      meetingId: String(r.meeting_id),
      authorId: String(r.author_id),
      authorName: String(r.author_name),
      tool: ["pen", "highlighter", "eraser"].includes(String(r.tool)) ? String(r.tool) : "pen",
      color: String(r.color || "#0B5CFF"),
      width: Number(r.width || 3),
      points,
      createdAt: String(r.created_at)
    };
  });
}
function getMeetingDetail(meetingId) {
  const meeting = getMeetingById(meetingId);
  if (!meeting) throw new Error("Meeting not found.");
  return {
    meeting,
    participants: getParticipants(meetingId),
    messages: getMessages(meetingId),
    polls: getPolls(meetingId),
    strokes: getStrokes(meetingId)
  };
}
function buildAuthPayload(userId, token, isOnlineFn) {
  return {
    token,
    user: getUserFromToken(token, isOnlineFn),
    meetings: listMeetings(),
    contacts: listContacts(userId, isOnlineFn),
    recordings: listRecordings()
  };
}
function normalizeCodeDigits(raw) {
  return raw.replace(/\D/g, "");
}
function dispatchRpc(req, broadcast2, isOnlineFn = () => false) {
  const start2 = performance.now();
  const params = req.params ?? {};
  try {
    let data;
    switch (req.method) {
      case "auth.demo": {
        const row = db.prepare("SELECT id FROM users WHERE id = ?").get("u_demo");
        if (!row) throw new Error("Demo account unavailable.");
        const token = createSessionToken(row.id);
        data = buildAuthPayload(row.id, token, isOnlineFn);
        break;
      }
      case "auth.register": {
        const name = String(params.name ?? "").trim();
        const email = String(params.email ?? "").trim().toLowerCase();
        const password = String(params.password ?? "");
        const roleTitle = String(params.roleTitle ?? "Team Member").trim().slice(0, 60) || "Team Member";
        if (name.length < 2 || name.length > 60) throw new Error("Name must be 2 to 60 characters.");
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Enter a valid email address.");
        if (password.length < 6) throw new Error("Password must be at least 6 characters.");
        if (db.prepare("SELECT id FROM users WHERE email = ?").get(email)) {
          throw new Error("An account with that email already exists.");
        }
        const id = `u_${crypto2.randomUUID().slice(0, 12)}`;
        const palette = ["#0B5CFF", "#0F766E", "#D97706", "#4F46E5", "#334155", "#BE123C"];
        const color = palette[Math.floor(Math.random() * palette.length)];
        const pmi = generateMeetingCode();
        db.prepare(
          `INSERT INTO users (id, name, email, password_hash, role_title, department, avatar_color, initials, personal_meeting_id)
           VALUES (?, ?, ?, ?, ?, 'Product', ?, ?, ?)`
        ).run(id, name, email, hashPassword(password), roleTitle, color, getInitials(name), pmi);
        const token = createSessionToken(id);
        data = buildAuthPayload(id, token, isOnlineFn);
        break;
      }
      case "auth.login": {
        const email = String(params.email ?? "").trim().toLowerCase();
        const password = String(params.password ?? "");
        const row = db.prepare("SELECT id, password_hash FROM users WHERE LOWER(email) = ?").get(email);
        if (!row || !verifyPassword(password, row.password_hash)) {
          throw new Error("Incorrect email or password.");
        }
        const token = createSessionToken(row.id);
        data = buildAuthPayload(row.id, token, isOnlineFn);
        break;
      }
      case "auth.logout": {
        if (req.token) {
          db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(req.token));
        }
        data = { ok: true };
        break;
      }
      case "users.updateProfile": {
        const user = requireUser(req.token, isOnlineFn);
        const name = String(params.name ?? user.name).trim().slice(0, 60);
        const roleTitle = String(params.roleTitle ?? user.roleTitle).trim().slice(0, 60);
        const department = String(params.department ?? user.department).trim().slice(0, 60);
        const theme = params.theme === "dark" ? "dark" : params.theme === "light" ? "light" : user.theme;
        const defaultMuted = typeof params.defaultMuted === "boolean" ? params.defaultMuted ? 1 : 0 : user.defaultMuted ? 1 : 0;
        const defaultVideoOff = typeof params.defaultVideoOff === "boolean" ? params.defaultVideoOff ? 1 : 0 : user.defaultVideoOff ? 1 : 0;
        const mirrorVideo = typeof params.mirrorVideo === "boolean" ? params.mirrorVideo ? 1 : 0 : user.mirrorVideo ? 1 : 0;
        const hdVideo = typeof params.hdVideo === "boolean" ? params.hdVideo ? 1 : 0 : user.hdVideo ? 1 : 0;
        const backgroundBlur = typeof params.backgroundBlur === "boolean" ? params.backgroundBlur ? 1 : 0 : user.backgroundBlur ? 1 : 0;
        if (name.length < 2) throw new Error("Name must be at least 2 characters.");
        db.prepare(
          `UPDATE users SET name = ?, initials = ?, role_title = ?, department = ?, theme = ?,
           default_muted = ?, default_video_off = ?, mirror_video = ?, hd_video = ?, background_blur = ?
           WHERE id = ?`
        ).run(
          name,
          getInitials(name),
          roleTitle,
          department,
          theme,
          defaultMuted,
          defaultVideoOff,
          mirrorVideo,
          hdVideo,
          backgroundBlur,
          user.id
        );
        data = getUserFromToken(req.token, isOnlineFn);
        break;
      }
      case "meetings.list": {
        requireUser(req.token, isOnlineFn);
        data = listMeetings();
        break;
      }
      case "meetings.create": {
        const user = requireUser(req.token, isOnlineFn);
        const title = String(params.title ?? "").trim().slice(0, 90);
        if (title.length < 2) throw new Error("Enter a meeting topic.");
        const description = String(params.description ?? "").trim().slice(0, 400);
        const startRaw = String(params.startTime ?? new Date(Date.now() + 30 * 6e4).toISOString());
        const startDate = new Date(startRaw);
        const startTime = Number.isNaN(startDate.getTime()) ? new Date(Date.now() + 30 * 6e4).toISOString() : startDate.toISOString();
        const durationMin = Math.max(15, Math.min(480, Math.round(Number(params.durationMin) || 30)));
        const recRaw = String(params.recurrence ?? "none");
        const recurrence = recRaw === "daily" || recRaw === "weekly" ? recRaw : "none";
        const waitingRoomEnabled = Boolean(params.waitingRoomEnabled);
        const passcodeInput = String(params.passcode ?? "").trim().slice(0, 12);
        const passcode = passcodeInput || generatePasscode();
        const startNow = Boolean(params.startNow);
        const id = `mt_${crypto2.randomUUID().slice(0, 12)}`;
        const code = generateMeetingCode();
        const status = startNow ? "live" : "scheduled";
        db.transaction(() => {
          db.prepare(
            `INSERT INTO meetings (id, code, passcode, title, description, host_id, start_time, duration_min, recurrence, status, waiting_room_enabled, allow_chat, is_recording, is_personal_room)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, 0)`
          ).run(
            id,
            code,
            passcode,
            title,
            description,
            user.id,
            startNow ? (/* @__PURE__ */ new Date()).toISOString() : startTime,
            durationMin,
            recurrence,
            status,
            waitingRoomEnabled ? 1 : 0
          );
          syncMeetingFts(id);
        })();
        const meeting = getMeetingById(id);
        broadcast2({ event: "meeting_created", payload: { meeting } });
        data = meeting;
        break;
      }
      case "meetings.delete": {
        const user = requireUser(req.token, isOnlineFn);
        const meetingId = String(params.meetingId ?? "");
        const existing = db.prepare("SELECT id, host_id, is_personal_room FROM meetings WHERE id = ?").get(meetingId);
        if (!existing) throw new Error("Meeting not found.");
        if (existing.is_personal_room) throw new Error("Personal Meeting Room cannot be deleted.");
        if (existing.host_id !== user.id) throw new Error("Only the host can delete this meeting.");
        db.transaction(() => {
          db.prepare("DELETE FROM meetings WHERE id = ?").run(meetingId);
          db.prepare("DELETE FROM meetings_fts WHERE meeting_id = ?").run(meetingId);
        })();
        broadcast2({ event: "meeting_deleted", payload: { meetingId } });
        data = { deleted: true, meetingId };
        break;
      }
      case "meetings.findByCode": {
        requireUser(req.token, isOnlineFn);
        const digits = normalizeCodeDigits(String(params.code ?? ""));
        if (digits.length < 6) throw new Error("Enter a valid Meeting ID.");
        const rows = db.prepare("SELECT id, code FROM meetings").all();
        const match = rows.find((r) => normalizeCodeDigits(r.code) === digits);
        if (!match) throw new Error("No meeting found with that Meeting ID.");
        data = getMeetingById(match.id);
        break;
      }
      case "meetings.join": {
        const user = requireUser(req.token, isOnlineFn);
        const meetingId = String(params.meetingId ?? "");
        const meeting = getMeetingById(meetingId);
        if (!meeting) throw new Error("Meeting not found.");
        const muted = typeof params.isMuted === "boolean" ? params.isMuted ? 1 : 0 : user.defaultMuted ? 1 : 0;
        const videoOff = typeof params.isVideoOff === "boolean" ? params.isVideoOff ? 1 : 0 : user.defaultVideoOff ? 1 : 0;
        const isHost = meeting.hostId === user.id ? 1 : 0;
        db.transaction(() => {
          if (meeting.status !== "live") {
            db.prepare("UPDATE meetings SET status = 'live' WHERE id = ?").run(meetingId);
          }
          db.prepare(
            `INSERT INTO meeting_participants (meeting_id, user_id, is_host, is_co_host, is_muted, is_video_off, hand_raised, is_screen_sharing, is_speaking, in_waiting_room, joined_at)
             VALUES (?, ?, ?, 0, ?, ?, 0, 0, 0, 0, datetime('now'))
             ON CONFLICT(meeting_id, user_id) DO UPDATE SET
               is_muted = excluded.is_muted,
               is_video_off = excluded.is_video_off,
               in_waiting_room = 0`
          ).run(meetingId, user.id, isHost, muted, videoOff);
        })();
        const detail = getMeetingDetail(meetingId);
        const selfPart = detail.participants.find((p) => p.userId === user.id);
        broadcast2({
          event: "room_participant_joined",
          roomMeetingId: meetingId,
          payload: { meetingId, participant: selfPart }
        });
        broadcast2({
          event: "meeting_updated",
          payload: { meeting: detail.meeting }
        });
        data = detail;
        break;
      }
      case "meetings.leave": {
        const user = requireUser(req.token, isOnlineFn);
        const meetingId = String(params.meetingId ?? "");
        db.prepare("DELETE FROM meeting_participants WHERE meeting_id = ? AND user_id = ?").run(meetingId, user.id);
        const updatedMeeting = getMeetingById(meetingId);
        broadcast2({
          event: "room_participant_left",
          roomMeetingId: meetingId,
          payload: { meetingId, userId: user.id }
        });
        if (updatedMeeting) {
          broadcast2({ event: "meeting_updated", payload: { meeting: updatedMeeting } });
        }
        data = { left: true, meetingId };
        break;
      }
      case "meetings.end": {
        const user = requireUser(req.token, isOnlineFn);
        const meetingId = String(params.meetingId ?? "");
        const existing = getMeetingById(meetingId);
        if (!existing) throw new Error("Meeting not found.");
        if (existing.hostId !== user.id) throw new Error("Only the host can end the meeting for everyone.");
        db.transaction(() => {
          db.prepare("UPDATE meetings SET status = 'scheduled', is_recording = 0 WHERE id = ?").run(meetingId);
          db.prepare("DELETE FROM meeting_participants WHERE meeting_id = ?").run(meetingId);
        })();
        const updatedMeeting = getMeetingById(meetingId);
        broadcast2({ event: "room_ended", roomMeetingId: meetingId, payload: { meetingId } });
        broadcast2({ event: "meeting_updated", payload: { meeting: updatedMeeting } });
        data = updatedMeeting;
        break;
      }
      case "room.updateState": {
        const user = requireUser(req.token, isOnlineFn);
        const meetingId = String(params.meetingId ?? "");
        const targetUserId = String(params.targetUserId ?? user.id);
        const current = db.prepare("SELECT * FROM meeting_participants WHERE meeting_id = ? AND user_id = ?").get(meetingId, targetUserId);
        if (!current) throw new Error("Participant not in meeting.");
        const meeting = getMeetingById(meetingId);
        if (!meeting) throw new Error("Meeting not found.");
        if (targetUserId !== user.id && meeting.hostId !== user.id) {
          throw new Error("Only the host can manage other participants.");
        }
        const isMuted = typeof params.isMuted === "boolean" ? params.isMuted ? 1 : 0 : Number(current.is_muted);
        const isVideoOff = typeof params.isVideoOff === "boolean" ? params.isVideoOff ? 1 : 0 : Number(current.is_video_off);
        const handRaised = typeof params.handRaised === "boolean" ? params.handRaised ? 1 : 0 : Number(current.hand_raised);
        const isScreenSharing = typeof params.isScreenSharing === "boolean" ? params.isScreenSharing ? 1 : 0 : Number(current.is_screen_sharing);
        const isSpeaking = typeof params.isSpeaking === "boolean" ? params.isSpeaking ? 1 : 0 : Number(current.is_speaking);
        const inWaitingRoom = typeof params.inWaitingRoom === "boolean" ? params.inWaitingRoom ? 1 : 0 : Number(current.in_waiting_room);
        db.prepare(
          `UPDATE meeting_participants
           SET is_muted = ?, is_video_off = ?, hand_raised = ?, is_screen_sharing = ?, is_speaking = ?, in_waiting_room = ?
           WHERE meeting_id = ? AND user_id = ?`
        ).run(isMuted, isVideoOff, handRaised, isScreenSharing, isSpeaking, inWaitingRoom, meetingId, targetUserId);
        const participant = getParticipants(meetingId).find((p) => p.userId === targetUserId);
        broadcast2({
          event: "room_participant_updated",
          roomMeetingId: meetingId,
          payload: { meetingId, participant }
        });
        data = participant;
        break;
      }
      case "room.muteAll": {
        const user = requireUser(req.token, isOnlineFn);
        const meetingId = String(params.meetingId ?? "");
        const meeting = getMeetingById(meetingId);
        if (!meeting) throw new Error("Meeting not found.");
        if (meeting.hostId !== user.id) throw new Error("Only the host can mute everyone.");
        db.prepare(
          "UPDATE meeting_participants SET is_muted = 1, is_speaking = 0 WHERE meeting_id = ? AND user_id != ?"
        ).run(meetingId, user.id);
        const participants = getParticipants(meetingId);
        for (const p of participants) {
          broadcast2({
            event: "room_participant_updated",
            roomMeetingId: meetingId,
            payload: { meetingId, participant: p }
          });
        }
        data = participants;
        break;
      }
      case "room.toggleRecording": {
        const user = requireUser(req.token, isOnlineFn);
        const meetingId = String(params.meetingId ?? "");
        const meeting = getMeetingById(meetingId);
        if (!meeting) throw new Error("Meeting not found.");
        const nextRec = typeof params.isRecording === "boolean" ? params.isRecording ? 1 : 0 : meeting.isRecording ? 0 : 1;
        db.prepare("UPDATE meetings SET is_recording = ? WHERE id = ?").run(nextRec, meetingId);
        const updated = getMeetingById(meetingId);
        broadcast2({
          event: "room_recording_updated",
          roomMeetingId: meetingId,
          payload: { meetingId, isRecording: Boolean(nextRec), triggeredBy: user.name }
        });
        broadcast2({ event: "meeting_updated", payload: { meeting: updated } });
        data = updated;
        break;
      }
      case "room.sendMessage": {
        const user = requireUser(req.token, isOnlineFn);
        const meetingId = String(params.meetingId ?? "");
        const body = String(params.body ?? "").trim().slice(0, 2e3);
        const recipientId = params.recipientId ? String(params.recipientId) : null;
        if (!body) throw new Error("Type a message first.");
        const id = `mm_${crypto2.randomUUID().slice(0, 12)}`;
        const now = (/* @__PURE__ */ new Date()).toISOString();
        db.prepare(
          `INSERT INTO meeting_messages (id, meeting_id, sender_id, recipient_id, body, reactions_json, created_at)
           VALUES (?, ?, ?, ?, ?, '[]', ?)`
        ).run(id, meetingId, user.id, recipientId, body, now);
        const message = getMessages(meetingId).find((m) => m.id === id);
        broadcast2({
          event: "room_message_created",
          roomMeetingId: meetingId,
          payload: { meetingId, message }
        });
        data = message;
        break;
      }
      case "room.reactMessage": {
        const user = requireUser(req.token, isOnlineFn);
        const messageId = String(params.messageId ?? "");
        const emoji = String(params.emoji ?? "\u{1F44D}").slice(0, 8);
        const row = db.prepare("SELECT id, meeting_id, reactions_json FROM meeting_messages WHERE id = ?").get(messageId);
        if (!row) throw new Error("Message not found.");
        let reactions = JSON.parse(row.reactions_json || "[]");
        const idx = reactions.findIndex((r) => r.emoji === emoji && r.userId === user.id);
        if (idx >= 0) reactions.splice(idx, 1);
        else reactions.push({ emoji, userId: user.id });
        db.prepare("UPDATE meeting_messages SET reactions_json = ? WHERE id = ?").run(JSON.stringify(reactions), messageId);
        broadcast2({
          event: "room_message_reacted",
          roomMeetingId: row.meeting_id,
          payload: { meetingId: row.meeting_id, messageId, reactions }
        });
        data = { messageId, reactions };
        break;
      }
      case "room.sendReaction": {
        const user = requireUser(req.token, isOnlineFn);
        const meetingId = String(params.meetingId ?? "");
        const emoji = String(params.emoji ?? "\u{1F44D}").slice(0, 8);
        const reactionPayload = {
          id: crypto2.randomUUID().slice(0, 10),
          meetingId,
          userId: user.id,
          userName: user.name,
          emoji
        };
        broadcast2({ event: "room_reaction", roomMeetingId: meetingId, payload: reactionPayload });
        data = reactionPayload;
        break;
      }
      case "room.createPoll": {
        const user = requireUser(req.token, isOnlineFn);
        const meetingId = String(params.meetingId ?? "");
        const question = String(params.question ?? "").trim().slice(0, 200);
        const rawOptions = Array.isArray(params.options) ? params.options : [];
        const options = rawOptions.map((opt, idx) => ({
          id: `po_${idx + 1}_${crypto2.randomBytes(2).toString("hex")}`,
          label: String(opt ?? "").trim().slice(0, 100),
          voterIds: []
        })).filter((o) => o.label.length > 0).slice(0, 6);
        if (!question || options.length < 2) throw new Error("Enter a question and at least 2 options.");
        const id = `poll_${crypto2.randomUUID().slice(0, 12)}`;
        db.prepare(
          `INSERT INTO meeting_polls (id, meeting_id, question, allow_multiple, is_closed, created_by_id, options_json)
           VALUES (?, ?, ?, ?, 0, ?, ?)`
        ).run(id, meetingId, question, params.allowMultiple ? 1 : 0, user.id, JSON.stringify(options));
        const poll = getPolls(meetingId).find((p) => p.id === id);
        broadcast2({
          event: "room_poll_updated",
          roomMeetingId: meetingId,
          payload: { meetingId, poll }
        });
        data = poll;
        break;
      }
      case "room.votePoll": {
        const user = requireUser(req.token, isOnlineFn);
        const pollId = String(params.pollId ?? "");
        const optionId = String(params.optionId ?? "");
        const row = db.prepare("SELECT * FROM meeting_polls WHERE id = ?").get(pollId);
        if (!row) throw new Error("Poll not found.");
        if (Boolean(row.is_closed)) throw new Error("This poll is closed.");
        const allowMultiple = Boolean(row.allow_multiple);
        const options = JSON.parse(String(row.options_json || "[]"));
        for (const opt of options) {
          if (opt.id === optionId) {
            if (opt.voterIds.includes(user.id)) {
              opt.voterIds = opt.voterIds.filter((id) => id !== user.id);
            } else {
              opt.voterIds = [...opt.voterIds, user.id];
            }
          } else if (!allowMultiple) {
            opt.voterIds = opt.voterIds.filter((id) => id !== user.id);
          }
        }
        db.prepare("UPDATE meeting_polls SET options_json = ? WHERE id = ?").run(JSON.stringify(options), pollId);
        const meetingId = String(row.meeting_id);
        const poll = getPolls(meetingId).find((p) => p.id === pollId);
        broadcast2({
          event: "room_poll_updated",
          roomMeetingId: meetingId,
          payload: { meetingId, poll }
        });
        data = poll;
        break;
      }
      case "room.addStroke": {
        const user = requireUser(req.token, isOnlineFn);
        const meetingId = String(params.meetingId ?? "");
        const tool = ["pen", "highlighter", "eraser"].includes(String(params.tool)) ? String(params.tool) : "pen";
        const color = String(params.color ?? "#0B5CFF").slice(0, 16);
        const width = Math.max(1, Math.min(36, Number(params.width) || 3));
        const rawPoints = Array.isArray(params.points) ? params.points : [];
        const points = rawPoints.slice(0, 500).map((pt) => {
          const p = pt;
          return {
            x: Math.max(0, Math.min(1, Number(p.x) || 0)),
            y: Math.max(0, Math.min(1, Number(p.y) || 0))
          };
        });
        if (points.length === 0) throw new Error("Empty stroke.");
        const id = `ws_${crypto2.randomUUID().slice(0, 12)}`;
        const now = (/* @__PURE__ */ new Date()).toISOString();
        db.prepare(
          `INSERT INTO whiteboard_strokes (id, meeting_id, author_id, author_name, tool, color, width, points_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(id, meetingId, user.id, user.name, tool, color, width, JSON.stringify(points), now);
        const stroke = {
          id,
          meetingId,
          authorId: user.id,
          authorName: user.name,
          tool,
          color,
          width,
          points,
          createdAt: now
        };
        broadcast2({
          event: "room_stroke_added",
          roomMeetingId: meetingId,
          payload: { meetingId, stroke }
        });
        data = stroke;
        break;
      }
      case "room.clearBoard": {
        requireUser(req.token, isOnlineFn);
        const meetingId = String(params.meetingId ?? "");
        db.prepare("DELETE FROM whiteboard_strokes WHERE meeting_id = ?").run(meetingId);
        broadcast2({ event: "room_board_cleared", roomMeetingId: meetingId, payload: { meetingId } });
        data = { cleared: true };
        break;
      }
      case "webrtc.signal": {
        const user = requireUser(req.token, isOnlineFn);
        const meetingId = String(params.meetingId ?? "");
        const targetUserId = String(params.targetUserId ?? "");
        if (!targetUserId) throw new Error("Target peer missing.");
        broadcast2({
          event: "webrtc_signal",
          roomMeetingId: meetingId,
          targetUserIds: [targetUserId],
          payload: {
            meetingId,
            fromUserId: user.id,
            signal: params.signal ?? null
          }
        });
        data = { relayed: true };
        break;
      }
      case "recordings.list": {
        requireUser(req.token, isOnlineFn);
        data = listRecordings();
        break;
      }
      case "contacts.list": {
        const user = requireUser(req.token, isOnlineFn);
        data = listContacts(user.id, isOnlineFn);
        break;
      }
      case "search.global": {
        const user = requireUser(req.token, isOnlineFn);
        const rawQuery = String(params.query ?? "").trim();
        if (!rawQuery) {
          data = { meetings: [], recordings: [], contacts: [], latencyMs: 0 };
          break;
        }
        const safeFts = rawQuery.replace(/[^\p{L}\p{N}\s]/gu, " ").trim().split(/\s+/).filter(Boolean).map((t) => `"${t}"*`).join(" ");
        const meetingsMap = /* @__PURE__ */ new Map();
        const recordingsMap = /* @__PURE__ */ new Map();
        if (safeFts) {
          try {
            const mHits = db.prepare("SELECT meeting_id FROM meetings_fts WHERE meetings_fts MATCH ? LIMIT 20").all(safeFts);
            for (const h of mHits) {
              const m = getMeetingById(h.meeting_id);
              if (m) meetingsMap.set(m.id, m);
            }
          } catch {
          }
          try {
            const rHits = db.prepare("SELECT recording_id FROM recordings_fts WHERE recordings_fts MATCH ? LIMIT 20").all(safeFts);
            for (const h of rHits) {
              const row = db.prepare("SELECT * FROM recordings WHERE id = ?").get(h.recording_id);
              if (row) recordingsMap.set(h.recording_id, mapRecordingRow(row));
            }
          } catch {
          }
        }
        const like = `%${rawQuery.toLowerCase()}%`;
        for (const m of listMeetings()) {
          if (m.title.toLowerCase().includes(rawQuery.toLowerCase()) || m.code.replace(/\s+/g, "").includes(normalizeCodeDigits(rawQuery) || "___")) {
            meetingsMap.set(m.id, m);
          }
        }
        const recRows = db.prepare("SELECT * FROM recordings WHERE LOWER(title) LIKE ? OR LOWER(summary) LIKE ? LIMIT 10").all(like, like);
        for (const r of recRows) recordingsMap.set(String(r.id), mapRecordingRow(r));
        const contacts = listContacts(user.id, isOnlineFn).filter(
          (c) => c.name.toLowerCase().includes(rawQuery.toLowerCase()) || c.roleTitle.toLowerCase().includes(rawQuery.toLowerCase()) || c.department.toLowerCase().includes(rawQuery.toLowerCase()) || c.email.toLowerCase().includes(rawQuery.toLowerCase())
        );
        data = {
          meetings: [...meetingsMap.values()],
          recordings: [...recordingsMap.values()],
          contacts,
          latencyMs: Math.round((performance.now() - start2) * 100) / 100
        };
        break;
      }
      default:
        throw new Error(`Unknown RPC method: ${req.method}`);
    }
    return {
      id: req.id,
      ok: true,
      data,
      ms: Math.round((performance.now() - start2) * 100) / 100
    };
  } catch (err) {
    return {
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : "Unexpected server error.",
      ms: Math.round((performance.now() - start2) * 100) / 100
    };
  }
}

// server.ts
var PORT = Number(process.env.PORT) || 3e3;
var app = express();
app.disable("x-powered-by");
app.use(compression());
app.use(express.json({ limit: "2mb" }));
app.use(express.raw({ type: "application/msgpack", limit: "2mb" }));
var clients = /* @__PURE__ */ new Map();
function isUserOnline(userId) {
  for (const [ws, state] of clients.entries()) {
    if (state.userId === userId && ws.readyState === WebSocket.OPEN) return true;
  }
  return false;
}
function broadcast(event) {
  if (clients.size === 0) return;
  const { targetUserIds, roomMeetingId, ...publicEvent } = event;
  const packed = encode(publicEvent);
  const targets = targetUserIds ? new Set(targetUserIds) : null;
  for (const [ws, state] of clients.entries()) {
    if (ws.readyState !== WebSocket.OPEN) continue;
    if (roomMeetingId && state.meetingId !== roomMeetingId) continue;
    if (targets && (!state.userId || !targets.has(state.userId))) continue;
    ws.send(packed);
  }
}
function broadcastPresence(userId) {
  if (!userId) return;
  broadcast({
    event: "presence",
    payload: { userId, isOnline: isUserOnline(userId) }
  });
}
app.get("/api/health", (_req, res) => {
  const journalMode = String(db.pragma("journal_mode", { simple: true }));
  res.json({ ok: true, engine: "sqlite", journalMode, wsClients: clients.size });
});
app.post("/api/rpc", (req, res) => {
  const contentType = req.headers["content-type"] || "";
  const authHeader = req.headers.authorization;
  const bearerToken = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;
  let rpcReq;
  try {
    if (contentType.includes("application/msgpack") && Buffer.isBuffer(req.body)) {
      rpcReq = decode(req.body);
    } else {
      rpcReq = req.body;
    }
  } catch {
    res.status(400).json({ id: 0, ok: false, error: "Malformed RPC payload." });
    return;
  }
  const response = dispatchRpc(
    {
      id: Number(rpcReq?.id) || 0,
      method: String(rpcReq?.method ?? ""),
      params: rpcReq?.params ?? {},
      token: bearerToken ?? rpcReq?.token ?? null
    },
    broadcast,
    isUserOnline
  );
  if (req.headers.accept?.includes("application/msgpack")) {
    res.setHeader("Content-Type", "application/msgpack");
    res.send(Buffer.from(encode(response)));
    return;
  }
  res.json(response);
});
var server = http.createServer(app);
var wss = new WebSocketServer({ server, path: "/ws" });
wss.on("connection", (ws) => {
  clients.set(ws, { userId: null, meetingId: null });
  ws.on("message", (raw, isBinary) => {
    try {
      let rpcReq;
      if (isBinary) {
        const buf = raw instanceof Buffer ? raw : Buffer.from(raw);
        rpcReq = decode(buf);
      } else {
        rpcReq = JSON.parse(raw.toString());
      }
      const state = clients.get(ws) ?? { userId: null, meetingId: null };
      if (rpcReq.method === "auth.bind") {
        const prev = state.userId;
        const user = getUserFromToken(rpcReq.token, isUserOnline);
        state.userId = user?.id ?? null;
        clients.set(ws, state);
        if (prev !== state.userId) {
          broadcastPresence(prev);
          broadcastPresence(state.userId);
        }
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(encode({ id: rpcReq.id, ok: true, data: { bound: Boolean(user) } }));
        }
        return;
      }
      if (rpcReq.token) {
        const user = getUserFromToken(rpcReq.token, isUserOnline);
        if (user && state.userId !== user.id) {
          state.userId = user.id;
          clients.set(ws, state);
          broadcastPresence(user.id);
        }
      }
      const response = dispatchRpc(rpcReq, broadcast, isUserOnline);
      if (response.ok) {
        if (rpcReq.method === "meetings.join") {
          const meetingId = String(rpcReq.params?.meetingId ?? "");
          state.meetingId = meetingId || null;
          clients.set(ws, state);
        } else if (rpcReq.method === "meetings.leave" || rpcReq.method === "meetings.end") {
          state.meetingId = null;
          clients.set(ws, state);
        } else if (rpcReq.method === "auth.demo" || rpcReq.method === "auth.login" || rpcReq.method === "auth.register") {
          const data = response.data;
          if (data?.user?.id) {
            const prev = state.userId;
            state.userId = data.user.id;
            clients.set(ws, state);
            if (prev !== data.user.id) {
              broadcastPresence(prev);
              broadcastPresence(data.user.id);
            }
          }
        } else if (rpcReq.method === "auth.logout") {
          const prev = state.userId;
          state.userId = null;
          state.meetingId = null;
          clients.set(ws, state);
          broadcastPresence(prev);
        }
      }
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(encode(response));
      }
    } catch {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(encode({ id: 0, ok: false, error: "Invalid binary RPC frame." }));
      }
    }
  });
  const handleClose = () => {
    const state = clients.get(ws);
    clients.delete(ws);
    if (state?.userId) broadcastPresence(state.userId);
  };
  ws.on("close", handleClose);
  ws.on("error", handleClose);
});
async function start() {
  const isProd = process.env.NODE_ENV === "production";
  if (!isProd) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path2.resolve(process.cwd(), "dist");
    if (fs2.existsSync(distDir)) {
      app.use(
        express.static(distDir, {
          maxAge: "1y",
          immutable: true,
          index: false
        })
      );
      app.get("*", (_req, res) => {
        res.sendFile(path2.join(distDir, "index.html"));
      });
    }
  }
  server.listen(PORT, "0.0.0.0", () => {
    console.log(`OpenZoom server running on http://localhost:${PORT} (SQLite WAL + WS Binary RPC)`);
  });
}
start().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
