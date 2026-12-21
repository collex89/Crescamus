// Broadcast: sends a real Web Push notification (the kind that
// shows up in the phone's own notification tray, same as any other app --
// not just the in-app bell) to every currently-saved push subscription.
// Unlike send-reminder-pushes, this isn't on a schedule and doesn't check
// per-user reminder settings -- it fires once, to everyone who has push
// notifications enabled at all, whenever this function is invoked.
//
// Reuses the same VAPID keys already configured for send-reminder-pushes
// (Edge Function secrets are shared project-wide), but checks its own
// secret (ANNOUNCEMENT_SECRET) rather than CRON_SECRET, since this isn't
// called by pg_cron and that value was never meant to be reused here.
//
// Deploy with: `supabase functions deploy send-announcement-push --no-verify-jwt`
// Invoke with: curl -X POST https://<project-ref>.supabase.co/functions/v1/send-announcement-push \
//   -H "X-Announcement-Secret: <the ANNOUNCEMENT_SECRET value>" \
//   -H "Content-Type: application/json" -d '{"title": "Crescamus", "body": "..."}'
//
// The message is sent with each request (no redeploy for a new announcement).
// A request without a title and body is refused before anything is sent.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const ANNOUNCEMENT_SECRET = Deno.env.get("ANNOUNCEMENT_SECRET")!;
const VAPID_PUBLIC_KEY = Deno.env.get("VAPID_PUBLIC_KEY")!;
const VAPID_PRIVATE_KEY = Deno.env.get("VAPID_PRIVATE_KEY")!;
const VAPID_SUBJECT = Deno.env.get("VAPID_SUBJECT")!;

webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
);


Deno.serve(async (req) => {
  if (req.headers.get("X-Announcement-Secret") !== ANNOUNCEMENT_SECRET) {
    return new Response("Unauthorized", { status: 401 });
  }

  let payload: { title?: string; body?: string };
  try {
    payload = await req.json();
  } catch {
    payload = {};
  }
  const title = typeof payload.title === "string" ? payload.title.trim() : "";
  const body = typeof payload.body === "string" ? payload.body.trim() : "";
  if (!title || !body) {
    return new Response(JSON.stringify({ error: "Both 'title' and 'body' are required" }), { status: 400 });
  }
  const MESSAGE = { title: title.slice(0, 80), body: body.slice(0, 240) };

  const { data: subs, error } = await supabase
    .from("push_subscriptions")
    .select("endpoint, p256dh, auth");

  if (error) {
    return new Response(JSON.stringify({ error: error.message }), { status: 500 });
  }

  let sent = 0;
  let failed = 0;

  for (const sub of subs || []) {
    try {
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        JSON.stringify(MESSAGE),
        { urgency: "high", TTL: 24 * 3600 } // high, or Android holds it while the phone sleeps
      );
      sent++;
    } catch (err) {
      failed++;
      const status = (err as { statusCode?: number })?.statusCode;
      if (status === 404 || status === 410) {
        await supabase.from("push_subscriptions").delete().eq("endpoint", sub.endpoint);
      }
    }
  }

  return new Response(JSON.stringify({ sent, failed, total: (subs || []).length }), { status: 200 });
});
