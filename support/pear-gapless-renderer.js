/* Local Pear queue gapless v1. WebM/Opus prefix and bounded native handoff. */
;(() => {
  'use strict';
  if (location.hostname !== 'music.youtube.com' || window.pearQueueGapless) return;
  const state = { active: false, last: { event: 'installed' }, attempts: 0, successes: 0, fallbacks: 0 };
  let cancelActive;
  window.pearQueueGapless = Object.freeze({
    status: () => ({ active: state.active, attempts: state.attempts, successes: state.successes,
      fallbacks: state.fallbacks, endedEpoch: state.endedEpoch, ...state.last }),
    stop: () => { clearInterval(launcher); cancelActive?.('disabled'); },
  });
  let lastVideo, lastPosition = 0, attemptedNext;
  const launcher = setInterval(() => {
    if (state.active) return;
    const p = document.querySelector('#movie_player');
    const video = p?.querySelector('video');
    const info = p?.getVideoData?.();
    const position = p?.getCurrentTime?.() ?? 0;
    if (info?.video_id !== lastVideo || position + 10 < lastPosition) attemptedNext = undefined;
    lastVideo = info?.video_id;
    lastPosition = position;
    if (!info?.video_id || !video || video.paused || video.muted || video.playbackRate !== 1 ||
        typeof p.preloadVideoByPlayerVars !== 'function' || p.classList.contains('ad-showing')) return;
    const remaining = p.getDuration?.() - position;
    if (!(remaining > 10 && remaining <= 44)) return;
    const queue = document.querySelector('#queue')?.queue;
    const rows = (queue?.getItems?.() ?? []).map((row) =>
      row.playlistPanelVideoRenderer ??
      row.playlistPanelVideoWrapperRenderer?.primaryRenderer?.playlistPanelVideoRenderer);
    const index = rows.findIndex((row) => row?.selected && row.videoId === info.video_id);
    const next = index < 0 ? null : rows[index + 1];
    if (!next?.videoId || next.videoId === info.video_id || next.videoId === attemptedNext) return;
    attemptedNext = next.videoId;
    state.active = true;
    state.endedEpoch = undefined;
    state.attempts++;
    state.last = { event: 'armed' };
    try { arm({ p, queue, video, currentId: info.video_id, next, index }); }
    catch { state.active = false; state.fallbacks++; state.last = { event: 'fallback', reason: 'setup failed' }; }
  }, 350);

  function arm(selected) {

  const { p, queue, video, currentId, next, index } = selected;
  const t0 = performance.now();
  const time = () => Math.round(performance.now() - t0);
  const audio = new Set([249, 250, 251]);
  const maxPrefixBytes = 360000;
  let preload, ended, boundary, adSeen = false, preloadAd = false;
  let continuationStarted = false, continuationController, nextQueueCheck = 0;
  let first, clip, source, gain, bridgeAt;
  let decodedBytes = 0, decoding = false, retriedDecode = false;
  const parts = new Map();
  let seekAt, seekDone = false, terminal = false;
  let rearMixer, rearSplitter, previousMode = null;
  let waveformHandoff = false, ownSeek = false, closing = false;
  let stable = 0, lastRate = 1, nextUpdate = 0, fallbackDeadline;
  const ctx = new AudioContext({ latencyHint: 'interactive' });
  void ctx.resume().catch(() => {});
  const hardwareMute = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'muted');
  let priorMuteProperty, logicalMute, muteLocked = false;
  const readers = new Set();
  const xhrListeners = new Map();
  const decoded = new TextDecoder();
  const label = (id) => id === currentId ? 'current' : id === next.videoId ? 'next' : 'other';
  function add(event, data) {
    if (['ready', 'bridge-start', 'native-handoff', 'fallback', 'extension-response'].includes(event)) {
      state.last = { event, ...data };
      console.info('[Pear gapless]', event, data ?? '');
    }
  }

  async function retain(header) {
    if (!header.chunks.length || !audio.has(header.itag) || terminal || source || ended != null ||
        !Number.isSafeInteger(header.byteStart) || header.byteStart + header.size > maxPrefixBytes) return;
    const bytes = new Uint8Array(header.size);
    let offset = 0;
    for (const chunk of header.chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    if (header.byteStart === 0) {
      if (bytes[0] !== 0x1a || bytes[1] !== 0x45 || bytes[2] !== 0xdf || bytes[3] !== 0xa3) return;
      first ??= { bytes, itag: header.itag };
      return;
    }
    if (!first || first.itag !== header.itag || header.byteStart < first.bytes.length) return;
    parts.set(header.byteStart, bytes);
    await decodeContiguous();
  }

  async function decodeContiguous() {
    if (decoding || !first || terminal || ended != null) return;
    const chunks = [first.bytes];
    let length = first.bytes.length;
    while (parts.has(length) && parts.get(length).length > 0) {
      const chunk = parts.get(length);
      chunks.push(chunk);
      length += chunk.length;
    }
    if (chunks.length < 2 || length <= decodedBytes || length > maxPrefixBytes) return;
    decodedBytes = length;
    decoding = true;
    const joined = new Uint8Array(length);
    let pos = 0;
    for (const chunk of chunks) { joined.set(chunk, pos); pos += chunk.length; }
    try {
      const result = await ctx.decodeAudioData(joined.buffer);
      if (!terminal && ended == null && result.duration >= 6 && result.duration <= 27 &&
          result.duration > (clip?.duration ?? 0)) {
        clip = result;
        add('ready', { seconds: result.duration });
      }
    } catch {
      // A byte range can end inside a Cluster. Retry at the last Cluster boundary.
      if (!retriedDecode) {
        retriedDecode = true;
        const complete = new Uint8Array(length);
        let offset = 0;
        for (const chunk of chunks) { complete.set(chunk, offset); offset += chunk.length; }
        let cut = 0;
        for (let i = complete.length - 5; i >= first.bytes.length; i--) {
          if (complete[i] === 0x1f && complete[i + 1] === 0x43 &&
              complete[i + 2] === 0xb6 && complete[i + 3] === 0x75) { cut = i; break; }
        }
        if (cut) {
          try {
            const result = await ctx.decodeAudioData(complete.slice(0, cut).buffer);
            if (!terminal && ended == null && result.duration >= 6 && result.duration <= 27) {
              clip = result;
              add('ready', { seconds: result.duration });
            }
          } catch {}
        }
      }
    } finally {
      decoding = false;
      if (parts.has(length)) void decodeContiguous();
    }
  }

  function uint(bytes, at, ump) {
    if (at >= bytes.length) return null;
    const first = bytes[at];
    if (ump) {
      const n = first < 128 ? 1 : first < 192 ? 2 : first < 224 ? 3 : first < 240 ? 4 : 5;
      if (at + n > bytes.length) return null;
      if (n === 1) return [first, at + 1];
      if (n === 5) {
        const view = new DataView(bytes.buffer, bytes.byteOffset + at + 1, 4);
        return [view.getUint32(0, true), at + n];
      }
      const shift = 8 - n;
      let value = first & ((1 << shift) - 1);
      for (let i = 1; i < n; i++) value += bytes[at + i] * 2 ** (shift + 8 * (i - 1));
      return [value, at + n];
    }
    let value = 0;
    for (let i = 0; i < 10 && at + i < bytes.length; i++) {
      const byte = bytes[at + i];
      value += (byte & 127) * 2 ** (7 * i);
      if (byte < 128) return [value, at + i + 1];
    }
    return null;
  }

  function proto(bytes) {
    const fields = new Map();
    let at = 0;
    while (at < bytes.length) {
      const tag = uint(bytes, at, false);
      if (!tag) break;
      const [key, offset] = tag;
      at = offset;
      const wire = key & 7;
      if (wire === 0 || wire === 2) {
        const data = uint(bytes, at, false);
        if (!data) break;
        const [size, start] = data;
        at = start + (wire === 2 ? size : 0);
        if (at > bytes.length) break;
        fields.set(key >> 3, wire === 2 ? bytes.subarray(start, at) : size);
      } else if (wire === 1 || wire === 5) {
        at += wire === 1 ? 8 : 4;
      } else break;
    }
    return fields;
  }

  async function requestContinuation(request, header) {
    if (!request || !first || continuationStarted || terminal || source || preloadAd) return;
    const url = new URL(request.url);
    const range = /^0-(\d+)$/.exec(url.searchParams.get('range') ?? '');
    const from = first.bytes.length;
    if (!range || Number(range[1]) + 1 !== from || url.searchParams.get('itag') !== String(first.itag) ||
        header.size !== from || header.byteStart !== 0 || from < 4096 || from > 140000) return;
    const total = Number(url.searchParams.get('clen'));
    const upperBound = Number.isSafeInteger(total) && total > 0 ? total - 1 : maxPrefixBytes - 1;
    const to = Math.min(upperBound, maxPrefixBytes - 1, from + Math.max(76000, Math.round(from * 2.1)) - 1);
    if (to < from) return;
    continuationStarted = true;
    const body = await request.body;
    if (terminal || ended != null || (request.init?.method === 'POST' && !body)) return;
    url.searchParams.set('range', from + '-' + to);
    const rn = url.searchParams.get('rn');
    if (rn != null && /^\d+$/.test(rn)) url.searchParams.set('rn', String(Number(rn) + 1));
    try {
      continuationController = new AbortController();
      const response = await rawFetch.call(window, url.href, {
        ...request.init, ...(body ? { body } : {}), signal: continuationController.signal,
      });
      add('extension-response', { status: response.status });
      if (response.ok) await observeFetch(response, 'cdn', { continuation: true, from, to });
    } catch {}
  }

  function parser(request) {
    let rest = new Uint8Array();
    const headers = new Map();
    return (chunk) => {
      if (rest.length + chunk.length > 12 * 1024 * 1024) throw Error('capture limit');
      const data = new Uint8Array(rest.length + chunk.length);
      data.set(rest);
      data.set(chunk, rest.length);
      let offset = 0;
      while (offset < data.length) {
        const part = uint(data, offset, true);
        const length = part && uint(data, part[1], true);
        if (!length || length[1] + length[0] > data.length) break;
        const [type] = part;
        const [size, start] = length;
        const end = start + size;
        offset = end;
        if (type === 20) {
          const f = proto(data.subarray(start, end));
          const id = f.get(2);
          const format = f.get(13);
          const itag = f.get(3) ?? (format instanceof Uint8Array ? proto(format).get(1) : undefined);
          if (!audio.has(itag) || !(id instanceof Uint8Array) || decoded.decode(id) !== next.videoId) continue;
          headers.set(f.get(1), { itag, byteStart: f.get(6), chunks: [], size: 0 });
        } else if (type === 21 && size > 1) {
          const header = headers.get(data[start]);
          if (header && !terminal && ended == null && header.size + size - 1 <= maxPrefixBytes) {
            header.chunks.push(data.slice(start + 1, end));
            header.size += size - 1;
          }
        } else if (type === 22 && size) {
          const header = headers.get(data[start]);
          if (header && !terminal && ended == null) {
            if (request?.continuation
              ? header.byteStart >= request.from && header.byteStart + header.size <= request.to + 1
              : header.byteStart === 0) {
              void retain(header).then(() => {
                if (!request?.continuation) void requestContinuation(request, header);
              });
            }
          }
          headers.delete(data[start]);
        }
      }
      rest = data.slice(offset);
    };
  }

  function route(input) {
    try {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input?.url, location.href);
      if (url.hostname.endsWith('.googlevideo.com') && url.pathname === '/videoplayback') return 'cdn';
      if (url.hostname === location.hostname && url.pathname === '/youtubei/v1/player') return 'player';
    } catch {}
    return null;
  }

  function playerResponse(value, status) {
    const track = label(value?.videoDetails?.videoId);
    if (track === 'next' && (value?.playerAds?.length || value?.adPlacements?.length)) preloadAd = true;
    add('player-response', { track, status });
  }

  async function observeFetch(response, kind, request) {
    if (kind === 'player') {
      const value = await response.clone().json();
      playerResponse(value, response.status);
      return;
    }
    if (!response.ok) return;
    if (!response.headers.get('content-type')?.includes('ump')) return;
    const reader = response.clone().body?.getReader();
    if (!reader) return;
    readers.add(reader);
    const consume = parser(request);
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        consume(value);
      }
    } finally {
      readers.delete(reader);
      void reader.cancel().catch(() => {});
    }
  }

  const rawFetch = window.fetch;
  const fetchWrapper = function (input, init) {
    const kind = route(input);
    let request;
    if (kind === 'cdn' && !continuationStarted && preload != null &&
        label(p.getVideoData?.()?.video_id) === 'current') {
      const req = input instanceof Request ? input : null;
      const body = init?.body;
      let bodyCopy = null;
      if (body instanceof ArrayBuffer) bodyCopy = new Uint8Array(body.slice(0));
      else if (ArrayBuffer.isView(body)) bodyCopy = new Uint8Array(body.buffer, body.byteOffset, body.byteLength).slice();
      else if (body instanceof Blob) bodyCopy = body.arrayBuffer().then((a) => new Uint8Array(a), () => null);
      else if (!body && req?.body && req.method === 'POST') {
        try { bodyCopy = req.clone().arrayBuffer().then((a) => new Uint8Array(a), () => null); } catch {}
      }
      request = {
        url: req?.url ?? String(input),
        init: req ? { method: req.method, headers: req.headers, credentials: req.credentials, ...init } : init,
        body: bodyCopy, bodyType: body?.constructor?.name ?? (req?.body ? 'Request body' : 'none'),
      };
    }
    const promise = rawFetch.apply(this, arguments);
    if (kind === 'player' || (kind === 'cdn' && request)) promise.then(
      (response) => { void observeFetch(response, kind, request).catch(() => {}); },
      () => { add(kind + '-failed'); },
    );
    return promise;
  };
  const rawOpen = XMLHttpRequest.prototype.open;
  const openWrapper = function (method, url) {
    const old = xhrListeners.get(this);
    if (old) this.removeEventListener('loadend', old);
    const result = rawOpen.apply(this, arguments);
    const kind = route(url);
    if (kind === 'player') {
      const onEnd = () => {
        xhrListeners.delete(this);
        try {
          if (kind === 'player') {
            const value = this.responseType === 'json' ? this.response : JSON.parse(this.responseText);
            playerResponse(value, this.status);
          }
        } catch {}
      };
      xhrListeners.set(this, onEnd);
      this.addEventListener('loadend', onEnd, { once: true });
    }
    return result;
  };

  const eventNames = ['ended', 'pause', 'seeking'];
  function restore() {
    if (!muteLocked) return;
    muteLocked = false;
    video.playbackRate = 1;
    if (priorMuteProperty) Object.defineProperty(video, 'muted', priorMuteProperty);
    else delete video.muted;
    hardwareMute.set.call(video, logicalMute);
  }

  function updateOutput() {
    if (!gain) return;
    gain.gain.value = logicalMute ? 0 : video.volume;
    const mode = window.mr4RearControl?.getMode();
    if (mode === previousMode) return;
    previousMode = mode;
    gain.disconnect();
    rearSplitter?.disconnect();
    rearMixer?.disconnect();
    if (mode === 'Music' && ctx.destination.maxChannelCount >= 4) {
      ctx.destination.channelCount = 4;
      rearSplitter = ctx.createChannelSplitter(2);
      rearMixer = ctx.createChannelMerger(4);
      gain.connect(rearSplitter);
      for (let ch = 0; ch < 4; ch++) rearSplitter.connect(rearMixer, ch % 2, ch);
      rearMixer.connect(ctx.destination);
    } else {
      ctx.destination.channelCount = Math.min(2, ctx.destination.maxChannelCount);
      gain.connect(ctx.destination);
    }
  }

  function alignNative() {
    if (closing || !muteLocked || video.paused || video.seeking || video.readyState < 3) return;
    const position = ctx.currentTime - bridgeAt;
    // On this Windows output, the direct path was about 43 ms ahead of the
    // bridge at a nominally equal player position (measured by loopback).
    const clockDifference = p.getCurrentTime() - position;
    const difference = clockDifference + 0.043;
    if (!Number.isFinite(difference)) return;
    if (Math.abs(difference) <= 0.008 && (seekAt == null || seekDone)) {
      if (lastRate !== 1) {
        video.playbackRate = 1;
        lastRate = 1;
        stable = 0;
        return;
      }
      if (++stable < 2) return;
      waveformHandoff = true;
      closing = true;
      state.successes++;
      add('native-handoff', { differenceMs: Math.round(clockDifference * 1000), handoffEpoch: Date.now() });
      source.stop();
      return;
    }
    stable = 0;
    if (seekAt == null && position + 0.65 < clip.duration) {
      seekAt = time();
      ownSeek = true;
      video.currentTime += -difference + 0.11;
    } else if (seekDone && time() >= nextUpdate) {
      const rate = Math.max(0.76, Math.min(1.24, 1 - 1.9 * difference));
      if (Math.abs(lastRate - rate) >= 0.004) {
        lastRate = rate;
        video.playbackRate = rate;
      }
      nextUpdate = time() + 90;
    }
  }

  function startBridge() {
    const nextStillQueued = (queue?.getItems?.() ?? [])[index + 1];
    const queuedId = (nextStillQueued?.playlistPanelVideoRenderer ??
      nextStillQueued?.playlistPanelVideoWrapperRenderer?.primaryRenderer?.playlistPanelVideoRenderer)?.videoId;
    if (source || terminal || !clip || clip.duration < 6 || ctx.state !== 'running' ||
        !hardwareMute?.get || !hardwareMute?.set || video.muted || adSeen || preloadAd || queuedId !== next.videoId) {
      add('bridge-skipped', { decoded: clip?.duration ?? 0, context: ctx.state, preloadAd });
      return;
    }
    gain = ctx.createGain();
    source = ctx.createBufferSource();
    source.buffer = clip;
    source.playbackRate.value = video.playbackRate;
    source.connect(gain);
    source.onended = () => {
      if (terminal) return;
      if (waveformHandoff) { stop('aligned direct playback'); return; }
      if (label(p.getVideoData?.()?.video_id) === 'next' && Number.isFinite(video.currentTime)) {
        // Once the prefix has been heard, avoid restarting it if native playback was late.
        const advance = clip.duration - p.getCurrentTime();
        if (advance > 0.035) {
          ownSeek = true;
          fallbackDeadline = time() + 900;
          try { video.currentTime += advance; return; } catch {}
        }
      }
      stop('native playback did not align');
    };
    priorMuteProperty = Object.getOwnPropertyDescriptor(video, 'muted');
    logicalMute = video.muted;
    try {
      Object.defineProperty(video, 'muted', {
        configurable: true,
        get: () => logicalMute,
        set: (value) => { logicalMute = Boolean(value); hardwareMute.set.call(video, true); },
      });
      muteLocked = true;
      hardwareMute.set.call(video, true);
    } catch {
      add('waveform-mute-lock-failed');
      source = null;
      return;
    }
    updateOutput();
    bridgeAt = ctx.currentTime;
    source.start(bridgeAt);
    state.endedEpoch = Date.now();
    add('bridge-start', { seconds: clip.duration });
  }

  const onMedia = ({ type }) => {
    const track = label(p.getVideoData?.()?.video_id);
    if (type === 'ended' && track === 'current' && ended == null) {
      ended = time();
      try { startBridge(); } catch { stop('bridge could not start'); }
    } else if (type === 'pause' && track === 'next' && muteLocked && seekDone && !video.seeking && !ownSeek) {
      stop('paused');
    } else if (type === 'seeking' && track === 'next' && muteLocked && !ownSeek) {
      stop('seeked');
    }
  };
  const onSeeked = () => {
    if (seekAt != null) seekDone = true;
    ownSeek = false;
    if (fallbackDeadline != null) stop('late native seek');
  };
  const onVolume = () => {
    if (muteLocked && !hardwareMute.get.call(video) && !terminal && !adSeen) hardwareMute.set.call(video, true);
    if (gain) gain.gain.value = logicalMute ? 0 : video.volume;
  };

  function stop(reason) {
    if (terminal) return;
    terminal = true;
    if (!waveformHandoff) { state.fallbacks++; add('fallback', { reason }); }
    if (gain) gain.gain.value = 0;
    try { source?.stop(); } catch {}
    restore();
    continuationController?.abort();
    clearInterval(timer);
    for (const name of eventNames) video.removeEventListener(name, onMedia);
    video.removeEventListener('seeked', onSeeked);
    video.removeEventListener('volumechange', onVolume);
    void ctx.close().catch(() => {});
    first = null;
    clip = null;
    parts.clear();
    if (window.fetch === fetchWrapper) window.fetch = rawFetch;
    if (XMLHttpRequest.prototype.open === openWrapper) XMLHttpRequest.prototype.open = rawOpen;
    for (const [xhr, listener] of xhrListeners) xhr.removeEventListener('loadend', listener);
    xhrListeners.clear();
    for (const reader of readers) void reader.cancel().catch(() => {});
    readers.clear();
    state.active = false;
    cancelActive = undefined;
  }

  window.fetch = fetchWrapper;
  XMLHttpRequest.prototype.open = openWrapper;
  for (const name of eventNames) video.addEventListener(name, onMedia);
  video.addEventListener('seeked', onSeeked);
  video.addEventListener('volumechange', onVolume);
  const timer = setInterval(() => {
    const track = label(p.getVideoData?.()?.video_id);
    const remaining = p.getDuration() - p.getCurrentTime();
    adSeen ||= p.classList.contains('ad-showing');
    if (track === 'next' && boundary == null) boundary = time();
    if (adSeen || p.querySelector('video') !== video) { stop('native player changed'); return; }
    if (track === 'other' && p.getVideoData?.()?.video_id) { stop('queue changed'); return; }
    if (!ended && track === 'current' && time() >= nextQueueCheck) {
      nextQueueCheck = time() + 200;
      const activeQueue = (queue?.getItems?.() ?? [])[index + 1];
      const actualNext = (activeQueue?.playlistPanelVideoRenderer ??
        activeQueue?.playlistPanelVideoWrapperRenderer?.primaryRenderer?.playlistPanelVideoRenderer)?.videoId;
      if (actualNext !== next.videoId) { stop('next item changed'); return; }
    }
    if (fallbackDeadline != null && time() >= fallbackDeadline) { stop('late native seek timed out'); return; }
    if (muteLocked && ctx.state !== 'running') { stop('audio context stopped'); return; }
    if (muteLocked && !closing && fallbackDeadline == null && track === 'next') alignNative();
    if (preload == null && track === 'current' && remaining > 10 && remaining <= 42) {
      const endpoint = next.navigationEndpoint?.watchEndpoint;
      const vars = { video_id: next.videoId, start: 0, external_list: true };
      if (endpoint?.playlistId) vars.list = endpoint.playlistId;
      if (endpoint?.playerParams) vars.player_params = endpoint.playerParams;
      preload = time();
      try { p.preloadVideoByPlayerVars(vars); } catch { stop('preload unavailable'); }
    }
    if (boundary != null && !muteLocked) stop('normal playback resumed');
    else if (time() > 150000 && !waveformHandoff) stop('transition timed out');
  }, 28);
  cancelActive = stop;

  }
})();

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
