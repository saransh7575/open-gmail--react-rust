import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AppTab,
  AuthPayload,
  MeetingDetail,
  MeetingItem,
  MeetingLayout,
  MeetingMessage,
  MeetingParticipant,
  MeetingPoll,
  RecordingItem,
  RecurrenceType,
  SearchResults,
  UserSession,
  UserSummary,
  WhiteboardStroke,
} from '../shared/types';
import { ContactsView } from './components/ContactsView';
import { HomeView } from './components/HomeView';
import { MeetingRoom, type FloatingReaction } from './components/MeetingRoom';
import { MeetingsView } from './components/MeetingsView';
import { RecordingsView } from './components/RecordingsView';
import { SettingsView } from './components/SettingsView';
import { MobileBottomNav, TopNav } from './components/TopNav';
import { AuthModal, GlobalSearchModal, JoinMeetingModal, ScheduleMeetingModal } from './components/ZoomModals';
import { rpc } from './lib/rpc';

export default function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [activeTab, setActiveTab] = useState<AppTab>('home');
  const [booting, setBooting] = useState(true);
  const [authOpen, setAuthOpen] = useState(false);

  const [user, setUser] = useState<UserSession | null>(null);
  const [meetings, setMeetings] = useState<MeetingItem[]>([]);
  const [contacts, setContacts] = useState<UserSummary[]>([]);
  const [recordings, setRecordings] = useState<RecordingItem[]>([]);

  const [activeRoom, setActiveRoom] = useState<MeetingDetail | null>(null);
  const [roomInitialLayout, setRoomInitialLayout] = useState<MeetingLayout>('gallery');
  const [floatingReactions, setFloatingReactions] = useState<FloatingReaction[]>([]);

  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [joinOpen, setJoinOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const activeRoomIdRef = useRef<string | null>(null);
  activeRoomIdRef.current = activeRoom?.meeting.id ?? null;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((curr) => (curr === msg ? null : curr)), 2600);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#12141A' : '#0B5CFF');
  }, [theme]);

  const applyAuth = useCallback((data: AuthPayload) => {
    rpc.setToken(data.token);
    setUser(data.user);
    setTheme(data.user.theme);
    setMeetings(data.meetings);
    setContacts(data.contacts);
    setRecordings(data.recordings);
    setAuthOpen(false);
  }, []);

  // Boot WS binary RPC connection + load demo workspace
  useEffect(() => {
    rpc.connect();
    let mounted = true;
    (async () => {
      try {
        const data = await rpc.call<AuthPayload>('auth.demo');
        if (mounted) applyAuth(data);
      } catch {
        if (mounted) setAuthOpen(true);
      } finally {
        if (mounted) setBooting(false);
      }
    })();

    const unsub = rpc.onEvent((evt) => {
      const p = evt.payload;
      if (evt.event === 'meeting_created') {
        const meeting = p.meeting as MeetingItem;
        setMeetings((prev) => (prev.some((m) => m.id === meeting.id) ? prev : [...prev, meeting]));
      }
      if (evt.event === 'meeting_updated') {
        const meeting = p.meeting as MeetingItem;
        setMeetings((prev) => prev.map((m) => (m.id === meeting.id ? meeting : m)));
        setActiveRoom((prev) => (prev && prev.meeting.id === meeting.id ? { ...prev, meeting } : prev));
      }
      if (evt.event === 'meeting_deleted') {
        const id = String(p.meetingId);
        setMeetings((prev) => prev.filter((m) => m.id !== id));
      }
      if (evt.event === 'room_participant_joined') {
        const meetingId = String(p.meetingId);
        const participant = p.participant as MeetingParticipant;
        setActiveRoom((prev) => {
          if (!prev || prev.meeting.id !== meetingId) return prev;
          const exists = prev.participants.some((x) => x.userId === participant.userId);
          return {
            ...prev,
            participants: exists
              ? prev.participants.map((x) => (x.userId === participant.userId ? participant : x))
              : [...prev.participants, participant],
          };
        });
      }
      if (evt.event === 'room_participant_updated') {
        const meetingId = String(p.meetingId);
        const participant = p.participant as MeetingParticipant;
        setActiveRoom((prev) => {
          if (!prev || prev.meeting.id !== meetingId) return prev;
          return {
            ...prev,
            participants: prev.participants.map((x) =>
              x.userId === participant.userId ? participant : x
            ),
          };
        });
      }
      if (evt.event === 'room_participant_left') {
        const meetingId = String(p.meetingId);
        const uid = String(p.userId);
        setActiveRoom((prev) => {
          if (!prev || prev.meeting.id !== meetingId) return prev;
          return { ...prev, participants: prev.participants.filter((x) => x.userId !== uid) };
        });
      }
      if (evt.event === 'room_message_created') {
        const meetingId = String(p.meetingId);
        const message = p.message as MeetingMessage;
        setActiveRoom((prev) => {
          if (!prev || prev.meeting.id !== meetingId) return prev;
          if (prev.messages.some((m) => m.id === message.id)) return prev;
          return { ...prev, messages: [...prev.messages, message] };
        });
      }
      if (evt.event === 'room_message_reacted') {
        const meetingId = String(p.meetingId);
        const messageId = String(p.messageId);
        const reactions = p.reactions as { emoji: string; userId: string }[];
        setActiveRoom((prev) => {
          if (!prev || prev.meeting.id !== meetingId) return prev;
          return {
            ...prev,
            messages: prev.messages.map((m) => (m.id === messageId ? { ...m, reactions } : m)),
          };
        });
      }
      if (evt.event === 'room_poll_updated') {
        const meetingId = String(p.meetingId);
        const poll = p.poll as MeetingPoll;
        setActiveRoom((prev) => {
          if (!prev || prev.meeting.id !== meetingId) return prev;
          const exists = prev.polls.some((x) => x.id === poll.id);
          return {
            ...prev,
            polls: exists
              ? prev.polls.map((x) => (x.id === poll.id ? poll : x))
              : [poll, ...prev.polls],
          };
        });
      }
      if (evt.event === 'room_stroke_added') {
        const meetingId = String(p.meetingId);
        const stroke = p.stroke as WhiteboardStroke;
        setActiveRoom((prev) => {
          if (!prev || prev.meeting.id !== meetingId) return prev;
          if (prev.strokes.some((s) => s.id === stroke.id)) return prev;
          return { ...prev, strokes: [...prev.strokes, stroke] };
        });
      }
      if (evt.event === 'room_board_cleared') {
        const meetingId = String(p.meetingId);
        setActiveRoom((prev) => (prev && prev.meeting.id === meetingId ? { ...prev, strokes: [] } : prev));
      }
      if (evt.event === 'room_reaction') {
        if (activeRoomIdRef.current !== String(p.meetingId)) return;
        const r: FloatingReaction = {
          id: String(p.id),
          emoji: String(p.emoji),
          userName: String(p.userName),
          offsetPct: 18 + Math.random() * 64,
        };
        setFloatingReactions((prev) => [...prev.slice(-8), r]);
        window.setTimeout(() => {
          setFloatingReactions((prev) => prev.filter((item) => item.id !== r.id));
        }, 2300);
      }
      if (evt.event === 'room_recording_updated') {
        const meetingId = String(p.meetingId);
        const isRecording = Boolean(p.isRecording);
        setActiveRoom((prev) =>
          prev && prev.meeting.id === meetingId
            ? { ...prev, meeting: { ...prev.meeting, isRecording } }
            : prev
        );
      }
      if (evt.event === 'room_ended') {
        const meetingId = String(p.meetingId);
        if (activeRoomIdRef.current === meetingId) {
          setActiveRoom(null);
          showToast('The host ended the meeting.');
        }
      }
      if (evt.event === 'presence') {
        const uid = String(p.userId);
        const isOnline = Boolean(p.isOnline);
        setContacts((prev) => prev.map((c) => (c.id === uid ? { ...c, isOnline } : c)));
      }
    });

    return () => {
      mounted = false;
      unsub();
    };
  }, [applyAuth, showToast]);

  const joinMeeting = useCallback(
    async (meetingId: string, opts?: { isMuted?: boolean; isVideoOff?: boolean; layout?: MeetingLayout }) => {
      const detail = await rpc.call<MeetingDetail>('meetings.join', {
        meetingId,
        isMuted: opts?.isMuted,
        isVideoOff: opts?.isVideoOff,
      });
      setRoomInitialLayout(opts?.layout ?? 'gallery');
      setActiveRoom(detail);
      setMeetings((prev) => prev.map((m) => (m.id === detail.meeting.id ? detail.meeting : m)));
    },
    []
  );

  const handleNewInstantMeeting = useCallback(async () => {
    try {
      const created = await rpc.call<MeetingItem>('meetings.create', {
        title: `${user?.name.split(' ')[0] ?? 'Instant'}'s Meeting`,
        description: 'Instant OpenZoom video meeting.',
        startTime: new Date().toISOString(),
        durationMin: 45,
        startNow: true,
      });
      setMeetings((prev) => [created, ...prev.filter((m) => m.id !== created.id)]);
      await joinMeeting(created.id, { layout: 'gallery' });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not start meeting.');
    }
  }, [joinMeeting, showToast, user?.name]);

  const handleShareScreenInstant = useCallback(async () => {
    const live = meetings.find((m) => m.status === 'live') ?? meetings[0];
    if (live) {
      await joinMeeting(live.id, { layout: 'screen' });
    } else {
      await handleNewInstantMeeting();
    }
  }, [handleNewInstantMeeting, joinMeeting, meetings]);

  const handleSchedule = async (input: {
    title: string;
    description: string;
    startTime: string;
    durationMin: number;
    recurrence: RecurrenceType;
    waitingRoomEnabled: boolean;
  }) => {
    const created = await rpc.call<MeetingItem>('meetings.create', input);
    setMeetings((prev) => [...prev.filter((m) => m.id !== created.id), created]);
    showToast(`Scheduled "${created.title}".`);
  };

  const handleJoinByCode = async (code: string, isMuted: boolean, isVideoOff: boolean) => {
    const found = await rpc.call<MeetingItem>('meetings.findByCode', { code });
    await joinMeeting(found.id, { isMuted, isVideoOff });
  };

  const handleDeleteMeeting = async (meetingId: string) => {
    try {
      await rpc.call('meetings.delete', { meetingId });
      setMeetings((prev) => prev.filter((m) => m.id !== meetingId));
      showToast('Meeting deleted.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not delete meeting.');
    }
  };

  const handleMeetContact = async (contact: UserSummary) => {
    try {
      const created = await rpc.call<MeetingItem>('meetings.create', {
        title: `1:1 with ${contact.name}`,
        description: `Quick video sync with ${contact.name} (${contact.roleTitle}).`,
        startTime: new Date().toISOString(),
        durationMin: 30,
        startNow: true,
      });
      setMeetings((prev) => [created, ...prev.filter((m) => m.id !== created.id)]);
      await joinMeeting(created.id);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not start call.');
    }
  };

  const handleSaveProfile = async (patch: Partial<UserSession>) => {
    const updated = await rpc.call<UserSession>('users.updateProfile', patch);
    setUser(updated);
    setTheme(updated.theme);
    showToast('Preferences saved.');
  };

  const handleToggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    if (user) {
      rpc.call<UserSession>('users.updateProfile', { theme: next }).then(setUser).catch(() => {});
    }
  };

  const handleSearch = useCallback(
    (query: string) => rpc.call<SearchResults>('search.global', { query }),
    []
  );

  if (booting) {
    return (
      <div className="h-screen w-screen bg-[var(--zm-canvas)] flex items-center justify-center text-sm text-[var(--zm-ink-muted)]">
        Loading OpenZoom...
      </div>
    );
  }

  if (activeRoom && user) {
    return (
      <>
        <MeetingRoom
          user={user}
          detail={activeRoom}
          floatingReactions={floatingReactions}
          initialLayout={roomInitialLayout}
          onToast={showToast}
          onLeave={async () => {
            const id = activeRoom.meeting.id;
            setActiveRoom(null);
            await rpc.call('meetings.leave', { meetingId: id }).catch(() => {});
            const list = await rpc.call<MeetingItem[]>('meetings.list').catch(() => meetings);
            setMeetings(list);
          }}
          onEndMeeting={async () => {
            const id = activeRoom.meeting.id;
            setActiveRoom(null);
            await rpc.call('meetings.end', { meetingId: id }).catch(() => {});
            const list = await rpc.call<MeetingItem[]>('meetings.list').catch(() => meetings);
            setMeetings(list);
            showToast('Meeting ended for all participants.');
          }}
          onUpdateSelf={async (patch) => {
            const updated = await rpc
              .call<MeetingParticipant>('room.updateState', {
                meetingId: activeRoom.meeting.id,
                ...patch,
              })
              .catch(() => null);
            if (updated) {
              setActiveRoom((prev) =>
                prev
                  ? {
                      ...prev,
                      participants: prev.participants.map((p) =>
                        p.userId === updated.userId ? updated : p
                      ),
                    }
                  : null
              );
            }
          }}
          onUpdateParticipant={async (targetUserId, patch) => {
            const updated = await rpc
              .call<MeetingParticipant>('room.updateState', {
                meetingId: activeRoom.meeting.id,
                targetUserId,
                ...patch,
              })
              .catch(() => null);
            if (updated) {
              setActiveRoom((prev) =>
                prev
                  ? {
                      ...prev,
                      participants: prev.participants.map((p) =>
                        p.userId === updated.userId ? updated : p
                      ),
                    }
                  : null
              );
            }
          }}
          onMuteAll={async () => {
            await rpc.call('room.muteAll', { meetingId: activeRoom.meeting.id }).catch(() => {});
            showToast('All participants muted.');
          }}
          onToggleRecording={async () => {
            const updated = await rpc
              .call<MeetingItem>('room.toggleRecording', { meetingId: activeRoom.meeting.id })
              .catch(() => null);
            if (updated) {
              showToast(updated.isRecording ? 'Recording started.' : 'Recording stopped.');
            }
          }}
          onSendMessage={async (body, recipientId) => {
            await rpc.call('room.sendMessage', {
              meetingId: activeRoom.meeting.id,
              body,
              recipientId,
            });
          }}
          onReactMessage={async (messageId, emoji) => {
            await rpc.call('room.reactMessage', { messageId, emoji }).catch(() => {});
          }}
          onSendReaction={async (emoji) => {
            await rpc
              .call('room.sendReaction', { meetingId: activeRoom.meeting.id, emoji })
              .catch(() => {});
          }}
          onCreatePoll={async (question, options, allowMultiple) => {
            await rpc.call('room.createPoll', {
              meetingId: activeRoom.meeting.id,
              question,
              options,
              allowMultiple,
            });
            showToast('Poll launched.');
          }}
          onVotePoll={async (pollId, optionId) => {
            await rpc.call('room.votePoll', { pollId, optionId }).catch(() => {});
          }}
          onAddStroke={async (stroke) => {
            await rpc
              .call('room.addStroke', { meetingId: activeRoom.meeting.id, ...stroke })
              .catch(() => {});
          }}
          onClearBoard={async () => {
            await rpc.call('room.clearBoard', { meetingId: activeRoom.meeting.id }).catch(() => {});
            showToast('Whiteboard cleared.');
          }}
        />
        {toast && (
          <div className="fixed top-16 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-lg bg-[#1C2029] border border-[#2F3542] text-white text-xs font-medium shadow-xl">
            {toast}
          </div>
        )}
      </>
    );
  }

  return (
    <div className="h-screen w-screen flex flex-col bg-[var(--zm-canvas)] text-[var(--zm-ink)] overflow-hidden">
      {user && (
        <>
          <TopNav
            activeTab={activeTab}
            onSelectTab={setActiveTab}
            user={user}
            theme={theme}
            onToggleTheme={handleToggleTheme}
            onOpenSearch={() => setSearchOpen(true)}
            onNewMeeting={handleNewInstantMeeting}
            liveCount={meetings.filter((m) => m.status === 'live').length}
          />

          {activeTab === 'home' && (
            <HomeView
              user={user}
              meetings={meetings}
              onNewMeeting={handleNewInstantMeeting}
              onOpenJoin={() => setJoinOpen(true)}
              onOpenSchedule={() => setScheduleOpen(true)}
              onShareScreen={handleShareScreenInstant}
              onJoinMeeting={(m) => joinMeeting(m.id)}
              onOpenMeetingsTab={() => setActiveTab('meetings')}
              onToast={showToast}
            />
          )}

          {activeTab === 'meetings' && (
            <MeetingsView
              user={user}
              meetings={meetings}
              onOpenSchedule={() => setScheduleOpen(true)}
              onJoinMeeting={(m) => joinMeeting(m.id)}
              onDeleteMeeting={handleDeleteMeeting}
              onToast={showToast}
            />
          )}

          {activeTab === 'recordings' && (
            <RecordingsView recordings={recordings} onToast={showToast} />
          )}

          {activeTab === 'contacts' && (
            <ContactsView
              contacts={contacts}
              onMeetContact={handleMeetContact}
              onToast={showToast}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              user={user}
              theme={theme}
              onSaveProfile={handleSaveProfile}
              onSignOut={async () => {
                await rpc.call('auth.logout').catch(() => {});
                rpc.setToken(null);
                setUser(null);
                setAuthOpen(true);
              }}
            />
          )}

          <MobileBottomNav activeTab={activeTab} onSelectTab={setActiveTab} />

          <ScheduleMeetingModal
            open={scheduleOpen}
            onClose={() => setScheduleOpen(false)}
            onCreate={handleSchedule}
          />

          <JoinMeetingModal
            open={joinOpen}
            onClose={() => setJoinOpen(false)}
            onJoinByCode={handleJoinByCode}
            defaultMuted={user.defaultMuted}
            defaultVideoOff={user.defaultVideoOff}
          />

          <GlobalSearchModal
            open={searchOpen}
            onClose={() => setSearchOpen(false)}
            onSearch={handleSearch}
            onJoinMeeting={(m) => joinMeeting(m.id)}
            onSelectRecording={() => setActiveTab('recordings')}
            onMeetContact={handleMeetContact}
          />
        </>
      )}

      <AuthModal
        open={authOpen || (!user && !booting)}
        onLogin={async (email, password) => {
          const data = await rpc.call<AuthPayload>('auth.login', { email, password });
          applyAuth(data);
        }}
        onRegister={async (name, email, password) => {
          const data = await rpc.call<AuthPayload>('auth.register', { name, email, password });
          applyAuth(data);
        }}
        onDemo={async () => {
          const data = await rpc.call<AuthPayload>('auth.demo');
          applyAuth(data);
        }}
      />

      {toast && (
        <div className="fixed bottom-20 md:bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-lg bg-[#171D26] dark:bg-[#F2F4F8] text-white dark:text-[#171D26] text-xs font-medium shadow-xl">
          {toast}
        </div>
      )}
    </div>
  );
}
