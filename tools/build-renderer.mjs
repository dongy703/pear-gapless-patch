import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const modules = ['audio-graph', 'ump', 'waveform', 'stream', 'controller'];
const engine = modules.map(name => {
  let code = read(`src/gapless/${name}.mjs`);
  code = code.replace(/^import \{[^\n]+\} from ["']\.\/[a-z-]+\.mjs["'];\r?\n/gm, '');
  code = code.replace(/^export (?=(?:async )?function |class |const )/gm, '');
  if (/^\s*(?:import|export)\s/m.test(code)) throw Error(`Unsupported module syntax in ${name}`);
  return `// Reviewed module: ${name}\n${code.trim()}\n`;
}).join('\n');
const payload = '/* Local Pear queue gapless v1. Reviewed PR #4878 engine; native audio graph. */\n' +
  ";(() => {\n'use strict';\n" +
  "if (location.hostname !== 'music.youtube.com' || window.pearQueueGapless) return;\n" +
  engine + '\n' + read('src/local-entry.js').trim() + '\n})();\n\n' + read('src/sidebar-ordered.js');
const recipePath = path.join(root, 'support/pear-gapless-recipe.json');
const recipe = JSON.parse(fs.readFileSync(recipePath, 'utf8'));
const provenance = JSON.parse(read('src/gapless/upstream.json'));
for (const entry of provenance.files) {
  if (hash(fs.readFileSync(path.join(root, entry.destination))) !== entry.sha256)
    throw Error(`Reviewed source changed: ${entry.destination}; update provenance after review`);
}
if (hash(read('src/sidebar-ordered.js')) !== provenance.sidebarSha256)
  throw Error('Sidebar differs from the preserved version');
if (process.argv.includes('--check')) {
  if (fs.readFileSync(path.join(root, 'support/pear-gapless-renderer.js'), 'utf8') !== payload ||
      recipe.payloadSha256 !== hash(payload)) throw Error('Renderer bundle or recipe is stale; run npm run build');
  console.log('Reviewed sources, renderer bundle, preserved sidebar and recipe hash match.');
} else {
  recipe.payloadSha256 = hash(payload);
  fs.writeFileSync(path.join(root, 'support/pear-gapless-renderer.js'), payload);
  fs.writeFileSync(recipePath, JSON.stringify(recipe, null, 2) + '\n');
  console.log(`Built renderer and updated repository recipe: ${recipe.payloadSha256}`);
}
