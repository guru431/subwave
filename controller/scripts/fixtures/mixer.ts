import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';

/** Drive the file-IPC boundary one event at a time, independently of wall-clock polling. */
export class MixerFixture {
  readonly events: string[] = [];
  private readonly accepted: string[] = [];

  constructor(private readonly files: { queueFile: string; queueReadFile: string; nowPlayingFile: string }) {}

  acceptNext(readAt = Date.now() / 1000): string | null {
    if (!existsSync(this.files.queueFile)) return null;
    const uri = readFileSync(this.files.queueFile, 'utf8').trim();
    unlinkSync(this.files.queueFile);
    if (!uri) return null;
    const occurrence = /subwave_play_id="([^"]+)"/.exec(uri)?.[1] ?? uri;
    this.accepted.push(occurrence);
    writeFileSync(this.files.queueReadFile, JSON.stringify({ readAt }));
    this.events.push(`accept ${occurrence}`);
    return occurrence;
  }

  startNext(track: { id: string; title: string; artist: string }, timestamp: number) {
    const occurrence = this.accepted.shift();
    if (!occurrence) throw new Error('No accepted track to start');
    const marker = {
      subsonic_id: track.id, subwave_play_id: occurrence,
      title: track.title, artist: track.artist, timestamp,
    };
    writeFileSync(this.files.nowPlayingFile, JSON.stringify(marker));
    this.events.push(`start ${occurrence}`);
    return marker;
  }
}
