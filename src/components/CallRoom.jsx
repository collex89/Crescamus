// The call screen: a lobby, then the live call with the Bible, chat,
// reactions and host controls built in. Loaded lazily (see CallHost), so
// livekit-client only downloads for people who start or join a call.
//
// Everything that isn't audio/video travels as small LiveKit data messages,
// one topic each:
//   bible      -- "Share with everyone": opens the same passage on every
//                 phone. Whoever shared last re-sends it to anyone who joins
//                 afterwards, so late arrivals land on the same page.
//   chat       -- in-call messages (not stored; gone when the call ends)
//   reaction   -- the floating 🙏 ❤️ 👏 etc.
//   moderation -- "Collins muted you" notices. The muting itself is done by
//                 the call-room function, which checks who is host/co-host;
//                 these messages only explain what happened.

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { DisconnectReason, Room, RoomEvent, Track, VideoPresets } from 'livekit-client';
import { BIBLE_BOOKS } from '../data/mockData';
import { BIBLE_VERSIONS, loadBibleChapter } from '../lib/bible';
import {
  addToCalendar,
  callLink,
  callsAvailable,
  createCall,
  endCall,
  getCallInfo,
  joinCall,
  listMeetings,
  moderateCall,
  sendMeetingFeedback,
} from '../lib/calls';
import './CallRoom.css';

const READABLE_VERSIONS = BIBLE_VERSIONS.filter((v) => v.available);
const BOOK_BY_ID = Object.fromEntries(BIBLE_BOOKS.map((b) => [b.id, b]));
const REACTIONS = ['🙏', '❤️', '👏', '🙌', '🔥', 'Amen'];
const MAX_PEOPLE_PER_CALL = 30; // enforced by the call-room function
const MAX_CHAT_LENGTH = 500;
const MAX_CHAT_MESSAGES = 200;
const MAX_FEEDBACK_LENGTH = 1000;
const RATING_LABELS = ['Poor', 'Fair', 'Good', 'Very good', 'Excellent'];

// 720p from the camera; simulcast also sends 180p and 360p copies, and each
// viewer only downloads the size its screen actually shows (adaptiveStream),
// so small tiles and weak connections don't pay for full quality.
const CAMERA_RESOLUTION = VideoPresets.h720.resolution;
const ROOM_OPTIONS = {
  adaptiveStream: true,
  dynacast: true,
  videoCaptureDefaults: { resolution: CAMERA_RESOLUTION },
  publishDefaults: {
    simulcast: true,
    videoSimulcastLayers: [VideoPresets.h180, VideoPresets.h360],
    videoEncoding: VideoPresets.h720.encoding,
  },
};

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

const roleOf = (p) => {
  const meta = parseMeta(p?.metadata);
  return meta.host ? 'host' : meta.cohost ? 'cohost' : null;
};

const initials = (name) =>
  (name || '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');

const timeLabel = (at) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

// "Sunday, 21 December at 8:00 PM" in the viewer's own time zone.
const whenLabel = (iso) =>
  new Date(iso).toLocaleString([], { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' });

// <input type="datetime-local"> wants local "YYYY-MM-DDTHH:MM".
const toLocalInput = (d) => {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const nextHourLocal = () => {
  const d = new Date(Date.now() + 60 * 60 * 1000);
  d.setMinutes(0, 0, 0);
  return toLocalInput(d);
};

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
const FlipIcon = () => svg(<><path d="M20 7h-3l-2-3H9L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2z" /><path d="M9.5 12.5a2.5 2.5 0 0 1 4.3-1.8M14.5 13.5a2.5 2.5 0 0 1-4.3 1.8M14 9.5v1.5h-1.5M10 16.5V15h1.5" /></>, 18);
const BookIcon = () => svg(<><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z" /><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5M12 6v6M9 9h6" /></>);
const ChatIcon = () => svg(<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.6A8 8 0 1 1 21 12z" />);
const SmileIcon = () => svg(<><circle cx="12" cy="12" r="9" /><path d="M8.5 14.5a4 4 0 0 0 7 0M9 9.5h.01M15 9.5h.01" /></>);
const PeopleIcon = ({ size }) => svg(<><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6.5 6.5 0 0 1 3.5 6" /></>, size);
const HangUpIcon = () => svg(<path d="M3.6 14.6c-.5-.5-.5-1.3 0-1.8 4.6-4.4 12.2-4.4 16.8 0 .5.5.5 1.3 0 1.8l-1.6 1.6c-.4.4-1.1.5-1.6.1l-2-1.5a1.2 1.2 0 0 1-.5-1v-1.6a10 10 0 0 0-5.4 0v1.6c0 .4-.2.8-.5 1l-2 1.5c-.5.4-1.2.3-1.6-.1z" fill="currentColor" stroke="none" />, 26);
const InviteIcon = ({ size }) => svg(<><circle cx="9" cy="8" r="4" /><path d="M2 21a7 7 0 0 1 14 0M19 8v6M16 11h6" /></>, size);
const CloseIcon = () => svg(<path d="M18 6L6 18M6 6l12 12" />);
const SendIcon = () => svg(<path d="M22 2L11 13M22 2l-7 20-4-9-9-4z" />, 20);
const SpeakerIcon = () => svg(<><path d="M11 5L6 9H2v6h4l5 4z" /><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" /></>, 20);

// ---- sound output -----------------------------------------------------------

const isSafari = () => /^((?!chrome|android|crios|fxios).)*safari/i.test(navigator.userAgent);
const canPickOutput = () =>
  typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype && !isSafari();

function devicePlatform() {
  const ua = navigator.userAgent;
  if (/android/i.test(ua)) return 'android';
  if (/iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
  return 'other';
}

const OUTPUT_HELP = {
  android:
    "Android doesn't let apps in the browser pick the speaker. Sound plays through your phone's loudspeaker, and moves to headphones or a Bluetooth device as soon as one is connected. To switch, connect or disconnect it.",
  ios:
    "iPhone doesn't let apps in the browser pick the speaker. Sound moves to headphones or a Bluetooth device as soon as one is connected. To switch, connect or disconnect it.",
  single: 'Only one sound output was found. Connect headphones, a Bluetooth device or a speaker, then tap the speaker button again.',
  other: "This browser doesn't let Crescamus choose where sound plays. It uses your device's current sound output, which you can change in your system's sound settings.",
};

const outputLabel = (d) => {
  const label = (d.label || '').replace(/^Default - /i, '');
  if (d.deviceId === 'default') return label ? `System default (${label})` : 'System default';
  return label || 'Speaker';
};
const StarIcon = () => (
  <svg width="36" height="36" viewBox="0 0 24 24" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 2.8l2.8 5.8 6.4.9-4.6 4.5 1.1 6.3L12 17.3l-5.7 3 1.1-6.3L2.8 9.5l6.4-.9z" />
  </svg>
);
const ChevronLeft = () => svg(<path d="M15 18l-6-6 6-6" />, 20);
const ChevronRight = () => svg(<path d="M9 18l6-6-6-6" />, 20);

function Avatar({ participant, size = 'md' }) {
  const meta = parseMeta(participant.metadata);
  return (
    <div className={`call-avatar call-avatar-${size}`}>
      {meta.avatar ? <img src={meta.avatar} alt="" /> : <span>{initials(participant.name || 'You')}</span>}
    </div>
  );
}

const RoleBadge = ({ role }) =>
  role ? <span className={`call-role call-role-${role}`}>{role === 'host' ? 'Host' : 'Co-host'}</span> : null;

// ---- participant tile -------------------------------------------------------

function ParticipantTile({ participant, mirrored, onFlip }) {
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

  const name = participant.isLocal ? 'You' : participant.name || 'Guest';

  return (
    <div className={`call-tile${participant.isSpeaking ? ' speaking' : ''}`}>
      {track ? (
        <video ref={videoRef} autoPlay playsInline muted className={mirrored ? 'mirrored' : ''} />
      ) : (
        <Avatar participant={participant} size="lg" />
      )}
      {onFlip && track && (
        <button type="button" className="call-tile-flip" onClick={onFlip} aria-label="Switch camera">
          <FlipIcon />
        </button>
      )}
      <div className="call-tile-name">
        {!participant.isMicrophoneEnabled && <MicOffIcon size={14} />}
        <span>{name}</span>
        <RoleBadge role={roleOf(participant)} />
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
    <aside className="call-panel call-bible" hidden={!open} aria-label="Bible">
      <div className="call-panel-head">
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

      <div className="call-panel-foot">
        <button type="button" className="call-share-btn" onClick={() => onShare(current)}>
          Share {passageLabel(current)} with everyone
        </button>
        {!selected && <span>Tap a verse to share just that verse.</span>}
      </div>
    </aside>
  );
}

// ---- chat panel -------------------------------------------------------------

function CallChat({ open, messages, onSend, onClose }) {
  const [draft, setDraft] = useState('');
  const listRef = useRef(null);

  useEffect(() => {
    const list = listRef.current;
    if (open && list) list.scrollTop = list.scrollHeight;
  }, [messages, open]);

  const send = (e) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    onSend(text);
    setDraft('');
  };

  return (
    <aside className="call-panel call-chat" hidden={!open} aria-label="Chat">
      <div className="call-panel-head">
        <strong>Chat</strong>
        <button type="button" className="call-icon-btn" onClick={onClose} aria-label="Close chat">
          <CloseIcon />
        </button>
      </div>
      <div className="call-chat-list" ref={listRef}>
        {messages.length === 0 ? (
          <p className="call-chat-empty">Messages you send here are seen by everyone in the meeting, and disappear when it ends.</p>
        ) : (
          messages.map((m) =>
            m.system ? (
              <p key={m.id} className="call-chat-system">{m.text}</p>
            ) : (
              <div key={m.id} className={`call-chat-msg${m.mine ? ' mine' : ''}`}>
                <div className="call-chat-meta">
                  <strong>{m.mine ? 'You' : m.name}</strong>
                  <span>{timeLabel(m.at)}</span>
                </div>
                <p>{m.text}</p>
              </div>
            ),
          )
        )}
      </div>
      <form className="call-chat-form" onSubmit={send}>
        <input
          value={draft}
          maxLength={MAX_CHAT_LENGTH}
          placeholder="Write a message"
          onChange={(e) => setDraft(e.target.value)}
          aria-label="Message"
        />
        <button type="submit" className="call-chat-send" disabled={!draft.trim()} aria-label="Send">
          <SendIcon />
        </button>
      </form>
    </aside>
  );
}

// ---- people panel -----------------------------------------------------------

function CallPeople({ open, people, myRole, onInvite, onAction, onClose }) {
  const [expanded, setExpanded] = useState(null);
  const canModerate = myRole === 'host' || myRole === 'cohost';

  return (
    <aside className="call-panel call-people" hidden={!open} aria-label="People">
      <div className="call-panel-head">
        <strong>People ({people.length} of {MAX_PEOPLE_PER_CALL})</strong>
        <button type="button" className="call-icon-btn" onClick={onClose} aria-label="Close people">
          <CloseIcon />
        </button>
      </div>
      <div className="call-people-actions">
        <button type="button" className="call-people-btn" onClick={onInvite}>
          <InviteIcon size={18} /> Invite people
        </button>
        {canModerate && people.length > 1 && (
          <button type="button" className="call-people-btn" onClick={() => onAction('mute_all')}>
            <MicOffIcon size={18} /> Mute everyone
          </button>
        )}
      </div>
      <ul className="call-people-list">
        {people.map((p) => {
          const role = roleOf(p);
          const manageable = canModerate && !p.isLocal && role !== 'host';
          const isOpen = manageable && expanded === p.identity;
          return (
            <li key={p.identity} className={isOpen ? 'open' : ''}>
              <button
                type="button"
                className="call-person"
                disabled={!manageable}
                onClick={() => setExpanded(isOpen ? null : p.identity)}
                aria-expanded={manageable ? isOpen : undefined}
              >
                <Avatar participant={p} size="sm" />
                <span className="call-person-name">{p.isLocal ? `${p.name || 'You'} (you)` : p.name || 'Guest'}</span>
                <RoleBadge role={role} />
                {!p.isMicrophoneEnabled && <span className="call-person-muted"><MicOffIcon size={16} /></span>}
              </button>
              {isOpen && (
                <div className="call-person-actions">
                  {p.isMicrophoneEnabled && (
                    <button type="button" onClick={() => onAction('mute', p)}>Mute</button>
                  )}
                  {myRole === 'host' && (
                    <button type="button" onClick={() => onAction(role === 'cohost' ? 'demote' : 'promote', p)}>
                      {role === 'cohost' ? 'Remove as co-host' : 'Make co-host'}
                    </button>
                  )}
                  {(myRole === 'host' || role !== 'cohost') && (
                    <button type="button" className="danger" onClick={() => onAction('remove', p)}>Remove from meeting</button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {myRole === 'host' && people.length > 1 && (
        <p className="call-people-hint">Tap someone to mute them, make them a co-host, or remove them.</p>
      )}
      {myRole === 'cohost' && people.length > 1 && (
        <p className="call-people-hint">You're a co-host. Tap someone to mute or remove them.</p>
      )}
    </aside>
  );
}

// ---- after the meeting ------------------------------------------------------

function MeetingFeedback({ code, message, onClose }) {
  const [rating, setRating] = useState(null);
  const [comment, setComment] = useState('');
  const [status, setStatus] = useState('idle'); // idle | sending | sent
  const [error, setError] = useState('');

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    setStatus('sending');
    try {
      if (callsAvailable) await sendMeetingFeedback(code, { rating, comment: comment.trim() });
      setStatus('sent');
    } catch (err) {
      setError(err.message);
      setStatus('idle');
    }
  };

  if (status === 'sent') {
    return (
      <div role="status">
        <h2>Thank you</h2>
        <p>We&rsquo;ve received your feedback and will use it to improve meetings.</p>
        <button type="button" className="call-primary" onClick={onClose}>Done</button>
      </div>
    );
  }

  return (
    <form onSubmit={submit}>
      <h2>How was the meeting?</h2>
      <p>{message}</p>
      <div className="call-stars" role="radiogroup" aria-label="Rate the meeting">
        {RATING_LABELS.map((label, i) => (
          <label key={label} className={rating > i ? 'on' : ''}>
            <input type="radio" name="meeting-rating" value={i + 1} checked={rating === i + 1} onChange={() => setRating(i + 1)} aria-label={`${i + 1} out of 5, ${label}`} />
            <StarIcon />
          </label>
        ))}
      </div>
      <p className="call-stars-label">{rating ? RATING_LABELS[rating - 1] : 'Tap a star to rate it'}</p>
      <label className="call-field">
        <span>Your feedback (optional)</span>
        <textarea rows={3} maxLength={MAX_FEEDBACK_LENGTH} value={comment} placeholder="What went well? What should we fix?" onChange={(e) => setComment(e.target.value)} />
      </label>
      {error && <div className="call-error" role="alert">{error}</div>}
      <div className="call-lobby-actions">
        <button type="submit" className="call-primary" disabled={status === 'sending' || (!rating && !comment.trim())}>
          {status === 'sending' ? 'Sending…' : 'Send feedback'}
        </button>
        <button type="button" className="call-secondary" onClick={onClose}>Skip</button>
      </div>
      <p className="call-feedback-note">Only the Crescamus team sees this. The host and other guests don&rsquo;t.</p>
    </form>
  );
}

// ---- demo stand-ins (no Supabase configured) --------------------------------

const demoPerson = (identity, name, extra = {}) => ({
  identity,
  name,
  isLocal: false,
  isSpeaking: false,
  isMicrophoneEnabled: true,
  metadata: '',
  getTrackPublication: () => undefined,
  ...extra,
});

// ---- the call ---------------------------------------------------------------

export default function CallRoom({ request, onClose }) {
  const isStart = !!request.start;
  const [code, setCode] = useState(request.code || null);
  const [phase, setPhase] = useState('lobby'); // lobby | connecting | live | ended
  const [info, setInfo] = useState(null);
  const [infoError, setInfoError] = useState('');
  const [title, setTitle] = useState(request.title || '');
  const [micOn, setMicOn] = useState(true); // lobby choice (and demo mode)
  const [camOn, setCamOn] = useState(false);
  const [facing, setFacing] = useState('user');
  const [error, setError] = useState('');
  const [endedMessage, setEndedMessage] = useState('');
  const [askFeedback, setAskFeedback] = useState(false);
  const [isHost, setIsHost] = useState(isStart);
  const [callTitle, setCallTitle] = useState('');
  const [toast, setToast] = useState('');
  const [panel, setPanel] = useState(null); // null | 'bible' | 'chat' | 'people'
  const [trayOpen, setTrayOpen] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(null);
  const [mode, setMode] = useState('now'); // Host a meeting: 'now' | 'schedule'
  const [schedWhen, setSchedWhen] = useState(nextHourLocal);
  const [schedNote, setSchedNote] = useState('');
  const [scheduled, setScheduled] = useState(null); // just-scheduled meeting, for the "done" screen
  const [myMeetings, setMyMeetings] = useState([]);
  const [cancelling, setCancelling] = useState(null);
  const [busy, setBusy] = useState(false);
  const [outputOpen, setOutputOpen] = useState(false);
  const [outputs, setOutputs] = useState([]);
  const [activeOutput, setActiveOutput] = useState('default');
  const [reconnecting, setReconnecting] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [shared, setShared] = useState(null);
  const [messages, setMessages] = useState([]);
  const [unread, setUnread] = useState(0);
  const [floating, setFloating] = useState([]);
  const [demoPeople, setDemoPeople] = useState(() => [
    demoPerson('demo-ada', 'Ada Okafor'),
    demoPerson('demo-paul', 'Paul Eze', { metadata: JSON.stringify({ cohost: true }) }),
  ]);
  const [, setTick] = useState(0);
  const roomRef = useRef(null);
  const audioBoxRef = useRef(null);
  const lastSharedRef = useRef(null);
  const leavingRef = useRef(false);
  const toastTimer = useRef(null);
  const panelRef = useRef(panel);
  const lastReactionAt = useRef(0);
  const idCounter = useRef(0);
  const bump = () => setTick((t) => t + 1);
  const nextId = () => {
    idCounter.current += 1;
    return idCounter.current;
  };

  useEffect(() => {
    panelRef.current = panel;
    if (panel === 'chat') setUnread(0);
  }, [panel]);

  const flash = (message) => {
    setToast(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 3500);
  };

  const addMessage = (msg) => {
    setMessages((list) => [...list, { id: nextId(), at: Date.now(), ...msg }].slice(-MAX_CHAT_MESSAGES));
    if (!msg.system && !msg.mine && panelRef.current !== 'chat') setUnread((n) => n + 1);
  };

  const addFloating = (label, name) => {
    const id = nextId();
    const offset = Math.floor(Math.random() * 60);
    setFloating((list) => [...list.slice(-12), { id, label, name, offset }]);
    setTimeout(() => setFloating((list) => list.filter((f) => f.id !== id)), 3200);
  };

  // Lobby: what is this meeting? A scheduled one that hasn't started yet is
  // checked again every 15 seconds, so Join appears as soon as the host
  // starts it.
  useEffect(() => {
    if (isStart || !code) return undefined;
    if (!callsAvailable) {
      setInfo({ title: 'Meeting', host: { name: 'Someone' }, open: true, started: true });
      return undefined;
    }
    let timer = null;
    let cancelled = false;
    const check = () => {
      getCallInfo(code)
        .then((data) => {
          if (cancelled) return;
          setInfo(data);
          if (!data.open) setInfoError('This meeting has ended.');
          else if (!data.started && !data.isHost) timer = setTimeout(check, 15000);
        })
        .catch((e) => {
          if (!cancelled) setInfoError(e.message);
        });
    };
    check();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [code, isStart]);

  // Host a meeting: the host's scheduled meetings, to start or share.
  const refreshMeetings = () => {
    if (!callsAvailable) return;
    listMeetings()
      .then((data) => setMyMeetings(data.meetings || []))
      .catch(() => {});
  };
  useEffect(() => {
    if (isStart && !request.inviteName) refreshMeetings();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Hide the page underneath while the call is open.
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  // Keep the screen on during the call.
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

  const sendData = (room, topic, obj, destinationIdentities) => {
    if (!room) return;
    room.localParticipant
      .publishData(new TextEncoder().encode(JSON.stringify(obj)), {
        reliable: true,
        topic,
        ...(destinationIdentities ? { destinationIdentities } : {}),
      })
      .catch(() => {});
  };

  const passagePayload = (p) => ({ type: 'passage', book: p.book, chapter: p.chapter, verse: p.verse || null, version: p.version });

  const handleData = (room, payload, participant, topic) => {
    if (!participant) return;
    let msg;
    try {
      msg = JSON.parse(new TextDecoder().decode(payload));
    } catch {
      return;
    }
    const by = participant.name || 'Someone';

    if (topic === 'bible') {
      const book = BOOK_BY_ID[msg?.book];
      const chapter = Number(msg?.chapter);
      if (msg?.type !== 'passage' || !book || !Number.isInteger(chapter) || chapter < 1 || chapter > book.chapters) return;
      const verse = Number.isInteger(msg.verse) && msg.verse > 0 ? msg.verse : null;
      const passage = { book: book.id, chapter, verse, version: String(msg.version || '') };
      lastSharedRef.current = { ...passage, byIdentity: participant.identity };
      setShared({ ...passage, by, at: Date.now() });
      addMessage({ system: true, text: `${by} shared ${passageLabel(passage)}` });
      // Open the Bible unless they're busy in chat or the people list.
      if (!panelRef.current || panelRef.current === 'bible') setPanel('bible');
      flash(`${by} shared ${passageLabel(passage)}`);
    } else if (topic === 'chat') {
      const text = typeof msg?.text === 'string' ? msg.text.trim().slice(0, MAX_CHAT_LENGTH) : '';
      if (text) addMessage({ name: by, text });
    } else if (topic === 'reaction') {
      if (REACTIONS.includes(msg?.r)) addFloating(msg.r, by);
    } else if (topic === 'moderation') {
      // Only believe hosts and co-hosts.
      if (!roleOf(participant)) return;
      const me = room.localParticipant;
      if (msg?.action === 'mute' && msg.target === me.identity) {
        flash(`${by} muted you. Tap the microphone to speak again.`);
      } else if (msg?.action === 'mute_all' && roleOf(me) !== 'host') {
        flash(`${by} muted everyone. Tap the microphone to speak again.`);
      }
      bump();
    }
  };

  const wireRoom = (room) => {
    room
      .on(RoomEvent.ParticipantConnected, (p) => {
        bump();
        addMessage({ system: true, text: `${p.name || 'Someone'} joined` });
        const last = lastSharedRef.current;
        if (last && last.byIdentity === room.localParticipant.identity) sendData(room, 'bible', passagePayload(last), [p.identity]);
      })
      .on(RoomEvent.ParticipantDisconnected, (p) => {
        bump();
        addMessage({ system: true, text: `${p.name || 'Someone'} left` });
      })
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
      .on(RoomEvent.ParticipantMetadataChanged, (_old, p) => {
        bump();
        if (p?.isLocal) {
          const role = roleOf(p);
          flash(role === 'cohost' ? "You're now a co-host. You can mute and remove people." : role ? '' : 'You are no longer a co-host.');
        }
      })
      .on(RoomEvent.Reconnecting, () => setReconnecting(true))
      .on(RoomEvent.Reconnected, () => setReconnecting(false))
      .on(RoomEvent.AudioPlaybackStatusChanged, () => setAudioBlocked(!room.canPlaybackAudio))
      .on(RoomEvent.DataReceived, (payload, participant, _kind, topic) => handleData(room, payload, participant, topic))
      .on(RoomEvent.Disconnected, (reason) => {
        roomRef.current = null;
        if (leavingRef.current) return;
        setEndedMessage(
          reason === DisconnectReason.ROOM_DELETED
            ? 'The host ended the meeting.'
            : reason === DisconnectReason.PARTICIPANT_REMOVED
              ? 'You were removed from the meeting.'
              : reason === DisconnectReason.DUPLICATE_IDENTITY
                ? 'You joined this meeting from another device.'
                : 'You were disconnected from the meeting.',
        );
        // Not the moment to ask someone who was removed, or whose meeting
        // simply moved to their other device.
        setAskFeedback(reason !== DisconnectReason.PARTICIPANT_REMOVED && reason !== DisconnectReason.DUPLICATE_IDENTITY);
        setPhase('ended');
      });
  };

  const room = roomRef.current;
  const liveMic = room ? room.localParticipant.isMicrophoneEnabled : micOn;
  const liveCam = room ? room.localParticipant.isCameraEnabled : camOn;

  const setMic = async (on) => {
    const r = roomRef.current;
    if (!r) {
      setMicOn(on);
      return;
    }
    try {
      await r.localParticipant.setMicrophoneEnabled(on);
    } catch (e) {
      flash(permissionMessage(e, 'microphone'));
    }
    bump();
  };

  const setCam = async (on) => {
    const r = roomRef.current;
    if (!r) {
      setCamOn(on);
      return;
    }
    try {
      await r.localParticipant.setCameraEnabled(on, on ? { facingMode: facing, resolution: CAMERA_RESOLUTION } : undefined);
    } catch (e) {
      flash(permissionMessage(e, 'camera'));
    }
    bump();
  };

  const flipCamera = async () => {
    const track = roomRef.current?.localParticipant.getTrackPublication(Track.Source.Camera)?.track;
    if (!track) return;
    const next = facing === 'user' ? 'environment' : 'user';
    try {
      await track.restartTrack({ facingMode: next, resolution: CAMERA_RESOLUTION });
      setFacing(next);
    } catch {
      flash("Couldn't switch cameras.");
    }
    bump();
  };

  // Schedule for later: creates the meeting (and its link) without starting it.
  const schedule = async () => {
    setError('');
    const when = new Date(schedWhen);
    if (!schedWhen || Number.isNaN(when.getTime())) {
      setError('Please pick a date and time.');
      return;
    }
    if (when.getTime() < Date.now() - 60 * 1000) {
      setError('Please pick a time in the future.');
      return;
    }
    const meetingTitle = title.trim() || 'Meeting';
    if (!callsAvailable) {
      // Demo mode: keep it on this screen only.
      const demo = { code: `demo${String(Date.now()).slice(-6)}`, title: meetingTitle, scheduledAt: when.toISOString(), description: schedNote.trim(), started: false };
      setScheduled(demo);
      setMyMeetings((list) => [...list, demo]);
      return;
    }
    setBusy(true);
    try {
      const created = await createCall(meetingTitle, undefined, { scheduledAt: when.toISOString(), description: schedNote.trim() });
      setScheduled({ code: created.code, title: created.title, scheduledAt: created.scheduledAt, description: schedNote.trim() });
      refreshMeetings();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const shareMeeting = async (meeting) => {
    const url = callLink(meeting.code);
    const when = meeting.scheduledAt ? ` on ${whenLabel(meeting.scheduledAt)}` : '';
    const text = `Join "${meeting.title}" on Crescamus${when}`;
    if (navigator.share) {
      try {
        await navigator.share({ title: meeting.title, text, url });
        return;
      } catch (e) {
        if (e?.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(`${text}: ${url}`);
      flash('Meeting link copied. Paste it to anyone you want to invite.');
    } catch {
      flash(url);
    }
  };

  const cancelMeeting = async (meeting) => {
    if (cancelling !== meeting.code) {
      setCancelling(meeting.code); // first tap asks "sure?"
      return;
    }
    setCancelling(null);
    try {
      if (callsAvailable) await endCall(meeting.code);
      setMyMeetings((list) => list.filter((m) => m.code !== meeting.code));
      flash('Meeting cancelled.');
    } catch (e) {
      flash(e.message);
    }
  };

  const join = async (startCode) => {
    setError('');
    setPhase('connecting');
    if (!callsAvailable) {
      // Demo mode (no Supabase): show the meeting screen with stand-in people.
      setCallTitle(title.trim() || info?.title || 'Meeting');
      setPhase('live');
      return;
    }
    try {
      let callCode = typeof startCode === 'string' ? startCode : code;
      if (typeof startCode === 'string') setCode(startCode);
      if (!callCode) {
        const created = await createCall(title.trim() || 'Meeting', request.inviteUserId);
        callCode = created.code;
        setCode(callCode);
        request.onCreated?.(callCode);
      }
      const joined = await joinCall(callCode);
      setCallTitle(joined.title);
      setIsHost(joined.isHost);
      const r = new Room(ROOM_OPTIONS);
      roomRef.current = r;
      wireRoom(r);
      await r.connect(joined.url, joined.token);
      setPhase('live');
      r.startAudio().catch(() => {});
      setAudioBlocked(!r.canPlaybackAudio);
      if (micOn) await setMic(true);
      if (camOn) await setCam(true);
    } catch (e) {
      const r = roomRef.current;
      roomRef.current = null;
      leavingRef.current = true;
      await r?.disconnect();
      leavingRef.current = false;
      setError(e?.message || "Couldn't join the meeting. Please try again.");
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
    setEndedMessage(endForEveryone ? 'You ended the meeting.' : 'You left the meeting.');
    setAskFeedback(true);
    setPhase('ended');
  };

  const invite = async () => {
    if (!code) {
      flash('Invites work once the meeting is live on Crescamus.');
      return;
    }
    const url = callLink(code);
    const text = `Join "${callTitle || 'Meeting'}" on Crescamus`;
    if (navigator.share) {
      try {
        await navigator.share({ title: callTitle || 'Meeting', text, url });
        return;
      } catch (e) {
        if (e?.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      flash('Meeting link copied. Paste it to anyone you want to invite.');
    } catch {
      flash(url);
    }
  };

  const sharePassage = (passage) => {
    const r = roomRef.current;
    const clean = { book: passage.book, chapter: passage.chapter, verse: passage.verse || null, version: passage.version };
    lastSharedRef.current = { ...clean, byIdentity: r?.localParticipant.identity ?? 'me' };
    sendData(r, 'bible', passagePayload(clean));
    setShared({ ...clean, by: 'You', at: Date.now() });
    addMessage({ system: true, text: `You shared ${passageLabel(clean)}` });
    flash(`${passageLabel(clean)} is now open for everyone`);
  };

  const sendChat = (text) => {
    const clean = text.slice(0, MAX_CHAT_LENGTH);
    sendData(roomRef.current, 'chat', { text: clean });
    addMessage({ mine: true, name: 'You', text: clean });
  };

  const react = (label) => {
    const now = Date.now();
    if (now - lastReactionAt.current < 400) return;
    lastReactionAt.current = now;
    sendData(roomRef.current, 'reaction', { r: label });
    addFloating(label, 'You');
  };

  const moderate = async (action, person) => {
    if (action === 'remove' && !confirmRemove) {
      setConfirmRemove(person);
      return;
    }
    setConfirmRemove(null);
    const name = person?.name || 'them';
    const done = {
      mute: `${name} is muted.`,
      mute_all: 'Everyone is muted.',
      promote: `${name} is now a co-host.`,
      demote: `${name} is no longer a co-host.`,
      remove: `${name} was removed from the meeting.`,
    }[action];

    if (!callsAvailable) {
      // Demo mode: act on the stand-ins so the screens can be tried out.
      setDemoPeople((list) =>
        action === 'remove'
          ? list.filter((p) => p.identity !== person.identity)
          : list.map((p) => {
              if (action === 'mute_all' || (action === 'mute' && p.identity === person.identity)) return { ...p, isMicrophoneEnabled: false };
              if (p.identity !== person?.identity) return p;
              if (action === 'promote') return { ...p, metadata: JSON.stringify({ cohost: true }) };
              if (action === 'demote') return { ...p, metadata: '' };
              return p;
            }),
      );
      flash(done);
      return;
    }

    try {
      await moderateCall(code, action, person?.identity);
      if (action === 'mute' || action === 'mute_all') {
        sendData(roomRef.current, 'moderation', { action, target: person?.identity ?? null });
      }
      flash(done);
    } catch (e) {
      flash(e.message);
    }
    bump();
  };

  // Choosing where call sound plays. Only some browsers let a web app do
  // this (setSinkId: computers mostly). Android browsers and iPhone Safari
  // don't, so there the sheet explains how the phone routes sound instead.
  const openOutputs = async () => {
    setTrayOpen(false);
    setOutputOpen(true);
    if (!canPickOutput()) {
      setOutputs([]);
      return;
    }
    try {
      const list = await Room.getLocalDevices('audiooutput', false);
      setOutputs(list.filter((d) => d.deviceId));
      setActiveOutput(roomRef.current?.getActiveDevice('audiooutput') || 'default');
    } catch {
      setOutputs([]);
    }
  };

  const pickOutput = async (deviceId) => {
    try {
      if (roomRef.current) await roomRef.current.switchActiveDevice('audiooutput', deviceId);
      setActiveOutput(deviceId);
      setOutputOpen(false);
    } catch {
      flash("Couldn't switch to that device.");
    }
  };

  const togglePanel = (name) => {
    setTrayOpen(false);
    setPanel((p) => (p === name ? null : name));
  };

  // ---- render -------------------------------------------------------------

  let body;
  if (phase === 'lobby' || phase === 'connecting') {
    const hosting = isStart && !request.inviteName; // the "Host a meeting" screen
    const connecting = phase === 'connecting';
    const joinBox = (label) => (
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
        <button type="button" className="call-primary" disabled={connecting} onClick={() => join()}>
          {connecting ? 'Connecting…' : label}
        </button>
      </>
    );

    let card;
    if (scheduled) {
      card = (
        <>
          <h2>Meeting scheduled</h2>
          <p className="call-when">{whenLabel(scheduled.scheduledAt)}</p>
          <p>
            Share the invite so people can add &ldquo;{scheduled.title}&rdquo; to their calendar. You can start it any time
            from Host a meeting, earlier or later than planned.
          </p>
          <div className="call-lobby-actions">
            <button type="button" className="call-primary" onClick={() => shareMeeting(scheduled)}>Share invite</button>
            <button type="button" className="call-secondary" onClick={() => addToCalendar(scheduled)}>Add to my calendar</button>
            <button type="button" className="call-secondary" onClick={() => { setScheduled(null); setMode('now'); setTitle(''); setSchedNote(''); }}>
              Done
            </button>
          </div>
        </>
      );
    } else if (isStart) {
      card = (
        <>
          <h2>{request.inviteName ? `Call ${request.inviteName}` : 'Host a meeting'}</h2>
          <p>
            {request.inviteName
              ? `${request.inviteName} will get a notification and a chat message with a button to join.`
              : 'Start or schedule a virtual prayer or meeting, with the Bible open inside it.'}
          </p>
          {hosting && (
            <div className="call-segment" role="tablist">
              <button type="button" role="tab" aria-selected={mode === 'now'} className={mode === 'now' ? 'on' : ''} onClick={() => { setMode('now'); setError(''); }}>
                Start now
              </button>
              <button type="button" role="tab" aria-selected={mode === 'schedule'} className={mode === 'schedule' ? 'on' : ''} onClick={() => { setMode('schedule'); setError(''); }}>
                Schedule
              </button>
            </div>
          )}
          <label className="call-field">
            <span>Name your {request.inviteName ? 'call' : 'meeting'}</span>
            <input value={title} maxLength={80} placeholder="e.g. Evening Rosary" onChange={(e) => setTitle(e.target.value)} />
          </label>
          {hosting && mode === 'schedule' ? (
            <>
              <label className="call-field">
                <span>Date and time</span>
                <input type="datetime-local" value={schedWhen} min={toLocalInput(new Date())} onChange={(e) => setSchedWhen(e.target.value)} />
              </label>
              <label className="call-field">
                <span>Note for guests (optional)</span>
                <textarea rows={2} maxLength={300} value={schedNote} placeholder="e.g. We'll pray the Sorrowful Mysteries" onChange={(e) => setSchedNote(e.target.value)} />
              </label>
              {error && <div className="call-error">{error}</div>}
              <button type="button" className="call-primary" disabled={busy} onClick={schedule}>
                {busy ? 'Scheduling…' : 'Schedule meeting'}
              </button>
            </>
          ) : (
            joinBox(request.inviteName ? 'Start call' : 'Start meeting')
          )}

          {hosting && myMeetings.length > 0 && (
            <div className="call-meetings">
              <h3>Your scheduled meetings</h3>
              {myMeetings.map((m) => (
                <div className="call-meeting" key={m.code}>
                  <div className="call-meeting-info">
                    <strong>{m.title}</strong>
                    <span>{whenLabel(m.scheduledAt)}{m.started ? ' · started' : ''}</span>
                  </div>
                  <div className="call-meeting-actions">
                    <button type="button" className="start" disabled={connecting} onClick={() => join(m.code)}>
                      {m.started ? 'Rejoin' : 'Start'}
                    </button>
                    <button type="button" onClick={() => shareMeeting(m)}>Share</button>
                    <button type="button" onClick={() => addToCalendar(m)}>Calendar</button>
                    <button type="button" className="danger" onClick={() => cancelMeeting(m)}>
                      {cancelling === m.code ? 'Tap to confirm' : 'Cancel'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      );
    } else if (infoError) {
      card = (
        <>
          <h2>Can't join</h2>
          <p>{infoError}</p>
          <button type="button" className="call-primary" onClick={onClose}>Close</button>
        </>
      );
    } else if (!info) {
      card = <p>Loading the meeting…</p>;
    } else {
      const notStarted = info.started === false;
      card = (
        <>
          <h2>{info.title}</h2>
          <p>
            {info.isHost
              ? notStarted
                ? 'You scheduled this meeting. Start it whenever you are ready.'
                : 'You are hosting this meeting.'
              : `${info.host?.name || 'Someone'} invited you to join.`}
          </p>
          {info.scheduledAt && <p className="call-when">{whenLabel(info.scheduledAt)}</p>}
          {info.description && <p className="call-desc">{info.description}</p>}
          {notStarted && !info.isHost ? (
            <>
              <div className="call-waiting-note">
                The host hasn&rsquo;t started this meeting yet. Keep this screen open and the Join button will appear as soon as they do.
              </div>
              {info.scheduledAt && (
                <button type="button" className="call-secondary" onClick={() => addToCalendar({ code, title: info.title, scheduledAt: info.scheduledAt, description: info.description })}>
                  Add to my calendar
                </button>
              )}
            </>
          ) : (
            joinBox(info.isHost && notStarted ? 'Start meeting' : 'Join meeting')
          )}
        </>
      );
    }

    body = (
      <div className="call-lobby">
        <button type="button" className="call-icon-btn call-lobby-close" onClick={onClose} aria-label="Close">
          <CloseIcon />
        </button>
        <div className="call-lobby-card">
          <div className="call-lobby-badge"><BookIcon /></div>
          {card}
        </div>
      </div>
    );
  } else if (phase === 'ended') {
    body = (
      <div className="call-lobby">
        <div className="call-lobby-card">
          {askFeedback ? (
            <MeetingFeedback code={code} message={endedMessage} onClose={onClose} />
          ) : (
            <>
              <h2>Meeting ended</h2>
              <p>{endedMessage}</p>
              <button type="button" className="call-primary" onClick={onClose}>Close</button>
            </>
          )}
        </div>
      </div>
    );
  } else {
    const demoSelf = {
      identity: 'me',
      name: 'You',
      isLocal: true,
      isSpeaking: false,
      isMicrophoneEnabled: micOn,
      metadata: JSON.stringify({ host: isHost }),
      getTrackPublication: () => undefined,
    };
    const people = room ? [room.localParticipant, ...room.remoteParticipants.values()] : [demoSelf, ...demoPeople];
    const me = people[0];
    const myRole = roleOf(me) || (isHost ? 'host' : null);
    const alone = people.length === 1;

    body = (
      <div className="call-live">
        <header className="call-top">
          <div className="call-top-title">
            <strong>{callTitle || 'Meeting'}</strong>
            <span>{people.length} {people.length === 1 ? 'person' : 'people'}</span>
          </div>
          <div className="call-top-actions">
            <button type="button" className="call-round-btn" onClick={openOutputs} aria-label="Sound output">
              <SpeakerIcon />
            </button>
            <button type="button" className={`call-pill${panel === 'people' ? ' active' : ''}`} onClick={() => togglePanel('people')}>
              <PeopleIcon size={18} /> People
            </button>
          </div>
        </header>

        {reconnecting && <div className="call-banner">Reconnecting…</div>}
        {audioBlocked && (
          <button type="button" className="call-banner call-banner-btn" onClick={() => room?.startAudio().then(() => setAudioBlocked(false)).catch(() => {})}>
            Tap here to hear the others
          </button>
        )}

        <div className={`call-body${panel ? ' with-panel' : ''}`}>
          <div className={`call-stage count-${Math.min(people.length, 5)}`}>
            {people.map((p) => (
              <ParticipantTile
                key={p.identity}
                participant={p}
                mirrored={p.isLocal && facing === 'user'}
                onFlip={p.isLocal && room ? flipCamera : undefined}
              />
            ))}
            {alone && !panel && (
              <div className="call-waiting">
                <p>Waiting for others to join.</p>
                <button type="button" className="call-pill" onClick={invite}>
                  <InviteIcon size={18} /> Share the meeting link
                </button>
              </div>
            )}
          </div>
          <div className="call-floating" aria-hidden="true">
            {floating.map((f) => (
              <div key={f.id} className={`call-float${f.label === 'Amen' ? ' word' : ''}`} style={{ left: `${f.offset}%` }}>
                <span className="call-float-label">{f.label}</span>
                <span className="call-float-name">{f.name}</span>
              </div>
            ))}
          </div>
          <CallBible open={panel === 'bible'} shared={shared} onShare={sharePassage} onClose={() => setPanel(null)} />
          <CallChat open={panel === 'chat'} messages={messages} onSend={sendChat} onClose={() => setPanel(null)} />
          <CallPeople
            open={panel === 'people'}
            people={people}
            myRole={myRole}
            onInvite={invite}
            onAction={moderate}
            onClose={() => setPanel(null)}
          />
        </div>

        {trayOpen && (
          <div className="call-tray" role="group" aria-label="Reactions">
            {REACTIONS.map((r) => (
              <button key={r} type="button" className={r === 'Amen' ? 'word' : ''} onClick={() => react(r)}>
                {r}
              </button>
            ))}
          </div>
        )}

        <nav className="call-controls" aria-label="Call controls">
          <button type="button" className={`call-ctl${liveMic ? '' : ' off'}`} onClick={() => setMic(!liveMic)} aria-label={liveMic ? 'Mute microphone' : 'Unmute microphone'}>
            {liveMic ? <MicIcon /> : <MicOffIcon />}
          </button>
          <button type="button" className={`call-ctl${liveCam ? '' : ' off'}`} onClick={() => setCam(!liveCam)} aria-label={liveCam ? 'Turn camera off' : 'Turn camera on'}>
            {liveCam ? <CamIcon /> : <CamOffIcon />}
          </button>
          <button type="button" className={`call-ctl${trayOpen ? ' active' : ''}`} onClick={() => setTrayOpen(!trayOpen)} aria-label="Reactions" aria-expanded={trayOpen}>
            <SmileIcon />
          </button>
          <button type="button" className={`call-ctl${panel === 'chat' ? ' active' : ''}`} onClick={() => togglePanel('chat')} aria-label={unread ? `Chat, ${unread} unread` : 'Chat'}>
            <ChatIcon />
            {unread > 0 && <span className="call-badge">{unread > 9 ? '9+' : unread}</span>}
          </button>
          <button type="button" className={`call-ctl${panel === 'bible' ? ' active' : ''}`} onClick={() => togglePanel('bible')} aria-label={panel === 'bible' ? 'Hide Bible' : 'Open Bible'}>
            <BookIcon />
          </button>
          <button type="button" className="call-ctl hangup" onClick={() => (myRole === 'host' ? setLeaveOpen(true) : leave(false))} aria-label="Leave meeting">
            <HangUpIcon />
          </button>
        </nav>

        {leaveOpen && (
          <div className="call-sheet-backdrop" onClick={() => setLeaveOpen(false)}>
            <div className="call-sheet" onClick={(e) => e.stopPropagation()}>
              <button type="button" className="call-sheet-btn danger" onClick={() => leave(true)}>End meeting for everyone</button>
              <button type="button" className="call-sheet-btn" onClick={() => leave(false)}>Leave, keep the meeting going</button>
              <button type="button" className="call-sheet-btn muted" onClick={() => setLeaveOpen(false)}>Cancel</button>
            </div>
          </div>
        )}

        {outputOpen && (
          <div className="call-sheet-backdrop" onClick={() => setOutputOpen(false)}>
            <div className="call-sheet" onClick={(e) => e.stopPropagation()}>
              <div className="call-sheet-panel">
                <h3>Play sound through</h3>
                {outputs.length > 1 ? (
                  <div className="call-output-list" role="radiogroup" aria-label="Sound output">
                    {outputs.map((d) => (
                      <button
                        key={d.deviceId}
                        type="button"
                        role="radio"
                        aria-checked={activeOutput === d.deviceId}
                        className={`call-output${activeOutput === d.deviceId ? ' active' : ''}`}
                        onClick={() => pickOutput(d.deviceId)}
                      >
                        <SpeakerIcon />
                        <span>{outputLabel(d)}</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <p>{OUTPUT_HELP[canPickOutput() ? 'single' : devicePlatform()]}</p>
                )}
              </div>
              <button type="button" className="call-sheet-btn muted" onClick={() => setOutputOpen(false)}>Close</button>
            </div>
          </div>
        )}

        {confirmRemove && (
          <div className="call-sheet-backdrop" onClick={() => setConfirmRemove(null)}>
            <div className="call-sheet" onClick={(e) => e.stopPropagation()}>
              <p className="call-sheet-text">
                Remove {confirmRemove.name || 'this person'} from the meeting? They won't be able to rejoin it.
              </p>
              <button type="button" className="call-sheet-btn danger" onClick={() => moderate('remove', confirmRemove)}>Remove</button>
              <button type="button" className="call-sheet-btn muted" onClick={() => setConfirmRemove(null)}>Cancel</button>
            </div>
          </div>
        )}
      </div>
    );
  }

  return createPortal(
    <div className="call-overlay" role="dialog" aria-modal="true" aria-label="Meeting">
      {body}
      {toast && <div className="call-toast" role="status">{toast}</div>}
      <div ref={audioBoxRef} hidden />
    </div>,
    document.body,
  );
}
