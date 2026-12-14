// Mounts the call screen when someone starts a call or opens a call link.
// CallRoom (and livekit-client with it) is lazy-loaded, so the main app
// bundle doesn't grow for people who never use calls.

import { lazy, Suspense, useEffect, useState } from 'react';
import { captureCallLinkFromUrl, onOpenCall, takePendingCall } from '../lib/calls';

const CallRoom = lazy(() => import('./CallRoom'));

// Runs once at load, before anything can redirect away from /call/<code>.
captureCallLinkFromUrl();

export default function CallHost({ enabled }) {
  const [request, setRequest] = useState(null);

  useEffect(() => onOpenCall((req) => setRequest(req)), []);

  // A call link opened before signing in waits here until sign-in finishes.
  useEffect(() => {
    if (!enabled || request) return;
    const code = takePendingCall();
    if (code) setRequest({ code });
  }, [enabled, request]);

  if (!enabled || !request) return null;
  return (
    <Suspense fallback={<div className="call-loading" aria-live="polite">Opening call…</div>}>
      <CallRoom key={request.code || 'new'} request={request} onClose={() => setRequest(null)} />
    </Suspense>
  );
}
