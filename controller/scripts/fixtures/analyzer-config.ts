// config.ts samples the environment at import. Give each read a fresh ESM
// instance without starting another Node process for every value.
let revision = 0;
export async function readAnalyzerConfig(name: 'ANALYZE_CONCURRENCY' | 'ANALYZE_URL', value?: string) {
  const saved = process.env[name];
  try {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
    const url = new URL(`../../src/config.js?test=${++revision}`, import.meta.url);
    const { config }: typeof import('../../src/config.js') = await import(url.href);
    return config.analyzer;
  } finally {
    if (saved === undefined) delete process.env[name];
    else process.env[name] = saved;
  }
}
