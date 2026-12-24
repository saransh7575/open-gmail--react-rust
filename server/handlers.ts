import crypto from 'crypto';
import {
  createSessionToken,
  db,
  generateMeetingCode,
  generatePasscode,
  hashPassword,
  hashToken,
  syncMeetingFts,
  verifyPassword,
} from './db.ts';
import type {
  AuthPayload,
  MeetingDetail,
  MeetingItem,
  MeetingMessage,
  MeetingParticipant,
  MeetingPoll,
  MeetingPollOption,
  MeetingStatus,
  RecurrenceType,
  RecordingItem,
  RpcEvent,
  RpcRequest,
  RpcResponse,
  TranscriptLine,
  UserSession,
  UserSummary,
  WhiteboardStroke,
} from '../shared/types.ts';

export type BroadcastFn = (event: RpcEvent) => void;
export type IsUserOnlineFn = (userId: string) => boolean;

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'U';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function mapUserSummary(row: Record<string, unknown>, isOnlineFn: IsUserOnlineFn): UserSummary {
  const id = String(row.id);
  return {
    id,
    name: String(row.name),
    email: String(row.email || ''),
    roleTitle: String(row.role_title || 'Team Member'),
    department: String(row.department || 'Product'),
    avatarColor: String(row.avatar_color || '#0B5CFF'),
    avatarUrl: row.avatar_url ? String(row.avatar_url) : null,
    initials: String(row.initials || getInitials(String(row.name))),
    isOnline: isOnlineFn(id),
  };
}

export function getUserFromToken(
  token: string | null | undefined,
  isOnlineFn: IsUserOnlineFn = () => false
): UserSession | null {
  if (!token || typeof token !== 'string') return null;
  const tokenHash = hashToken(token);
  const row = db
    .prepare(
      `SELECT u.*
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > datetime('now')`
    )
    .get(tokenHash) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    ...mapUserSummary(row, isOnlineFn),
    personalMeetingId: String(row.personal_meeting_id),
    theme: row.theme === 'dark' ? 'dark' : 'light',
    defaultMuted: Boolean(row.default_muted),
    defaultVideoOff: Boolean(row.default_video_off),
    mirrorVideo: Boolean(row.mirror_video),
    hdVideo: Boolean(row.hd_video),
    backgroundBlur: Boolean(row.background_blur),
  };
}

function requireUser(token: string | null | undefined, isOnlineFn: IsUserOnlineFn): UserSession {
  const user = getUserFromToken(token, isOnlineFn);
  if (!user) throw new Error('Please sign in to continue.');
  return user;
}

function mapMeetingRow(row: Record<string, unknown>): MeetingItem {
  return {
    id: String(row.id),
    code: String(row.code),
    passcode: String(row.passcode),
    title: String(row.title),
    description: String(row.description || ''),
    hostId: String(row.host_id),
    hostName: String(row.host_name || 'Host'),
    hostAvatarUrl: row.host_avatar_url ? String(row.host_avatar_url) : null,
    hostInitials: String(row.host_initials || 'H'),
    hostColor: String(row.host_color || '#0B5CFF'),
    startTime: String(row.start_time),
    durationMin: Number(row.duration_min || 30),
    recurrence: (['none', 'daily', 'weekly'].includes(String(row.recurrence))
      ? String(row.recurrence)
      : 'none') as RecurrenceType,
    status: (['scheduled', 'live', 'ended'].includes(String(row.status))
      ? String(row.status)
      : 'scheduled') as MeetingStatus,
    waitingRoomEnabled: Boolean(row.waiting_room_enabled),
    allowChat: Boolean(row.allow_chat),
    isRecording: Boolean(row.is_recording),
    activeParticipantCount: Number(row.active_count || 0),
    isPersonalRoom: Boolean(row.is_personal_room),
    createdAt: String(row.created_at),
  };
}

function listMeetings(): MeetingItem[] {
  const rows = db
    .prepare(
      `SELECT m.*,
              u.name AS host_name, u.avatar_url AS host_avatar_url, u.initials AS host_initials, u.avatar_color AS host_color,
              (SELECT COUNT(*) FROM meeting_participants mp WHERE mp.meeting_id = m.id AND mp.in_waiting_room = 0) AS active_count
       FROM meetings m
       JOIN users u ON u.id = m.host_id
       ORDER BY CASE WHEN m.status = 'live' THEN 0 WHEN m.status = 'scheduled' THEN 1 ELSE 2 END, m.start_time ASC`
    )
    .all() as Record<string, unknown>[];
  return rows.map(mapMeetingRow);
}

function getMeetingById(meetingId: string): MeetingItem | null {
  const row = db
    .prepare(
      `SELECT m.*,
              u.name AS host_name, u.avatar_url AS host_avatar_url, u.initials AS host_initials, u.avatar_color AS host_color,
              (SELECT COUNT(*) FROM meeting_participants mp WHERE mp.meeting_id = m.id AND mp.in_waiting_room = 0) AS active_count
       FROM meetings m
       JOIN users u ON u.id = m.host_id
       WHERE m.id = ?`
    )
    .get(meetingId) as Record<string, unknown> | undefined;
  return row ? mapMeetingRow(row) : null;
}

function listContacts(viewerId: string, isOnlineFn: IsUserOnlineFn): UserSummary[] {
  const rows = db
    .prepare(
      `SELECT id, name, email, role_title, department, avatar_color, avatar_url, initials
       FROM users
       WHERE id != ?
       ORDER BY name ASC`
    )
    .all(viewerId) as Record<string, unknown>[];
  return rows.map((r) => mapUserSummary(r, isOnlineFn));
}

function mapRecordingRow(row: Record<string, unknown>): RecordingItem {
  let actionItems: string[] = [];
  let transcript: TranscriptLine[] = [];
  try {
    actionItems = JSON.parse(String(row.action_items_json || '[]')) as string[];
  } catch {
    actionItems = [];
  }
  try {
    transcript = JSON.parse(String(row.transcript_json || '[]')) as TranscriptLine[];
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
    summary: String(row.summary || ''),
    actionItems,
    transcript,
  };
}

function listRecordings(): RecordingItem[] {
  const rows = db
    .prepare('SELECT * FROM recordings ORDER BY recorded_at DESC')
    .all() as Record<string, unknown>[];
  return rows.map(mapRecordingRow);
}

function getParticipants(meetingId: string): MeetingParticipant[] {
  const rows = db
    .prepare(
      `SELECT mp.*, u.name, u.role_title, u.avatar_color, u.avatar_url, u.initials
       FROM meeting_participants mp
       JOIN users u ON u.id = mp.user_id
       WHERE mp.meeting_id = ?
       ORDER BY mp.in_waiting_room ASC, mp.is_host DESC, mp.is_speaking DESC, mp.joined_at ASC`
    )
    .all(meetingId) as Record<string, unknown>[];
  return rows.map((r) => ({
    userId: String(r.user_id),
    name: String(r.name),
    roleTitle: String(r.role_title || 'Participant'),
    avatarColor: String(r.avatar_color || '#0B5CFF'),
    avatarUrl: r.avatar_url ? String(r.avatar_url) : null,
    initials: String(r.initials || 'U'),
    isHost: Boolean(r.is_host),
    isCoHost: Boolean(r.is_co_host),
    isMuted: Boolean(r.is_muted),
    isVideoOff: Boolean(r.is_video_off),
    handRaised: Boolean(r.hand_raised),
    isScreenSharing: Boolean(r.is_screen_sharing),
    isSpeaking: Boolean(r.is_speaking),
    inWaitingRoom: Boolean(r.in_waiting_room),
    joinedAt: String(r.joined_at),
  }));
}

function getMessages(meetingId: string): MeetingMessage[] {
  const rows = db
    .prepare(
      `SELECT mm.*, u.name AS sender_name, u.avatar_color AS sender_color, u.initials AS sender_initials,
              ru.name AS recipient_name
       FROM meeting_messages mm
       JOIN users u ON u.id = mm.sender_id
       LEFT JOIN users ru ON ru.id = mm.recipient_id
       WHERE mm.meeting_id = ?
       ORDER BY mm.created_at ASC`
    )
    .all(meetingId) as Record<string, unknown>[];
  return rows.map((r) => {
    let reactions: { emoji: string; userId: string }[] = [];
    try {
      reactions = JSON.parse(String(r.reactions_json || '[]')) as { emoji: string; userId: string }[];
    } catch {
      reactions = [];
    }
    return {
      id: String(r.id),
      meetingId: String(r.meeting_id),
      senderId: String(r.sender_id),
      senderName: String(r.sender_name),
      senderColor: String(r.sender_color || '#0B5CFF'),
      senderInitials: String(r.sender_initials || 'U'),
      recipientId: r.recipient_id ? String(r.recipient_id) : null,
      recipientName: r.recipient_name ? String(r.recipient_name) : null,
      body: String(r.body),
      reactions,
      createdAt: String(r.created_at),
    };
  });
}

function getPolls(meetingId: string): MeetingPoll[] {
  const rows = db
    .prepare(
      `SELECT mp.*, u.name AS created_by_name
       FROM meeting_polls mp
       JOIN users u ON u.id = mp.created_by_id
       WHERE mp.meeting_id = ?
       ORDER BY mp.created_at DESC`
    )
    .all(meetingId) as Record<string, unknown>[];
  return rows.map((r) => {
    let options: MeetingPollOption[] = [];
    try {
      options = JSON.parse(String(r.options_json || '[]')) as MeetingPollOption[];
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
      createdAt: String(r.created_at),
    };
  });
}

function getStrokes(meetingId: string): WhiteboardStroke[] {
  const rows = db
    .prepare('SELECT * FROM whiteboard_strokes WHERE meeting_id = ? ORDER BY created_at ASC')
    .all(meetingId) as Record<string, unknown>[];
  return rows.map((r) => {
    let points: { x: number; y: number }[] = [];
    try {
      points = JSON.parse(String(r.points_json || '[]')) as { x: number; y: number }[];
    } catch {
      points = [];
    }
    return {
      id: String(r.id),
      meetingId: String(r.meeting_id),
      authorId: String(r.author_id),
      authorName: String(r.author_name),
      tool: (['pen', 'highlighter', 'eraser'].includes(String(r.tool)) ? String(r.tool) : 'pen') as WhiteboardStroke['tool'],
      color: String(r.color || '#0B5CFF'),
      width: Number(r.width || 3),
      points,
      createdAt: String(r.created_at),
    };
  });
}

function getMeetingDetail(meetingId: string): MeetingDetail {
  const meeting = getMeetingById(meetingId);
  if (!meeting) throw new Error('Meeting not found.');
  return {
    meeting,
    participants: getParticipants(meetingId),
    messages: getMessages(meetingId),
    polls: getPolls(meetingId),
    strokes: getStrokes(meetingId),
  };
}

function buildAuthPayload(userId: string, token: string, isOnlineFn: IsUserOnlineFn): AuthPayload {
  return {
    token,
    user: getUserFromToken(token, isOnlineFn)!,
    meetings: listMeetings(),
    contacts: listContacts(userId, isOnlineFn),
    recordings: listRecordings(),
  };
}

export function normalizeCodeDigits(raw: string): string {
  return raw.replace(/\D/g, '');
}

export function dispatchRpc(
  req: RpcRequest,
  broadcast: BroadcastFn,
  isOnlineFn: IsUserOnlineFn = () => false
): RpcResponse {
  const start = performance.now();
  const params = req.params ?? {};

  try {
    let data: unknown;

    switch (req.method) {
      case 'auth.demo': {
        const row = db.prepare('SELECT id FROM users WHERE id = ?').get('u_demo') as { id: string } | undefined;
        if (!row) throw new Error('Demo account unavailable.');
        const token = createSessionToken(row.id);
        data = buildAuthPayload(row.id, token, isOnlineFn);
        break;
      }

      case 'auth.register': {
        const name = String(params.name ?? '').trim();
        const email = String(params.email ?? '').trim().toLowerCase();
        const password = String(params.password ?? '');
        const roleTitle = String(params.roleTitle ?? 'Team Member').trim().slice(0, 60) || 'Team Member';
        if (name.length < 2 || name.length > 60) throw new Error('Name must be 2 to 60 characters.');
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid email address.');
        if (password.length < 6) throw new Error('Password must be at least 6 characters.');
        if (db.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
          throw new Error('An account with that email already exists.');
        }

        const id = `u_${crypto.randomUUID().slice(0, 12)}`;
        const palette = ['#0B5CFF', '#0F766E', '#D97706', '#4F46E5', '#334155', '#BE123C'];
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

      case 'auth.login': {
        const email = String(params.email ?? '').trim().toLowerCase();
        const password = String(params.password ?? '');
        const row = db
          .prepare('SELECT id, password_hash FROM users WHERE LOWER(email) = ?')
          .get(email) as { id: string; password_hash: string } | undefined;
        if (!row || !verifyPassword(password, row.password_hash)) {
          throw new Error('Incorrect email or password.');
        }
        const token = createSessionToken(row.id);
        data = buildAuthPayload(row.id, token, isOnlineFn);
        break;
      }

      case 'auth.logout': {
        if (req.token) {
          db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(req.token));
        }
        data = { ok: true };
        break;
      }

      case 'users.updateProfile': {
        const user = requireUser(req.token, isOnlineFn);
        const name = String(params.name ?? user.name).trim().slice(0, 60);
        const roleTitle = String(params.roleTitle ?? user.roleTitle).trim().slice(0, 60);
        const department = String(params.department ?? user.department).trim().slice(0, 60);
        const theme = params.theme === 'dark' ? 'dark' : params.theme === 'light' ? 'light' : user.theme;
        const defaultMuted =
          typeof params.defaultMuted === 'boolean' ? (params.defaultMuted ? 1 : 0) : user.defaultMuted ? 1 : 0;
        const defaultVideoOff =
          typeof params.defaultVideoOff === 'boolean' ? (params.defaultVideoOff ? 1 : 0) : user.defaultVideoOff ? 1 : 0;
        const mirrorVideo =
          typeof params.mirrorVideo === 'boolean' ? (params.mirrorVideo ? 1 : 0) : user.mirrorVideo ? 1 : 0;
        const hdVideo = typeof params.hdVideo === 'boolean' ? (params.hdVideo ? 1 : 0) : user.hdVideo ? 1 : 0;
        const backgroundBlur =
          typeof params.backgroundBlur === 'boolean' ? (params.backgroundBlur ? 1 : 0) : user.backgroundBlur ? 1 : 0;

        if (name.length < 2) throw new Error('Name must be at least 2 characters.');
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

      case 'meetings.list': {
        requireUser(req.token, isOnlineFn);
        data = listMeetings();
        break;
      }

      case 'meetings.create': {
        const user = requireUser(req.token, isOnlineFn);
        const title = String(params.title ?? '').trim().slice(0, 90);
        if (title.length < 2) throw new Error('Enter a meeting topic.');
        const description = String(params.description ?? '').trim().slice(0, 400);
        const startRaw = String(params.startTime ?? new Date(Date.now() + 30 * 60_000).toISOString());
        const startDate = new Date(startRaw);
        const startTime = Number.isNaN(startDate.getTime())
          ? new Date(Date.now() + 30 * 60_000).toISOString()
          : startDate.toISOString();
        const durationMin = Math.max(15, Math.min(480, Math.round(Number(params.durationMin) || 30)));
        const recRaw = String(params.recurrence ?? 'none');
        const recurrence: RecurrenceType =
          recRaw === 'daily' || recRaw === 'weekly' ? recRaw : 'none';
        const waitingRoomEnabled = Boolean(params.waitingRoomEnabled);
        const passcodeInput = String(params.passcode ?? '').trim().slice(0, 12);
        const passcode = passcodeInput || generatePasscode();
        const startNow = Boolean(params.startNow);

        const id = `mt_${crypto.randomUUID().slice(0, 12)}`;
        const code = generateMeetingCode();
        const status: MeetingStatus = startNow ? 'live' : 'scheduled';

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
            startNow ? new Date().toISOString() : startTime,
            durationMin,
            recurrence,
            status,
            waitingRoomEnabled ? 1 : 0
          );
          syncMeetingFts(id);
        })();

        const meeting = getMeetingById(id)!;
        broadcast({ event: 'meeting_created', payload: { meeting } });
        data = meeting;
        break;
      }

      case 'meetings.delete': {
        const user = requireUser(req.token, isOnlineFn);
        const meetingId = String(params.meetingId ?? '');
        const existing = db.prepare('SELECT id, host_id, is_personal_room FROM meetings WHERE id = ?').get(meetingId) as
          | { id: string; host_id: string; is_personal_room: number }
          | undefined;
        if (!existing) throw new Error('Meeting not found.');
        if (existing.is_personal_room) throw new Error('Personal Meeting Room cannot be deleted.');
        if (existing.host_id !== user.id) throw new Error('Only the host can delete this meeting.');

        db.transaction(() => {
          db.prepare('DELETE FROM meetings WHERE id = ?').run(meetingId);
          db.prepare('DELETE FROM meetings_fts WHERE meeting_id = ?').run(meetingId);
        })();
        broadcast({ event: 'meeting_deleted', payload: { meetingId } });
        data = { deleted: true, meetingId };
        break;
      }

      case 'meetings.findByCode': {
        requireUser(req.token, isOnlineFn);
        const digits = normalizeCodeDigits(String(params.code ?? ''));
        if (digits.length < 6) throw new Error('Enter a valid Meeting ID.');
        const rows = db.prepare('SELECT id, code FROM meetings').all() as { id: string; code: string }[];
        const match = rows.find((r) => normalizeCodeDigits(r.code) === digits);
        if (!match) throw new Error('No meeting found with that Meeting ID.');
        data = getMeetingById(match.id);
        break;
      }

      case 'meetings.join': {
        const user = requireUser(req.token, isOnlineFn);
        const meetingId = String(params.meetingId ?? '');
        const meeting = getMeetingById(meetingId);
        if (!meeting) throw new Error('Meeting not found.');

        const muted = typeof params.isMuted === 'boolean' ? (params.isMuted ? 1 : 0) : user.defaultMuted ? 1 : 0;
        const videoOff =
          typeof params.isVideoOff === 'boolean' ? (params.isVideoOff ? 1 : 0) : user.defaultVideoOff ? 1 : 0;
        const isHost = meeting.hostId === user.id ? 1 : 0;

        db.transaction(() => {
          if (meeting.status !== 'live') {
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
        const selfPart = detail.participants.find((p) => p.userId === user.id)!;
        broadcast({
          event: 'room_participant_joined',
          roomMeetingId: meetingId,
          payload: { meetingId, participant: selfPart },
        });
        broadcast({
          event: 'meeting_updated',
          payload: { meeting: detail.meeting },
        });
        data = detail;
        break;
      }

      case 'meetings.leave': {
        const user = requireUser(req.token, isOnlineFn);
        const meetingId = String(params.meetingId ?? '');
        db.prepare('DELETE FROM meeting_participants WHERE meeting_id = ? AND user_id = ?').run(meetingId, user.id);

        const updatedMeeting = getMeetingById(meetingId);
        broadcast({
          event: 'room_participant_left',
          roomMeetingId: meetingId,
          payload: { meetingId, userId: user.id },
        });
        if (updatedMeeting) {
          broadcast({ event: 'meeting_updated', payload: { meeting: updatedMeeting } });
        }
        data = { left: true, meetingId };
        break;
      }

      case 'meetings.end': {
        const user = requireUser(req.token, isOnlineFn);
        const meetingId = String(params.meetingId ?? '');
        const existing = getMeetingById(meetingId);
        if (!existing) throw new Error('Meeting not found.');
        if (existing.hostId !== user.id) throw new Error('Only the host can end the meeting for everyone.');

        db.transaction(() => {
          db.prepare("UPDATE meetings SET status = 'scheduled', is_recording = 0 WHERE id = ?").run(meetingId);
          db.prepare('DELETE FROM meeting_participants WHERE meeting_id = ?').run(meetingId);
        })();

        const updatedMeeting = getMeetingById(meetingId)!;
        broadcast({ event: 'room_ended', roomMeetingId: meetingId, payload: { meetingId } });
        broadcast({ event: 'meeting_updated', payload: { meeting: updatedMeeting } });
        data = updatedMeeting;
        break;
      }

      case 'room.updateState': {
        const user = requireUser(req.token, isOnlineFn);
        const meetingId = String(params.meetingId ?? '');
        const targetUserId = String(params.targetUserId ?? user.id);

        const current = db
          .prepare('SELECT * FROM meeting_participants WHERE meeting_id = ? AND user_id = ?')
          .get(meetingId, targetUserId) as Record<string, unknown> | undefined;
        if (!current) throw new Error('Participant not in meeting.');

        const meeting = getMeetingById(meetingId);
        if (!meeting) throw new Error('Meeting not found.');
        if (targetUserId !== user.id && meeting.hostId !== user.id) {
          throw new Error('Only the host can manage other participants.');
        }

        const isMuted = typeof params.isMuted === 'boolean' ? (params.isMuted ? 1 : 0) : Number(current.is_muted);
        const isVideoOff =
          typeof params.isVideoOff === 'boolean' ? (params.isVideoOff ? 1 : 0) : Number(current.is_video_off);
        const handRaised =
          typeof params.handRaised === 'boolean' ? (params.handRaised ? 1 : 0) : Number(current.hand_raised);
        const isScreenSharing =
          typeof params.isScreenSharing === 'boolean'
            ? params.isScreenSharing
              ? 1
              : 0
            : Number(current.is_screen_sharing);
        const isSpeaking =
          typeof params.isSpeaking === 'boolean' ? (params.isSpeaking ? 1 : 0) : Number(current.is_speaking);
        const inWaitingRoom =
          typeof params.inWaitingRoom === 'boolean'
            ? params.inWaitingRoom
              ? 1
              : 0
            : Number(current.in_waiting_room);

        db.prepare(
          `UPDATE meeting_participants
           SET is_muted = ?, is_video_off = ?, hand_raised = ?, is_screen_sharing = ?, is_speaking = ?, in_waiting_room = ?
           WHERE meeting_id = ? AND user_id = ?`
        ).run(isMuted, isVideoOff, handRaised, isScreenSharing, isSpeaking, inWaitingRoom, meetingId, targetUserId);

        const participant = getParticipants(meetingId).find((p) => p.userId === targetUserId)!;
        broadcast({
          event: 'room_participant_updated',
          roomMeetingId: meetingId,
          payload: { meetingId, participant },
        });
        data = participant;
        break;
      }

      case 'room.muteAll': {
        const user = requireUser(req.token, isOnlineFn);
        const meetingId = String(params.meetingId ?? '');
        const meeting = getMeetingById(meetingId);
        if (!meeting) throw new Error('Meeting not found.');
        if (meeting.hostId !== user.id) throw new Error('Only the host can mute everyone.');

        db.prepare(
          'UPDATE meeting_participants SET is_muted = 1, is_speaking = 0 WHERE meeting_id = ? AND user_id != ?'
        ).run(meetingId, user.id);

        const participants = getParticipants(meetingId);
        for (const p of participants) {
          broadcast({
            event: 'room_participant_updated',
            roomMeetingId: meetingId,
            payload: { meetingId, participant: p },
          });
        }
        data = participants;
        break;
      }

      case 'room.toggleRecording': {
        const user = requireUser(req.token, isOnlineFn);
        const meetingId = String(params.meetingId ?? '');
        const meeting = getMeetingById(meetingId);
        if (!meeting) throw new Error('Meeting not found.');
        const nextRec = typeof params.isRecording === 'boolean' ? (params.isRecording ? 1 : 0) : meeting.isRecording ? 0 : 1;

        db.prepare('UPDATE meetings SET is_recording = ? WHERE id = ?').run(nextRec, meetingId);
        const updated = getMeetingById(meetingId)!;
        broadcast({
          event: 'room_recording_updated',
          roomMeetingId: meetingId,
          payload: { meetingId, isRecording: Boolean(nextRec), triggeredBy: user.name },
        });
        broadcast({ event: 'meeting_updated', payload: { meeting: updated } });
        data = updated;
        break;
      }

      case 'room.sendMessage': {
        const user = requireUser(req.token, isOnlineFn);
        const meetingId = String(params.meetingId ?? '');
        const body = String(params.body ?? '').trim().slice(0, 2000);
        const recipientId = params.recipientId ? String(params.recipientId) : null;
        if (!body) throw new Error('Type a message first.');

        const id = `mm_${crypto.randomUUID().slice(0, 12)}`;
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO meeting_messages (id, meeting_id, sender_id, recipient_id, body, reactions_json, created_at)
           VALUES (?, ?, ?, ?, ?, '[]', ?)`
        ).run(id, meetingId, user.id, recipientId, body, now);

        const message = getMessages(meetingId).find((m) => m.id === id)!;
        broadcast({
          event: 'room_message_created',
          roomMeetingId: meetingId,
          payload: { meetingId, message },
        });
        data = message;
        break;
      }

      case 'room.reactMessage': {
        const user = requireUser(req.token, isOnlineFn);
        const messageId = String(params.messageId ?? '');
        const emoji = String(params.emoji ?? '👍').slice(0, 8);
        const row = db
          .prepare('SELECT id, meeting_id, reactions_json FROM meeting_messages WHERE id = ?')
          .get(messageId) as { id: string; meeting_id: string; reactions_json: string } | undefined;
        if (!row) throw new Error('Message not found.');
        let reactions = JSON.parse(row.reactions_json || '[]') as { emoji: string; userId: string }[];
        const idx = reactions.findIndex((r) => r.emoji === emoji && r.userId === user.id);
        if (idx >= 0) reactions.splice(idx, 1);
        else reactions.push({ emoji, userId: user.id });

        db.prepare('UPDATE meeting_messages SET reactions_json = ? WHERE id = ?').run(JSON.stringify(reactions), messageId);
        broadcast({
          event: 'room_message_reacted',
          roomMeetingId: row.meeting_id,
          payload: { meetingId: row.meeting_id, messageId, reactions },
        });
        data = { messageId, reactions };
        break;
      }

      case 'room.sendReaction': {
        const user = requireUser(req.token, isOnlineFn);
        const meetingId = String(params.meetingId ?? '');
        const emoji = String(params.emoji ?? '👍').slice(0, 8);
        const reactionPayload = {
          id: crypto.randomUUID().slice(0, 10),
          meetingId,
          userId: user.id,
          userName: user.name,
          emoji,
        };
        broadcast({ event: 'room_reaction', roomMeetingId: meetingId, payload: reactionPayload });
        data = reactionPayload;
        break;
      }

      case 'room.createPoll': {
        const user = requireUser(req.token, isOnlineFn);
        const meetingId = String(params.meetingId ?? '');
        const question = String(params.question ?? '').trim().slice(0, 200);
        const rawOptions = Array.isArray(params.options) ? params.options : [];
        const options: MeetingPollOption[] = rawOptions
          .map((opt, idx) => ({
            id: `po_${idx + 1}_${crypto.randomBytes(2).toString('hex')}`,
            label: String(opt ?? '').trim().slice(0, 100),
            voterIds: [],
          }))
          .filter((o) => o.label.length > 0)
          .slice(0, 6);
        if (!question || options.length < 2) throw new Error('Enter a question and at least 2 options.');

        const id = `poll_${crypto.randomUUID().slice(0, 12)}`;
        db.prepare(
          `INSERT INTO meeting_polls (id, meeting_id, question, allow_multiple, is_closed, created_by_id, options_json)
           VALUES (?, ?, ?, ?, 0, ?, ?)`
        ).run(id, meetingId, question, params.allowMultiple ? 1 : 0, user.id, JSON.stringify(options));

        const poll = getPolls(meetingId).find((p) => p.id === id)!;
        broadcast({
          event: 'room_poll_updated',
          roomMeetingId: meetingId,
          payload: { meetingId, poll },
        });
        data = poll;
        break;
      }

      case 'room.votePoll': {
        const user = requireUser(req.token, isOnlineFn);
        const pollId = String(params.pollId ?? '');
        const optionId = String(params.optionId ?? '');
        const row = db.prepare('SELECT * FROM meeting_polls WHERE id = ?').get(pollId) as Record<string, unknown> | undefined;
        if (!row) throw new Error('Poll not found.');
        if (Boolean(row.is_closed)) throw new Error('This poll is closed.');

        const allowMultiple = Boolean(row.allow_multiple);
        const options = JSON.parse(String(row.options_json || '[]')) as MeetingPollOption[];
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
        db.prepare('UPDATE meeting_polls SET options_json = ? WHERE id = ?').run(JSON.stringify(options), pollId);
        const meetingId = String(row.meeting_id);
        const poll = getPolls(meetingId).find((p) => p.id === pollId)!;
        broadcast({
          event: 'room_poll_updated',
          roomMeetingId: meetingId,
          payload: { meetingId, poll },
        });
        data = poll;
        break;
      }

      case 'room.addStroke': {
        const user = requireUser(req.token, isOnlineFn);
        const meetingId = String(params.meetingId ?? '');
        const tool = (['pen', 'highlighter', 'eraser'].includes(String(params.tool))
          ? String(params.tool)
          : 'pen') as WhiteboardStroke['tool'];
        const color = String(params.color ?? '#0B5CFF').slice(0, 16);
        const width = Math.max(1, Math.min(36, Number(params.width) || 3));
        const rawPoints = Array.isArray(params.points) ? params.points : [];
        const points = rawPoints
          .slice(0, 500)
          .map((pt) => {
            const p = pt as { x?: number; y?: number };
            return {
              x: Math.max(0, Math.min(1, Number(p.x) || 0)),
              y: Math.max(0, Math.min(1, Number(p.y) || 0)),
            };
          });
        if (points.length === 0) throw new Error('Empty stroke.');

        const id = `ws_${crypto.randomUUID().slice(0, 12)}`;
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO whiteboard_strokes (id, meeting_id, author_id, author_name, tool, color, width, points_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(id, meetingId, user.id, user.name, tool, color, width, JSON.stringify(points), now);

        const stroke: WhiteboardStroke = {
          id,
          meetingId,
          authorId: user.id,
          authorName: user.name,
          tool,
          color,
          width,
          points,
          createdAt: now,
        };
        broadcast({
          event: 'room_stroke_added',
          roomMeetingId: meetingId,
          payload: { meetingId, stroke },
        });
        data = stroke;
        break;
      }

      case 'room.clearBoard': {
        requireUser(req.token, isOnlineFn);
        const meetingId = String(params.meetingId ?? '');
        db.prepare('DELETE FROM whiteboard_strokes WHERE meeting_id = ?').run(meetingId);
        broadcast({ event: 'room_board_cleared', roomMeetingId: meetingId, payload: { meetingId } });
        data = { cleared: true };
        break;
      }

      case 'webrtc.signal': {
        const user = requireUser(req.token, isOnlineFn);
        const meetingId = String(params.meetingId ?? '');
        const targetUserId = String(params.targetUserId ?? '');
        if (!targetUserId) throw new Error('Target peer missing.');
        broadcast({
          event: 'webrtc_signal',
          roomMeetingId: meetingId,
          targetUserIds: [targetUserId],
          payload: {
            meetingId,
            fromUserId: user.id,
            signal: params.signal ?? null,
          },
        });
        data = { relayed: true };
        break;
      }

      case 'recordings.list': {
        requireUser(req.token, isOnlineFn);
        data = listRecordings();
        break;
      }

      case 'contacts.list': {
        const user = requireUser(req.token, isOnlineFn);
        data = listContacts(user.id, isOnlineFn);
        break;
      }

      case 'search.global': {
        const user = requireUser(req.token, isOnlineFn);
        const rawQuery = String(params.query ?? '').trim();
        if (!rawQuery) {
          data = { meetings: [], recordings: [], contacts: [], latencyMs: 0 };
          break;
        }
        const safeFts = rawQuery
          .replace(/[^\p{L}\p{N}\s]/gu, ' ')
          .trim()
          .split(/\s+/)
          .filter(Boolean)
          .map((t) => `"${t}"*`)
          .join(' ');

        const meetingsMap = new Map<string, MeetingItem>();
        const recordingsMap = new Map<string, RecordingItem>();

        if (safeFts) {
          try {
            const mHits = db
              .prepare('SELECT meeting_id FROM meetings_fts WHERE meetings_fts MATCH ? LIMIT 20')
              .all(safeFts) as { meeting_id: string }[];
            for (const h of mHits) {
              const m = getMeetingById(h.meeting_id);
              if (m) meetingsMap.set(m.id, m);
            }
          } catch {
            // Fall through to LIKE
          }
          try {
            const rHits = db
              .prepare('SELECT recording_id FROM recordings_fts WHERE recordings_fts MATCH ? LIMIT 20')
              .all(safeFts) as { recording_id: string }[];
            for (const h of rHits) {
              const row = db.prepare('SELECT * FROM recordings WHERE id = ?').get(h.recording_id) as
                | Record<string, unknown>
                | undefined;
              if (row) recordingsMap.set(h.recording_id, mapRecordingRow(row));
            }
          } catch {
            // Fall through
          }
        }

        const like = `%${rawQuery.toLowerCase()}%`;
        for (const m of listMeetings()) {
          if (
            m.title.toLowerCase().includes(rawQuery.toLowerCase()) ||
            m.code.replace(/\s+/g, '').includes(normalizeCodeDigits(rawQuery) || '___')
          ) {
            meetingsMap.set(m.id, m);
          }
        }
        const recRows = db
          .prepare('SELECT * FROM recordings WHERE LOWER(title) LIKE ? OR LOWER(summary) LIKE ? LIMIT 10')
          .all(like, like) as Record<string, unknown>[];
        for (const r of recRows) recordingsMap.set(String(r.id), mapRecordingRow(r));

        const contacts = listContacts(user.id, isOnlineFn).filter(
          (c) =>
            c.name.toLowerCase().includes(rawQuery.toLowerCase()) ||
            c.roleTitle.toLowerCase().includes(rawQuery.toLowerCase()) ||
            c.department.toLowerCase().includes(rawQuery.toLowerCase()) ||
            c.email.toLowerCase().includes(rawQuery.toLowerCase())
        );

        data = {
          meetings: [...meetingsMap.values()],
          recordings: [...recordingsMap.values()],
          contacts,
          latencyMs: Math.round((performance.now() - start) * 100) / 100,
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
      ms: Math.round((performance.now() - start) * 100) / 100,
    };
  } catch (err) {
    return {
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : 'Unexpected server error.',
      ms: Math.round((performance.now() - start) * 100) / 100,
    };
  }
}
