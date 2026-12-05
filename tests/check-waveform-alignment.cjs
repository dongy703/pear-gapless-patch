const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const path = require('node:path');
const payload = fs.readFileSync(path.join(__dirname, '..', 'support', 'pear-gapless-renderer.js'), 'utf8');
const begin = payload.indexOf('  function downsample(');
const end = payload.indexOf('  function startBridge(', begin);
assert.ok(begin >= 0 && end > begin);
const align = payload.slice(begin, end);
function fixture() {
  const sampleRate = 6000;
  const reference = new Float32Array(sampleRate * 8);
  let seed = 23;
  for (let i = 0; i < reference.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    reference[i] = (seed / 0xffffffff - 0.5) * 0.35;
  }
  const scheduled = [];
  const report = [];
  const sandbox = {
    terminal: false, closing: false, output: {
      delay: { delayTime: { value: 0.1 } },
      gate: { gain: { setValueAtTime: (value, when) => scheduled.push(['native', value, when]) } },
    },
    video: { paused: false, seeking: false },
    ctx: { currentTime: 6.4 },
    bridgeAt: 0, lastAdjust: -Infinity, stable: 0, stride: 1, corrections: 0,
    reference, sampleRate, clip: { duration: 8 }, waveformHandoff: false,
    state: { successes: 0 }, Date,
    bridgeGate: { gain: { setValueAtTime: (value, when) => scheduled.push(['bridge', value, when]) } },
    add: (event, data) => report.push({ event, ...data }),
  };
  vm.createContext(sandbox);
  vm.runInContext(align, sandbox);
  function block(nativeOffset) {
    const begin = Math.floor(sandbox.ctx.currentTime) * sampleRate;
    const a = reference.slice(begin, begin + 256);
    const b = reference.slice(begin + nativeOffset, begin + nativeOffset + 256);
    sandbox.compare({ inputBuffer: { getChannelData: channel => channel === 0 ? a : b } });
  }
  return { sandbox, scheduled, report, block };
}
const same = fixture();
same.block(0);
same.block(0);
assert.equal(same.scheduled.length, 0);
for (let i = 0; i < 21; i++) same.block(0);
assert.equal(same.scheduled.length, 0);
same.block(0);
assert.deepEqual(same.scheduled.map(x => x.slice(0, 2)), [['bridge', 0], ['native', 1]]);
assert.equal(same.scheduled[0][2], same.scheduled[1][2]);
assert.equal(same.sandbox.state.successes, 1);
assert.equal(same.report[0].differenceMs, 0);
const early = fixture();
early.sandbox.ctx.currentTime=4.05;
for(let i=0;i<24;i++)early.block(0);
assert.equal(early.scheduled.length,0);
const ahead = fixture();
ahead.block(60);
assert.equal(ahead.scheduled.length, 0);
assert.ok(Math.abs(ahead.sandbox.output.delay.delayTime.value - 0.11) < 0.00001);
const silent = fixture();
silent.sandbox.compare({ inputBuffer: { getChannelData: () => new Float32Array(256) } });
assert.equal(silent.scheduled.length, 0);
assert.equal(silent.sandbox.state.successes, 0);
const tail = fixture();
tail.sandbox.ctx.currentTime = 0;
tail.sandbox.bridgeAt = 0.3;
tail.sandbox.video.readyState = 4;
tail.sandbox.video.currentTime = 0;
tail.sandbox.alignNative();
assert.equal(tail.sandbox.video.currentTime,0);
console.log('Same-sample switch after twenty-four matches, measured delay correction and silence rejection passed.');
