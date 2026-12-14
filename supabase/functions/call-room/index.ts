// Voice/video calls ("Pray Together"). The audio and video run on LiveKit
// Cloud; this function is the gatekeeper in front of it. It:
//   create -- starts a call for the signed-in user and returns its code
//   info   -- what the lobby shows before joining (title, host)
//   join   -- checks the caller may join, then signs a LiveKit access token
//   end    -- host only: closes the call for everyone
//
// LiveKit tokens are JWTs signed with the project's API secret, which must
// never reach a browser -- hence a server function. They're signed here
// with Web Crypto (HS256) rather than pulling in livekit-server-sdk.
//
// Deploy with: `supabase functions deploy call-room`
// Secrets needed (Dashboard -> Edge Functions -> Secrets):
//   LIVEKIT_URL         -- wss://<project>.livekit.cloud
//   LIVEKIT_API_KEY     -- from LiveKit Cloud -> Settings -> Keys
//   LIVEKIT_API_SECRET  -- same place; never commit it

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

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
const CODE_PATTERN = /^[a-z0-9]{10}$/;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

// ---- LiveKit token signing -------------------------------------------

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

// Removes the room on LiveKit, which disconnects everyone still in it.
async function deleteLiveKitRoom(room: string) {
  const token = await signLiveKitToken({ video: { roomCreate: true } });
  const httpUrl = LIVEKIT_URL.replace(/^wss:/, "https:").replace(/^ws:/, "http:");
  await fetch(`${httpUrl}/twirp/livekit.RoomService/DeleteRoom`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ room }),
  }).catch(() => {}); // the room may already be gone once everyone left
}

// ---- helpers ------------------------------------------------------------

function newCode() {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

async function loadRoom(code: unknown) {
  if (typeof code !== "string" || !CODE_PATTERN.test(code)) return null;
  const { data } = await admin
    .from("call_rooms")
    .select("id, code, title, host_id, created_at, ended_at, host:profiles!call_rooms_host_id_fkey (full_name, username, avatar_url)")
    .eq("code", code)
    .maybeSingle();
  return data;
}

function roomIsOpen(room: { created_at: string; ended_at: string | null }) {
  return !room.ended_at && Date.now() - new Date(room.created_at).getTime() < CALL_LIFETIME_MS;
}

async function eitherBlocked(a: string, b: string) {
  if (a === b) return false;
  const { count } = await admin
    .from("blocks")
    .select("blocker_id", { count: "exact", head: true })
    .or(`and(blocker_id.eq.${a},blocked_id.eq.${b}),and(blocker_id.eq.${b},blocked_id.eq.${a})`);
  return (count ?? 0) > 0;
}

const hostSummary = (room: any) => ({
  name: room.host?.full_name || room.host?.username || "Someone",
  username: room.host?.username ?? "",
  avatar: room.host?.avatar_url ?? "",
});

// ---- handler ------------------------------------------------------------

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!LIVEKIT_URL || !LIVEKIT_API_KEY || !LIVEKIT_API_SECRET) {
    return json({ error: "Calls aren't set up yet." }, 503);
  }

  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return json({ error: "Please sign in to use calls." }, 401);
  const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: { user } } = await userClient.auth.getUser();
  if (!user) return json({ error: "Please sign in to use calls." }, 401);

  let body: { action?: string; code?: string; title?: string };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid request" }, 400);
  }

  if (body.action === "create") {
    const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const { count } = await admin
      .from("call_rooms")
      .select("id", { count: "exact", head: true })
      .eq("host_id", user.id)
      .gte("created_at", since);
    if ((count ?? 0) >= MAX_CALLS_PER_HOUR) {
      return json({ error: "You've started a lot of calls in the last hour. Please try again a little later." }, 429);
    }
    const title = (typeof body.title === "string" ? body.title.trim() : "").slice(0, 80) || "Prayer call";
    for (let attempt = 0; attempt < 3; attempt++) {
      const code = newCode();
      const { error } = await admin.from("call_rooms").insert({ code, title, host_id: user.id });
      if (!error) return json({ code, title });
      if (!String(error.message).includes("duplicate")) return json({ error: error.message }, 500);
    }
    return json({ error: "Could not start the call. Please try again." }, 500);
  }

  const room = await loadRoom(body.code);
  if (!room) return json({ error: "This call link isn't valid." }, 404);
  const isHost = room.host_id === user.id;

  if (body.action === "info") {
    return json({ title: room.title, host: hostSummary(room), isHost, open: roomIsOpen(room) });
  }

  if (body.action === "join") {
    if (!roomIsOpen(room)) return json({ error: "This call has ended." }, 410);
    if (await eitherBlocked(room.host_id, user.id)) return json({ error: "You can't join this call." }, 403);

    const { data: me } = await admin
      .from("profiles")
      .select("full_name, username, avatar_url")
      .eq("id", user.id)
      .maybeSingle();
    const token = await signLiveKitToken({
      sub: user.id,
      name: me?.full_name || me?.username || "Guest",
      metadata: JSON.stringify({ username: me?.username ?? "", avatar: me?.avatar_url ?? "", host: isHost }),
      video: {
        room: room.code,
        roomJoin: true,
        canPublish: true,
        canSubscribe: true,
        canPublishData: true,
        ...(isHost ? { roomAdmin: true } : {}),
      },
    });
    return json({ token, url: LIVEKIT_URL, title: room.title, isHost, host: hostSummary(room) });
  }

  if (body.action === "end") {
    if (!isHost) return json({ error: "Only the person who started the call can end it for everyone." }, 403);
    await admin.from("call_rooms").update({ ended_at: new Date().toISOString() }).eq("id", room.id);
    await deleteLiveKitRoom(room.code);
    return json({ ended: true });
  }

  return json({ error: "Unknown action" }, 400);
});
