const assert = require('node:assert/strict');
(async () => {
  const { matchWaveform, downsample } = await import('../src/gapless/waveform.mjs');
  const rate = 6000, reference = new Float32Array(rate * 8);
  let seed = 23;
  for (let i = 0; i < reference.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    reference[i] = (seed / 0xffffffff - 0.5) * 0.35;
  }
  for (const at of [36000, 36001, 36060]) {
    const result = matchWaveform(reference, reference.slice(at, at + 256), 6.4, rate);
    assert.equal(result.at, at);
  }
  assert.equal(matchWaveform(reference, new Float32Array(256), 6.4, rate), undefined);
  const periodic = Float32Array.from(reference, (_, i) => Math.sin(i * Math.PI * 2 / 60));
  assert.equal(matchWaveform(periodic, periodic.slice(36000, 36256), 6.4, rate), undefined);
  assert.deepEqual(Array.from(downsample(new Float32Array([1, 3, 5, 7]), 2)), [2, 6]);
  console.log('Reviewed waveform module: exact/off-grid alignment, delay offset, silence and competing-peak rejection passed; controller timing is covered by the Electron regression suite.');
})().catch(error => { console.error(error); process.exitCode = 1; });
