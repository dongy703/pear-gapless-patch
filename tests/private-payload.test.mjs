import fs from 'node:fs';
import path from 'node:path';
import { test, expect, _electron as electron } from '@playwright/test';
import { getGaplessModules } from './fixtures/gapless-modules.mjs';

const root = path.resolve(import.meta.dirname, '..');
const payload = fs.readFileSync(path.join(root, 'support/pear-gapless-renderer.js'), 'utf8');
let app, page;
test.beforeEach(async ({}, info) => {
  const env = { ...process.env, PEAR_GAPLESS_TEST_PROFILE: info.outputPath('profile') };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ cwd: root, args: [path.join(root, 'tests/fixtures/gapless-electron.cjs')], env });
  page = await app.firstWindow();
  // Fulfill locally: no YouTube request, account or installed-app profile.
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<title>Local payload fixture</title>' }));
  await page.goto('https://music.youtube.com/');
});
test.afterEach(async () => { await app?.close(); });

test('shipped payload forwards a real native source and restores its compatibility hook', async () => {
  await page.evaluate(() => { window.originalCreate = AudioContext.prototype.createMediaElementSource; });
  await page.addScriptTag({ content: payload });
  const result = await page.evaluate(async modules => {
    const { wav } = await import(modules['gapless-audio']);
    const video = document.createElement('video');
    document.body.append(video);
    const context = new AudioContext();
    const source = context.createMediaElementSource(video);
    const analyser = context.createAnalyser();
    source.connect(analyser).connect(context.destination);
    const url = URL.createObjectURL(new Blob([wav(4)], { type: 'audio/wav' }));
    try {
      video.src = url;
      await video.play();
      await context.resume();
      await new Promise(resolve => setTimeout(resolve, 200));
      const values = new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(values);
      const energy = values.reduce((sum, value) => sum + value * value, 0) / values.length;
      const forwarded = Object.hasOwn(source, 'connect');
      window.pearQueueGapless.stop();
      return { energy, forwarded, restored: AudioContext.prototype.createMediaElementSource === window.originalCreate,
        state: context.state, playing: !video.paused };
    } finally {
      video.pause();
      URL.revokeObjectURL(url);
      await context.close();
    }
  }, await getGaplessModules());
  expect(result.forwarded).toBe(true);
  expect(result.energy).toBeGreaterThan(1e-5);
  expect(result.restored).toBe(true);
  expect(result.state).toBe('running');
  expect(result.playing).toBe(true);
});

test('shipped payload preserves sidebar ordered play without changing non-guide play commands', async () => {
  await page.addScriptTag({ content: payload });
  const result = await page.evaluate(() => {
    function button(guide) {
      const row = document.createElement('ytmusic-guide-entry-renderer');
      row.data = { navigationEndpoint: { browseEndpoint: { browseId: 'VLPLfixture' } } };
      const button = document.createElement('ytmusic-play-button-renderer');
      button.id = 'play-button';
      if (guide) button.setAttribute('is-guide', '');
      const watch = { playlistId: 'PLfixture', params: 'wAEB8gECKAE=' };
      button.data = { playNavigationEndpoint: { watchPlaylistEndpoint: watch } };
      row.append(button); document.body.append(row);
      button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true, button: 0 }));
      return watch;
    }
    const guide = button(true), regular = button(false);
    return { guide, regular, status: window.pearSidebarOrderedPlayback.status() };
  });
  expect(result.guide).toEqual({ playlistId: 'PLfixture' });
  expect(result.regular.params).toBe('wAEB8gECKAE=');
  expect(result.status).toEqual({ installed: true, changes: 1 });
});
