/* MR4: expose only the selected audio mode and bounded routing diagnostics. */
(() => {
  'use strict';
  try {
    if (window.location.hostname !== 'music.youtube.com') return;
    const fs = require('node:fs');
    const path = require('node:path');
    const { contextBridge } = require('electron');
    const folder = __PEAR_SUPPORT_JSON__;
    const modeFile = path.join(folder, 'mr4-mode.json');
    const statusFile = path.join(folder, 'ytm-status.json');
    const subscribers = new Set();
    function getMode() {
      try {
        const mode = JSON.parse(fs.readFileSync(modeFile, 'utf8').replace(/^\uFEFF/, '')).mode;
        return ['All', 'Music', 'Game'].includes(mode) ? mode : 'Game';
      } catch (_) { return 'Game'; }
    }
    let lastMode = getMode();
    contextBridge.exposeInMainWorld('mr4RearControl', {
      getMode,
      subscribe(callback) {
        if (typeof callback === 'function') subscribers.add(callback);
      },
      report(value) {
        const status = {
          mode: ['All', 'Music', 'Game'].includes(value.mode) ? value.mode : 'Game',
          active: value.active === true,
          destinationChannels: Number(value.destinationChannels) || 0,
          maxChannelCount: Number(value.maxChannelCount) || 0,
          contextState: String(value.contextState || '').slice(0, 40),
          error: value.error == null ? null : String(value.error).slice(0, 250),
          appVersion: '__MR4_APP_VERSION__',
          updatedUtc: new Date().toISOString(),
        };
        try { fs.writeFileSync(statusFile, JSON.stringify(status), 'utf8'); } catch (_) {}
      },
    });
    fs.watchFile(modeFile, { persistent: false, interval: 150 }, () => {
      const mode = getMode();
      if (mode === lastMode) return;
      lastMode = mode;
      for (const callback of subscribers) {
        try { callback(mode); } catch (_) {}
      }
    });
    window.addEventListener('unload', () => fs.unwatchFile(modeFile), { once: true });
  } catch (_) {
    // If the optional extension cannot load, leave normal application audio intact.
  }
})();
