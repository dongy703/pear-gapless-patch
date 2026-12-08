import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// These are the same JavaScript modules concatenated into the shipped payload.
// No Node-version-specific TS stripping API or Vite runtime is needed.
export async function getGaplessModules() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const modules = {};
  for (const name of [
    'audio-graph', 'ump', 'waveform', 'stream', 'controller',
    'gapless-ump', 'gapless-audio', 'gapless-regression', 'gapless-cleanup', 'gapless-startup',
  ]) {
    const filename = name.startsWith('gapless-')
      ? path.join(root, 'tests/fixtures', name + '.mjs')
      : path.join(root, 'src/gapless', name + '.mjs');
    let code = fs.readFileSync(filename, 'utf8');
    for (const [dependency, url] of Object.entries(modules)) {
      code = code.replaceAll(`'./${dependency}.mjs'`, JSON.stringify(url))
        .replaceAll(`"./${dependency}.mjs"`, JSON.stringify(url));
    }
    modules[name] = 'data:text/javascript;base64,' + Buffer.from(code).toString('base64');
  }
  return modules;
}
