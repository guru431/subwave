// Workaround for Bun's macOS stdin bug (oven-sh/bun#13374): under a parent whose
// stdin is piped, process.stdin delivers no bytes even though isTTY is true, so
// a Clack prompt hangs unkillably. Open /dev/tty as a fresh ReadStream and pass
// it to Clack as the prompt's `input` (forwarded by cli/scripts/patch-clack.mjs).
// Returns undefined with no /dev/tty (CI, headless), leaving Clack on its default.

import { spawnSync } from 'node:child_process';
import { openSync } from 'node:fs';
import { isatty, ReadStream } from 'node:tty';

let cached: NodeJS.ReadStream | null | undefined;

export function getInteractiveInput(): NodeJS.ReadStream | undefined {
  if (cached !== undefined) return cached ?? undefined;

  try {
    const fd = openSync('/dev/tty', 'r');
    cached = new ReadStream(fd);
    return cached;
  } catch {
    cached = null;
    return undefined;
  }
}

export function inPipedStdinDangerZone(hasPromptTTY: boolean): boolean {
  // A pipe with no controlling terminal is a headless run.
  if (!isatty(0)) return hasPromptTTY;
  if (process.platform !== 'darwin' || !process.versions.bun) return false;

  // A piped shell can reattach the child's fd 0 to /dev/tty. Check only
  // the parent's stdin type, once at the first prompt. An unavailable
  // probe must leave ordinary terminal sessions free of a time limit.
  const result = spawnSync('/usr/sbin/lsof', ['-nP', '-a', '-p', String(process.ppid), '-d', '0', '-Ft'], {
    encoding: 'utf8', timeout: 1000,
  });
  return result.status === 0 && /^t(PIPE|FIFO)$/m.test(result.stdout);
}
