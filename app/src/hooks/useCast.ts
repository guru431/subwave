// Google Cast session state as a Player facade: with no session it is the
// local player untouched; while connected, tune/stop/volume/status re-target
// the Cast device and local playback stays torn down. Handoff is
// bidirectional.
//
// A station whose stream needs an Authorization header (#764) can't cast — the
// Cast device fetches the URL itself — so `castable` is false and the facade
// stays local.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  MediaPlayerState,
  useCastDevice,
  useCastSession,
  useCastState,
  useMediaStatus,
  useRemoteMediaClient,
  type RemoteMediaClient,
} from 'react-native-google-cast';
import { loadLiveStream } from '@/cast/castPlayer';
import type { Player, PlayerStatus } from '@/hooks/usePlayer';
import type { StationApi } from '@/lib/api';

export interface CastMeta {
  stationName?: string;
  djName?: string;
  artworkUrl?: string | null;
}

export interface CastInfo {
  /** Show the cast button? True when the station is castable (no basic-auth
   *  stream) and the Cast framework exists on this device (castState is null
   *  on Android without Play Services). */
  available: boolean;
  /** A session is active and the facade is remote. */
  connected: boolean;
  deviceName: string | null;
}

export function useCast(
  api: StationApi | null,
  local: Player,
  meta: CastMeta,
): { player: Player; cast: CastInfo } {
  const castState = useCastState();
  const session = useCastSession();
  const client = useRemoteMediaClient();
  const device = useCastDevice();
  const mediaStatus = useMediaStatus();

  const castable = !!api && !api.streamHeaders();
  const connected = castable && !!session && !!client;

  // Remote-playback intent, the cast-side analog of usePlayer's tunedIn.
  const [castTunedIn, setCastTunedIn] = useState(false);
  const [castVolume, setCastVolume] = useState(1);
  const preMuteVolume = useRef(1);

  const castTunedInRef = useRef(castTunedIn);
  useEffect(() => { castTunedInRef.current = castTunedIn; }, [castTunedIn]);
  const apiRef = useRef(api);
  useEffect(() => { apiRef.current = api; }, [api]);
  const localRef = useRef(local);
  useEffect(() => { localRef.current = local; }, [local]);
  const metaRef = useRef(meta);
  useEffect(() => { metaRef.current = meta; }, [meta]);

  const loadAttempt = useRef(0);
  useEffect(() => () => { loadAttempt.current++; }, [client, api?.base]);

  const loadToCast = useCallback(async (c: RemoteMediaClient, handoff = false) => {
    const a = apiRef.current;
    if (!a) return;
    const attempt = ++loadAttempt.current;
    // Optimistic: the facade's tunedIn must not blip false during handoff
    // (PlayerScreen disarms the sleep timer on a true→false transition).
    setCastTunedIn(true);
    try {
      await loadLiveStream(c, { url: a.streamUrl(), ...metaRef.current });
    } catch {
      if (attempt !== loadAttempt.current) return;
      setCastTunedIn(false);
      if (handoff) localRef.current.tune();
    }
  }, []);

  const prevClientRef = useRef<RemoteMediaClient | null>(null);
  useEffect(() => {
    const prev = prevClientRef.current;
    prevClientRef.current = client;
    if (!prev && client) {
      // Connected. Seed the knob from the device's real volume, and move the
      // audio over if the listener was already tuned in locally.
      session?.getVolume().then((v) => {
        if (typeof v === 'number' && Number.isFinite(v)) {
          setCastVolume(Math.max(0, Math.min(1, v)));
        }
      }).catch(() => {});
      if (castable && localRef.current.tunedIn) {
        localRef.current.stop();
        void loadToCast(client, true);
      }
    } else if (prev && !client) {
      // Disconnected: resume locally if we were remote-tuned.
      const wasTuned = castTunedInRef.current;
      setCastTunedIn(false);
      if (wasTuned) localRef.current.tune();
    }
  }, [client, castable, session, loadToCast]);

  // React to a new receiver report only. An idle reason from the previous
  // stream must not cancel a fresh load before the receiver acknowledges it.
  const [lastStatus, setLastStatus] = useState<typeof mediaStatus>(null);
  if (mediaStatus !== lastStatus) {
    setLastStatus(mediaStatus);
    const ps = mediaStatus?.playerState;
    if (connected && ps === MediaPlayerState.IDLE && mediaStatus?.idleReason) {
      setCastTunedIn(false);
    }
    // Adopt a session already playing this station after an app restart.
    const url = mediaStatus?.mediaInfo?.contentUrl;
    if (
      connected && api && url?.startsWith(api.streamUrl()) &&
      (ps === MediaPlayerState.PLAYING || ps === MediaPlayerState.BUFFERING || ps === MediaPlayerState.LOADING)
    ) {
      setCastTunedIn(true);
    }
  }

  // Station switch while casting stops playback, matching the local player.
  const prevBaseRef = useRef(api?.base ?? null);
  useEffect(() => {
    const next = api?.base ?? null;
    if (prevBaseRef.current === next) return;
    prevBaseRef.current = next;
    if (castTunedInRef.current) {
      client?.stop().catch(() => {});
      setCastTunedIn(false);
    }
  }, [api, client]);

  const castTune = useCallback(() => {
    if (castTunedInRef.current) {
      loadAttempt.current++;
      client?.stop().catch(() => {});
      setCastTunedIn(false);
      return;
    }
    if (client) void loadToCast(client);
  }, [client, loadToCast]);

  const castStop = useCallback(() => {
    loadAttempt.current++;
    client?.stop().catch(() => {});
    setCastTunedIn(false);
  }, [client]);

  const castSetVolume = useCallback(
    (v: number) => {
      const clamped = Math.max(0, Math.min(1, v));
      setCastVolume(clamped);
      try {
        void Promise.resolve(session?.setVolume(clamped)).catch(() => {});
      } catch {
        /* device may reject volume control (fixed-volume sinks) */
      }
    },
    [session],
  );

  // Functional updater: TransportBar's knob calls setVolume then toggleMute in
  // one gesture, so this must see the just-queued value, not this render's.
  const castToggleMute = useCallback(() => {
    setCastVolume((v) => {
      const next = v > 0 ? 0 : preMuteVolume.current || 1;
      if (v > 0) preMuteVolume.current = v;
      try {
        void Promise.resolve(session?.setVolume(next)).catch(() => {});
      } catch {
        /* fixed-volume sink */
      }
      return next;
    });
  }, [session]);

  // `paused` maps to playing: a live mount has no meaningful pause and the
  // listener is still tuned.
  let castStatus: PlayerStatus = 'idle';
  if (castTunedIn) {
    const ps = mediaStatus?.playerState;
    castStatus =
      ps === MediaPlayerState.PLAYING || ps === MediaPlayerState.PAUSED
        ? 'playing'
        : 'connecting';
  }

  // `castTunedIn || local.tunedIn` keeps the facade's tunedIn continuously
  // true across the connect handoff (local flips false as cast flips true).
  // A failed handoff returns playback and controls to the local player.
  const remote = connected && (castTunedIn || !local.tunedIn);
  const player: Player = useMemo(
    () =>
      remote
        ? {
            tunedIn: castTunedIn || local.tunedIn,
            status: castStatus,
            volume: castVolume,
            setVolume: castSetVolume,
            tune: castTune,
            stop: castStop,
            toggleMute: castToggleMute,
            muted: castVolume === 0,
            playingFormat: castStatus === 'playing' ? 'mp3' : null,
            output: device?.friendlyName ? `Cast · ${device.friendlyName}` : 'Cast',
            reconnects: 0,
          }
        : local,
    [remote, castTunedIn, castStatus, castVolume, castSetVolume, castTune, castStop, castToggleMute, device, local],
  );

  return {
    player,
    cast: {
      available: castable && castState != null,
      connected: remote,
      deviceName: remote ? device?.friendlyName ?? null : null,
    },
  };
}
