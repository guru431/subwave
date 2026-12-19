// Per-station stream-format preference, hydrated from AsyncStorage (defaults
// render first, then snap to the stored value). `format` is the effective one
// to tune with: the preference gated on platform decodability and the mounts
// /now-playing advertises, so a mount turned off drops listeners back to the
// MP3 floor on their next reconnect.

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  availableFormats,
  effectiveFormat,
  loadFormatPref,
  saveFormatPref,
  type StreamFormat,
  type StreamFormatOption,
} from '@/lib/streamFormat';
import type { StreamInfo } from '@/lib/types';

export interface StreamFormatControl {
  /** Feed-validated format for the player to tune with. */
  format: StreamFormat;
  /** The listener's raw pick, shown as selected in the drawer. */
  preference: StreamFormat;
  /** Formats pickable right now (platform-decodable AND station-enabled).
   *  Always includes MP3; length 1 means there is nothing to choose. */
  options: StreamFormatOption[];
  setFormat: (f: StreamFormat) => void;
}

export function useStreamFormat(
  base: string | null,
  streamInfo: StreamInfo | null,
): StreamFormatControl {
  const [pick, setPick] = useState<{ base: string | null; format: StreamFormat } | null>(null);
  const preference = pick?.base === base ? pick.format : 'mp3';
  useEffect(() => {
    if (!base) return;
    let alive = true;
    loadFormatPref(base).then(stored => {
      if (alive && stored) setPick(prev => prev?.base === base ? prev : { base, format: stored });
    });
    return () => { alive = false; };
  }, [base]);

  const setFormat = useCallback((format: StreamFormat) => {
    setPick({ base, format });
    if (base) void saveFormatPref(base, format);
  }, [base]);

  const options = useMemo(() => availableFormats(streamInfo), [streamInfo]);
  const format = useMemo(() => effectiveFormat(preference, streamInfo), [preference, streamInfo]);

  return { format, preference, options, setFormat };
}
