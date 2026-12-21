// Voice/video calls ("Pray Together"). The audio and video run on LiveKit
// Cloud; this function is the gatekeeper in front of it. It:
//   create   -- starts a call for the signed-in user and returns its code;
//               with 'invite' (a user id) it also pushes "X is calling you"
//               to that person's devices, which opens the call when tapped
//   info     -- what the lobby shows before joining (title, host)
//   join     -- checks the caller may join, then signs a LiveKit access token
//   end      -- host only: closes the call for everyone
//   feedback -- a 1-5 star rating and/or a comment, asked for after a meeting
//   promote / demote -- host only: make someone a co-host, or undo it
//   mute     -- host or co-host: mute one person's microphone
//   mute_all -- host or co-host: mute everyone except the hosts
//   remove   -- host or co-host: remove someone; they can't rejoin this call
//
// LiveKit tokens are JWTs signed with the project's API secret, which must
// never reach a browser -- hence a server function. They're signed here
// with Web Crypto (HS256) rather than pulling in livekit-server-sdk, and
// moderation goes through LiveKit's RoomService HTTP API with the same key.
//
// Deploy with: `supabase functions deploy call-room`
// Secrets needed (Dashboard -> Edge Functions -> Secrets):
//   LIVEKIT_URL         -- wss://<project>.livekit.cloud
//   LIVEKIT_API_KEY     -- from LiveKit Cloud -> Settings -> Keys
//   LIVEKIT_API_SECRET  -- same place; never commit it

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const LIVEKIT_URL = Deno.env.get("LIVEKIT_URL") ?? "";
const LIVEKIT_API_KEY = Deno.env.get("LIVEKIT_API_KEY") ?? "";
const LIVEKIT_API_SECRET = Deno.env.get("LIVEKIT_API_SECRET") ?? "";

const CALL_LIFETIME_MS = 24 * 60 * 60 * 1000; // a link stops working a day after the call was started
const TOKEN_TTL_SECONDS = 6 * 60 * 60;
const MAX_CALLS_PER_HOUR = 10;
// LiveKit's free plan allows 100 people connected across all calls at once;
// capping each call keeps one big call from crowding out everyone else.
const MAX_PEOPLE_PER_CALL = 30;
const MAX_FEEDBACK_LENGTH = 1000;
const CODE_PATTERN = /^[a-z0-9]{10}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const VAPID_PUBLIC_KEY = Deno.env.get("VAPID_PUBLIC_KEY") ?? "";
const VAPID_PRIVATE_KEY = Deno.env.get("VAPID_PRIVATE_KEY") ?? "";
const VAPID_SUBJECT = Deno.env.get("VAPID_SUBJECT") ?? "";
const pushReady = !!(VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY && VAPID_SUBJECT);
if (pushReady) webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

// ---- LiveKit ----------------------------------------------------------------

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64urlJson = (obj: unknown) => b64url(new TextEncoder().encode(JSON.stringify(obj)));

async function signLiveKitToken(claims: Record<string, unknown>) {
  const now = Math.floor(Date.now() / 1000);
  const payload = { iss: LIVEKIT_API_KEY, nbf: now - 10, exp: now + TOKEN_TTL_SECONDS, ...claims };
  const unsigned = `${b64urlJson({ alg: "HS256", typ: "JWT" })}.${b64urlJson(payload)}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(LIVEKIT_API_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(unsigned)));
  return `${unsigned}.${b64url(sig)}`;
}

async function roomService(method: string, room: string, body: Record<string, unknown>) {
  const token = await signLiveKitToken({ video: { room, roomAdmin: true, roomCreate: true } });
  const httpUrl = LIVEKIT_URL.replace(/^wss:/, "https:").replace(/^ws:/, "http:");
  const res = await fetch(`${httpUrl}/twirp/livekit.RoomService/${method}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ room, ...body }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.msg || `LiveKit ${method} failed (${res.status})`);
  return data;
}

type LkTrack = { sid?: string; source?: string | number };
type LkParticipant = { identity?: string; metadata?: string; tracks?: LkTrack[] };

async function listParticipants(room: string): Promise<LkParticipant[]> {
  try {
    const data = await roomService("ListParticipants", room, {});
    return data.participants ?? [];
  } catch {
    return []; // nobody has joined yet, so LiveKit has no room
  }
}

const isMicTrack = (t: LkTrack) => t.source === "MICROPHONE" || t.source === 2;

async function muteMic(room: string, p: LkParticipant) {
  for (const t of p.tracks ?? []) {
    if (isMicTrack(t) && t.sid) {
      await roomService("MutePublishedTrack", room, { identity: p.identity, track_sid: t.sid, muted: true }).catch(() => {});
    }
  }
}

// Keep the "Host"/"Co-host" badge everyone sees in step with the database.
async function setCohostBadge(room: string, identity: string, cohost: boolean) {
  const person = (await listParticipants(room)).find((p) => p.identity === identity);
  if (!person) return;
  let meta: Record<string, unknown> = {};
  try {
    meta = person.metadata ? JSON.parse(person.metadata) : {};
  } catch {
    /* start fresh */
  }
  await roomService("UpdateParticipant", room, { identity, metadata: JSON.stringify({ ...meta, cohost }) }).catch(() => {});
}

// ---- "X is calling you" ------------------------------------------------------

// Same push subscriptions and keys as send-interaction-push. Best effort:
// the chat message the app also sends is the record if this doesn't arrive.
async function pushCallInvite(recipientId: string, callerName: string, code: string, title: string) {
  if (!pushReady) return;
  const { data: subs } = await admin
    .from("push_subscriptions")
    .select("endpoint, p256dh, auth")
    .eq("user_id", recipientId);
  const payload = JSON.stringify({
    title: `${callerName} is calling you`,
    body: title && title !== "Prayer call" && title !== "Meeting" && !title.startsWith("Call with ") ? `${title}. Tap to join.` : "Tap to join the call.",
    tag: `call-${code}`,
    url: `/call/${code}`,
    call: true,
  });
  for (const sub of subs ?? []) {
    try {
      await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, { TTL: 120, urgency: "high" });
    } catch (err) {
      const status = (err as { statusCode?: number })?.statusCode;
      if (status === 404 || status === 410) {
        await admin.from("push_subscriptions").delete().eq("endpoint", sub.endpoint);
      }
    }
  }
}

// ---- helpers ----------------------------------------------------------------

function newCode() {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

type CallRow = {
  id: string;
  code: string;
  title: string;
  host_id: string;
  created_at: string;
  ended_at: string | null;
  cohost_ids?: string[]; // added in migration 031
  removed_ids?: string[]; // added in migration 031
  scheduled_at?: string | null; // added in migration 032
  started_at?: string | null; // added in migration 032
  description?: string; // added in migration 032
  host?: { full_name?: string; username?: string; avatar_url?: string } | null;
};

// A meeting started on the spot is live from the moment it's created; a
// scheduled one only once the host presses Start (whenever they like).
const hasStarted = (room: CallRow) => !room.scheduled_at || !!room.started_at;

async function loadRoom(code: unknown): Promise<CallRow | null> {
  if (typeof code !== "string" || !CODE_PATTERN.test(code)) return null;
  // "*" rather than a column list, so calls keep working even before
  // migration 031 (cohost_ids / removed_ids) has been run.
  const { data } = await admin
    .from("call_rooms")
    .select("*, host:profiles!call_rooms_host_id_fkey (full_name, username, avatar_url)")
    .eq("code", code)
    .maybeSingle();
  return data as CallRow | null;
}

// A link stays usable for a day after the meeting started (or, if it hasn't
// yet, after the time it was scheduled for), until the host ends it.
function roomIsOpen(room: CallRow) {
  const anchor = room.started_at || room.scheduled_at || room.created_at;
  return !room.ended_at && Date.now() - new Date(anchor).getTime() < CALL_LIFETIME_MS;
}

async function updateLists(room: CallRow, patch: { cohost_ids?: string[]; removed_ids?: string[] }) {
  if (room.cohost_ids === undefined) {
    throw new Error("Host controls need one more database update (migration 031).");
  }
  const { error } = await admin.from("call_rooms").update(patch).eq("id", room.id);
  if (error) throw new Error(error.message);
}

async function eitherBlocked(a: string, b: string) {
  if (a === b) return false;
  const { count } = await admin
    .from("blocks")
    .select("blocker_id", { count: "exact", head: true })
    .or(`and(blocker_id.eq.${a},blocked_id.eq.${b}),and(blocker_id.eq.${b},blocked_id.eq.${a})`);
  return (count ?? 0) > 0;
}

const hostSummary = (room: CallRow) => ({
  name: room.host?.full_name || room.host?.username || "Someone",
  username: room.host?.username ?? "",
  avatar: room.host?.avatar_url ?? "",
});

// ---- handler ----------------------------------------------------------------

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!LIVEKIT_URL || !LIVEKIT_API_KEY || !LIVEKIT_API_SECRET) {
    return json({ error: "Meetings aren't set up yet." }, 503);
  }

  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return json({ error: "Please sign in to use meetings." }, 401);
  const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: { user } } = await userClient.auth.getUser();
  if (!user) return json({ error: "Please sign in to use meetings." }, 401);

  let body: {
    action?: string;
    code?: string;
    title?: string;
    target?: string;
    invite?: string;
    scheduled_at?: string;
    description?: string;
    rating?: number;
    comment?: string;
  };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid request" }, 400);
  }

  // The host's scheduled meetings that haven't been held and ended yet.
  if (body.action === "list") {
    const since = new Date(Date.now() - CALL_LIFETIME_MS).toISOString();
    const { data, error } = await admin
      .from("call_rooms")
      .select("code, title, description, scheduled_at, started_at")
      .eq("host_id", user.id)
      .is("ended_at", null)
      .not("scheduled_at", "is", null)
      .gte("scheduled_at", since)
      .order("scheduled_at", { ascending: true })
      .limit(20);
    if (error) return json({ meetings: [] }); // before migration 032
    return json({
      meetings: (data ?? []).map((m) => ({
        code: m.code,
        title: m.title,
        description: m.description ?? "",
        scheduledAt: m.scheduled_at,
        started: !!m.started_at,
      })),
    });
  }

  if (body.action === "create") {
    const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const { count } = await admin
      .from("call_rooms")
      .select("id", { count: "exact", head: true })
      .eq("host_id", user.id)
      .gte("created_at", since);
    if ((count ?? 0) >= MAX_CALLS_PER_HOUR) {
      return json({ error: "You've created a lot of meetings in the last hour. Please try again a little later." }, 429);
    }
    const title = (typeof body.title === "string" ? body.title.trim() : "").slice(0, 80) || "Meeting";
    const description = (typeof body.description === "string" ? body.description.trim() : "").slice(0, 300);

    let scheduledAt: string | null = null;
    if (body.scheduled_at) {
      const when = Date.parse(body.scheduled_at);
      if (Number.isNaN(when)) return json({ error: "Please pick a valid date and time." }, 400);
      if (when < Date.now() - 60 * 1000) return json({ error: "Please pick a time in the future." }, 400);
      if (when > Date.now() + 90 * 24 * 60 * 60 * 1000) {
        return json({ error: "Meetings can be scheduled up to 90 days ahead." }, 400);
      }
      scheduledAt = new Date(when).toISOString();
    }

    for (let attempt = 0; attempt < 3; attempt++) {
      const code = newCode();
      const row: Record<string, unknown> = { code, title, host_id: user.id };
      if (scheduledAt) row.scheduled_at = scheduledAt;
      if (description) row.description = description;
      const { error } = await admin.from("call_rooms").insert(row);
      if (!error) {
        const invite = body.invite ?? "";
        if (!scheduledAt && UUID_PATTERN.test(invite) && invite !== user.id && !(await eitherBlocked(user.id, invite))) {
          const { data: me } = await admin.from("profiles").select("full_name, username").eq("id", user.id).maybeSingle();
          await pushCallInvite(invite, me?.full_name || me?.username || "Someone", code, title);
        }
        return json({ code, title, scheduledAt });
      }
      if (String(error.message).includes("scheduled_at") || String(error.message).includes("description")) {
        return json({ error: "Scheduling needs one more database update (migration 032)." }, 500);
      }
      if (!String(error.message).includes("duplicate")) return json({ error: error.message }, 500);
    }
    return json({ error: "Could not create the meeting. Please try again." }, 500);
  }

  const room = await loadRoom(body.code);
  if (!room) return json({ error: "This meeting link isn't valid." }, 404);
  const cohosts = room.cohost_ids ?? [];
  const removed = room.removed_ids ?? [];
  const isHost = room.host_id === user.id;
  const isCohost = !isHost && cohosts.includes(user.id);

  if (body.action === "info") {
    return json({
      title: room.title,
      host: hostSummary(room),
      isHost,
      open: roomIsOpen(room),
      started: hasStarted(room),
      scheduledAt: room.scheduled_at ?? null,
      description: room.description ?? "",
    });
  }

  if (body.action === "join") {
    if (!roomIsOpen(room)) return json({ error: "This meeting has ended." }, 410);
    if (removed.includes(user.id)) return json({ error: "You were removed from this meeting." }, 403);
    if (await eitherBlocked(room.host_id, user.id)) return json({ error: "You can't join this meeting." }, 403);
    if (!hasStarted(room)) {
      if (!isHost) return json({ error: "The host hasn't started this meeting yet.", notStarted: true }, 409);
      // The host can start a scheduled meeting whenever they like.
      await admin.from("call_rooms").update({ started_at: new Date().toISOString() }).eq("id", room.id);
    }
    // The host can always get into their own meeting, even a full one.
    if (!isHost) {
      const people = await listParticipants(room.code);
      const alreadyIn = people.some((p) => p.identity === user.id); // rejoining after a dropped connection
      if (!alreadyIn && people.length >= MAX_PEOPLE_PER_CALL) {
        return json({ error: `This meeting is full. Up to ${MAX_PEOPLE_PER_CALL} people can be in a meeting at once.` }, 403);
      }
    }

    const { data: me } = await admin
      .from("profiles")
      .select("full_name, username, avatar_url")
      .eq("id", user.id)
      .maybeSingle();
    const token = await signLiveKitToken({
      sub: user.id,
      name: me?.full_name || me?.username || "Guest",
      metadata: JSON.stringify({ username: me?.username ?? "", avatar: me?.avatar_url ?? "", host: isHost, cohost: isCohost }),
      video: {
        room: room.code,
        roomJoin: true,
        canPublish: true,
        canSubscribe: true,
        canPublishData: true,
      },
    });
    return json({ token, url: LIVEKIT_URL, title: room.title, isHost, isCohost, host: hostSummary(room) });
  }

  if (body.action === "end") {
    if (!isHost) return json({ error: "Only the host can end the meeting for everyone." }, 403);
    await admin.from("call_rooms").update({ ended_at: new Date().toISOString() }).eq("id", room.id);
    await roomService("DeleteRoom", room.code, {}).catch(() => {}); // may already be gone
    return json({ ended: true });
  }

  // Works after the meeting has ended, which is when people are asked.
  if (body.action === "feedback") {
    if (!hasStarted(room)) return json({ error: "This meeting hasn't started yet." }, 409);
    const rating = body.rating ?? null;
    if (rating !== null && !(Number.isInteger(rating) && rating >= 1 && rating <= 5)) {
      return json({ error: "Please choose between 1 and 5 stars." }, 400);
    }
    const comment = (typeof body.comment === "string" ? body.comment.trim() : "").slice(0, MAX_FEEDBACK_LENGTH);
    if (rating === null && !comment) return json({ error: "Please choose a rating or write a comment." }, 400);
    const { error } = await admin
      .from("meeting_feedback")
      .upsert({ room_id: room.id, user_id: user.id, rating, comment, created_at: new Date().toISOString() });
    if (error) {
      console.error("meeting_feedback:", error.message);
      return json({ error: "Your feedback couldn't be saved. Please try again." }, 500);
    }
    return json({ ok: true });
  }

  // ---- moderation ----
  if (!["promote", "demote", "mute", "mute_all", "remove"].includes(body.action ?? "")) {
    return json({ error: "Unknown action" }, 400);
  }
  if (!isHost && !isCohost) return json({ error: "Only the host or a co-host can do that." }, 403);
  if (!roomIsOpen(room)) return json({ error: "This meeting has ended." }, 410);

  try {
    if (body.action === "mute_all") {
      const people = await listParticipants(room.code);
      await Promise.all(
        people
          .filter((p) => p.identity !== user.id && p.identity !== room.host_id)
          .map((p) => muteMic(room.code, p)),
      );
      return json({ ok: true });
    }

    const target = body.target ?? "";
    if (!UUID_PATTERN.test(target)) return json({ error: "Who is this for?" }, 400);
    if (target === user.id) return json({ error: "You can't do that to yourself." }, 400);
    if (target === room.host_id) return json({ error: "The host can't be muted or removed." }, 403);
    const targetIsCohost = cohosts.includes(target);

    if (body.action === "promote" || body.action === "demote") {
      if (!isHost) return json({ error: "Only the host can choose co-hosts." }, 403);
      const next = body.action === "promote"
        ? Array.from(new Set([...cohosts, target]))
        : cohosts.filter((id) => id !== target);
      await updateLists(room, { cohost_ids: next });
      await setCohostBadge(room.code, target, body.action === "promote");
      return json({ ok: true });
    }

    if (body.action === "mute") {
      const person = (await listParticipants(room.code)).find((p) => p.identity === target);
      if (person) await muteMic(room.code, person);
      return json({ ok: true });
    }

    // remove
    if (targetIsCohost && !isHost) return json({ error: "Only the host can remove a co-host." }, 403);
    await updateLists(room, {
      removed_ids: Array.from(new Set([...removed, target])),
      cohost_ids: cohosts.filter((id) => id !== target),
    });
    await roomService("RemoveParticipant", room.code, { identity: target }).catch(() => {}); // they may have left already
    return json({ ok: true });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "Something went wrong." }, 500);
  }
});
