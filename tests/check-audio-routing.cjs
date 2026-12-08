const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const calls = [];
function node(label) {
  return { label, gain: { value: 1, cancelScheduledValues() {}, setValueAtTime(v) { this.value = v; } },
    delayTime: { value: 0 },
    connect(...args) { calls.push(['connect', label, ...args]); return args[0]; },
    disconnect(...args) { calls.push(['disconnect', label, ...args]); } };
}
class Context {
  state = 'running'; currentTime = 1; destination = node('destination');
  createMediaElementSource() { return node('element'); }
  createGain() { return node('gain' + calls.length); }
  createDelay() { return node('delay' + calls.length); }
  close() { throw Error('Patch must never close Pear AudioContext'); }
}
class Video {}
const handlers = new Map(), timers = new Map();
let serial = 0;
const document = {
  addEventListener(type, handler) {
    if (!handlers.has(type)) handlers.set(type, new Set());
    handlers.get(type).add(handler);
  },
  removeEventListener(type, handler) { handlers.get(type)?.delete(handler); },
  dispatchEvent(event) { for (const handler of handlers.get(event.type) ?? []) handler(event); },
  querySelector() { return null; },
};
const original = Context.prototype.createMediaElementSource;
const sandbox = {
  window: { AudioContext: Context, webkitAudioContext: Context }, document,
  location: { hostname: 'music.youtube.com' }, HTMLVideoElement: Video,
  CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init.detail; } },
  setInterval(fn) { timers.set(++serial, fn); return serial; },
  clearInterval(id) { timers.delete(id); }, console,
};
const payload = fs.readFileSync(path.join(__dirname, '..', 'support/pear-gapless-renderer.js'), 'utf8');
vm.runInNewContext(payload, sandbox);
assert.equal(timers.size, 1);
const ctx = new Context(), source = ctx.createMediaElementSource(new Video());
const rear = node('rear');
assert.equal(source.connect(ctx.destination), ctx.destination);
source.connect(rear, 0, 2);
assert.equal(calls.filter(c => c[0] === 'connect' && c[1] === 'element').length, 1);
assert.notEqual(calls.find(c => c[0] === 'connect' && c[1] === 'element')[2], ctx.destination);
assert.ok(calls.some(c => c[0] === 'connect' && c[1] !== 'element' && c[2] === ctx.destination));
assert.ok(calls.some(c => c[0] === 'connect' && c[1] !== 'element' && c[2] === rear && c[3] === 0 && c[4] === 2));
source.disconnect(rear);
assert.ok(calls.some(c => c[0] === 'disconnect' && c[1] !== 'element' && c[2] === rear));
const before = calls.length;
ctx.createMediaElementSource({ tagName: 'AUDIO' });
assert.equal(calls.length, before);
const hook = Context.prototype.createMediaElementSource;
vm.runInNewContext(payload, sandbox);
assert.equal(Context.prototype.createMediaElementSource, hook);
sandbox.window.pearQueueGapless.stop();
assert.equal(timers.size, 0);
assert.equal(Context.prototype.createMediaElementSource, original);
assert.equal(handlers.get('peard:audio-source-created').size, 0);
assert.equal(ctx.state, 'running');
console.log('Shipped payload: early source adapter, original native context, front/rear overloads, non-video passthrough, duplicate guard and hook cleanup passed.');
