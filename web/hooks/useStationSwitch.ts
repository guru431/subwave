'use client';

// Shared "station switch in flight" machinery for the sidebar switcher and the
// /admin/stations panel. station.id is boot-frozen
// (controller/src/routes/public.ts), so a /state response carrying the target id
// (or multiStation for CONVERT_SENTINEL) means the restart completed; then hard
// reload so every hook re-derives from the new station's settings.

import { useEffect, useState } from 'react';
import { useAdminAuth } from '../lib/adminAuth';

// Target value for a fresh-install → multi-station conversion, where the
// switch lands back on the SAME station and only multiStation flips.
export const CONVERT_SENTINEL = '__convert__';
const POLL_DELAY_MS = 2_000;
const SWITCH_TIMEOUT_MS = 120_000;

interface StateStationField {
  station?: {
    id?: string | null;
    multiStation?: boolean;
  };
}

export function useStationSwitchPoll(switching: string | null) {
  const { adminFetch } = useAdminAuth();
  const [timedOutTarget, setTimedOutTarget] = useState<string | null>(null);

  useEffect(() => {
    if (!switching || timedOutTarget === switching) return;
    const controller = new AbortController();
    let pollTimer: number;
    const deadline = window.setTimeout(() => {
      controller.abort();
      window.clearTimeout(pollTimer);
      setTimedOutTarget(switching);
    }, SWITCH_TIMEOUT_MS);
    const poll = async () => {
      try {
        const r = await adminFetch('/state', { cache: 'no-store', signal: controller.signal });
        if (r.ok) {
          const j = (await r.json()) as StateStationField;
          const arrived =
            switching === CONVERT_SENTINEL
              ? j?.station?.multiStation === true
              : j?.station?.id === switching;
          if (arrived && !controller.signal.aborted) {
            window.clearTimeout(deadline);
            window.location.reload();
            return;
          }
        }
      } catch {
        /* controller still down mid-restart — keep polling */
      }
      if (!controller.signal.aborted) pollTimer = window.setTimeout(poll, POLL_DELAY_MS);
    };
    pollTimer = window.setTimeout(poll, POLL_DELAY_MS);
    return () => {
      controller.abort();
      window.clearTimeout(pollTimer);
      window.clearTimeout(deadline);
    };
  }, [switching, adminFetch, timedOutTarget]);

  return switching !== null && timedOutTarget === switching;
}
