// Pear 3.12.0/3.12.1 do not emit the upstream PR's early source event.
// This adapter emits the same event synchronously before the source is returned
// to Pear/MR4. The reviewed engine owns per-source routing and all transitions.
const restorers = [];
const controller = createGaplessPlayback(() =>
  window.mainConfig?.plugins?.getPlugins?.()?.crossfade?.enabled ?? false);
for (const prototype of new Set([
  window.AudioContext?.prototype,
  window.webkitAudioContext?.prototype,
])) {
  if (typeof prototype?.createMediaElementSource !== 'function') continue;
  const create = prototype.createMediaElementSource;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, 'createMediaElementSource');
  function createWithEarlyEvent(element) {
    const source = Reflect.apply(create, this, arguments);
    if (element instanceof HTMLVideoElement) {
      document.dispatchEvent(new CustomEvent('peard:audio-source-created', {
        detail: { audioContext: this, audioSource: source, mediaElement: element },
      }));
    }
    return source;
  }
  prototype.createMediaElementSource = createWithEarlyEvent;
  restorers.push(() => {
    // A later plugin may have installed its own hook; do not overwrite it.
    if (prototype.createMediaElementSource !== createWithEarlyEvent) return;
    if (descriptor) Object.defineProperty(prototype, 'createMediaElementSource', descriptor);
    else delete prototype.createMediaElementSource;
  });
}
window.pearQueueGapless = Object.freeze({
  status: controller.status,
  stop() {
    controller.stop();
    for (const restore of restorers) restore();
  },
});
