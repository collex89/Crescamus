// Voice/video calls ("Pray Together"). The media runs on LiveKit Cloud; the
// call-room edge function decides who may join and hands out access tokens
// (see supabase/functions/call-room). This file is the app's side of that:
// talking to the function, the shareable call link, and a tiny open/close
// signal so any button in the app can start or join a call without
// threading state through App.jsx.

import { supabase, isSupabaseConfigured } from './supabase';

export const CALL_CODE_PATTERN = /^[a-z0-9]{10}$/;
const PENDING_KEY = 'crescamus-pending-call';
const PENDING_TTL_MS = 60 * 60 * 1000;

export const callsAvailable = isSupabaseConfigured;

export function callLink(code) {
  return `${window.location.origin}/call/${code}`;
}

async function callRoom(body) {
  if (!supabase) throw new Error('Calls need a connection to Crescamus.');
  const { data, error } = await supabase.functions.invoke('call-room', { body });
  if (error) {
    // supabase-js wraps non-2xx replies; the function's own message is
    // the useful part ("This call has ended.", etc.).
    let message = 'Something went wrong. Please try again.';
    try {
      const parsed = await error.context?.json?.();
      if (parsed?.error) message = parsed.error;
    } catch {
      /* keep the generic message */
    }
    throw new Error(message);
  }
  return data;
}

// invite: a user id to send an 'X is calling you' notification to.
export const createCall = (title, invite) => callRoom({ action: 'create', title, invite });
export const getCallInfo = (code) => callRoom({ action: 'info', code });
export const joinCall = (code) => callRoom({ action: 'join', code });
export const endCall = (code) => callRoom({ action: 'end', code });
// action: 'promote' | 'demote' | 'mute' | 'mute_all' | 'remove'
export const moderateCall = (code, action, target) => callRoom({ action, code, target });

// ---- arriving through a /call/<code> link --------------------------------
// The code is parked in localStorage first, so it survives signing in
// (including the round trip through Google) before the call opens.

// The code in a /call/<code> address or full call link, if it is one.
export function callCodeFromUrl(url) {
  const match = String(url || '').match(/\/call\/([a-z0-9]{10})(?:[/?#]|$)/);
  return match ? match[1] : null;
}

export function captureCallLinkFromUrl() {
  if (typeof window === 'undefined') return;
  const match = window.location.pathname.match(/^\/call\/([a-z0-9]{10})\/?$/);
  if (!match) return;
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify({ code: match[1], at: Date.now() }));
  } catch {
    /* private mode: the link just won't survive a sign-in */
  }
  window.history.replaceState(null, '', '/');
}

export function takePendingCall() {
  try {
    const raw = localStorage.getItem(PENDING_KEY);
    if (!raw) return null;
    localStorage.removeItem(PENDING_KEY);
    const { code, at } = JSON.parse(raw);
    if (!CALL_CODE_PATTERN.test(code) || Date.now() - at > PENDING_TTL_MS) return null;
    return code;
  } catch {
    return null;
  }
}

// ---- open/close signal ----------------------------------------------------

const listeners = new Set();

// request: { code } to join an existing call, or { start: true } to start one.
// A start request may also carry title (prefilled name), inviteUserId (who
// gets the 'is calling you' notification) and onCreated(code).
export function openCall(request) {
  listeners.forEach((fn) => fn(request));
}

export function onOpenCall(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
