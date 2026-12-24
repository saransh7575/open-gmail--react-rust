export type AppTab = 'home' | 'meetings' | 'recordings' | 'contacts' | 'settings';
export type MeetingStatus = 'scheduled' | 'live' | 'ended';
export type MeetingLayout = 'gallery' | 'speaker' | 'whiteboard' | 'screen';
export type MeetingSidePanel = 'none' | 'participants' | 'chat' | 'polls';
export type RecurrenceType = 'none' | 'daily' | 'weekly';

export interface UserSummary {
  id: string;
  name: string;
  email: string;
  roleTitle: string;
  department: string;
  avatarColor: string;
  avatarUrl: string | null;
  initials: string;
  isOnline: boolean;
}

export interface UserSession extends UserSummary {
  personalMeetingId: string;
  theme: 'light' | 'dark';
  defaultMuted: boolean;
  defaultVideoOff: boolean;
  mirrorVideo: boolean;
  hdVideo: boolean;
  backgroundBlur: boolean;
}

export interface MeetingItem {
  id: string;
  code: string; // e.g. "842 1930 4412"
  passcode: string;
  title: string;
  description: string;
  hostId: string;
  hostName: string;
  hostAvatarUrl: string | null;
  hostInitials: string;
  hostColor: string;
  startTime: string; // ISO
  durationMin: number;
  recurrence: RecurrenceType;
  status: MeetingStatus;
  waitingRoomEnabled: boolean;
  allowChat: boolean;
  isRecording: boolean;
  activeParticipantCount: number;
  isPersonalRoom: boolean;
  createdAt: string;
}

export interface MeetingParticipant {
  userId: string;
  name: string;
  roleTitle: string;
  avatarColor: string;
  avatarUrl: string | null;
  initials: string;
  isHost: boolean;
  isCoHost: boolean;
  isMuted: boolean;
  isVideoOff: boolean;
  handRaised: boolean;
  isScreenSharing: boolean;
  isSpeaking: boolean;
  inWaitingRoom: boolean;
  joinedAt: string;
}

export interface MeetingMessage {
  id: string;
  meetingId: string;
  senderId: string;
  senderName: string;
  senderColor: string;
  senderInitials: string;
  recipientId: string | null; // null = Everyone
  recipientName: string | null;
  body: string;
  reactions: { emoji: string; userId: string }[];
  createdAt: string;
}

export interface MeetingPollOption {
  id: string;
  label: string;
  voterIds: string[];
}

export interface MeetingPoll {
  id: string;
  meetingId: string;
  question: string;
  allowMultiple: boolean;
  isClosed: boolean;
  createdById: string;
  createdByName: string;
  options: MeetingPollOption[];
  createdAt: string;
}

export interface WhiteboardStroke {
  id: string;
  meetingId: string;
  authorId: string;
  authorName: string;
  tool: 'pen' | 'highlighter' | 'eraser';
  color: string;
  width: number;
  points: { x: number; y: number }[];
  createdAt: string;
}

export interface MeetingDetail {
  meeting: MeetingItem;
  participants: MeetingParticipant[];
  messages: MeetingMessage[];
  polls: MeetingPoll[];
  strokes: WhiteboardStroke[];
}

export interface TranscriptLine {
  time: string;
  speaker: string;
  text: string;
}

export interface RecordingItem {
  id: string;
  meetingId: string | null;
  title: string;
  hostName: string;
  recordedAt: string;
  durationSec: number;
  fileSizeMb: number;
  participantsCount: number;
  thumbnailUrl: string | null;
  summary: string;
  actionItems: string[];
  transcript: TranscriptLine[];
}

export interface SearchResults {
  meetings: MeetingItem[];
  recordings: RecordingItem[];
  contacts: UserSummary[];
  latencyMs: number;
}

export interface AuthPayload {
  token: string;
  user: UserSession;
  meetings: MeetingItem[];
  contacts: UserSummary[];
  recordings: RecordingItem[];
}

export interface RpcRequest {
  id: number;
  method: string;
  params?: Record<string, unknown>;
  token?: string | null;
}

export interface RpcResponse<T = unknown> {
  id: number;
  ok: boolean;
  data?: T;
  error?: string;
  ms?: number;
}

export type RpcEventName =
  | 'presence'
  | 'meeting_created'
  | 'meeting_updated'
  | 'meeting_deleted'
  | 'room_participant_updated'
  | 'room_participant_joined'
  | 'room_participant_left'
  | 'room_message_created'
  | 'room_message_reacted'
  | 'room_poll_updated'
  | 'room_stroke_added'
  | 'room_board_cleared'
  | 'room_reaction'
  | 'room_recording_updated'
  | 'room_ended'
  | 'webrtc_signal';

export interface RpcEvent {
  event: RpcEventName;
  payload: Record<string, unknown>;
  targetUserIds?: string[];
  roomMeetingId?: string;
}
