const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const payload = fs.readFileSync(path.join(__dirname, '..', 'support', 'pear-gapless-renderer.js'), 'utf8');
const begin = payload.indexOf('  function makeOutput(');
const end = payload.indexOf('  let lastVideo', begin);
assert.ok(begin >= 0 && end > begin);
const router = payload.slice(begin, end);

class MediaElement {
  rawMute = false;
  paused = false;
  volume = 0.4;
  ended = false;
  handlers = new Map();
  get muted() { return this.rawMute; }
  set muted(value) { this.rawMute = Boolean(value); }
  addEventListener(name, fn) { this.handlers.set(name, fn); }
  removeEventListener(name) { this.handlers.delete(name); }
}
function setup() {
  const events = [];
  const video = new MediaElement();
  const tracks = [{ readyState: 'live', stop() { this.readyState = 'ended'; } }];
  video.captureStream = () => ({ getAudioTracks: () => tracks, getTracks: () => tracks });
  const node = () => ({
    gain: { value: 1 }, delayTime: { value: 0 },
    connect(target) { events.push('connect'); return target; },
    disconnect() {},
  });
  const ctx = {
    state: 'running', destination: { maxChannelCount: 4 },
    createGain: node, createDelay: node, createChannelSplitter: node, createChannelMerger: node,
    createMediaStreamSource() { events.push('new-track'); return node(); },
    async close() { this.state = 'closed'; },
  };
  const timers = new Map();
  let serial = 0;
  const selected = { id: 'next' };
  const sandbox = {
    HTMLMediaElement: MediaElement, output: undefined, cancelActive: undefined, state: { active: false },
    window: { mr4RearControl: { getMode: () => 'Music' } },
    MediaStream: class { constructor(parts) { this.parts = parts; } },
    document: { querySelector: () => ({ querySelector: () => video,
      classList: { contains: () => false }, getVideoData: () => ({ video_id: selected.id }) }) },
    setInterval(fn) { timers.set(++serial, fn); return serial; },
    clearInterval(id) { timers.delete(id); },
  };
  vm.createContext(sandbox);
  vm.runInContext(router,sandbox);
  const result = sandbox.makeOutput(video, ctx);
  sandbox.output = result;
  result.setTrack('next');
  return { result, sandbox, video, ctx, tracks, timers, events, selected };
}
const first = setup();
assert.equal(first.video.muted, false);
assert.equal(first.video.rawMute, true);
assert.equal(first.ctx.destination.channelCount, 4);
const oldCount = first.events.filter(e => e === 'new-track').length;
first.tracks.push({ readyState: 'live', stop() {} });
first.result.refresh();
assert.equal(first.events.filter(e => e === 'new-track').length, oldCount + 1);
first.result.refresh();
assert.equal(first.events.filter(e => e === 'new-track').length, oldCount + 1);
first.result.internalSeek = true;
first.video.handlers.get('seeking')({ type: 'seeking' });
assert.equal(first.ctx.state, 'running');
first.result.internalSeek = false;
first.video.handlers.get('seeking')({ type: 'seeking' });
assert.equal(first.ctx.state, 'closed');
assert.equal(first.video.rawMute, false);
assert.equal(Object.hasOwn(first.video,'muted'),false);
assert.equal(first.timers.size,0);
const second = setup();
second.video.muted = true;
second.result.update();
assert.equal(second.result.master.gain.value,0);
second.result.release();
assert.equal(second.video.muted,true);
console.log('Capture reuse, next-track refresh, MR4 routing and mute restoration passed.');
