/* Local Pear sidebar ordered playback v1. */
;(() => {
  'use strict';
  if (location.hostname !== 'music.youtube.com' || window.pearSidebarOrderedPlayback) return;
  const selector = 'ytmusic-play-button-renderer#play-button[is-guide]';
  const originalShuffleParams = 'wAEB8gECKAE=';
  const events = ['pointerdown', 'keydown', 'click'];
  let changes = 0;

  function prepareOrderedPlay(event) {
    if (event.type === 'pointerdown' && event.button !== 0) return;
    if (event.type === 'keydown' && event.key !== 'Enter' && event.key !== ' ') return;

    const button = event.composedPath().find((node) => node?.matches?.(selector));
    const row = button?.closest('ytmusic-guide-entry-renderer');
    const browseId = row?.data?.navigationEndpoint?.browseEndpoint?.browseId;
    const watch = button?.data?.playNavigationEndpoint?.watchPlaylistEndpoint;
    if (!watch || typeof browseId !== 'string' || !/^VL(?:PL|LM)/.test(browseId) ||
        watch.playlistId !== browseId.slice(2) || typeof watch.params !== 'string' ||
        watch.params.replace(/%3d$/i, '=') !== originalShuffleParams) return;

    // Leaving the other encoded parameter in place still shuffled the queue.
    // Use the same native play command with no shuffle parameter blob.
    if (Reflect.deleteProperty(watch, 'params')) changes++;
  }

  for (const type of events) document.addEventListener(type, prepareOrderedPlay, true);
  window.pearSidebarOrderedPlayback = Object.freeze({
    status: () => ({ installed: true, changes }),
  });
})();
