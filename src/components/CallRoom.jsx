// The call screen: a lobby, then the live call with the Bible built in.
// Loaded lazily (see CallHost), so livekit-client only downloads for people
// who actually start or join a call.
//
// Sharing a passage: whoever taps "Share with everyone" sends a small data
// message over the call; every other phone opens its Bible panel to that
// passage with the verse highlighted. Whoever shared last re-sends it to
// anyone who joins afterwards, so late arrivals land on the same page.

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { DisconnectReason, Room, RoomEvent, Track, VideoPresets } from 'livekit-client';
import { BIBLE_BOOKS } from '../data/mockData';
import { BIBLE_VERSIONS, loadBibleChapter } from '../lib/bible';
import { callLink, callsAvailable, createCall, endCall, getCallInfo, joinCall } from '../lib/calls';
import './CallRoom.css';

const READABLE_VERSIONS = BIBLE_VERSIONS.filter((v) => v.available);
const BOOK_BY_ID = Object.fromEntries(BIBLE_BOOKS.map((b) => [b.id, b]));

const passageLabel = (p) => {
  const book = BOOK_BY_ID[p.book];
  if (!book) return '';
  return `${book.name} ${p.chapter}${p.verse ? `:${p.verse}` : ''}`;
};

function defaultBibleVersion() {
  try {
    const saved = localStorage.getItem('crescamus-bible-version');
    if (READABLE_VERSIONS.some((v) => v.id === saved)) return saved;
  } catch {
    /* fall through */
  }
  return 'web';
}

function parseMeta(metadata) {
  try {
    return metadata ? JSON.parse(metadata) : {};
  } catch {
    return {};
  }
}

const initials = (name) =>
  (name || '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');

function permissionMessage(err, device) {
  const name = err?.name || '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return `Crescamus can't use your ${device}. Allow it in your browser's site settings, then try again.`;
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return `No ${device} was found on this device.`;
  }
  if (name === 'NotReadableError') {
    return `Your ${device} is being used by another app.`;
  }
  return `Couldn't turn on your ${device}.`;
}

// ---- icons ------------------------------------------------------------------

const svg = (children, size = 22) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
);
const MicIcon = () => svg(<><rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 10a7 7 0 0 0 14 0M12 17v4M8 21h8" /></>);
const MicOffIcon = ({ size }) => svg(<><path d="M15 9.3V5a3 3 0 0 0-5.7-1.3M9 9v2a3 3 0 0 0 4.9 2.3M19 10a7 7 0 0 1-1.1 3.8M5 10a7 7 0 0 0 11.4 5.4M12 17v4M8 21h8M3 3l18 18" /></>, size);
const CamIcon = () => svg(<><rect x="2" y="6" width="14" height="12" rx="2" /><path d="M16 10l6-3v10l-6-3z" /></>);
const CamOffIcon = () => svg(<><path d="M16 16v1a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h2m5 0h5a1 1 0 0 1 1 1v3.3l1 1 5-3v8.4M3 3l18 18" /></>);
const FlipIcon = () => svg(<><path d="M20 7h-3l-2-3H9L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2z" /><path d="M9.5 12.5a2.5 2.5 0 0 1 4.3-1.8M14.5 13.5a2.5 2.5 0 0 1-4.3 1.8M14 9.5v1.5h-1.5M10 16.5V15h1.5" /></>);
const BookIcon = () => svg(<><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z" /><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5M12 6v6M9 9h6" /></>);
const HangUpIcon = () => svg(<path d="M3.6 14.6c-.5-.5-.5-1.3 0-1.8 4.6-4.4 12.2-4.4 16.8 0 .5.5.5 1.3 0 1.8l-1.6 1.6c-.4.4-1.1.5-1.6.1l-2-1.5a1.2 1.2 0 0 1-.5-1v-1.6a10 10 0 0 0-5.4 0v1.6c0 .4-.2.8-.5 1l-2 1.5c-.5.4-1.2.3-1.6-.1z" fill="currentColor" stroke="none" />, 26);
const InviteIcon = ({ size }) => svg(<><circle cx="9" cy="8" r="4" /><path d="M2 21a7 7 0 0 1 14 0M19 8v6M16 11h6" /></>, size);
const CloseIcon = () => svg(<path d="M18 6L6 18M6 6l12 12" />);
const ChevronLeft = () => svg(<path d="M15 18l-6-6 6-6" />, 20);
const ChevronRight = () => svg(<path d="M9 18l6-6-6-6" />, 20);

// ---- participant tile -----------------------------------------------------

function ParticipantTile({ participant, mirrored }) {
  const videoRef = useRef(null);
  const pub = participant.getTrackPublication?.(Track.Source.Camera);
  const track = pub && !pub.isMuted ? pub.track : null;

  useEffect(() => {
    const el = videoRef.current;
    if (!track || !el) return undefined;
    track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [track]);

  const meta = parseMeta(participant.metadata);
  const name = participant.isLocal ? 'You' : participant.name || 'Guest';

  return (
    <div className={`call-tile${participant.isSpeaking ? ' speaking' : ''}`}>
      {track ? (
        <video ref={videoRef} autoPlay playsInline muted className={mirrored ? 'mirrored' : ''} />
      ) : (
        <div className="call-tile-avatar">
          {meta.avatar ? <img src={meta.avatar} alt="" /> : <span>{initials(participant.isLocal ? meta.name || participant.name || 'You' : name)}</span>}
        </div>
      )}
      <div className="call-tile-name">
        {!participant.isMicrophoneEnabled && <MicOffIcon size={14} />}
        <span>{name}</span>
        {meta.host && <span className="call-tile-host">Host</span>}
      </div>
    </div>
  );
}

// ---- Bible panel ------------------------------------------------------------

function CallBible({ open, shared, onShare, onClose }) {
  const [version, setVersion] = useState(defaultBibleVersion);
  const [bookId, setBookId] = useState('joh');
  const [chapter, setChapter] = useState(1);
  const [verses, setVerses] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(null);
  const [highlight, setHighlight] = useState(null);
  const listRef = useRef(null);
  const book = BOOK_BY_ID[bookId] || BIBLE_BOOKS[0];

  // Follow whatever passage someone shares.
  useEffect(() => {
    if (!shared) return;
    if (READABLE_VERSIONS.some((v) => v.id === shared.version)) setVersion(shared.version);
    setBookId(shared.book);
    setChapter(shared.chapter);
    setSelected(null);
    setHighlight(shared.verse || null);
  }, [shared]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    loadBibleChapter(bookId, chapter, version)
      .then((v) => {
        if (!cancelled) setVerses(v);
      })
      .catch(() => {
        if (!cancelled) setVerses([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [bookId, chapter, version]);

  // Bring the shared verse (or the top of a new chapter) into view.
  useEffect(() => {
    const list = listRef.current;
    if (!list || loading || !open) return;
    const target = highlight ? list.querySelector(`[data-verse="${highlight}"]`) : null;
    if (target) target.scrollIntoView({ block: 'center' });
    else list.scrollTop = 0;
  }, [loading, highlight, bookId, chapter, open]);

  const goTo = (nextBook, nextChapter) => {
    setBookId(nextBook);
    setChapter(nextChapter);
    setSelected(null);
    setHighlight(null);
  };

  const current = { book: bookId, chapter, verse: selected, version };

  return (
    <aside className="call-bible" hidden={!open} aria-label="Bible">
      <div className="call-bible-head">
        <strong>Bible</strong>
        <select value={version} onChange={(e) => setVersion(e.target.value)} aria-label="Translation">
          {READABLE_VERSIONS.map((v) => (
            <option key={v.id} value={v.id}>{v.shortName}</option>
          ))}
        </select>
        <button type="button" className="call-icon-btn" onClick={onClose} aria-label="Close Bible">
          <CloseIcon />
        </button>
      </div>

      <div className="call-bible-nav">
        <button type="button" className="call-icon-btn" disabled={chapter <= 1} onClick={() => goTo(bookId, chapter - 1)} aria-label="Previous chapter">
          <ChevronLeft />
        </button>
        <select value={bookId} onChange={(e) => goTo(e.target.value, 1)} aria-label="Book">
          <optgroup label="Old Testament">
            {BIBLE_BOOKS.filter((b) => b.testament === 'OT').map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </optgroup>
          <optgroup label="New Testament">
            {BIBLE_BOOKS.filter((b) => b.testament === 'NT').map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </optgroup>
        </select>
        <select value={chapter} onChange={(e) => goTo(bookId, Number(e.target.value))} aria-label="Chapter">
          {Array.from({ length: book.chapters }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
        <button type="button" className="call-icon-btn" disabled={chapter >= book.chapters} onClick={() => goTo(bookId, chapter + 1)} aria-label="Next chapter">
          <ChevronRight />
        </button>
      </div>

      {shared && shared.book === bookId && shared.chapter === chapter && (
        <div className="call-bible-shared">{shared.by} shared {passageLabel(shared)}</div>
      )}

      <div className="call-bible-text" ref={listRef}>
        {loading ? (
          <p className="call-bible-empty">Loading…</p>
        ) : verses.length === 0 ? (
          <p className="call-bible-empty">This chapter isn't available.</p>
        ) : (
          verses.map(({ v, t }) => (
            <p
              key={v}
              data-verse={v}
              className={`call-verse${selected === v ? ' selected' : ''}${highlight === v ? ' highlighted' : ''}`}
              onClick={() => setSelected(selected === v ? null : v)}
            >
              <sup>{v}</sup>
              {t}
            </p>
          ))
        )}
      </div>

      <div className="call-bible-foot">
        <button type="button" className="call-share-btn" onClick={() => onShare(current)}>
          Share {passageLabel(current)} with everyone
        </button>
        {!selected && <span>Tap a verse to share just that verse.</span>}
      </div>
    </aside>
  );
}

// ---- the call ---------------------------------------------------------------

export default function CallRoom({ request, onClose }) {
  const isStart = !!request.start;
  const [code, setCode] = useState(request.code || null);
  const [phase, setPhase] = useState('lobby'); // lobby | connecting | live | ended
  const [info, setInfo] = useState(null);
  const [infoError, setInfoError] = useState('');
  const [title, setTitle] = useState('');
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(false);
  const [facing, setFacing] = useState('user');
  const [error, setError] = useState('');
  const [endedMessage, setEndedMessage] = useState('');
  const [isHost, setIsHost] = useState(isStart);
  const [callTitle, setCallTitle] = useState('');
  const [toast, setToast] = useState('');
  const [bibleOpen, setBibleOpen] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [shared, setShared] = useState(null);
  const [, setTick] = useState(0);
  const roomRef = useRef(null);
  const audioBoxRef = useRef(null);
  const lastSharedRef = useRef(null);
  const leavingRef = useRef(false);
  const toastTimer = useRef(null);
  const bump = () => setTick((t) => t + 1);

  const flash = (message) => {
    setToast(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 3500);
  };

  // Lobby: what is this call?
  useEffect(() => {
    if (isStart || !code) return;
    if (!callsAvailable) {
      setInfo({ title: 'Prayer call', host: { name: 'Someone' }, open: true });
      return;
    }
    getCallInfo(code)
      .then((data) => {
        setInfo(data);
        if (!data.open) setInfoError('This call has ended.');
      })
      .catch((e) => setInfoError(e.message));
  }, [code, isStart]);

  // Hide the page underneath and keep the screen on during the call.
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  useEffect(() => {
    if (phase !== 'live' || !('wakeLock' in navigator)) return undefined;
    let lock = null;
    const acquire = () => {
      if (document.visibilityState === 'visible') {
        navigator.wakeLock.request('screen').then((l) => { lock = l; }).catch(() => {});
      }
    };
    acquire();
    document.addEventListener('visibilitychange', acquire);
    return () => {
      document.removeEventListener('visibilitychange', acquire);
      lock?.release().catch(() => {});
    };
  }, [phase]);

  // Leaving the screen any other way still hangs up.
  useEffect(
    () => () => {
      leavingRef.current = true;
      roomRef.current?.disconnect();
      clearTimeout(toastTimer.current);
    },
    [],
  );

  const sendPassage = (room, passage, destinationIdentities) => {
    const payload = new TextEncoder().encode(
      JSON.stringify({ type: 'passage', book: passage.book, chapter: passage.chapter, verse: passage.verse || null, version: passage.version }),
    );
    room.localParticipant
      .publishData(payload, { reliable: true, topic: 'bible', ...(destinationIdentities ? { destinationIdentities } : {}) })
      .catch(() => {});
  };

  const wireRoom = (room) => {
    room
      .on(RoomEvent.ParticipantConnected, (p) => {
        bump();
        const last = lastSharedRef.current;
        if (last && last.byIdentity === room.localParticipant.identity) sendPassage(room, last, [p.identity]);
      })
      .on(RoomEvent.ParticipantDisconnected, bump)
      .on(RoomEvent.TrackSubscribed, (track) => {
        if (track.kind === Track.Kind.Audio) {
          const el = track.attach();
          audioBoxRef.current?.appendChild(el);
        }
        bump();
      })
      .on(RoomEvent.TrackUnsubscribed, (track) => {
        if (track.kind === Track.Kind.Audio) track.detach().forEach((el) => el.remove());
        bump();
      })
      .on(RoomEvent.TrackMuted, bump)
      .on(RoomEvent.TrackUnmuted, bump)
      .on(RoomEvent.LocalTrackPublished, bump)
      .on(RoomEvent.LocalTrackUnpublished, bump)
      .on(RoomEvent.ActiveSpeakersChanged, bump)
      .on(RoomEvent.ParticipantMetadataChanged, bump)
      .on(RoomEvent.Reconnecting, () => setReconnecting(true))
      .on(RoomEvent.Reconnected, () => setReconnecting(false))
      .on(RoomEvent.AudioPlaybackStatusChanged, () => setAudioBlocked(!room.canPlaybackAudio))
      .on(RoomEvent.DataReceived, (payload, participant, _kind, topic) => {
        if (topic !== 'bible' || !participant) return;
        let msg;
        try {
          msg = JSON.parse(new TextDecoder().decode(payload));
        } catch {
          return;
        }
        const book = BOOK_BY_ID[msg?.book];
        const chapter = Number(msg?.chapter);
        if (msg?.type !== 'passage' || !book || !Number.isInteger(chapter) || chapter < 1 || chapter > book.chapters) return;
        const verse = Number.isInteger(msg.verse) && msg.verse > 0 ? msg.verse : null;
        const passage = { book: book.id, chapter, verse, version: String(msg.version || '') };
        const by = participant.name || 'Someone';
        lastSharedRef.current = { ...passage, byIdentity: participant.identity };
        setShared({ ...passage, by, at: Date.now() });
        setBibleOpen(true);
        flash(`${by} shared ${passageLabel(passage)}`);
      })
      .on(RoomEvent.Disconnected, (reason) => {
        roomRef.current = null;
        if (leavingRef.current) return;
        setEndedMessage(
          reason === DisconnectReason.ROOM_DELETED
            ? 'The host ended the call.'
            : reason === DisconnectReason.PARTICIPANT_REMOVED
              ? 'You were removed from the call.'
              : reason === DisconnectReason.DUPLICATE_IDENTITY
                ? 'You joined this call from another device.'
                : 'You were disconnected from the call.',
        );
        setPhase('ended');
      });
  };

  const setMic = async (on) => {
    const room = roomRef.current;
    if (!room) {
      setMicOn(on);
      return;
    }
    try {
      await room.localParticipant.setMicrophoneEnabled(on);
      setMicOn(on);
    } catch (e) {
      setMicOn(false);
      flash(permissionMessage(e, 'microphone'));
    }
    bump();
  };

  const setCam = async (on) => {
    const room = roomRef.current;
    if (!room) {
      setCamOn(on);
      return;
    }
    try {
      await room.localParticipant.setCameraEnabled(on, on ? { facingMode: facing } : undefined);
      setCamOn(on);
    } catch (e) {
      setCamOn(false);
      flash(permissionMessage(e, 'camera'));
    }
    bump();
  };

  const flipCamera = async () => {
    const track = roomRef.current?.localParticipant.getTrackPublication(Track.Source.Camera)?.track;
    if (!track) return;
    const next = facing === 'user' ? 'environment' : 'user';
    try {
      await track.restartTrack({ facingMode: next });
      setFacing(next);
    } catch {
      flash("Couldn't switch cameras.");
    }
    bump();
  };

  const join = async () => {
    setError('');
    setPhase('connecting');
    if (!callsAvailable) {
      // Demo mode (no Supabase): show the call screen with just you in it.
      setCallTitle(title.trim() || info?.title || 'Prayer call');
      setPhase('live');
      return;
    }
    try {
      let callCode = code;
      if (!callCode) {
        const created = await createCall(title.trim() || 'Prayer call');
        callCode = created.code;
        setCode(callCode);
      }
      const joined = await joinCall(callCode);
      setCallTitle(joined.title);
      setIsHost(joined.isHost);
      const room = new Room({
        adaptiveStream: true,
        dynacast: true,
        videoCaptureDefaults: { resolution: VideoPresets.h360.resolution },
        publishDefaults: { simulcast: true },
      });
      roomRef.current = room;
      wireRoom(room);
      await room.connect(joined.url, joined.token);
      setPhase('live');
      room.startAudio().catch(() => {});
      setAudioBlocked(!room.canPlaybackAudio);
      if (micOn) await setMic(true);
      if (camOn) await setCam(true);
    } catch (e) {
      const room = roomRef.current;
      roomRef.current = null;
      leavingRef.current = true;
      await room?.disconnect();
      leavingRef.current = false;
      setError(e?.message || "Couldn't join the call. Please try again.");
      setPhase('lobby');
    }
  };

  const leave = async (endForEveryone) => {
    leavingRef.current = true;
    setLeaveOpen(false);
    if (endForEveryone && code) {
      try {
        await endCall(code);
      } catch {
        /* still leave locally */
      }
    }
    await roomRef.current?.disconnect();
    roomRef.current = null;
    onClose();
  };

  const invite = async () => {
    if (!code) {
      flash('Invites work once the call is live on Crescamus.');
      return;
    }
    const url = callLink(code);
    const text = `Join "${callTitle || 'Prayer call'}" on Crescamus`;
    if (navigator.share) {
      try {
        await navigator.share({ title: callTitle || 'Prayer call', text, url });
        return;
      } catch (e) {
        if (e?.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      flash('Call link copied. Paste it to anyone you want to invite.');
    } catch {
      flash(url);
    }
  };

  const sharePassage = (passage) => {
    const room = roomRef.current;
    const clean = { book: passage.book, chapter: passage.chapter, verse: passage.verse || null, version: passage.version };
    lastSharedRef.current = { ...clean, byIdentity: room?.localParticipant.identity ?? 'me' };
    if (room) sendPassage(room, clean);
    setShared({ ...clean, by: 'You', at: Date.now() });
    flash(`${passageLabel(clean)} is now open for everyone`);
  };

  // ---- render -----------------------------------------------------------

  let body;
  if (phase === 'lobby' || phase === 'connecting') {
    const blocked = !isStart && (!!infoError || (!info && callsAvailable));
    body = (
      <div className="call-lobby">
        <button type="button" className="call-icon-btn call-lobby-close" onClick={onClose} aria-label="Close">
          <CloseIcon />
        </button>
        <div className="call-lobby-card">
          <div className="call-lobby-badge"><BookIcon /></div>
          {isStart ? (
            <>
              <h2>Start a call</h2>
              <p>Pray, read and talk together, with the Bible open inside the call.</p>
              <label className="call-field">
                <span>Name your call</span>
                <input
                  value={title}
                  maxLength={80}
                  placeholder="Prayer call"
                  onChange={(e) => setTitle(e.target.value)}
                />
              </label>
            </>
          ) : infoError ? (
            <>
              <h2>Can't join</h2>
              <p>{infoError}</p>
            </>
          ) : !info ? (
            <p>Loading the call…</p>
          ) : (
            <>
              <h2>{info.title}</h2>
              <p>{info.isHost ? 'You started this call.' : `${info.host?.name || 'Someone'} invited you to join.`}</p>
            </>
          )}

          {!blocked && (
            <>
              <div className="call-lobby-toggles">
                <button type="button" className={`call-toggle${micOn ? ' on' : ''}`} onClick={() => setMicOn(!micOn)} aria-pressed={micOn}>
                  {micOn ? <MicIcon /> : <MicOffIcon />}
                  <span>{micOn ? 'Mic on' : 'Mic off'}</span>
                </button>
                <button type="button" className={`call-toggle${camOn ? ' on' : ''}`} onClick={() => setCamOn(!camOn)} aria-pressed={camOn}>
                  {camOn ? <CamIcon /> : <CamOffIcon />}
                  <span>{camOn ? 'Camera on' : 'Camera off'}</span>
                </button>
              </div>
              <p className="call-lobby-note">Video uses much more mobile data than voice. You can turn your camera on or off at any time.</p>
              {error && <div className="call-error">{error}</div>}
              <button type="button" className="call-primary" disabled={phase === 'connecting'} onClick={join}>
                {phase === 'connecting' ? 'Connecting…' : isStart ? 'Start call' : 'Join call'}
              </button>
            </>
          )}
          {blocked && infoError && (
            <button type="button" className="call-primary" onClick={onClose}>Close</button>
          )}
        </div>
      </div>
    );
  } else if (phase === 'ended') {
    body = (
      <div className="call-lobby">
        <div className="call-lobby-card">
          <h2>Call ended</h2>
          <p>{endedMessage}</p>
          <button type="button" className="call-primary" onClick={onClose}>Close</button>
        </div>
      </div>
    );
  } else {
    const room = roomRef.current;
    const demoSelf = {
      identity: 'me',
      name: 'You',
      isLocal: true,
      isSpeaking: false,
      isMicrophoneEnabled: micOn,
      metadata: '',
      getTrackPublication: () => undefined,
    };
    const people = room ? [room.localParticipant, ...room.remoteParticipants.values()] : [demoSelf];
    const alone = people.length === 1;

    body = (
      <div className="call-live">
        <header className="call-top">
          <div className="call-top-title">
            <strong>{callTitle || 'Prayer call'}</strong>
            <span>{people.length} {people.length === 1 ? 'person' : 'people'}</span>
          </div>
          <button type="button" className="call-pill" onClick={invite}>
            <InviteIcon size={18} /> Invite
          </button>
        </header>

        {reconnecting && <div className="call-banner">Reconnecting…</div>}
        {audioBlocked && (
          <button type="button" className="call-banner call-banner-btn" onClick={() => room?.startAudio().then(() => setAudioBlocked(false)).catch(() => {})}>
            Tap here to hear the others
          </button>
        )}

        <div className={`call-body${bibleOpen ? ' with-bible' : ''}`}>
          <div className={`call-stage count-${Math.min(people.length, 5)}`}>
            {people.map((p) => (
              <ParticipantTile key={p.identity} participant={p} mirrored={p.isLocal && facing === 'user'} />
            ))}
            {alone && !bibleOpen && (
              <div className="call-waiting">
                <p>Waiting for others to join.</p>
                <button type="button" className="call-pill" onClick={invite}>
                  <InviteIcon size={18} /> Share the call link
                </button>
              </div>
            )}
          </div>
          <CallBible open={bibleOpen} shared={shared} onShare={sharePassage} onClose={() => setBibleOpen(false)} />
        </div>

        <nav className="call-controls" aria-label="Call controls">
          <button type="button" className={`call-ctl${micOn ? '' : ' off'}`} onClick={() => setMic(!micOn)} aria-label={micOn ? 'Mute microphone' : 'Unmute microphone'}>
            {micOn ? <MicIcon /> : <MicOffIcon />}
          </button>
          <button type="button" className={`call-ctl${camOn ? '' : ' off'}`} onClick={() => setCam(!camOn)} aria-label={camOn ? 'Turn camera off' : 'Turn camera on'}>
            {camOn ? <CamIcon /> : <CamOffIcon />}
          </button>
          {camOn && room && (
            <button type="button" className="call-ctl" onClick={flipCamera} aria-label="Switch camera">
              <FlipIcon />
            </button>
          )}
          <button type="button" className={`call-ctl${bibleOpen ? ' active' : ''}`} onClick={() => setBibleOpen(!bibleOpen)} aria-label={bibleOpen ? 'Hide Bible' : 'Open Bible'}>
            <BookIcon />
          </button>
          <button type="button" className="call-ctl hangup" onClick={() => (isHost ? setLeaveOpen(true) : leave(false))} aria-label="Leave call">
            <HangUpIcon />
          </button>
        </nav>

        {leaveOpen && (
          <div className="call-sheet-backdrop" onClick={() => setLeaveOpen(false)}>
            <div className="call-sheet" onClick={(e) => e.stopPropagation()}>
              <button type="button" className="call-sheet-btn danger" onClick={() => leave(true)}>End call for everyone</button>
              <button type="button" className="call-sheet-btn" onClick={() => leave(false)}>Leave, keep the call going</button>
              <button type="button" className="call-sheet-btn muted" onClick={() => setLeaveOpen(false)}>Cancel</button>
            </div>
          </div>
        )}
      </div>
    );
  }

  return createPortal(
    <div className="call-overlay" role="dialog" aria-modal="true" aria-label="Call">
      {body}
      {toast && <div className="call-toast" role="status">{toast}</div>}
      <div ref={audioBoxRef} hidden />
    </div>,
    document.body,
  );
}
