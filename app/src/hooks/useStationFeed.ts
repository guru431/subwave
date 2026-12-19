// 5s polling of /now-playing + /state + /session, plus a 1s elapsed tick.
// Backgrounded: nothing when idle, a 30s /now-playing-only poll while tuned in
// (enough for lock-screen metadata), and an immediate full tick on foreground.
// Unchanged payloads keep their previous object identity so consumers' memos
// hold between polls.

import { useCallback, useEffect, useRef, useState } from 'react';
import { useAppActive } from '@/hooks/useAppActive';
import type { StationApi } from '@/lib/api';
import { DEFAULT_STATION_LOCALE, type StationLocale } from '@/lib/format';
import type {
  ActiveShow,
  DjState,
  ListenerCount,
  NowPlayingResponse,
  NowPlayingTrack,
  SessionPayload,
  StationContext,
  StationState,
  StreamInfo,
} from '@/lib/types';

export interface StationFeed {
  nowPlaying: NowPlayingTrack | null;
  context: StationContext | null;
  dj: DjState | null;
  activeShow: ActiveShow | null;
  listeners: ListenerCount | number | null;
  streamOnline: boolean | null;
  /** Which optional mounts are live; drives the stream-format picker. */
  streamInfo: StreamInfo | null;
  /** Cumulative since-boot LLM token total. */
  llmTokens: number | null;
  state: StationState;
  session: SessionPayload;
  elapsed: number;
  progress: number;
  /** Epoch ms when the on-display track became audible to this listener: the
   *  controller's live-edge stamp shifted by stream.bufferSeconds. `elapsed` is
   *  the same clock ticked in JS, and only while foregrounded — background
   *  surfaces (the Live Activity) must key off this absolute stamp. */
  trackStartedAt: number | null;
  /** Station IANA timezone. Render on-air timestamps in it so they match what
   *  the DJ speaks (#418). */
  timezone: string | null;
  locale: StationLocale;
  lastMetadataAt: number | null;
  refreshMetadata: () => void;
}

const EMPTY_STATE: StationState = { upcoming: [], history: [], djLog: [] };
const EMPTY_SESSION: SessionPayload = { session: null, messages: [] };
// Consecutive offline polls required before believing it (#463/#466) —
// PlayerScreen stops playback on offline, so a transient blip must not count.
const OFFLINE_CONFIRM_POLLS = 4;

export function useStationFeed(
  api: StationApi | null,
  opts?: { backgroundPoll?: boolean },
): StationFeed {
  const backgroundPoll = opts?.backgroundPoll ?? false;
  const [nowPlaying, setNowPlaying] = useState<NowPlayingTrack | null>(null);
  const [context, setContext] = useState<StationContext | null>(null);
  const [dj, setDj] = useState<DjState | null>(null);
  const [activeShow, setActiveShow] = useState<ActiveShow | null>(null);
  const [listeners, setListeners] = useState<ListenerCount | number | null>(null);
  const [streamOnline, setStreamOnline] = useState<boolean | null>(null);
  const [streamInfo, setStreamInfo] = useState<StreamInfo | null>(null);
  const [llmTokens, setLlmTokens] = useState<number | null>(null);
  const [state, setState] = useState<StationState>(EMPTY_STATE);
  const [session, setSession] = useState<SessionPayload>(EMPTY_SESSION);
  const [timezone, setTimezone] = useState<string | null>(null);
  const [locale, setLocale] = useState<StationLocale>(DEFAULT_STATION_LOCALE);
  const [elapsed, setElapsed] = useState(0);
  const [lastMetadataAt, setLastMetadataAt] = useState<number | null>(null);
  const refreshRef = useRef<() => void>(() => {});
  const refreshMetadata = useCallback(() => refreshRef.current(), []);
  const trackStartRef = useRef<number | null>(null);
  // trackStartRef mirrored into state, so a native surface can tick its own
  // clock off one update instead of the foreground-only `elapsed`.
  const [trackStartedAt, setTrackStartedAt] = useState<number | null>(null);
  const offlinePollsRef = useRef(0);
  const appActive = useAppActive();
  // Track currently on display, which lags the controller's latest by the
  // listener's buffer until the audio catches up.
  const lastTrackKeyRef = useRef<string | null>(null);
  // Listener buffer depth in ms (stream.bufferSeconds); 0 until the first
  // payload, which degrades to live-edge behaviour.
  const leadMsRef = useRef(0);
  const promoteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingTrackRef = useRef<{ key: string | null; audibleAt: number } | null>(null);

  // A buffered promotion belongs to the station, not to the foreground poll.
  // Keep it across app-state flips, but never let it outlive its station.
  useEffect(() => () => {
    if (promoteTimerRef.current) clearTimeout(promoteTimerRef.current);
    promoteTimerRef.current = null;
    pendingTrackRef.current = null;
  }, [api]);

  // Per-field payload signatures: skip the setState, keeping the previous
  // object identity, when a poll returns identical data.
  const sigRef = useRef<Record<string, string>>({});
  const setIfChanged = useCallback(<T,>(key: string, value: T, set: (v: T) => void) => {
    const sig = JSON.stringify(value) ?? 'null';
    if (sigRef.current[key] === sig) return;
    sigRef.current[key] = sig;
    set(value);
  }, []);

  // On station switch, drop the previous station's data (stale signatures would
  // otherwise suppress the first updates). Must be declared before the poll
  // effect so the reset lands before the new station's first tick.
  const prevApiRef = useRef(api);
  useEffect(() => {
    if (prevApiRef.current === api) return;
    prevApiRef.current = api;
    sigRef.current = {};
    trackStartRef.current = null;
    setTrackStartedAt(null);
    offlinePollsRef.current = 0;
    // A held track switch from the old station would stamp the new station's
    // clock with a foreign start time.
    lastTrackKeyRef.current = null;
    leadMsRef.current = 0;
    if (promoteTimerRef.current) {
      clearTimeout(promoteTimerRef.current);
      promoteTimerRef.current = null;
    }
    setNowPlaying(null);
    setContext(null);
    setDj(null);
    setActiveShow(null);
    setListeners(null);
    setStreamOnline(null);
    setStreamInfo(null);
    setLlmTokens(null);
    setState(EMPTY_STATE);
    setSession(EMPTY_SESSION);
    setTimezone(null);
    setLocale(DEFAULT_STATION_LOCALE);
    setElapsed(0);
    setLastMetadataAt(null);
  }, [api]);

  useEffect(() => {
    if (!api) return;
    const background = !appActive;
    if (background && !backgroundPoll) return;
    let cancelled = false;
    let running = false;

    // `current` is /state's live-edge view, absent on the background poll (which
    // fetches /now-playing only) and on a failed /state leg.
    const applyNowPlaying = (npRes: NowPlayingResponse, current?: StationState['current']) => {
      setLastMetadataAt(Date.now());
      const np = npRes.nowPlaying;
      // Buffer depth first; everything below is measured against it. Clamped to
      // 0-60s so a bad value can't park the clock in the far future.
      const bufSec = npRes.stream?.bufferSeconds;
      if (typeof bufSec === 'number' && Number.isFinite(bufSec)) {
        leadMsRef.current = Math.min(Math.max(bufSec, 0), 60) * 1000;
      }
      const trackKey = np ? `${np.title}\0${np.artist}` : null;

      // Prefer the controller's live-edge stamp over "first seen by this
      // client": a backgrounded app polls every 30s and would start late.
      let serverStart = NaN;
      if (np?.title && current && current.title === np.title && current.startedAt) {
        const t = Date.parse(current.startedAt);
        if (Number.isFinite(t) && t <= Date.now()) serverStart = t;
      }
      // Shift into listener-time: the audio arrives leadMs after the live edge.
      // With no server stamp, fall back to first-seen (no offset); the next
      // foreground tick carries /state and repairs it in the converge branch.
      const audibleAt = Number.isFinite(serverStart)
        ? serverStart + leadMsRef.current
        : pendingTrackRef.current?.key === trackKey
          ? pendingTrackRef.current.audibleAt
          : Date.now();

      if (trackKey !== lastTrackKeyRef.current) {
        const commit = () => {
          promoteTimerRef.current = null;
          pendingTrackRef.current = null;
          lastTrackKeyRef.current = trackKey;
          trackStartRef.current = audibleAt;
          setTrackStartedAt(audibleAt);
          setIfChanged('nowPlaying', np, setNowPlaying);
        };
        const wait = audibleAt - Date.now();
        if (promoteTimerRef.current) clearTimeout(promoteTimerRef.current);
        // Show immediately when the audio is already out, when the stream drops,
        // or on the first payload (a cold start has no earlier track to hold).
        if (wait <= 0 || trackKey == null || lastTrackKeyRef.current == null) commit();
        else {
          pendingTrackRef.current = { key: trackKey, audibleAt };
          promoteTimerRef.current = setTimeout(commit, wait);
        }
      } else {
        if (promoteTimerRef.current) clearTimeout(promoteTimerRef.current);
        promoteTimerRef.current = null;
        pendingTrackRef.current = null;
        // Same track: converge on the server stamp, ignoring drift under 2.5s.
        if (Number.isFinite(serverStart)) {
          const prev = trackStartRef.current;
          if (prev == null || Math.abs(audibleAt - prev) > 2500) {
            trackStartRef.current = audibleAt;
            setTrackStartedAt(audibleAt);
          }
        }
        setIfChanged('nowPlaying', np, setNowPlaying);
      }
      setIfChanged('context', npRes.context, setContext);
      if (npRes.dj) setIfChanged('dj', npRes.dj, setDj);
      setIfChanged('activeShow', npRes.activeShow ?? npRes.context?.activeShow ?? null, setActiveShow);
      if (npRes.listeners != null) setIfChanged('listeners', npRes.listeners, setListeners);
      if (typeof npRes.streamOnline === 'boolean') {
        if (npRes.streamOnline) {
          offlinePollsRef.current = 0;
          setStreamOnline(true);
        } else {
          offlinePollsRef.current += 1;
          if (offlinePollsRef.current >= OFFLINE_CONFIRM_POLLS) setStreamOnline(false);
        }
      }
      if (npRes.stream) setIfChanged('streamInfo', npRes.stream, setStreamInfo);
      if (typeof npRes.llmTokens === 'number') setIfChanged('llmTokens', npRes.llmTokens, setLlmTokens);
      if (typeof npRes.timezone === 'string' && npRes.timezone) setTimezone(npRes.timezone);
      if (npRes.locale === 'en-US' || npRes.locale === 'en-GB') setLocale(npRes.locale);
    };

    const tick = async () => {
      if (background) {
        // Lock-screen metadata only — no point feeding UI nobody can see.
        try {
          const npRes = await api.nowPlaying();
          if (!cancelled) applyNowPlaying(npRes);
        } catch {
          /* transient — next tick retries */
        }
        return;
      }
      // allSettled: one slow/failed endpoint must not stall the others.
      const [np, st, se] = await Promise.allSettled([
        api.nowPlaying(),
        api.state(),
        api.session(),
      ]);
      if (cancelled) return;
      // /state's `current` carries the live-edge stamp applyNowPlaying needs to
      // place the track in listener-time.
      if (np.status === 'fulfilled') {
        applyNowPlaying(np.value, st.status === 'fulfilled' ? st.value?.current : undefined);
      }
      if (st.status === 'fulfilled') setIfChanged('state', st.value, setState);
      if (se.status === 'fulfilled' && se.value && Array.isArray(se.value.messages)) {
        setIfChanged('session', se.value, setSession);
      }
    };
    const refresh = () => {
      if (running) return;
      running = true;
      void tick().finally(() => { running = false; });
    };
    refreshRef.current = refresh;
    refresh();
    const id = setInterval(refresh, background ? 30000 : 5000);
    return () => {
      cancelled = true;
      clearInterval(id);
      refreshRef.current = () => {};
      // Must not reset lastTrackKeyRef: this effect re-runs on every
      // foreground/background flip, and forgetting the on-display track would
      // make the next tick re-stamp the clock as if it were a cold start.
    };
  }, [api, appActive, backgroundPoll, setIfChanged]);

  useEffect(() => {
    if (!appActive) return;
    const update = () => {
      if (trackStartRef.current) {
        // Clamped at 0: trackStartRef is listener-time and sits in the future
        // while the track is still inside the buffer.
        setElapsed(Math.max(0, Math.floor((Date.now() - trackStartRef.current) / 1000)));
      }
    };
    update(); // catch up immediately on foreground
    const id = setInterval(update, 1000);
    return () => clearInterval(id);
  }, [appActive]);

  const duration = nowPlaying?.duration ?? 0;
  const progress = duration > 0 ? Math.min(1, elapsed / duration) : 0;

  return {
    nowPlaying,
    context,
    dj,
    activeShow,
    listeners,
    streamOnline,
    streamInfo,
    llmTokens,
    state,
    session,
    elapsed,
    progress,
    trackStartedAt,
    timezone,
    locale,
    lastMetadataAt,
    refreshMetadata,
  };
}
