import { readFile, stat } from 'node:fs/promises';
import { config } from '../../config.js';

export async function queueHandoffStatus(now = Date.now()) {
  const [pending, lastReadAt] = await Promise.all([
    stat(config.liquidsoap.queueFile).then(
      file => ({ state: 'waiting' as const, pendingAgeMs: Math.max(0, now - file.mtimeMs) }),
      (error: NodeJS.ErrnoException) => ({
        state: error.code === 'ENOENT' ? 'idle' as const : 'unknown' as const,
        pendingAgeMs: null,
      }),
    ),
    readFile(config.liquidsoap.queueReadFile, 'utf8').then(text => {
      const readAt: unknown = JSON.parse(text)?.readAt;
      return typeof readAt === 'number' && readAt > 0 && readAt < 253402300800 // seconds before year 10000
        ? new Date(readAt * 1000).toISOString()
        : null;
    }).catch(() => null),
  ]);
  return { ...pending, lastReadAt };
}
