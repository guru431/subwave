// Listener request slip: a note to the booth, optional name, suggestion chips,
// then submit and poll for the outcome through the station API.

import { ArrowUpRight, Radio } from 'lucide-react-native';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native';
import type { StationApi } from '@/lib/api';
import type { NowPlayingTrack, RequestResult, StationContext } from '@/lib/types';
import { savedRequests, updateRequestHistory } from '@/lib/requestHistory';
import { useAppActive } from '@/hooks/useAppActive';
import { useTheme } from '@/theme/ThemeContext';

const SUCCESS_HOLD_MS = 2800;
const POLL_INTERVAL_MS = 1500;
const POLL_DEADLINE_MS = 60000;

function templatedAck(name: string): string {
  const n = name.trim();
  return n ? `Got it, ${n} — taking it to the booth.` : `Got it — taking it to the booth.`;
}

interface Suggestion {
  text: string;
  attribution: string;
}

function buildSuggestions(
  nowPlaying: NowPlayingTrack | null,
  context: StationContext | null,
): Suggestion[] {
  const seen = new Set<string>();
  const out: Suggestion[] = [];
  const push = (text: string, attribution: string) => {
    const key = text.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ text, attribution });
  };
  if (nowPlaying?.artist) push('more like this', `more ${nowPlaying.artist}`);
  const festival = context?.festival?.name;
  if (festival) push(`${festival.toLowerCase()} mood`, 'festival');
  const vibe = context?.time?.vibe || context?.time?.show;
  if (vibe) push(`${vibe} vibes`, 'right now');
  const cond = context?.weather?.condition;
  const weatherMap: Record<string, string> = {
    clear: 'sunny afternoon', sunny: 'sunny afternoon', cloudy: 'overcast mood',
    rain: 'rainy day', rainy: 'rainy day', drizzle: 'rainy day',
    snow: 'snowy night', snowy: 'snowy night', fog: 'foggy morning',
    foggy: 'foggy morning', thunderstorm: 'stormy night',
  };
  if (cond && cond !== 'unknown') push(weatherMap[cond] || `${cond} day`, 'weather');
  push('surprise me', 'random');
  return out.slice(0, 5);
}

export interface RequestDrawerProps {
  api: StationApi;
  nowPlaying: NowPlayingTrack | null;
  context: StationContext | null;
  visible: boolean;
  onClose: () => void;
}

export default function RequestDrawer({ api, nowPlaying, context, onClose, visible }: RequestDrawerProps) {
  const { colors } = useTheme();
  const [requestText, setRequestText] = useState('');
  const [requesterName, setRequesterName] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [result, setResult] = useState<RequestResult | null>(null);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollStop = useRef(false);
  const mounted = useRef(false);
  const visibleRef = useRef(visible);

  useEffect(() => { visibleRef.current = visible; }, [visible]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      pollStop.current = true;
      if (closeTimer.current) clearTimeout(closeTimer.current);
      if (pollTimer.current) clearTimeout(pollTimer.current);
    };
  }, []);

  const chips = useMemo(
    () => buildSuggestions(nowPlaying, context),
    [nowPlaying?.artist, context?.festival?.name, context?.time?.vibe, context?.time?.show, context?.weather?.condition],
  );

  const scheduleClose = () => {
    if (closeTimer.current) return;
    closeTimer.current = setTimeout(() => {
      // Clear the ref as the timer fires: this drawer is a permanently mounted
      // pager page, so a stale id would turn the guard above into a no-op and
      // every later request would hang on "Closing…".
      closeTimer.current = null;
      if (visibleRef.current) onClose();
      setResult(null);
    }, SUCCESS_HOLD_MS);
  };

  const startPolling = (requestId: string) => {
    pollStop.current = false;
    const deadline = Date.now() + POLL_DEADLINE_MS;
    const tick = async () => {
      if (pollStop.current) return;
      if (Date.now() > deadline) { scheduleClose(); return; }
      let data: RequestResult | null = null;
      try {
        data = await api.pollRequest(requestId);
      } catch {
        data = null;
      }
      if (pollStop.current) return;
      if (data?.status === 'resolved') {
        const resolved = data;
        const success = resolved.phase
          ? ['queued', 'aired', 'answered'].includes(resolved.phase)
          : resolved.success !== false;
        setResult((prev) => ({ ...resolved, success, pending: false, ack: resolved.ack || prev?.ack }));
        if (success) scheduleClose();
        return;
      }
      if (data?.status === 'failed') {
        setResult({ success: false, message: data.message || 'No match — try different words.' });
        return;
      }
      if (data?.status === 'unknown') { scheduleClose(); return; }
      pollTimer.current = setTimeout(tick, POLL_INTERVAL_MS);
    };
    pollTimer.current = setTimeout(tick, POLL_INTERVAL_MS);
  };

  const handleSubmit = async () => {
    const askedText = requestText.trim();
    const askedName = requesterName.trim();
    if (!askedText || isSubmitting) return;
    setIsSubmitting(true);
    let data: RequestResult | null = null;
    try {
      data = await api.postRequest({ text: askedText, name: askedName });
    } catch {
      data = { success: false, message: 'Request failed. Is the station up?' };
    } finally {
      if (mounted.current) setIsSubmitting(false);
    }
    if (!data) return;
    if (data.success && data.requestId) {
      updateRequestHistory(api.base, data.requestId).then(
        () => { if (mounted.current) setHistoryVersion(version => version + 1); },
        () => { if (mounted.current) setHistoryError('Could not save this receipt on the device.'); },
      );
    }
    if (!mounted.current) return;
    if (!data.success) {
      setResult(data);
      return;
    }
    setRequestText('');
    setResult({ success: true, pending: true, ack: templatedAck(askedName), requestText: askedText });
    if (data.requestId) {
      startPolling(data.requestId);
    }
    else scheduleClose();
  };

  if (result?.success) return <SuccessCard result={result} />;

  const canSend = !isSubmitting && !!requestText.trim();

  return (
    <View>
      <View style={{ borderWidth: 1, borderColor: colors.ink, backgroundColor: `${colors.field}66` }}>
        <View
          className="flex-row items-center justify-between"
          style={{ paddingHorizontal: 14, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.ink }}
        >
          <View className="flex-row items-center" style={{ gap: 8 }}>
            <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.accent }} />
            <Text className="font-mono text-ink" style={{ fontSize: 9, letterSpacing: 3 }}>LINE OPEN</Text>
          </View>
          <View className="flex-row items-center" style={{ gap: 6 }}>
            <Radio size={11} color={colors.muted} />
            <Text className="font-mono text-muted" style={{ fontSize: 9, letterSpacing: 3 }}>REQUEST SLIP</Text>
          </View>
        </View>

        <View style={{ paddingHorizontal: 14, paddingTop: 12, paddingBottom: 14 }}>
          <Text className="font-mono text-muted" style={{ fontSize: 9, letterSpacing: 3, marginBottom: 8 }}>
            DEAR DJ —
          </Text>
          <View style={{ borderLeftWidth: 2, borderLeftColor: colors.accent, paddingLeft: 12 }}>
            <TextInput
              value={requestText}
              onChangeText={(t) => { setRequestText(t); if (result) setResult(null); }}
              placeholder={'play me something for late-night driving…'}
              placeholderTextColor={colors.muted}
              multiline
              style={{
                fontFamily: 'Fraunces_400Regular',
                fontSize: 16,
                lineHeight: 26,
                color: colors.ink,
                fontStyle: 'italic',
                minHeight: 78,
              }}
            />
          </View>

          <View
            className="flex-row items-baseline mt-3"
            style={{ gap: 8, borderTopWidth: 1, borderTopColor: colors.softBorder, paddingTop: 12 }}
          >
            <Text style={{ fontFamily: 'Fraunces_400Regular', fontSize: 15, color: colors.muted, fontStyle: 'italic' }}>—</Text>
            <TextInput
              value={requesterName}
              onChangeText={setRequesterName}
              placeholder="signed, your name (optional)"
              placeholderTextColor={colors.muted}
              style={{ flex: 1, fontFamily: 'JetBrainsMono_400Regular', fontSize: 12, color: colors.ink }}
            />
          </View>
        </View>
      </View>

      <Text className="font-body text-muted mt-3" style={{ fontSize: 11, lineHeight: 18 }}>
        Describe a mood, a memory, an artist. The agentic AI DJ reads your note, digs the library,
        and answers you on-air.
      </Text>

      <View className="mt-4">
        <Text className="font-mono text-muted" style={{ fontSize: 9, letterSpacing: 3, marginBottom: 8 }}>ON THE WIRE</Text>
        <View className="flex-row flex-wrap" style={{ gap: 6 }}>
          {chips.map((chip) => (
            <Pressable
              key={chip.text}
              onPress={() => setRequestText(chip.text)}
              accessibilityRole="button"
              accessibilityLabel={`Suggestion: ${chip.text}`}
              style={{ borderWidth: 1, borderColor: colors.ink, paddingHorizontal: 12, paddingVertical: 6 }}
            >
              <Text className="text-ink" style={{ fontSize: 11, letterSpacing: 0.5 }}>{chip.text}</Text>
              <Text className="font-mono text-muted" style={{ fontSize: 8, letterSpacing: 2, marginTop: 3 }}>
                {chip.attribution.toUpperCase()}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>

      {result && !result.success ? (
        <View style={{ marginTop: 12, borderWidth: 1, borderColor: '#c0392b', backgroundColor: 'rgba(192,57,43,0.06)', paddingHorizontal: 12, paddingVertical: 10 }}>
          <Text style={{ color: '#c0392b', fontSize: 12 }}>{result.message || result.ack || 'No match — try different words.'}</Text>
        </View>
      ) : null}

      <Pressable
        onPress={handleSubmit}
        disabled={!canSend}
        accessibilityRole="button"
        accessibilityLabel="Send to the booth"
        accessibilityState={{ disabled: !canSend, busy: isSubmitting }}
        className="flex-row items-center justify-center mt-4"
        style={{ backgroundColor: colors.accent, paddingVertical: 14, gap: 10, opacity: canSend ? 1 : 0.5 }}
      >
        {isSubmitting ? (
          <ActivityIndicator color={colors.bg} />
        ) : (
          <>
            <Text className="font-body-semibold" style={{ color: colors.bg, fontSize: 13, letterSpacing: 1.5 }}>
              SEND TO THE BOOTH
            </Text>
            <ArrowUpRight size={16} color={colors.bg} strokeWidth={2.25} />
          </>
        )}
      </Pressable>
      {historyError && <Text className="text-muted mt-3">{historyError}</Text>}
      {visible && <RequestHistory key={historyVersion} api={api} />}
    </View>
  );
}

function RequestHistory({ api }: { api: StationApi }) {
  const [ids, setIds] = useState<string[]>([]);
  const [rows, setRows] = useState<Record<string, RequestResult>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const appActive = useAppActive();

  useEffect(() => {
    let active = true;
    savedRequests(api.base).then(
      stored => { if (active) setIds(stored); },
      () => { if (active) setError('Could not read the receipts on this device.'); },
    );
    return () => { active = false; };
  }, [api.base]);

  useEffect(() => {
    if (!ids.length || !appActive || busy) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      const responses = await Promise.allSettled(ids.map(id => api.pollRequest(id, controller.signal)));
      if (controller.signal.aborted) return;
      setRows(previous => {
        const next = { ...previous };
        responses.forEach((result, index) => {
          if (result.status === 'fulfilled') next[ids[index]!] = result.value;
        });
        return next;
      });
      setError(responses.some(response => response.status === 'rejected') ? 'Some receipts could not be refreshed.' : null);
      timer = setTimeout(refresh, 15000);
    };
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [api, ids, appActive, busy]);

  async function changeHistory(id?: string) {
    setBusy(true);
    try {
      if (id) {
        const receipt = await api.withdrawRequest(id);
        setRows(previous => ({ ...previous, [id]: receipt }));
      } else {
        await updateRequestHistory(api.base, null);
        setIds([]);
        setRows({});
      }
      setError(null);
    } catch (problem) {
      setError(id && problem instanceof Error ? problem.message : 'Could not clear receipts.');
    } finally {
      setBusy(false);
    }
  }

  if (!ids.length && !error) return null;
  return (
    <View className="mt-5">
      <Text className="font-body-semibold text-ink">Request history</Text>
      {error && <Text className="text-muted">{error}</Text>}
      {ids.map(id => {
        const receipt = rows[id];
        const name = [receipt?.track?.artist, receipt?.track?.title].filter(Boolean).join(' — ');
        return (
          <View key={id} className="mt-3">
            <Text className="font-body-medium text-ink">{name || 'Request'} · {receipt?.cancelledByListener
              ? 'Withdrawn' : receipt?.phase ?? (receipt?.status === 'unknown' ? 'Receipt expired' : 'Checking status…')}</Text>
            {receipt?.ack && <Text className="text-muted">{receipt.ack}</Text>}
            {receipt?.message && receipt.message !== receipt.ack && <Text className="text-muted">{receipt.message}</Text>}
            {receipt?.estimatedWaitSec != null && (
              <Text className="text-muted">About {Math.max(1, Math.ceil(receipt.estimatedWaitSec / 60))} min</Text>
            )}
            {receipt?.waitReason && <Text className="text-muted">{receipt.waitReason}</Text>}
            {receipt?.canCancel && (
              <Pressable accessibilityRole="button" disabled={busy} onPress={() => void changeHistory(id)}>
                <Text className="text-accent">Withdraw request</Text>
              </Pressable>
            )}
          </View>
        );
      })}
      {!!ids.length && <Pressable className="mt-3" accessibilityRole="button" disabled={busy} onPress={() => void changeHistory()}>
        <Text className="text-muted">Clear this station’s history</Text>
      </Pressable>}
    </View>
  );
}

function SuccessCard({ result }: { result: RequestResult }) {
  const { colors } = useTheme();
  const { ack, track, queuePosition, pending, requestText, phase } = result;
  const queued = phase === 'queued' || (!phase && (queuePosition ?? 0) > 0);
  return (
    <View style={{ paddingVertical: 8 }}>
      <View className="flex-row items-center" style={{ gap: 8, marginBottom: 14 }}>
        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.accent }} />
        <Text className="font-mono text-accent" style={{ fontSize: 9, letterSpacing: 4 }}>
          {pending ? 'ON THE WIRE' : phase === 'aired' ? 'AIRED' : queued ? 'QUEUED' : 'ANSWERED'}
        </Text>
      </View>

      {ack ? (
        <Text
          style={{
            fontFamily: 'Fraunces_400Regular',
            fontSize: 18,
            lineHeight: 26,
            fontStyle: 'italic',
            color: colors.ink,
            borderLeftWidth: 2,
            borderLeftColor: colors.accent,
            paddingLeft: 14,
            marginBottom: 22,
          }}
        >
          “{ack}”
        </Text>
      ) : null}

      {(pending || track) ? <View style={{ borderTopWidth: 1, borderBottomWidth: 1, borderColor: colors.softBorder, paddingVertical: 16 }}>
        <Text className="font-mono text-muted" style={{ fontSize: 9, letterSpacing: 3, marginBottom: 6 }}>
          {pending ? 'THE DJ IS DIGGING' : 'NOW IN THE BOOTH'}
        </Text>
        {pending ? (
          <>
            <Text style={{ fontFamily: 'Fraunces_400Regular', fontSize: 16, fontStyle: 'italic', color: colors.ink }}>
              finding your track…
            </Text>
            {requestText ? (
              <Text className="font-body text-muted mt-1" style={{ fontSize: 13 }}>“{requestText}”</Text>
            ) : null}
          </>
        ) : (
          <>
            <Text className="font-body-semibold text-ink" style={{ fontSize: 22 }}>{track?.title}</Text>
            <Text className="font-body text-muted mt-0.5" style={{ fontSize: 13 }}>{track?.artist}</Text>
          </>
        )}
      </View> : null}

      {!pending && queued && typeof queuePosition === 'number' && queuePosition > 0 ? (
        <Text className="font-mono text-muted mt-4" style={{ fontSize: 11, letterSpacing: 1 }}>
          POSITION #{queuePosition} IN QUEUE
        </Text>
      ) : null}

      <Text className="font-mono text-muted mt-6" style={{ fontSize: 10, letterSpacing: 3 }}>
        {pending ? 'YOU CAN CLOSE THIS — YOUR REQUEST IS LOCKED IN' : 'CLOSING…'}
      </Text>
    </View>
  );
}
