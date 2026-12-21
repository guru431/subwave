// The fast runner copies this file into the container's private tmpfs.
// Compile once, then let each test process load the result at its original
// TypeScript URL. Tests use import.meta.url to read neighbouring sources.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire, registerHooks, setSourceMapsSupport } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const index = resolve(import.meta.dirname, 'controller-modules.json');
if (process.argv[1] === import.meta.filename) {
  // Use the esbuild installed with tsx. Keeping the original output directory
  // in memory makes inline source maps relative to the source files.
  const { buildSync } = createRequire(resolve('package.json'))('esbuild');
  const { outputFiles } = buildSync({
    entryPoints: ['src/**/*.ts', 'scripts/fixtures/*.ts', ...process.argv.slice(2)],
    platform: 'node', target: 'node22', format: 'esm', keepNames: true,
    outbase: '.', outdir: '.', write: false, sourcemap: 'inline', sourcesContent: false,
  });
  const files = {};
  for (const [i, file] of outputFiles.entries()) {
    const url = pathToFileURL(file.path.replace(/\.js$/, '.ts')).href;
    files[url] = resolve(import.meta.dirname, `module-${i}.js`);
    writeFileSync(files[url], file.contents);
  }
  writeFileSync(index, JSON.stringify(files));
  console.log(import.meta.url);
} else {
  const files = JSON.parse(readFileSync(index, 'utf8'));
  setSourceMapsSupport(true); // controller sources only, skip node_modules
  // A query or fragment requests a fresh module instance, e.g. after a
  // simulated restart. Only strip it for the lookup, never for Node's cache.
  const lookup = url => files[url.split(/[?#]/, 1)[0]];
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier.startsWith('.') || specifier.startsWith('file:')) {
        const url = new URL(specifier, context.parentURL);
        url.pathname = url.pathname.replace(/\.js$/, '.ts');
        if (lookup(url.href)) return { url: url.href, format: 'module', shortCircuit: true };
      }
      return next(specifier, context);
    },
    load(url, context, next) {
      const file = lookup(url);
      if (!file) return next(url, context);
      return { format: 'module', source: readFileSync(file), shortCircuit: true };
    },
  });
}
