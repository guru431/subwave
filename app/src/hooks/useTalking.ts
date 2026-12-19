// The "DJ is on the mic" window as a boolean, closing itself on a timer. The
// rule lives in lib/voice-turn.ts; this is just its state machine.

import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { TALKING_LINGER_MS, lastVoiceTurnTime } from '@/lib/voice-turn';
import type { SessionTurn } from '@/lib/types';

export function useTalking(boothFeed: SessionTurn[] | undefined): boolean {
  const lastVoiceTs = useMemo(() => lastVoiceTurnTime(boothFeed), [boothFeed]);
  const until = lastVoiceTs == null ? 0 : lastVoiceTs + TALKING_LINGER_MS;
  const subscribe = useCallback((notify: () => void) => {
    const remaining = until - Date.now();
    if (remaining <= 0) return () => {};
    const id = setTimeout(notify, remaining);
    return () => clearTimeout(id);
  }, [until]);

  return useSyncExternalStore(subscribe, () => Date.now() < until, () => false);
}
