/* MR4: add a rear-only copy inside the YouTube Music application. */
(() => {
  'use strict';
  const bridge = window.mr4RearControl;
  if (!bridge || window.__mr4RearInstalled) return;
  window.__mr4RearInstalled = true;

  let requestedMode = bridge.getMode();
  let context = null;
  let source = null;
  let graph = null;
  let lastError = null;

  function report() {
    bridge.report({
      mode: requestedMode,
      active: Boolean(graph),
      destinationChannels: context ? context.destination.channelCount : 0,
      maxChannelCount: context ? context.destination.maxChannelCount : 0,
      contextState: context ? context.state : 'waiting-for-player',
      error: lastError,
    });
  }

  function disconnectRear() {
    if (!graph) return;
    const previous = graph;
    graph = null;
    try { previous.source.disconnect(previous.splitter); } catch (_) {}
    try { previous.splitter.disconnect(); } catch (_) {}
    try { previous.merger.disconnect(); } catch (_) {}
    // The application's existing front-channel connections are never removed.
    try { previous.context.destination.channelCount = previous.originalChannels; } catch (_) {}
  }

  function apply() {
    lastError = null;
    if (requestedMode !== 'Music') {
      disconnectRear();
      report();
      return;
    }
    if (!context || !source) {
      report();
      return;
    }
    if (graph) {
      report();
      return;
    }
    const destination = context.destination;
    const originalChannels = destination.channelCount;
    let splitter;
    let merger;
    try {
      if (destination.maxChannelCount < 4) {
        throw new Error('The app audio destination exposes fewer than four channels.');
      }
      destination.channelCount = 4;
      splitter = context.createChannelSplitter(2);
      merger = context.createChannelMerger(4);
      source.connect(splitter);
      // Quadraphonic order is Front Left, Front Right, Back Left, Back Right.
      splitter.connect(merger, 0, 2);
      splitter.connect(merger, 1, 3);
      merger.connect(destination);
      graph = { source, context, splitter, merger, originalChannels };
    } catch (error) {
      try { if (splitter) source.disconnect(splitter); } catch (_) {}
      try { if (splitter) splitter.disconnect(); } catch (_) {}
      try { if (merger) merger.disconnect(); } catch (_) {}
      try { destination.channelCount = originalChannels; } catch (_) {}
      lastError = String(error.message || error);
    }
    report();
  }

  function rememberSource(audioContext, audioSource) {
    if (context !== audioContext || source !== audioSource) {
      disconnectRear();
      if (context) context.removeEventListener('statechange', report);
      context = audioContext;
      source = audioSource;
      context.addEventListener('statechange', report);
    }
    apply();
  }

  // Capture the app's own source before its asynchronous player/plugin setup.
  // Its can-play event can be missed when the first song is already loading.
  const prototypes = new Set();
  for (const constructor of [window.AudioContext, window.webkitAudioContext]) {
    const prototype = constructor && constructor.prototype;
    if (!prototype || prototypes.has(prototype)) continue;
    prototypes.add(prototype);
    const original = prototype.createMediaElementSource;
    if (typeof original !== 'function') continue;
    prototype.createMediaElementSource = function (element) {
      const node = Reflect.apply(original, this, arguments);
      if (element && element.tagName === 'VIDEO') {
        try { rememberSource(this, node); } catch (_) {}
      }
      return node;
    };
  }

  document.addEventListener('peard:audio-can-play', (event) => {
    const detail = event.detail;
    if (!detail || !detail.audioContext || !detail.audioSource) return;
    rememberSource(detail.audioContext, detail.audioSource);
  });

  bridge.subscribe((mode) => {
    requestedMode = mode;
    apply();
  });
  report();
})();
