'use client';

import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { pollWhileVisible, type Poll } from '@/lib/poll';
import { splitAudibleTurns } from '@/lib/sessionFeed';
import { useStationClient } from '@/lib/stationClient';
import type {
  ActiveShow,
  DjState,
  ListenerCount,
  NowPlayingTrack,
  SessionPayload,
  StationContext,
  StationState,
  StationLocale,
} from '@/lib/types';

export interface StationFeed {
  nowPlaying: NowPlayingTrack | null;
  context: StationContext | null;
  dj: DjState | null;
  activeShow: ActiveShow | null;
  listeners: ListenerCount | number | null;
  /** null until the first poll resolves — distinguishes "not yet known" from "offline". */
  streamOnline: boolean | null;
  /** Cumulative since-boot LLM token total, or null before the first poll. */
  llmTokens: number | null;
  state: StationState;
  session: SessionPayload;
  /** Epoch ms when the current track became AUDIBLE to this listener, null
   *  before the first poll. Listener-time, not live-edge: it carries the
   *  `stream.bufferSeconds` offset already added and can briefly sit in the
   *  future, so useElapsed clamps at 0 (issue #1114). */
  trackStartedAt: number | null;
  /** Whether the station is configured to serve `/stream.opus`, null before the
   *  first poll. The SETTING, not a live mount probe: it needs a mixer restart,
   *  so it can read true while the mount still 404s (issue #1300). */
  opusEnabled: boolean | null;
  /** Station IANA timezone, or null before the first poll. Render on-air
   *  timestamps in this zone so they match what the DJ speaks (issue #418). */
  timezone: string | null;
  locale: StationLocale;
  lastMetadataAt: number | null;
  refreshMetadata: () => void;
}

const EMPTY_STATE: StationState = { upcoming: [], history: [], djLog: [] };
const EMPTY_SESSION: SessionPayload = { session: null, messages: [] };
const OFFLINE_CONFIRM_POLLS = 4;
// Cadence while the page is hidden but the stream is still playing (see
// UseStationFeedOptions). Three times slower than the foreground poll: the only
// consumer that far back is the OS lock screen, and a track change it learns
// about ~15s late is invisible next to a track that never changes at all.
const BACKGROUND_POLL_MS = 15_000;

export interface UseStationFeedOptions {
  /** Hidden page → the poll normally stops, and everything derived from the
   *  feed freezes with it. On a phone that includes the lock screen's track
   *  title and progress, which is exactly when the listener is looking at it,
   *  so a tuned-in player keeps polling in the background instead.
   *  A ref rather than a boolean because this hook runs BEFORE usePlayer (the
   *  Opus gate needs the feed first) and because tuning in must not tear down
   *  and re-subscribe the poll. Fork (W07): the ref is read on a visibility
   *  flip, so whoever flips it while the page is hidden calls `resyncPoll`. */
  keepAliveWhenHidden?: RefObject<boolean>;
}

// Returning `prev` skips the re-render, so a quiet poll tick costs nothing.
// Server JSON keeps stable key order, so the stringify compare is reliable.
function setIfChanged<T>(setter: Dispatch<SetStateAction<T>>, next: T): void {
  setter(prev => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
}

// 5s polling of /now-playing + /state + /session, paused while the tab is
// hidden (with an immediate refetch on return).
//
// The listener offset is the advertised stream.bufferSeconds. Never measure it
// as `buffered.end − currentTime`: that reports only the demuxed window (2.25s
// against a true 22.5s offset), which flips every title ~20s early.
export function useStationFeed(
  { keepAliveWhenHidden }: UseStationFeedOptions = {},
): StationFeed & { resyncPoll: () => void } {
  const client = useStationClient();
  const [nowPlaying, setNowPlaying] = useState<NowPlayingTrack | null>(null);
  const [context, setContext] = useState<StationContext | null>(null);
  const [dj, setDj] = useState<DjState | null>(null);
  const [activeShow, setActiveShow] = useState<ActiveShow | null>(null);
  const [listeners, setListeners] = useState<ListenerCount | number | null>(null);
  const [streamOnline, setStreamOnline] = useState<boolean | null>(null);
  const [llmTokens, setLlmTokens] = useState<number | null>(null);
  const [state, setState] = useState<StationState>(EMPTY_STATE);
  const [session, setSession] = useState<SessionPayload>(EMPTY_SESSION);
  const [trackStartedAt, setTrackStartedAt] = useState<number | null>(null);
  const [opusEnabled, setOpusEnabled] = useState<boolean | null>(null);
  const [timezone, setTimezone] = useState<string | null>(null);
  const [locale, setLocale] = useState<StationLocale>('en-GB');
  const [lastMetadataAt, setLastMetadataAt] = useState<number | null>(null);
  const lastTrackKeyRef = useRef<string | null>(null);
  const offlinePollsRef = useRef(0);
  // Listener buffer depth in ms. A ref, not state, so the polling effect never
  // re-subscribes when it arrives. 0 until the first payload lands, degrading
  // to live-edge behaviour rather than guessing an offset.
  const leadMsRef = useRef(0);
  // Holds a track whose metadata has arrived but whose audio hasn't reached
  // this listener yet, until it's audible.
  const promoteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Same for the DJ's spoken lines (#1382), stamped with the live-edge air
  // time. Raw payload in a ref, filtered copy in state.
  const rawSessionRef = useRef<SessionPayload>(EMPTY_SESSION);
  const voiceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollRef = useRef<Poll | null>(null);
  const refreshRef = useRef<() => void>(() => {});

  useEffect(() => {
    let active = true;
    let running = false;
    // Re-derive the visible feed and re-arm for the next line to become
    // audible. Runs on every poll and on its own timer, so a held line lands on
    // time rather than on the 5s poll grid.
    const applySession = () => {
      const raw = rawSessionRef.current;
      const { visible, nextChangeMs } = splitAudibleTurns(raw.messages, leadMsRef.current, Date.now());
      setIfChanged(setSession, { session: raw.session, messages: visible });
      if (voiceTimerRef.current) clearTimeout(voiceTimerRef.current);
      voiceTimerRef.current = nextChangeMs == null
        ? null
        : setTimeout(applySession, Math.max(0, nextChangeMs - Date.now()));
    };
    const tick = async () => {
      try {
        const [np, st, se] = await Promise.allSettled([
          client.nowPlaying(),
          client.state(),
          client.session(),
        ]);
        if (!active) return;
        const stRes = st.status === 'fulfilled' ? st.value : null;
        if (stRes) setIfChanged(setState, stRes);
        if (se.status === 'fulfilled' && se.value && Array.isArray(se.value.messages)) {
          rawSessionRef.current = se.value;
        }
        if (np.status !== 'fulfilled') {
          applySession();
          return;
        }
        const npRes = np.value;
        setLastMetadataAt(Date.now());
        const track = npRes.nowPlaying;
        // Clamped to 0–60s: a bad value parks the clock in the far future or
        // winds it back past the track start.
        const bufSec = npRes.stream?.bufferSeconds;
        if (typeof bufSec === 'number' && Number.isFinite(bufSec)) {
          leadMsRef.current = Math.min(Math.max(bufSec, 0), 60) * 1000;
        }
        const trackKey = track ? `${track.title}\u0000${track.artist}` : null;
        // Prefer the queue's start time over "first seen by this client": a tab
        // hidden at the transition would stamp Date.now() mid-track. Guarded to
        // the matching track and to plausible values; a server clock skewed into
        // the future falls back to first-seen.
        const cur = (stRes as (StationState & { current?: { title?: string; startedAt?: string } }) | null)?.current;
        let serverStart = NaN;
        if (track?.title && cur && cur.title === track.title && cur.startedAt) {
          const t = Date.parse(cur.startedAt);
          if (Number.isFinite(t) && t <= Date.now()) serverStart = t;
        }
        // Shift into listener-time: serverStart is the live edge, and the audio
        // reaches this listener leadMs later (issue #1114).
        const leadMs = leadMsRef.current;
        const audibleAt = Number.isFinite(serverStart) ? serverStart + leadMs : Date.now();

        // A fresh poll also supersedes a pending switch when the old track returns.
        if (promoteTimerRef.current) clearTimeout(promoteTimerRef.current);
        promoteTimerRef.current = null;
        if (trackKey !== lastTrackKeyRef.current) {
          const commit = () => {
            promoteTimerRef.current = null;
            lastTrackKeyRef.current = trackKey;
            setTrackStartedAt(trackKey != null ? audibleAt : null);
            setIfChanged(setNowPlaying, track);
          };
          const wait = audibleAt - Date.now();
          // Promote immediately when the audio is already out (wait <= 0), when
          // the stream drops, or on the first payload (a cold load has no
          // earlier track to keep showing).
          if (wait <= 0 || trackKey == null || lastTrackKeyRef.current == null) {
            commit();
          } else {
            // Re-armed on every poll while the switch is pending, so the wait
            // is recomputed against the freshest server stamp.
            promoteTimerRef.current = setTimeout(commit, wait);
          }
        } else {
          if (Number.isFinite(serverStart)) {
            // Same track: converge on the server stamp without re-render noise
            // inside ±2.5s.
            setTrackStartedAt(prev =>
              prev != null && Math.abs(audibleAt - prev) <= 2500 ? prev : audibleAt,
            );
          }
          // Metadata enrichment (genres, bpm, cover) lands on later polls for a
          // track already on air, so keep taking it.
          setIfChanged(setNowPlaying, track);
        }
        setIfChanged(setContext, npRes.context);
        if (npRes.dj) setIfChanged<DjState | null>(setDj, npRes.dj);
        setIfChanged(setActiveShow, npRes.activeShow ?? npRes.context?.activeShow ?? null);
        if (npRes.listeners != null) setIfChanged<ListenerCount | number | null>(setListeners, npRes.listeners);
        if (typeof npRes.streamOnline === 'boolean') {
          if (npRes.streamOnline) {
            offlinePollsRef.current = 0;
            setStreamOnline(true);
          } else {
            offlinePollsRef.current += 1;
            if (offlinePollsRef.current >= OFFLINE_CONFIRM_POLLS) setStreamOnline(false);
          }
        }
        // Only an explicit boolean counts: an older controller omits the key,
        // and "unknown" must not read as "on".
        if (typeof npRes.stream?.opusEnabled === 'boolean') {
          setIfChanged<boolean | null>(setOpusEnabled, npRes.stream.opusEnabled);
        }
        if (typeof npRes.llmTokens === 'number') setIfChanged<number | null>(setLlmTokens, npRes.llmTokens);
        if (typeof npRes.timezone === 'string' && npRes.timezone) setTimezone(npRes.timezone);
        if (npRes.locale === 'en-US' || npRes.locale === 'en-GB') setLocale(npRes.locale);
        applySession();
      } catch {}
    };
    const refresh = () => {
      if (running) return;
      running = true;
      void tick().finally(() => { running = false; });
    };
    refreshRef.current = refresh;
    const stopPolling = pollWhileVisible(
      refresh,
      5000,
      () => (keepAliveWhenHidden?.current ? BACKGROUND_POLL_MS : null),
    );
    pollRef.current = stopPolling;
    return () => {
      active = false;
      stopPolling();
      pollRef.current = null;
      refreshRef.current = () => {};
      // A held track switch (or a held spoken line) must not land after teardown.
      if (promoteTimerRef.current) {
        clearTimeout(promoteTimerRef.current);
        promoteTimerRef.current = null;
      }
      if (voiceTimerRef.current) {
        clearTimeout(voiceTimerRef.current);
        voiceTimerRef.current = null;
      }
    };
  }, [client, keepAliveWhenHidden]);

  // Fork (W07): see keepAliveWhenHidden. Stable, and deliberately not part of
  // StationFeed — PlayerCore keeps it out of the feed context.
  const resyncPoll = useCallback(() => { pollRef.current?.resync(); }, []);
  const refreshMetadata = useCallback(() => refreshRef.current(), []);

  return { nowPlaying, context, dj, activeShow, listeners, streamOnline, llmTokens, state, session, trackStartedAt, opusEnabled, timezone, locale,
    lastMetadataAt, refreshMetadata, resyncPoll };
}
