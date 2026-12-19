// Icecast may report an absolute listen URL or just a mount path.
export function icecastMount(listenUrl: unknown): string {
  if (typeof listenUrl !== 'string' || !listenUrl) return '';
  try {
    return new URL(listenUrl, 'http://icecast').pathname;
  } catch {
    return '';
  }
}
