import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { wrapSelection, prefixLines } from '../lib/textFormatting';

// Matches the comments.text check constraint (schema.sql). The counter shows
// near the limit so a long comment is never silently dropped on save.
export const COMMENT_MAX_LENGTH = 1000;
const COUNTER_FROM = COMMENT_MAX_LENGTH - 200;
const MAX_HEIGHT = 180;

// On a phone the Enter key is how you start a new paragraph, so it does that
// and the arrow button sends. With a real keyboard, Enter sends and
// Shift+Enter starts a new line, the way most chat boxes work.
const isTouch = () => typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;

// The comment and reply box: a growing text box with the same bold, italic,
// quote and list buttons as the post composer. The buttons appear once you
// start writing so a closed drawer stays compact.
export default function CommentEditor({
  value, onChange, onSubmit, onBlur, placeholder, autoFocus, className = '', suggestionsOpen, Icons, avatar,
}) {
  const ref = useRef(null);
  const [focused, setFocused] = useState(false);
  const text = value || '';
  const over = text.length > COMMENT_MAX_LENGTH;
  const canSend = text.trim().length > 0 && !over;

  // Grow with the text up to MAX_HEIGHT, then scroll inside the box.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`;
    el.style.overflowY = el.scrollHeight > MAX_HEIGHT ? 'auto' : 'hidden';
  }, [text]);

  useEffect(() => { if (autoFocus) ref.current?.focus({ preventScroll: true }); }, [autoFocus]);

  const setValue = (v) => onChange(v, ref.current);
  const send = () => { if (canSend) onSubmit(); };
  const format = (fn, marker) => fn(ref.current, text, setValue, marker);

  return (
    <div className={`comment-input-box ${className}`}>
      {avatar && <img src={avatar} className="comment-input-avatar" alt="" />}
      <div className={`comment-editor ${focused || text ? 'is-open' : ''}`}>
        <textarea
          ref={ref}
          rows={1}
          className="comment-input comment-textarea"
          placeholder={placeholder}
          value={text}
          onChange={(e) => onChange(e.target.value, e.target)}
          onFocus={() => setFocused(true)}
          onBlur={() => { setFocused(false); onBlur?.(); }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || suggestionsOpen || e.nativeEvent.isComposing) return;
            const sendKey = e.ctrlKey || e.metaKey || (!e.shiftKey && !isTouch());
            if (sendKey) { e.preventDefault(); send(); }
          }}
        />
        {(focused || text) && (
          // preventDefault keeps focus (and the phone keyboard) in the box
          // when a button is tapped, the same as the post composer.
          <div className="comment-editor-tools" onMouseDown={(e) => { if (e.target.closest('button')) e.preventDefault(); }}>
            <button type="button" className="composer-format-btn" title="Bold" aria-label="Bold" onClick={() => format(wrapSelection, '**')}><Icons.Bold /></button>
            <button type="button" className="composer-format-btn" title="Italic" aria-label="Italic" onClick={() => format(wrapSelection, '*')}><Icons.Italic /></button>
            <button type="button" className="composer-format-btn" title="Quote" aria-label="Quote" onClick={() => format(prefixLines, '> ')}><Icons.Quote /></button>
            <button type="button" className="composer-format-btn" title="Bullet list" aria-label="Bullet list" onClick={() => format(prefixLines, '- ')}><Icons.ListBullet /></button>
            {text.length >= COUNTER_FROM && (
              <span className={`composer-char-count comment-char-count ${over ? 'over-limit' : 'near-limit'}`}>
                {text.length}/{COMMENT_MAX_LENGTH}
              </span>
            )}
          </div>
        )}
      </div>
      <button type="button" className="comment-submit-btn" onClick={send} disabled={!canSend} aria-label="Send comment">
        <Icons.ArrowRight />
      </button>
    </div>
  );
}
