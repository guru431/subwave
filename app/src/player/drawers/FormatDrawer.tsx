// Stream-format sheet: which Icecast mount this device pulls. Everyone hears
// the same broadcast; only the encoding changes. useStreamFormat has already
// filtered the options to what is decodable and enabled.

import { Check } from 'lucide-react-native';
import * as Haptics from 'expo-haptics';
import { Pressable, Text, View } from 'react-native';
import { formatLabel, platformSupports, type StreamFormat, type StreamFormatOption } from '@/lib/streamFormat';
import type { StreamInfo } from '@/lib/types';
import { useTheme } from '@/theme/ThemeContext';

export interface FormatDrawerProps {
  options: StreamFormatOption[];
  /** The listener's raw pick (what reads as selected). */
  selected: StreamFormat;
  actual: StreamFormat | null;
  streamInfo: StreamInfo | null;
  casting: boolean;
  output: string;
  reconnects: number;
  lastMetadataAt: number | null;
  onRefresh: () => void;
  onSelect: (format: StreamFormat) => void;
}

export default function FormatDrawer({
  options, selected, actual, streamInfo, casting, output, reconnects, lastMetadataAt, onRefresh, onSelect,
}: FormatDrawerProps) {
  const { colors } = useTheme();
  const bitrate = actual === 'mp3' ? streamInfo?.bitrate
    : actual === 'opus' ? streamInfo?.opusBitrate : actual === 'aac' ? streamInfo?.aacBitrate : null;
  const fallbackReason = actual && actual !== selected
    ? casting ? 'Cast uses MP3.'
      : !platformSupports(selected) ? 'This device cannot decode the selected format.'
        : !options.some(option => option.format === selected) ? 'The station is not serving the selected format.'
          : 'Playback is switching formats.'
    : null;

  return (
    <View>
      <Text className="font-body text-muted" style={{ fontSize: 13, marginBottom: 12 }}>
        Same broadcast, different encoding — pick what this radio pulls. MP3 is
        the most compatible; the others trade compatibility for quality or
        data. Switching retunes in place.
      </Text>
      <View className="mb-3">
        <Text className="font-body-medium text-ink">Selected {formatLabel(selected)} · Playing {actual ? formatLabel(actual) : '—'}</Text>
        {fallbackReason && <Text className="text-muted">{fallbackReason}</Text>}
        {typeof bitrate === 'number' && bitrate > 0 && <Text className="text-muted">About {Math.round(bitrate * 0.45)} MB/hour</Text>}
        <Text className="text-muted">{output} · {reconnects} reconnects</Text>
        <Text className="text-muted">Metadata updated {lastMetadataAt ? new Date(lastMetadataAt).toLocaleTimeString() : '—'}</Text>
        <Pressable accessibilityRole="button" onPress={onRefresh}>
          <Text className="text-accent">Refresh metadata</Text>
        </Pressable>
      </View>

      {options.map((opt) => {
        const isSelected = opt.format === selected;
        return (
          <Pressable
            key={opt.format}
            onPress={() => {
              Haptics.selectionAsync().catch(() => {});
              onSelect(opt.format);
            }}
            accessibilityRole="button"
            accessibilityLabel={`Stream as ${opt.label}`}
            accessibilityState={{ selected: isSelected }}
            className="flex-row items-center justify-between"
            style={{ paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: colors.softBorder }}
          >
            <View className="flex-row items-baseline" style={{ gap: 10 }}>
              <Text className="font-body-medium text-ink" style={{ fontSize: 15 }}>
                {opt.label}
              </Text>
              <Text className="font-mono text-muted" style={{ fontSize: 10, letterSpacing: 1 }}>
                {opt.detail}
              </Text>
            </View>
            {isSelected ? <Check size={18} color={colors.accent} /> : null}
          </Pressable>
        );
      })}
    </View>
  );
}
