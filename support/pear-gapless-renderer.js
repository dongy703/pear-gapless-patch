/* Local Pear queue gapless v1. Reviewed PR #4878 engine; native audio graph. */
;(() => {
'use strict';
if (location.hostname !== 'music.youtube.com' || window.pearQueueGapless) return;
// Reviewed module: audio-graph
// Called synchronously before Pear/plugins connect the source. Keep the original
// source identity and all connection overloads, but mix the prefix into the same
// downstream graph (including other audio plugins). Never create/close a context.
function prepareNativeGraph(context, source) {
	const connect = source.connect.bind(source), disconnect = source.disconnect.bind(source);
	const priorConnect = Object.getOwnPropertyDescriptor(source, "connect");
	const priorDisconnect = Object.getOwnPropertyDescriptor(source, "disconnect");
	const delay = context.createDelay(1.1);
	const gate = context.createGain();
	const bus = context.createGain();
	const connectBus = bus.connect.bind(bus);
	const disconnectBus = bus.disconnect.bind(bus);
	try {
		Reflect.apply(connect, source, [delay]);
		delay.connect(gate).connect(bus);
		Object.defineProperties(source, {
			connect: {
				configurable: true,
				writable: true,
				value: (...args) => Reflect.apply(connectBus, bus, args)
			},
			disconnect: {
				configurable: true,
				writable: true,
				value: (...args) => {
					Reflect.apply(disconnectBus, bus, args);
				}
			}
		});
	} catch (error) {
		if (priorConnect) Object.defineProperty(source, "connect", priorConnect);
		else delete source.connect;
		if (priorDisconnect) Object.defineProperty(source, "disconnect", priorDisconnect);
		else delete source.disconnect;
		try {
			Reflect.apply(disconnect, source, [delay]);
		} catch {}
		delay.disconnect();
		gate.disconnect();
		bus.disconnect();
		throw error;
	}
	return {
		context,
		delay,
		gate,
		bus,
		tapBeforeDelay(node) {
			connect(node);
			return () => disconnect(node);
		}
	};
}
// Only a complete, aligned song has a known last frame. Verify that the
// original media stream actually ended there before shortening the delay.
function watchTrackEnd(graph, clip, start) {
	const { context, delay } = graph;
	const rate = context.sampleRate;
	if (clip.sampleRate !== rate || clip.numberOfChannels > 2 || !clip.numberOfChannels || delay.delayTime.value < .02 || clip.length < 1024) return;
	const frame = Math.round(start * rate) + clip.length;
	const tails = Array.from({ length: clip.numberOfChannels }, (_, i) => clip.getChannelData(i).slice(-1024));
	const splitter = context.createChannelSplitter(2);
	const channels = Array.from({ length: 2 }, (_, i) => {
		const analyser = context.createAnalyser();
		analyser.fftSize = 8192;
		splitter.connect(analyser, i);
		return analyser;
	});
	const detach = graph.tapBeforeDelay(splitter);
	return {
		disconnect() {
			detach();
			splitter.disconnect();
		},
		verifiedTime() {
			const now = context.currentTime;
			const remaining = frame - Math.round(now * rate);
			const padding = Math.round(delay.delayTime.value * rate) - remaining;
			if (remaining < .02 * rate || padding <= 0 || padding > .05 * rate) return;
			const samples = new Float32Array(channels[0].fftSize);
			let confirmed = false;
			for (const [i, analyser] of channels.entries()) {
				analyser.getFloatTimeDomainData(samples);
				const end = samples.length - padding;
				if (end < 1024 || samples.subarray(end).some((value) => value !== 0)) return;
				const reference = tails[i];
				if (!reference) continue;
				let a = 0, b = 0, dot = 0;
				for (let j = 1; j <= 1024; j++) {
					const x = reference[reference.length - j], y = samples[end - j];
					a += x * x;
					b += y * y;
					dot += x * y;
				}
				if (a < 1e-6 && b < 1e-6) continue;
				if (!(a > 1e-6 && b > 1e-6 && dot > .999 * Math.sqrt(a * b))) return;
				confirmed = true;
			}
			if (confirmed && context.currentTime === now) return frame / rate;
			return undefined;
		}
	};
}
function resetNativeGraph(graph) {
	graph.gate.gain.cancelScheduledValues(graph.context.currentTime);
	graph.gate.gain.setValueAtTime(1, graph.context.currentTime);
	graph.delay.delayTime.value = 0;
}

// Reviewed module: ump
// Only the active player's supported WebM/Opus preload is observed. Unknown
// response formats are left to YouTube Music's normal playback path.
const MAX_PREFIX_BYTES = 36e4;
// Two high-bitrate ten-second SABR segments may exceed the Range budget.
const MAX_SABR_BYTES = 512e3;
function uint(bytes, at, ump) {
	if (at >= bytes.length) return null;
	const first = bytes[at];
	if (ump) {
		const n = first < 128 ? 1 : first < 192 ? 2 : first < 224 ? 3 : first < 240 ? 4 : 5;
		if (at + n > bytes.length) return null;
		if (n === 1) return [first, at + 1];
		if (n === 5) {
			return [new DataView(bytes.buffer, bytes.byteOffset + at + 1, 4).getUint32(0, true), at + n];
		}
		const shift = 8 - n;
		let value = first & (1 << shift) - 1;
		for (let i = 1; i < n; i++) {
			const extraShift = 8 * (i - 1);
			const weight = 2 ** (shift + extraShift);
			value += bytes[at + i] * weight;
		}
		return [value, at + n];
	}
	let value = 0;
	for (let i = 0; i < 10 && at + i < bytes.length; i++) {
		const byte = bytes[at + i];
		const weight = 2 ** (7 * i);
		value += (byte & 127) * weight;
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
class UmpParser {
	headers = new Map();
	decoder = new TextDecoder();
	field = new Uint8Array(5);
	fieldBytes = 0;
	type;
	length;
	remaining = 0;
	payload;
	payloadAt = 0;
	headerId;
	media;
	videoId;
	onRange;
	endLimit;
	constructor(videoId, onRange, sabr = false) {
		this.endLimit = sabr ? MAX_SABR_BYTES : MAX_PREFIX_BYTES;
		this.videoId = videoId;
		this.onRange = onRange;
	}
	acceptHeader(bytes) {
		const fields = proto(bytes);
		const id = fields.get(2), format = fields.get(13);
		const itag = fields.get(3) ?? (format instanceof Uint8Array ? proto(format).get(1) : undefined);
		const headerId = fields.get(1), byteStart = fields.get(6);
		if (typeof headerId === "number") this.headers.delete(headerId);
		if (typeof itag !== "number" || ![
			249,
			250,
			251
		].includes(itag) || !(id instanceof Uint8Array) || this.decoder.decode(id) !== this.videoId || typeof headerId !== "number" || typeof byteStart !== "number" || !Number.isSafeInteger(byteStart) || byteStart < 0 || byteStart > MAX_PREFIX_BYTES) return;
		if (this.headers.size >= 64) throw new Error("Too many preload headers");
		this.headers.set(headerId, {
			itag,
			byteStart,
			chunks: [],
			size: 0
		});
	}
	begin(size) {
		this.length = size;
		this.remaining = size;
		this.payloadAt = 0;
		this.headerId = undefined;
		this.media = undefined;
		this.payload = undefined;
		if (this.type === 20) {
			// Metadata is small. An unparsed oversized header could reuse an old ID.
			if (size > 64 * 1024) this.headers.clear();
			else this.payload = new Uint8Array(size);
		}
	}
	selectMedia(id) {
		const header = this.headers.get(id), size = this.length - 1;
		if (!header || size <= 0) return;
		if (header.size + size > MAX_PREFIX_BYTES || header.byteStart + header.size + size > this.endLimit || header.chunks.length >= 256) {
			// A dropped middle payload must invalidate the whole contiguous range.
			this.headers.delete(id);
			return;
		}
		this.media = header;
		this.payload = new Uint8Array(size);
	}
	finish() {
		if (this.type === 20 && this.payload) this.acceptHeader(this.payload);
		else if (this.type === 21 && this.media && this.payload) {
			this.media.chunks.push(this.payload);
			this.media.size += this.payload.length;
		} else if (this.type === 22 && this.headerId !== undefined) {
			const header = this.headers.get(this.headerId);
			this.headers.delete(this.headerId);
			if (header?.size) this.onRange(header);
		}
		this.type = undefined;
		this.length = undefined;
		this.payload = undefined;
		this.media = undefined;
	}
	feed(chunk) {
		if (chunk.length > 12 * 1024 * 1024) throw new Error("Preload capture limit");
		let at = 0;
		while (at < chunk.length) {
			if (this.type === undefined || this.length === undefined) {
				this.field[this.fieldBytes++] = chunk[at++];
				const value = uint(this.field.subarray(0, this.fieldBytes), 0, true);
				if (!value) continue;
				this.fieldBytes = 0;
				if (this.type === undefined) this.type = value[0];
				else {
					this.begin(value[0]);
					if (!this.remaining) this.finish();
				}
				continue;
			}
			if ((this.type === 21 || this.type === 22) && this.headerId === undefined) {
				this.headerId = chunk[at++];
				this.remaining--;
				if (this.type === 21) this.selectMedia(this.headerId);
				if (!this.remaining) {
					this.finish();
					continue;
				}
			}
			const count = Math.min(this.remaining, chunk.length - at);
			if (this.payload) {
				this.payload.set(chunk.subarray(at, at + count), this.payloadAt);
				this.payloadAt += count;
			}
			at += count;
			this.remaining -= count;
			if (!this.remaining) this.finish();
		}
	}
}

// Reviewed module: waveform
function downsample(data, stride) {
	const result = new Float32Array(Math.floor(data.length / stride));
	for (let i = 0; i < result.length; i++) {
		let sum = 0;
		const start = i * stride;
		for (let j = 0; j < stride; j++) sum += data[start + j];
		result[i] = sum / stride;
	}
	return result;
}
// Correlate actual audio rather than assuming two media clocks agree after a
// seek. A low-energy or ambiguous window cannot authorize a handoff.
function inspectWaveform(reference, probe, near, sampleRate) {
	if (!probe.length) return;
	let mean = 0, power = 0;
	for (const value of probe) mean += value;
	mean /= probe.length;
	const centered = Float32Array.from(probe, (value) => value - mean);
	for (const value of centered) power += value * value;
	if (power < 2e-5) return { silent: true };
	const begin = Math.max(0, Math.floor((near - .9) * sampleRate));
	const end = Math.min(reference.length - probe.length, Math.ceil((near + .9) * sampleRate));
	if (end < begin) return;
	const scores = new Float32Array(end - begin + 1);
	let sum = 0, squared = 0, best = -1, at = -1;
	for (let j = 0; j < centered.length; j++) {
		const value = reference[begin + j];
		sum += value;
		squared += value * value;
	}
	// Search every phase. Rolling normalization avoids recalculating reference
	// energy/mean for each window, keeping this bounded search inexpensive.
	for (let index = begin; index <= end; index++) {
		if (index > begin) {
			const old = reference[index - 1], next = reference[index + centered.length - 1];
			sum += next - old;
			const nextPower = next * next, oldPower = old * old;
			squared += nextPower - oldPower;
		}
		let dot = 0;
		for (let j = 0; j < centered.length; j++) dot += centered[j] * reference[index + j];
		const meanPower = sum * sum / probe.length;
		const quality = dot / Math.sqrt(power * Math.max(1e-12, squared - meanPower));
		scores[index - begin] = quality;
		if (quality > best) {
			best = quality;
			at = index;
		}
	}
	if (best < .82) return { mismatch: true };
	const neighborhood = Math.max(2, Math.ceil(sampleRate * .0015));
	for (let i = 0; i < scores.length; i++) {
		if (Math.abs(begin + i - at) <= neighborhood) continue;
		const quality = scores[i];
		if (quality >= best - .02 && quality >= .82 && quality >= (scores[i - 1] ?? -Infinity) && quality >= (scores[i + 1] ?? -Infinity)) return;
	}
	return { match: {
		at,
		quality: Math.min(1, best)
	} };
}
function matchWaveform(reference, probe, near, sampleRate) {
	return inspectWaveform(reference, probe, near, sampleRate)?.match;
}

// Reviewed module: stream
// The initial response belongs to the player and must remain readable. The
// continuation belongs to this plugin: do not tee it into an unread branch.
async function consumeMediaBody(response, owned, byteLimit, consume, complete, readers) {
	const reader = (owned ? response : response.clone()).body?.getReader();
	if (!reader) return 0;
	readers.add(reader);
	let bytes = 0;
	try {
		while (!complete() && bytes < byteLimit) {
			const { value, done } = await reader.read();
			if (done) break;
			const count = Math.min(value.length, byteLimit - bytes);
			consume(value.subarray(0, count));
			bytes += count;
		}
		return bytes;
	} finally {
		readers.delete(reader);
		// Cancelling a tee can wait for the player branch; never await that here.
		reader.cancel().catch(() => {});
	}
}

// Reviewed module: controller
const seekTolerance = .02;
const analysisFrames = 2048;
const transitionTimeoutMs = 15e4;
const recoveryTimeoutMs = 1e3;
const preloadWindow = 42;
// Compare the two live paths at zero lag. A periodic block can agree here
// without uniquely identifying a position in the cached track.
function coincidentAudio(a, b) {
	let aa = 0, bb = 0, ab = 0;
	for (let i = 1; i < a.length; i++) {
		const x = a[i] - a[i - 1];
		const y = b[i] - b[i - 1];
		aa += x * x;
		bb += y * y;
		ab += x * y;
	}
	return aa > 2e-5 && bb > 2e-5 && ab >= .999 * Math.sqrt(aa * bb);
}
// Correlation by itself also accepts a nearly muted copy of the signal.
function comparableLevel(a, b) {
	let power = 0, residual = 0;
	for (let i = 0; i < a.length; i++) {
		power += a[i] * a[i];
		residual += (a[i] - b[i]) ** 2;
	}
	return power > 0 && residual <= power * .002;
}
function canPrepare(duration, position, windowSeconds) {
	// A short track may spend its first five seconds or more in the previous
	// handoff. Give it a late chance to preload, without changing long tracks.
	const minimum = duration <= preloadWindow ? 2 : 10;
	const remaining = duration - position;
	return remaining > minimum && remaining <= windowSeconds;
}
function atSeekTarget(position, target) {
	// Allow ordinary media-time rounding, not a different requested position.
	return Math.abs(position - target) <= seekTolerance;
}
function readNativeResource(video) {
	return {
		url: video.currentSrc,
		provider: video.srcObject
	};
}
function sameNativeResource(a, b) {
	return a.url === b.url && a.provider === b.provider;
}
function fragmentTime(time) {
	if (!/^(?:(?:\d+:)?[0-5]\d:[0-5]\d|\d+)(?:\.\d*)?$/.test(time)) return;
	const parts = time.split(":");
	if (Number(parts[0].split(".")[0]) > 2147483647) return;
	return parts.reduce((seconds, part) => {
		const shifted = seconds * 60;
		return shifted + Number(part);
	}, 0);
}
function fragmentStart(url) {
	const hash = url.indexOf("#");
	if (hash === -1) return 0;
	// Chromium uses the last valid temporal range, including a trailing decimal.
	const times = new URLSearchParams(url.slice(hash + 1)).getAll("t").reverse();
	for (const time of times) {
		const range = time.replace(/^npt:/, "").split(",");
		if (range.length > 2) continue;
		const start = range[0] === "" && range.length === 2 ? 0 : fragmentTime(range[0]);
		if (start == null) continue;
		if (range.length === 1) return start;
		const end = fragmentTime(range[1]);
		if (end != null && start < end) return start;
	}
	return 0;
}
function seekableStartupPosition(video, requested) {
	const position = Number.isFinite(video.duration) ? Math.min(requested, video.duration) : requested;
	const ranges = video.seekable;
	let closest = position;
	let distance = Infinity;
	for (let i = 0; i < ranges.length; i++) {
		const candidate = Math.max(ranges.start(i), Math.min(position, ranges.end(i)));
		const offset = Math.abs(candidate - position);
		if (offset >= distance) continue;
		closest = candidate;
		distance = offset;
	}
	return closest;
}
function sampleNativePosition(video, ctx) {
	return {
		position: video.currentTime,
		wallTime: performance.now() / 1e3,
		audioTime: ctx.currentTime,
		rate: video.playbackRate,
		advancing: !video.paused && !video.ended && !video.seeking && video.readyState >= 3
	};
}
function playerPaused(p, video) {
	const mediaPaused = video.paused && !video.ended;
	// Buffering and source replacement can pause the media element while the
	// player still intends to play. An explicit player PAUSED state wins.
	let playerState;
	try {
		playerState = p.getPlayerState?.();
	} catch {
		return mediaPaused;
	}
	if (playerState === 2) return true;
	if (!mediaPaused || playerState === 1 || playerState === 3) return false;
	return !(video.readyState < 3 && (playerState === -1 || playerState === 0 || playerState === 5));
}
function watchMediaProperty(video, property, onWrite) {
	const own = Object.getOwnPropertyDescriptor(video, property);
	const descriptor = own ?? Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, property);
	const get = descriptor?.get;
	const set = descriptor?.set;
	if (!get || !set || own?.configurable === false) return;
	let observing = true;
	const observedSet = function(value) {
		set.call(this, value);
		if (this === video && observing) onWrite(value);
	};
	try {
		Object.defineProperty(video, property, {
			configurable: true,
			enumerable: descriptor?.enumerable,
			get,
			set: observedSet
		});
	} catch {
		return;
	}
	return {
		write: (time) => set.call(video, time),
		isWatching: () => observing && Object.getOwnPropertyDescriptor(video, property)?.set === observedSet,
		restore() {
			const installed = this.isWatching();
			observing = false;
			if (!installed) return;
			if (own) Object.defineProperty(video, property, own);
			else Reflect.deleteProperty(video, property);
		}
	};
}
function successor(currentId) {
	const queue = document.querySelector("#queue")?.queue;
	const rows = (queue?.getItems() ?? []).map((row) => row.playlistPanelVideoRenderer ?? row.playlistPanelVideoWrapperRenderer?.primaryRenderer?.playlistPanelVideoRenderer);
	const index = rows.findIndex((row) => row?.selected && row.videoId === currentId);
	return index < 0 ? undefined : rows[index + 1];
}
function createGaplessPlayback(isBlocked = () => false) {
	const state = {
		active: false,
		last: { event: "installed" },
		attempts: 0,
		successes: 0,
		fallbacks: 0
	};
	let cancelActive;
	let output;
	const nativeGraphs = new WeakMap();
	const onAudioSource = ({ detail }) => {
		if (!(detail.mediaElement instanceof HTMLVideoElement) || nativeGraphs.has(detail.mediaElement)) return;
		try {
			nativeGraphs.set(detail.mediaElement, prepareNativeGraph(detail.audioContext, detail.audioSource));
		} catch (error) {
			console.warn("[gapless-playback] Native audio setup failed", error);
		}
	};
	document.addEventListener("peard:audio-source-created", onAudioSource);
	function makeOutput(video, ctx) {
		const graph = nativeGraphs.get(video);
		if (!graph || graph.context !== ctx || ctx.state === "closed") throw Error("Native audio graph unavailable");
		const { gate, delay } = graph;
		const master = ctx.createGain();
		master.connect(graph.bus);
		let released = false;
		let target;
		let endWatch;
		function forgetEnd() {
			try {
				endWatch?.disconnect();
			} catch {}
			endWatch = undefined;
		}
		let retained;
		let pauseTimeWatch;
		let rateWatch;
		let nativeRateHold;
		let writingRate = false;
		let activity = [];
		let rates = [];
		const controlEvents = [
			"volumechange",
			"seeking",
			"seeked",
			"emptied",
			"loadstart",
			"loadedmetadata",
			"pause",
			"play",
			"playing",
			"waiting",
			"ratechange"
		];
		const result = {
			ctx,
			video,
			master,
			delay,
			gate,
			watchEnd(clip, start) {
				if (released || video.ended || !retained || retained.pause || retained.heldPosition || retained.pendingPause) return;
				try {
					endWatch = watchTrackEnd(graph, clip, start);
				} catch {}
			},
			verifiedEnd(id) {
				if (endWatch && id === target && retained && !resourceChanged(retained) && video.ended && !video.seeking && video.playbackRate === 1) {
					try {
						return endWatch.verifiedTime();
					} catch {}
				}
				return undefined;
			},
			setTrack(id) {
				forgetEnd();
				restoreNativeRate();
				target = id;
				retained = undefined;
				activity = [];
				rates = [{
					at: ctx.currentTime,
					value: video.playbackRate
				}];
				pauseTimeWatch?.restore();
				pauseTimeWatch = undefined;
			},
			retain(p, { cursor, event, heldPosition }) {
				retained = {
					resource: readNativeResource(video),
					cursor
				};
				const start = ctx.currentTime - delay.delayTime.value;
				activity = [{
					at: start,
					value: 1
				}];
				if (!rates.length || rates[0].at > start) rates.unshift({
					at: start,
					value: 1
				});
				pauseTimeWatch = watchMediaProperty(video, "currentTime", releasePositionControl);
				if (heldPosition == null) updateRetained(p, event);
				else holdRetainedPosition(retained, heldPosition);
			},
			setRecoveryRate(active) {
				if (active && video.playbackRate !== 1) holdNativeRate(1);
				else if (!active && nativeRateHold?.rate === 1) restoreNativeRate();
			},
			updateRetained,
			refresh() {
				result.update();
			},
			update() {
				if (!released) master.gain.value = video.muted ? 0 : video.volume;
			},
			release() {
				if (released) return;
				released = true;
				forgetEnd();
				clearInterval(watch);
				pauseTimeWatch?.restore();
				master.gain.value = 0;
				master.disconnect();
				resetNativeGraph(graph);
				for (const type of controlEvents) video.removeEventListener(type, onControl);
				video.removeEventListener("ended", forgetEnd);
				if (output === result) output = undefined;
				restoreNativeRate();
				rateWatch?.restore();
			}
		};
		function audioEventTime(now, event) {
			if (!event?.isTrusted) return now;
			const elapsed = Math.max(0, performance.now() - event.timeStamp) / 1e3;
			return now - elapsed;
		}
		function recordChange(timeline, at, value) {
			const next = timeline.findIndex((point) => point.at >= at);
			if (next < 0) {
				if (timeline.at(-1)?.value !== value) timeline.push({
					at,
					value
				});
			} else if (timeline[next].at === at) timeline[next].value = value;
			else if (timeline[next - 1]?.value !== value) timeline.splice(next, 0, {
				at,
				value
			});
		}
		function recordRateChange(at) {
			const rate = video.playbackRate;
			if (rates.at(-1)?.value !== rate) recordChange(rates, at, rate);
		}
		function rateElapsed(start, end) {
			let duration = 0;
			for (const [i, point] of rates.entries()) {
				const from = Math.max(start, point.at);
				const until = Math.min(end, rates[i + 1]?.at ?? end);
				duration += Math.max(0, until - from) * point.value;
			}
			return duration;
		}
		function mediaElapsed(start, end) {
			let sum = 0;
			for (const [i, state] of activity.entries()) {
				if (!state.value) continue;
				const from = Math.max(start, state.at);
				const until = Math.min(end, activity[i + 1]?.at ?? end);
				if (from >= until) continue;
				sum += rateElapsed(from, until);
			}
			return sum;
		}
		function trackMotion(position, previous, event) {
			const now = position.audioTime;
			const type = event?.isTrusted ? event.type : undefined;
			const playing = type === "playing" || type !== "pause" && type !== "waiting" && position.advancing;
			let at = audioEventTime(now, event);
			if (!event && !playing && previous?.advancing && previous.rate > 0) {
				const played = Math.max(0, position.position - previous.position);
				const elapsed = played / previous.rate;
				at = Math.min(now, previous.audioTime + elapsed);
			}
			recordChange(activity, at, Number(playing));
			const cutAt = retained?.pendingPause?.audioTime ?? now;
			const start = Math.min(cutAt - delay.delayTime.value, previous?.audioTime ?? now);
			for (const timeline of [activity, rates]) {
				while (timeline.length > 1 && timeline[1].at <= start) timeline.shift();
			}
		}
		function pauseOutput(position, blocked) {
			const start = position.audioTime - delay.delayTime.value;
			// Only media that entered the delay during this window is still unheard.
			const queued = mediaElapsed(start, position.audioTime);
			const heard = Math.max(0, position.position - queued);
			const now = ctx.currentTime;
			gate.gain.cancelScheduledValues(now);
			gate.gain.setValueAtTime(0, now);
			delay.delayTime.value = 0;
			const settled = queued < 1 / ctx.sampleRate;
			return {
				heard,
				settled,
				held: blocked && settled
			};
		}
		function armPauseOutput(pause, armed) {
			if (pause.armed === armed) return;
			pause.armed = armed;
			const now = ctx.currentTime;
			gate.gain.cancelScheduledValues(now);
			gate.gain.setValueAtTime(0, now);
			if (armed) {
				const renderQuantum = 128 / ctx.sampleRate;
				gate.gain.setValueAtTime(1, now + renderQuantum);
			}
		}
		function writeNativeRate(rate) {
			writingRate = true;
			try {
				if (rateWatch?.isWatching()) rateWatch.write(rate);
				else video.playbackRate = rate;
			} finally {
				writingRate = false;
			}
		}
		function restoreNativeRate() {
			const hold = nativeRateHold;
			nativeRateHold = undefined;
			if (hold && video.playbackRate === hold.rate) writeNativeRate(hold.resumeRate);
		}
		function holdNativeRate(rate) {
			nativeRateHold ??= {
				rate,
				resumeRate: video.playbackRate
			};
			nativeRateHold.rate = rate;
			if (video.playbackRate !== rate) writeNativeRate(rate);
		}
		function rememberRequestedRate(hold) {
			hold.resumeRate = video.playbackRate;
			if (video.playbackRate !== hold.rate) writeNativeRate(hold.rate);
		}
		function resourceChanged(retainedOutput) {
			return video.readyState === 0 || !sameNativeResource(retainedOutput.resource, readNativeResource(video));
		}
		function restoreHeardPosition(pause, holdNativePlayback = false) {
			const ranges = video.seekable;
			for (let i = 0; i < ranges.length; i++) {
				if (pause.heard < ranges.start(i) || pause.heard > ranges.end(i)) continue;
				const seek = {
					target: pause.heard,
					at: performance.now(),
					sawSeeking: false
				};
				pause.seek = seek;
				try {
					if (holdNativePlayback) {
						// Native audio can still render the old stream during a seek. Pin
						// the playhead so new samples also wait for the output gate.
						holdNativeRate(0);
						if (released || retained?.pause !== pause || pause.seek !== seek) return true;
					}
					if (pauseTimeWatch?.isWatching()) pauseTimeWatch.write(pause.heard);
					else video.currentTime = pause.heard;
					if (!holdNativePlayback) armPauseOutput(pause, true);
				} catch {
					result.release();
				}
				return true;
			}
			return false;
		}
		function releasePositionControl(position, reloading = false) {
			forgetEnd();
			const p = document.querySelector("#movie_player");
			const id = p?.getVideoData?.()?.video_id;
			const pinnedPause = nativeRateHold?.rate === 0 ? retained?.pause : undefined;
			const sameResource = retained && !resourceChanged(retained);
			const sameTrack = id === target || !id && !!(retained?.heldPosition || pinnedPause || sameResource);
			if (pinnedPause && !sameResource) reloading = true;
			const reloadPosition = sameTrack && reloading ? pinnedPause?.seek?.target ?? pinnedPause?.heard : undefined;
			const requested = sameTrack && position != null && Number.isFinite(position) ? Math.max(0, position) : undefined;
			if (p && retained && !reloading && requested != null && video.seeking && (pinnedPause || sameResource && (retained.pause?.held || retained.heldPosition && !retained.heldPosition.reloading)) && !playerPaused(p, video)) {
				// A new user seek is already underway. Wait for it, without issuing
				// another seek or exposing the previous stream during the change.
				const target = video.currentTime;
				const resumePause = {
					heard: target,
					settled: false
				};
				resumePause.seek = {
					target,
					at: performance.now(),
					sawSeeking: false
				};
				retained.heldPosition = undefined;
				retained.pause = resumePause;
				try {
					if (!pinnedPause) holdNativeRate(0);
				} catch {
					result.release();
				}
				return;
			}
			if (!retained || !p || reloadPosition == null && (!retained.heldPosition && requested == null && video.paused && video.readyState > 0 || !playerPaused(p, video))) {
				result.release();
				return;
			}
			// Once held, only the player's resume may release the mute. A replacement
			// resource can be paused at loadedmetadata and then start playing again.
			if (retained.heldPosition) {
				if (requested != null) {
					retained.heldPosition.position = requested;
					retained.heldPosition.restartPosition = undefined;
				}
				if (reloading) retained.heldPosition.reloading = true;
				return;
			}
			holdRetainedPosition(retained, requested ?? reloadPosition, reloading);
		}
		function holdRetainedPosition(retainedOutput, position, reloading = false) {
			retainedOutput.heldPosition = {
				position,
				reloading
			};
			retainedOutput.pause = undefined;
			retainedOutput.pendingPause = undefined;
			const now = ctx.currentTime;
			gate.gain.cancelScheduledValues(now);
			gate.gain.setValueAtTime(0, now);
			delay.delayTime.value = 0;
			restoreNativeRate();
		}
		function resumeHeldPosition(p, retainedOutput, held, event) {
			const resource = readNativeResource(video);
			const loadBoundary = event?.type === "emptied" || event?.type === "loadstart";
			const empty = loadBoundary || video.readyState === 0;
			if (empty || !sameNativeResource(retainedOutput.resource, resource)) {
				if (event?.type === "emptied" || !held.reloading) {
					held.startupRequest = undefined;
					held.startupReplaced = undefined;
					held.restartPosition = undefined;
				}
				if (loadBoundary && event.isTrusted && video.readyState === 0 && held.startupRequest == null) held.startupRequest = video.currentTime;
				held.reloading = true;
				retainedOutput.resource = resource;
			}
			const id = p.getVideoData?.()?.video_id;
			const paused = playerPaused(p, video);
			const position = video.currentTime;
			// Derive the startup target from the unloaded resource. A metadata
			// listener can already have changed currentTime by the time we run.
			const replacedStartup = held.reloading && (event?.type === "seeking" || event?.type === "seeked") && !atSeekTarget(position, seekableStartupPosition(video, held.startupRequest || fragmentStart(resource.url)));
			const newerSeek = held.startupReplaced || replacedStartup;
			const automaticRestart = !paused && !video.paused && held.restartPosition != null && atSeekTarget(position, held.restartPosition);
			if (id && id !== target) held.position = undefined;
			else if (!automaticRestart && (event?.type === "seeking" && video.seeking && (!held.reloading || newerSeek) || event?.type === "seeked" && video.paused && newerSeek && held.reloading)) {
				held.position = position;
				if (held.reloading) held.startupReplaced = true;
				held.restartPosition = undefined;
			}
			// play() from a decoder-clamped end performs a native seek to the
			// beginning. That seek is still part of startup, not a new selection.
			if (held.reloading && !newerSeek && event?.type === "seeked" && paused && Number.isFinite(video.duration) && atSeekTarget(position, video.duration)) held.restartPosition = video.seekable.length ? video.seekable.start(0) : 0;
			// The decoder's initial seek can finish while the media is still paused.
			// The first playing event can also be our first sight of the new URL.
			if (event?.type === "playing" || video.readyState > 0 && !video.seeking && (event?.type === "loadedmetadata" || event?.type === "seeked")) held.reloading = false;
			if (paused) {
				held.resumeDeadline = undefined;
				return;
			}
			if (held.position == null) {
				result.release();
				return;
			}
			held.resumeDeadline ??= performance.now() + recoveryTimeoutMs;
			if (id === target && !held.reloading && video.readyState > 0 && !video.seeking) {
				if (Math.abs(video.currentTime - held.position) <= 128 / ctx.sampleRate) {
					result.release();
					return;
				}
				const pause = {
					heard: held.position,
					settled: false
				};
				retainedOutput.heldPosition = undefined;
				retainedOutput.pause = pause;
				if (restoreHeardPosition(pause, true)) return;
				retainedOutput.pause = undefined;
				retainedOutput.heldPosition = held;
			}
			if (performance.now() >= held.resumeDeadline) result.release();
		}
		function mutePendingPause(retainedOutput, position, staleStopAt) {
			retainedOutput.pendingPause = {
				...position,
				staleStopAt
			};
			gate.gain.cancelScheduledValues(position.audioTime);
			gate.gain.setValueAtTime(0, position.audioTime);
		}
		function updateRetained(p, event) {
			if (!retained) return;
			if (retained.heldPosition) {
				resumeHeldPosition(p, retained, retained.heldPosition, event);
				return;
			}
			const id = p.getVideoData?.()?.video_id;
			const reloading = resourceChanged(retained);
			if (reloading || id && target && id !== target) {
				releasePositionControl(undefined, reloading);
				return;
			}
			if (video.seeking && !retained.pause?.seek) {
				releasePositionControl(video.currentTime);
				return;
			}
			const paused = playerPaused(p, video);
			const pendingPause = retained.pendingPause;
			if (paused || !video.ended && video.readyState < 3) forgetEnd();
			if (!retained.pause?.seek && (!retained.pause?.settled || retained.pause.held)) {
				const position = sampleNativePosition(video, ctx);
				const previous = retained.cursor;
				if (previous) {
					const elapsedWall = position.wallTime - previous.wallTime;
					const elapsedAudio = position.audioTime - previous.audioTime;
					const clockDifference = Math.max(0, elapsedWall - elapsedAudio);
					const advance = position.position - previous.position;
					const clockAllowance = clockDifference * Math.max(previous.rate, position.rate);
					const possible = previous.advancing || position.advancing ? rateElapsed(previous.audioTime, position.audioTime) + clockAllowance : 0;
					if (advance < -seekTolerance || advance > possible + seekTolerance) {
						releasePositionControl(position.position);
						return;
					}
				}
				if (!retained.pause) {
					if (!event && paused && video.paused && previous?.advancing && !pendingPause) {
						const elapsed = position.audioTime - previous.audioTime;
						const advance = position.position - previous.position;
						const expected = mediaElapsed(previous.audioTime, position.audioTime);
						if (elapsed > delay.delayTime.value && advance > seekTolerance && expected - advance > seekTolerance) {
							// The raw clock cannot place a stall inside this interval. Mute
							// now and let queued media events describe the unheard window.
							mutePendingPause(retained, position);
							return;
						}
					}
					if (pendingPause && !event && position.wallTime - pendingPause.wallTime < .12) return;
					const timedStop = event?.isTrusted && (event.type === "pause" || event.type === "waiting");
					const stopAt = audioEventTime(position.audioTime, event);
					const priorPlayback = previous?.advancing && previous.audioTime > stopAt;
					const staleStop = timedStop && previous && (priorPlayback || (pendingPause ?? position).position - previous.position > mediaElapsed(previous.audioTime, stopAt) + seekTolerance);
					if (event?.isTrusted && event.type === "play") return;
					if (staleStop && paused && video.paused) {
						// Silence the current pause. A historical stop only counts
						// toward the unheard delay once a matching resume is observed.
						if (!pendingPause) mutePendingPause(retained, position, stopAt);
						return;
					}
					if (pendingPause?.staleStopAt != null && event?.isTrusted && event.type === "playing" && stopAt > pendingPause.staleStopAt && stopAt <= pendingPause.audioTime) {
						recordChange(activity, pendingPause.staleStopAt, 0);
						pendingPause.staleStopAt = undefined;
					}
					trackMotion(pendingPause && !event ? pendingPause : position, previous, event);
					if (staleStop && priorPlayback) recordChange(activity, previous.audioTime, 1);
					if (staleStop || event?.isTrusted && event.type === "playing" && (paused || pendingPause) || pendingPause && event && event.type !== "pause") return;
					retained.cursor = position;
					if (!paused && !pendingPause) return;
				} else retained.cursor = position;
			}
			const blocked = paused && !video.paused;
			const pause = retained.pause ??= pauseOutput(pendingPause ?? sampleNativePosition(video, ctx), blocked);
			retained.pendingPause = undefined;
			if (blocked && pause.armed) {
				if (!video.seeking && video.readyState >= 3) pause.heard = Math.max(pause.heard, video.currentTime);
				pause.held = true;
				armPauseOutput(pause, false);
			}
			if (pause.seek) {
				if (nativeRateHold?.rate === 0) {
					if (video.seeking || video.readyState < 3 || performance.now() - pause.seek.at < recoveryTimeoutMs) return;
					// A settled seek can outlive a lost notification. The native clock
					// is still pinned, so releasing here cannot skip its first samples.
					pause.heard = video.currentTime;
					pause.seek = undefined;
					pause.settled = true;
				} else {
					if (pause.held && !blocked && (video.seeking || atSeekTarget(video.currentTime, pause.heard))) {
						pause.held = false;
						armPauseOutput(pause, true);
					}
					if (!blocked && performance.now() - pause.seek.at >= recoveryTimeoutMs) result.release();
					return;
				}
			}
			if (nativeRateHold?.rate === 0 && pause.settled) {
				if (!paused) result.release();
				return;
			}
			const wasHeld = pause.held;
			if (wasHeld) {
				if (blocked) return;
				pause.held = false;
				pause.settled = atSeekTarget(video.currentTime, pause.heard);
				if (pause.settled && paused) armPauseOutput(pause, true);
			}
			if (!pause.settled && (video.paused || !paused)) {
				if (restoreHeardPosition(pause, !video.paused && (wasHeld || !!pendingPause))) return;
				if (!paused) result.release();
			} else if (!paused && !video.paused) result.release();
		}
		function onControl(event) {
			if (endWatch && (event.type === "waiting" || event.type === "seeking" || event.type === "emptied" || event.type === "loadstart" || event.type === "ratechange" || event.type === "pause" && !video.ended)) forgetEnd();
			if (event.type === "volumechange") result.update();
			else if (event.type === "ratechange" && nativeRateHold && video.playbackRate !== nativeRateHold.rate) rememberRequestedRate(nativeRateHold);
			else if (retained) {
				if (retained.heldPosition) {
					const p = document.querySelector("#movie_player");
					if (p) updateRetained(p, event);
					return;
				}
				if (event.type === "emptied" || nativeRateHold?.rate === 0 && (event.type === "loadstart" || resourceChanged(retained))) {
					const wasPinned = nativeRateHold?.rate === 0;
					releasePositionControl(undefined, true);
					if (wasPinned && retained?.heldPosition) {
						const p = document.querySelector("#movie_player");
						if (p) updateRetained(p, event);
					}
					return;
				}
				const pause = retained.pause;
				if (event.type === "ratechange") {
					if (!pause) {
						recordRateChange(audioEventTime(ctx.currentTime, event));
						return;
					}
				}
				if (event.type === "seeking") {
					if (pause?.seek && !pause.seek.sawSeeking && atSeekTarget(video.currentTime, pause.seek.target)) pause.seek.sawSeeking = true;
					else releasePositionControl(video.currentTime);
					return;
				}
				if (event.type === "seeked" && !pause?.seek) {
					releasePositionControl(video.currentTime);
					return;
				}
				if (event.type === "seeked" && pause?.seek && !video.seeking) {
					// The native element may already have advanced by the time its event runs.
					const elapsed = (performance.now() - pause.seek.at) / 1e3;
					const advance = video.currentTime - pause.seek.target;
					const maxAdvance = elapsed * video.playbackRate;
					if (!atSeekTarget(video.currentTime, pause.seek.target) && (video.paused || advance < 0 || advance > maxAdvance + seekTolerance)) {
						releasePositionControl(video.currentTime);
						return;
					}
					if (nativeRateHold?.rate === 0) pause.heard = video.currentTime;
					pause.seek = undefined;
					pause.settled = true;
					retained.cursor = sampleNativePosition(video, ctx);
				}
				const p = document.querySelector("#movie_player");
				if (p) updateRetained(p, event);
			}
		}
		rateWatch = watchMediaProperty(video, "playbackRate", () => {
			if (writingRate) return;
			forgetEnd();
			if (nativeRateHold) rememberRequestedRate(nativeRateHold);
			else recordRateChange(ctx.currentTime);
		});
		for (const type of controlEvents) video.addEventListener(type, onControl);
		// The bridge reads the tail in capture phase. Release it here even when
		// this is the final item or no successor was ready.
		video.addEventListener("ended", forgetEnd);
		const watch = setInterval(() => {
			const p = document.querySelector("#movie_player");
			if (p?.querySelector("video") !== video || p?.classList.contains("ad-showing")) {
				cancelActive?.("native player changed");
				result.release();
				return;
			}
			updateRetained(p);
			result.refresh();
		}, 80);
		result.refresh();
		return result;
	}
	let lastVideo;
	let lastPosition = 0;
	let attemptedNext;
	const launcher = setInterval(() => {
		if (output && (output.video !== document.querySelector("#movie_player video") || output.ctx.state === "closed")) output.release();
		if (isBlocked()) {
			cancelActive?.("another transition plugin is enabled");
			output?.release();
			return;
		}
		if (state.active) return;
		const p = document.querySelector("#movie_player");
		const video = p?.querySelector("video");
		const info = p?.getVideoData?.();
		const position = p?.getCurrentTime?.() ?? 0;
		if (info?.video_id !== lastVideo || position + 10 < lastPosition) attemptedNext = undefined;
		lastVideo = info?.video_id;
		lastPosition = position;
		if (!p || !info?.video_id || !video || video.paused || video.ended || video.muted || video.playbackRate !== 1 || typeof p.preloadVideoByPlayerVars !== "function" || p?.classList.contains("ad-showing")) return;
		if (!nativeGraphs.has(video)) return;
		if (!canPrepare(p.getDuration?.(), position, preloadWindow + 2)) return;
		if (playerPaused(p, video)) return;
		const next = successor(info.video_id);
		if (!next?.videoId || next.videoId === info.video_id || next.videoId === attemptedNext) return;
		attemptedNext = next.videoId;
		state.active = true;
		state.endedEpoch = undefined;
		state.attempts++;
		state.last = { event: "armed" };
		try {
			// The player can reuse a row and mutate its videoId in place.
			arm({
				p,
				video,
				currentId: info.video_id,
				next: {
					videoId: next.videoId,
					navigationEndpoint: next.navigationEndpoint
				}
			});
		} catch {
			state.active = false;
			state.fallbacks++;
			state.last = {
				event: "fallback",
				reason: "setup failed"
			};
		}
	}, 350);
	function arm(selected) {
		const { p, video, currentId, next } = selected;
		const t0 = performance.now();
		const time = () => Math.round(performance.now() - t0);
		const audio = new Set([
			249,
			250,
			251
		]);
		const maxPrefixBytes = MAX_PREFIX_BYTES;
		let preload, ended, boundary;
		let adSeen = false, preloadAd = false;
		let continuationStarted = false, nextQueueCheck = 0;
		let continuationController;
		// Keep the two transports' WebM headers and ranges separate. Only
		// decoded clips for the selected successor compete for playback.
		const sabrPrefix = createPrefix(true);
		const rangePrefix = createPrefix(false);
		let clip, source, gain;
		let totalBytes;
		let completeClip = false;
		let clipInfo;
		let decodeFailures = 0;
		let comparedBlocks = 0, ambiguousBlocks = 0, silentBlocks = 0, mismatches = 0;
		let recoveryCheck;
		let bridgeAt = 0;
		let nativeResource;
		let nativeEmpty = false;
		let nativeConfirmed = false;
		let sourceEvidence;
		let openingAnchor;
		let seekAt;
		let pendingSeek;
		let nativeSeek;
		let mediaTimeWatch;
		let seekDone = false, terminal = false;
		let handoffCompleted = false;
		let nativeOutputStarted = false;
		let nativeGateCursor;
		const alignedWindows = [];
		let pairedRun = 0, pairedSince = 0, pairedMatches = 0;
		let lastAlignedBlock;
		let sampleRate = 6e3, stride = 1;
		let reference = new Float32Array();
		let analysis;
		let monitor, splitter;
		let merger, mutedSink, bridgeGate;
		let handoff;
		let recovery;
		// Keep the native path running under the prefix. A unique post-seek
		// waveform match calibrates the delay before a repetitive ending.
		let calibration;
		let proactiveBlocks = 0, proactiveSince = 0;
		let analysisReady = false;
		let lastAnalysisBlock = -Infinity;
		let drainOnResume = false;
		let drainUntil = -Infinity;
		let lastAdjust = -Infinity, corrections = 0;
		const events = [];
		if (output && output.video !== video) output.release();
		let ownsOutput = false;
		const ctx = nativeGraphs.get(video).context;
		const analysisInterval = analysisFrames / ctx.sampleRate;
		const evidenceWindow = Math.max(1.8, 42 * analysisInterval);
		const evidenceGap = Math.max(.35, 8 * analysisInterval);
		ctx.resume().catch(() => {});
		let bridging = false;
		const readers = new Set();
		const xhrListeners = new Map();
		const label = (id) => id === currentId ? "current" : id === next.videoId ? "next" : "other";
		function add(event, data) {
			if ([
				"ready",
				"bridge-start",
				"native-handoff",
				"handoff-scheduled",
				"fallback-seek",
				"pause-recovery",
				"fallback",
				"extension-response"
			].includes(event)) {
				const item = {
					event,
					epoch: Date.now(),
					...data
				};
				events.push(item);
				state.last = {
					...item,
					events: events.slice(-7)
				};
				console.info("[gapless-playback]", event, data ?? "");
			}
		}
		function acceptClip(result, complete, sabr, bytes) {
			if (!terminal && ended == null && result.duration >= 6 && result.duration <= 27 && (result.duration > (clip?.duration ?? 0) || complete && !completeClip && result.duration === clip?.duration)) {
				clip = result;
				completeClip = complete;
				clipInfo = {
					transport: sabr ? "sabr" : "range",
					bytes
				};
				add("ready", {
					seconds: result.duration,
					...clipInfo
				});
			}
		}
		function createPrefix(sabr) {
			const limit = sabr ? MAX_SABR_BYTES : maxPrefixBytes;
			let first;
			let sabrEnd = 0, decodedBytes = 0, decoding = false, lastRetriedCut = 0;
			const parts = new Map();
			function retain(header) {
				if (!header.chunks.length || !audio.has(header.itag) || terminal || source || ended != null || !Number.isSafeInteger(header.byteStart) || header.byteStart + header.size > limit || header.byteStart + header.size > maxPrefixBytes && parts.size !== 1 || first && first.itag !== header.itag || sabr && header.byteStart !== sabrEnd) return;
				const bytes = new Uint8Array(header.size);
				let offset = 0;
				for (const chunk of header.chunks) {
					bytes.set(chunk, offset);
					offset += chunk.length;
				}
				if (header.byteStart === 0) {
					if (bytes[0] !== 26 || bytes[1] !== 69 || bytes[2] !== 223 || bytes[3] !== 163) return;
					if (first) return;
					first = {
						bytes,
						itag: header.itag
					};
					if (sabr) sabrEnd = bytes.length;
					return true;
				}
				if (!first || header.byteStart < first.bytes.length) return;
				if (parts.size >= 64) return;
				if (sabr) sabrEnd = header.byteStart + bytes.length;
				parts.set(header.byteStart, bytes);
				decodeContiguous().catch(() => {});
				return true;
			}
			async function decodeContiguous() {
				if (decoding || !first || terminal || ended != null) return;
				const chunks = [first.bytes];
				let length = first.bytes.length;
				while (parts.has(length) && parts.get(length).length > 0) {
					const chunk = parts.get(length);
					chunks.push(chunk);
					length += chunk.length;
					// Keep every SABR boundary: the whole batch can exceed 27 seconds
					// even when an intermediate prefix is usable.
					if (sabr && length > decodedBytes) break;
				}
				if (chunks.length < 2 || length <= decodedBytes || length > limit) return;
				decodedBytes = length;
				decoding = true;
				const joined = new Uint8Array(length);
				let pos = 0;
				for (const chunk of chunks) {
					joined.set(chunk, pos);
					pos += chunk.length;
				}
				try {
					const result = await ctx.decodeAudioData(joined.buffer);
					acceptClip(result, !sabr && length === totalBytes, sabr, length);
				} catch {
					decodeFailures++;
					// A byte range can end inside a Cluster. Retry at the last Cluster boundary.
					if (!terminal && ended == null) {
						const complete = new Uint8Array(length);
						let offset = 0;
						for (const chunk of chunks) {
							complete.set(chunk, offset);
							offset += chunk.length;
						}
						let cut = 0;
						// A later boundary can recover a longer clip. Never retry the
						// same truncated bytes twice, even if more of that Cluster arrives.
						const minimum = Math.max(first.bytes.length, lastRetriedCut + 1);
						for (let i = complete.length - 5; i >= minimum; i--) {
							if (complete[i] === 31 && complete[i + 1] === 67 && complete[i + 2] === 182 && complete[i + 3] === 117) {
								cut = i;
								break;
							}
						}
						if (cut) {
							lastRetriedCut = cut;
							try {
								const result = await ctx.decodeAudioData(complete.slice(0, cut).buffer);
								acceptClip(result, false, sabr, cut);
							} catch {
								decodeFailures++;
							}
						}
					}
				} finally {
					decoding = false;
					if (parts.has(length)) decodeContiguous().catch(() => {});
				}
			}
			return {
				retain,
				get contiguousBytes() {
					return sabrEnd;
				},
				clear() {
					first = undefined;
					parts.clear();
				}
			};
		}
		async function requestContinuation(request, header) {
			if (!request || continuationStarted || terminal || source || preloadAd || clip && clip.duration >= 7) return;
			const url = new URL(request.url);
			const range = /^0-(\d+)$/.exec(url.searchParams.get("range") ?? "");
			const from = header.size;
			if (!range || Number(range[1]) + 1 !== from || url.searchParams.get("itag") !== String(header.itag) || header.byteStart !== 0 || from < 4096 || from > 14e4) return;
			const total = Number(url.searchParams.get("clen"));
			const upperBound = Number.isSafeInteger(total) && total > 0 ? total - 1 : maxPrefixBytes - 1;
			const to = Math.min(upperBound, maxPrefixBytes - 1, from + Math.max(76e3, Math.round(from * 2.1)) - 1);
			if (to < from || !rangePrefix.retain(header)) return;
			if (Number.isSafeInteger(total) && to + 1 === total) totalBytes = total;
			continuationStarted = true;
			const body = await request.body;
			if (terminal || ended != null || clip && clip.duration >= 7 || request.init?.method === "POST" && !body) return;
			url.searchParams.set("range", from + "-" + to);
			const rn = url.searchParams.get("rn");
			if (rn != null && /^\d+$/.test(rn)) url.searchParams.set("rn", String(Number(rn) + 1));
			try {
				continuationController = new AbortController();
				const response = await rawFetch.call(window, url.href, {
					...request.init,
					...body ? { body } : {},
					signal: continuationController.signal
				});
				if (terminal || ended != null) {
					response.body?.cancel().catch(() => {});
					return;
				}
				add("extension-response", { status: response.status });
				if (response.ok) await observeFetch(response, "cdn", {
					continuation: true,
					from,
					to
				});
			} catch {}
		}
		function parser(sabr, request, accepted) {
			const consume = new UmpParser(next.videoId, (header) => {
				if (terminal || ended != null) return;
				// SABR supplies the WebM header and media as separate UMP ranges.
				// Only consume consecutive bytes from the player's own responses.
				if (sabr) {
					sabrPrefix.retain(header);
					return;
				}
				if (request && "continuation" in request) {
					if (header.byteStart >= request.from && header.byteStart + header.size <= request.to + 1 && rangePrefix.retain(header)) accepted?.(header);
				} else if (header.byteStart === 0) {
					requestContinuation(request, header).catch(() => {});
				}
			}, sabr);
			return (chunk) => consume.feed(chunk);
		}
		function route(input) {
			try {
				const url = new URL(typeof input === "string" || input instanceof URL ? input : input?.url, location.href);
				if (url.hostname.endsWith(".googlevideo.com") && url.pathname === "/videoplayback") return url.searchParams.get("sabr") === "1" && !url.searchParams.has("range") ? "sabr" : "cdn";
				if (url.hostname === location.hostname && url.pathname === "/youtubei/v1/player") return "player";
			} catch {}
			return null;
		}
		function playerResponse(value) {
			if (!value || typeof value !== "object") return;
			const response = value;
			if (response.videoDetails?.videoId === next.videoId && (Array.isArray(response.playerAds) && response.playerAds.length || Array.isArray(response.adPlacements) && response.adPlacements.length)) preloadAd = true;
		}
		async function observeFetch(response, kind, request) {
			if (kind === "player") {
				const value = await response.clone().json();
				playerResponse(value);
				return;
			}
			if (!response.ok) return;
			if (!response.headers.get("content-type")?.includes("ump")) return;
			const owned = request && "continuation" in request ? request : undefined;
			let covered = owned?.from ?? 0, complete = false;
			const ranges = new Map();
			const consume = parser(kind === "sabr", request, (range) => {
				if (!owned) return;
				ranges.set(range.byteStart, range.size);
				while ((ranges.get(covered) ?? 0) > 0) {
					const size = ranges.get(covered);
					ranges.delete(covered);
					covered += size;
				}
				complete = covered > owned.to;
			});
			const framingAllowance = 64 * 1024;
			const budget = (owned ? owned.to - owned.from + 1 : kind === "sabr" ? MAX_SABR_BYTES : MAX_PREFIX_BYTES) + framingAllowance;
			await consumeMediaBody(response, !!owned, budget, consume, () => terminal || ended != null || complete, readers);
		}
		const rawFetch = window.fetch;
		const fetchWrapper = function(input, init) {
			if (terminal) return rawFetch.call(window, input, init);
			const kind = route(input);
			let request;
			const observing = (kind === "cdn" && !continuationStarted || kind === "sabr") && preload != null && label(p.getVideoData?.()?.video_id) === "current";
			if (observing && kind === "cdn") {
				const req = input instanceof Request ? input : null;
				const body = init?.body;
				let bodyCopy;
				if (body instanceof ArrayBuffer) bodyCopy = new Uint8Array(body.slice(0));
				else if (ArrayBuffer.isView(body)) bodyCopy = new Uint8Array(body.buffer, body.byteOffset, body.byteLength).slice();
				else if (body instanceof Blob) bodyCopy = body.arrayBuffer().then((a) => new Uint8Array(a), () => undefined);
				else if (!body && req?.body && req.method === "POST") {
					try {
						bodyCopy = req.clone().arrayBuffer().then((a) => new Uint8Array(a), () => undefined);
					} catch {}
				}
				request = {
					url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
					init: req ? {
						method: req.method,
						headers: req.headers,
						credentials: req.credentials,
						...init
					} : init,
					body: bodyCopy,
					bodyType: body?.constructor?.name ?? (req?.body ? "Request body" : "none")
				};
			}
			const promise = rawFetch.call(window, input, init);
			if (kind === "player" || observing) promise.then((response) => {
				observeFetch(response, kind, request).catch(() => {});
			}, () => {
				add(kind + "-failed");
			});
			return promise;
		};
		// oxlint-disable-next-line typescript/unbound-method -- Applied to each requesting XHR via call().
		const rawOpen = XMLHttpRequest.prototype.open;
		const openWrapper = function(method, url, async = true, username, password) {
			const old = xhrListeners.get(this);
			if (old) this.removeEventListener("loadend", old);
			rawOpen.call(this, method, url, async, username, password);
			if (terminal) return;
			const kind = route(url);
			if (kind === "player") {
				const onEnd = () => {
					xhrListeners.delete(this);
					try {
						if (kind === "player") {
							const value = this.responseType === "json" ? this.response : JSON.parse(this.responseText);
							playerResponse(value);
						}
					} catch {}
				};
				xhrListeners.set(this, onEnd);
				this.addEventListener("loadend", onEnd, { once: true });
			}
		};
		const eventNames = [
			"ended",
			"pause",
			"seeking",
			"ratechange",
			"waiting",
			"emptied"
		];
		const sample = (data) => downsample(data, stride);
		function ownsSeek() {
			if (!pendingSeek) return false;
			const position = video.currentTime;
			const now = performance.now();
			if (atSeekTarget(position, pendingSeek.mediaTarget)) {
				if (video.seeking) pendingSeek.lastSeekingAt = now;
				return true;
			}
			if (video.seeking || video.paused || video.playbackRate !== 1) return false;
			// Chromium can clear `seeking` and advance its media clock before the
			// completion event runs. The player clock may still report the target.
			const advance = position - pendingSeek.mediaTarget;
			const sinceRequest = (now - pendingSeek.requestedAt) / 1e3;
			if (!(advance > 0 && advance <= sinceRequest + seekTolerance)) return false;
			const playerPosition = p.getCurrentTime();
			const sinceSeeking = (now - pendingSeek.lastSeekingAt) / 1e3;
			return atSeekTarget(playerPosition, pendingSeek.playerTarget) || (mediaTimeWatch?.isWatching() || advance <= sinceSeeking + seekTolerance) && atSeekTarget(playerPosition, pendingSeek.playerTarget + advance);
		}
		function watchNativeSeek() {
			mediaTimeWatch ??= watchMediaProperty(video, "currentTime", () => {
				syncNativeResource();
				if (pendingSeek || recovery || video.readyState >= 1 && label(p.getVideoData()?.video_id) === "next") stop("external seek");
			});
		}
		function readNativePosition() {
			return sampleNativePosition(video, ctx);
		}
		function positionStillOwned(position) {
			if (pendingSeek) return ownsSeek();
			if (!nativeSeek) return true;
			if (video.seeking) return false;
			const previous = nativeSeek.cursor;
			const elapsed = Math.max(0, position.wallTime - previous.wallTime, position.audioTime - previous.audioTime);
			const advance = position.position - previous.position;
			if (!previous.advancing && !position.advancing) return Math.abs(advance) <= seekTolerance;
			const tolerance = Math.max(.04, analysisInterval);
			const played = elapsed * Math.max(previous.rate, position.rate);
			// A native seek can complete before its queued event, including writes
			// from browser controls that bypass the element's JavaScript setter.
			return advance >= -tolerance && advance <= played + tolerance;
		}
		function observeNativePosition() {
			if (!nativeSeek && !pendingSeek) return true;
			const position = readNativePosition();
			if (!positionStillOwned(position)) {
				stop("external seek");
				return false;
			}
			if (nativeSeek) nativeSeek.cursor = position;
			return true;
		}
		function seekNative(target) {
			if (!output || terminal || pendingSeek || !nativeConfirmed || nativeOutputStarted || !observeNativePosition()) return false;
			if (shouldStopForPause()) {
				pauseTransition();
				return false;
			}
			calibration = undefined;
			proactiveBlocks = 0;
			const mediaTarget = Math.max(0, target);
			const playerTarget = p.getCurrentTime() + (mediaTarget - video.currentTime);
			const requestedAt = performance.now();
			pendingSeek = {
				mediaTarget,
				playerTarget,
				requestedAt,
				lastSeekingAt: requestedAt,
				sawSeeking: false
			};
			try {
				const cursor = readNativePosition();
				if (nativeResource) nativeSeek ??= {
					resource: nativeResource,
					origin: cursor.position,
					cursor
				};
				watchNativeSeek();
				if (mediaTimeWatch?.isWatching()) mediaTimeWatch.write(mediaTarget);
				else video.currentTime = mediaTarget;
				if (nativeSeek) nativeSeek.cursor = readNativePosition();
				return true;
			} catch {
				stop("native seek unavailable");
				return false;
			}
		}
		function compare({ inputBuffer, playbackTime }) {
			if (terminal) return;
			syncNativeResource();
			if (terminal) return;
			observeNativeOutput();
			if (!observeNativePosition()) return;
			// The player may report PAUSED before the element or the next poll.
			// A queued analysis callback must not finish recovery and open the gate.
			if ((recovery || handoff?.diagnostic.proactiveBlocks) && shouldStopForPause()) {
				pauseTransition();
				return;
			}
			const ready = observeNativeReadiness();
			if (pendingSeek || !output || !clip || !bridgeGate || !ready || terminal || recovery?.paused) return;
			if (drainOnResume) {
				drainOnResume = false;
				const queuedAnalysis = 2 * analysisInterval;
				drainUntil = ctx.currentTime + Math.max(.3, output.delay.delayTime.value + queuedAnalysis);
			}
			if (ctx.currentTime < drainUntil || playbackTime < drainUntil || Math.min(ctx.currentTime, playbackTime) - lastAdjust < .3 || !Number.isFinite(playbackTime) || playbackTime - lastAnalysisBlock < analysisInterval / 2) return;
			// ScriptProcessor dispatch can batch several callbacks stamped with the
			// same playback time and backed by a reused audio block.
			const spacing = playbackTime - lastAnalysisBlock;
			lastAnalysisBlock = playbackTime;
			const near = ctx.currentTime - bridgeAt;
			if (near < .1) return;
			const nativeProbe = sample(inputBuffer.getChannelData(1));
			if (recovery?.probe) {
				// Stop evaluating before the input block straddles the end of the
				// cached waveform, but require fresh evidence at that boundary.
				if (seekDone && p.getCurrentTime() <= recovery.heard - analysisInterval) {
					const previousEvidence = sourceEvidence;
					const result = measureNativeAudio(nativeProbe, playbackTime, 0);
					if (result === "mismatch") {
						recoveryCheck = "mismatch";
						stop("native position unverified");
						return;
					}
					if (sourceEvidence && sourceEvidence !== previousEvidence && sourceEvidence.count >= 3 && sourceEvidence.at / sampleRate >= recovery.heard - .3) {
						recovery.probe.verifiedAt = ctx.currentTime;
					}
				}
				recoverPosition();
				return;
			}
			const remaining = clip.duration - near;
			const rechecking = seekDone && !recovery && !handoff && remaining <= 1.6;
			if (!nativeConfirmed) {
				// A repeated render quantum at the edge of a periodic block can
				// masquerade as a unique onset. Use the interior for initial identity
				// only. Alignment and recovery still check the full block.
				const edge = seekAt == null && !recovery ? Math.ceil(128 / stride) : 0;
				measureNativeAudio(nativeProbe.subarray(edge, nativeProbe.length - edge), playbackTime, output.delay.delayTime.value);
				nativeConfirmed = Boolean(sourceEvidence && (sourceEvidence.count >= 6 && sourceEvidence.at - sourceEvidence.firstAt >= .48 * sampleRate || confirmsSparseOpening(sourceEvidence)));
				// After an alignment seek, re-check identity and alignment together
				// near the end. Only compare fresh, independently verified blocks.
				if (!rechecking) {
					if (nativeConfirmed) {
						if (recovery) recoverPosition();
						else startAlignmentSeek(near);
					}
					return;
				}
				if (sourceEvidence?.time !== playbackTime) {
					lastAlignedBlock = undefined;
					alignedWindows.length = 0;
					return;
				}
			}
			if (recovery || startAlignmentSeek(near)) return;
			const prefixProbe = sample(inputBuffer.getChannelData(0));
			const prefixAudio = inspectWaveform(reference, prefixProbe, near, sampleRate);
			const a = prefixAudio?.match;
			const nativeAudio = inspectWaveform(reference, nativeProbe, near, sampleRate);
			const b = nativeAudio?.match;
			comparedBlocks++;
			if (!nativeAudio || !prefixAudio) ambiguousBlocks++;
			if (nativeAudio?.silent || prefixAudio?.silent) silentBlocks++;
			// A discontinuity in the analyser can spoil both copies of a block.
			// If even the cached path cannot locate it, identical live signals
			// are inconclusive about position, not a change of native source.
			const sameSignal = nativeConfirmed && seekDone && coincidentAudio(prefixProbe, nativeProbe);
			const ambiguousPair = !a && !b && sameSignal;
			if (!b && !ambiguousPair && measureNativeAudio(nativeProbe, playbackTime, output.delay.delayTime.value) === "mismatch") {
				nativeConfirmed = false;
				// A waveform mismatch invalidates all evidence but doesn't itself
				// queue stale audio like a seek, stall or source replacement.
				invalidateAlignment(undefined, !rechecking);
			}
			const delay = output.delay.delayTime.value;
			const located = !!a && !!b && a.at === b.at && Math.min(a.quality, b.quality) >= .95;
			// A delay correction is only a prediction. Require a fresh unique
			// match at the corrected position before trusting repeated audio.
			if (!calibration && !handoff && located && sameSignal && nativeSeek && Math.abs(p.getCurrentTime() - near - delay) <= seekTolerance) {
				calibration = {
					delay,
					leads: [],
					anchorLeads: [],
					clockOutlier: false
				};
			}
			if (calibration) {
				const lead = video.currentTime - near;
				if (!Number.isFinite(lead) || calibration.delay !== delay) calibration = undefined;
				else {
					const { leads } = calibration;
					if (located && sameSignal && calibration.baseline == null) calibration.anchorLeads.push(lead);
					leads.push(lead);
					if (leads.length > 15) leads.shift();
					if (leads.length === 15 && calibration.baseline == null) {
						const baseline = medianLead(leads);
						// A render-quantum step can affect the first clock read. Only
						// use observations backed by a distinctive waveform as anchors.
						if (calibration.anchorLeads.some((value) => Math.abs(value - baseline) < .0035)) calibration.baseline = baseline;
						else calibration = undefined;
					}
				}
			}
			const continuous = !!calibration && sameSignal && (rechecking || !!handoff?.diagnostic.proactiveBlocks) && (located || !prefixAudio && !nativeAudio) && Math.abs(p.getCurrentTime() - near - delay) <= seekTolerance && comparableLevel(prefixProbe, nativeProbe);
			if (handoff) {
				if (handoff.diagnostic.proactiveBlocks && (!continuous || !nativeOutputStarted && !stableClocks(ctx.currentTime))) {
					invalidateAlignment();
					return;
				}
				// Through bookkeeping, reject a fresh contradiction. After the gate
				// has opened, rejection leaves playback with the native player.
				// Queued copies of the last aligned prefix block provide no evidence.
				// A new repeated block may have no unique location. It still
				// contradicts the switch if the two live signals no longer agree.
				if (!prefixAudio && !sameSignal || a && lastAlignedBlock && advancesByBlock(lastAlignedBlock.prefix, a.at) && (nativeAudio?.silent || b && Math.abs(b.at - a.at) >= .0015 * sampleRate)) invalidateAlignment();
				return;
			}
			// A repeated passage can hide the absolute position until just before
			// exhaustion. Count simultaneous waveform agreement only after the
			// seek, and require unique advancing matches again before switching.
			if (rechecking && (ambiguousPair || pairedRun && sameSignal && a && b && a.at === b.at)) {
				pairedRun = Math.abs(spacing - analysisInterval) <= analysisInterval / 4 ? pairedRun + 1 : ambiguousPair ? 1 : 0;
				if (pairedRun === 1) {
					pairedSince = playbackTime;
					pairedMatches = 0;
				}
			} else pairedRun = 0;
			// Pre-verify the already delayed native stream in parallel. Do not
			// seek, change the delay or reserve either gate in the normal window.
			if (rechecking && continuous) {
				if (!proactiveBlocks || Math.abs(spacing - analysisInterval) >= analysisInterval / 2) {
					proactiveSince = near;
					proactiveBlocks = 0;
				}
				proactiveBlocks++;
				const covered = near - proactiveSince + analysisInterval;
				if (remaining <= .22 && remaining >= .1 && near >= 5 && proactiveBlocks >= 12 && proactiveBlocks * analysisInterval >= .8 && covered >= .8 && !shouldStopForPause() && ctx.state === "running") {
					scheduleHandoff({
						proactiveBlocks,
						verifiedMs: Math.round(covered * 1e3),
						delayMs: Math.round(delay * 1e3)
					});
					return;
				}
			} else proactiveBlocks = 0;
			if (!a || !b) return;
			const delta = (b.at - a.at) / sampleRate;
			if (Math.abs(delta) < .0015) {
				if (lastAlignedBlock && (!advancesByBlock(lastAlignedBlock.prefix, a.at) || !advancesByBlock(lastAlignedBlock.native, b.at))) {
					pairedRun = 0;
					return;
				}
				// Repeated notes can give a block several equally plausible positions.
				// Count recent unique matches across short gaps, with a fresh match at
				// the switch. A confirmed mismatch below clears the entire run.
				const lastAligned = alignedWindows.at(-1);
				if (lastAligned !== undefined && playbackTime - lastAligned > evidenceGap) alignedWindows.length = 0;
				while (alignedWindows.length && playbackTime - alignedWindows[0] > evidenceWindow) alignedWindows.shift();
				// If unique audio returns late, verify continuity while the prefix
				// still covers the native output. Require both probes to advance by
				// one block (within one render quantum) with a tighter offset.
				const previousRun = lastAlignedBlock && lastAligned != null && playbackTime - lastAligned < 1.5 * analysisInterval && followsBlock(a.at - lastAlignedBlock.prefix) && followsBlock(b.at - lastAlignedBlock.native) ? lastAlignedBlock.tightRun : 0;
				const tightRun = Math.abs(delta) < 5e-4 ? previousRun + 1 : 0;
				// Permit one unlocatable block inside otherwise uninterrupted live
				// agreement. Both reference positions must advance across it.
				if (pairedRun) {
					if (previousRun) pairedMatches++;
					else if (lastAlignedBlock && lastAligned != null && playbackTime - lastAligned > 1.5 * analysisInterval && playbackTime - lastAligned < 2.5 * analysisInterval && followsBlock((a.at - lastAlignedBlock.prefix) / 2) && followsBlock((b.at - lastAlignedBlock.native) / 2)) pairedMatches = Math.min(pairedMatches, lastAlignedBlock.tightRun) + 1;
					else pairedMatches = 1;
				}
				alignedWindows.push(playbackTime);
				lastAlignedBlock = {
					prefix: a.at,
					native: b.at,
					tightRun
				};
				if (!nativeConfirmed || near < 5 || remaining <= .22) return;
				const distinct = tightRun >= 12 && tightRun * analysisInterval >= .48;
				const paired = pairedRun >= 12 && pairedRun * analysisInterval >= .48 && playbackTime - pairedSince + analysisInterval >= .48 && tightRun >= 2 && pairedMatches >= 6 && pairedMatches * analysisInterval >= .24;
				if (alignedWindows.length < 24 && (remaining > 1 || !distinct && !paired)) return;
				scheduleHandoff({
					differenceMs: Math.round(delta * 1e4) / 10,
					quality: Math.round(Math.min(a.quality, b.quality) * 100),
					matches: alignedWindows.length,
					tightRun,
					pairedRun,
					pairedMatches: pairedRun ? pairedMatches : 0
				});
				return;
			}
			alignedWindows.length = 0;
			lastAlignedBlock = undefined;
			if (!nativeConfirmed || ++corrections > 10) return;
			const requestedDelay = output.delay.delayTime.value + delta;
			if (requestedDelay >= 0 && requestedDelay < 1) {
				output.delay.delayTime.value = requestedDelay;
				calibration = undefined;
				lastAdjust = ctx.currentTime;
			} else if (!nativeOutputStarted && delta < 0 && near + 1 < clip.duration) {
				seekAt = time();
				seekDone = false;
				output.delay.delayTime.value = 0;
				if (!seekNative(video.currentTime - delta + .38)) return;
				lastAdjust = ctx.currentTime + .15;
			}
		}
		// A whole cycle of a periodic signal can be inaudible to a phase
		// comparison. Compare recent clock leads with the first calibrated
		// window, filtering the occasional one-quantum clock reading jitter.
		function medianLead(leads) {
			return [...leads].sort((a, b) => a - b)[Math.floor(leads.length / 2)];
		}
		function stableClocks(now) {
			if (calibration?.baseline == null || !output || output.delay.delayTime.value !== calibration.delay) return false;
			const elapsed = now - bridgeAt;
			const drift = Math.abs(video.currentTime - elapsed - calibration.baseline);
			// A single outlying read during the 75 ms reservation can be caused
			// by the audio clock ticking between the two reads. Never start on
			// an outlier, accept consecutive ones or ignore a shifted median.
			const outlier = drift >= .0035;
			const stable = drift < .006 && (!outlier || !!handoff && !calibration.clockOutlier) && Math.abs(medianLead(calibration.leads) - calibration.baseline) < .0015 && Math.abs(p.getCurrentTime() - elapsed - calibration.delay) <= seekTolerance;
			calibration.clockOutlier = outlier;
			return stable;
		}
		function scheduleHandoff(diagnostic) {
			if (!bridgeGate || !output || !clip) return;
			const now = ctx.currentTime;
			if (diagnostic.proactiveBlocks && (bridgeAt + clip.duration - now < .1 || !stableClocks(now))) return;
			const at = now + .075;
			handoff = {
				at,
				diagnostic: {
					...diagnostic,
					handoffEpoch: Date.now() + 75
				}
			};
			bridgeGate.gain.setValueAtTime(0, at);
			output.gate.gain.setValueAtTime(1, at);
			add("handoff-scheduled", handoff.diagnostic);
		}
		function advancesByBlock(previous, next) {
			return next - previous >= analysisFrames / (2 * stride);
		}
		function followsBlock(frames) {
			const advance = frames * stride;
			return Math.abs(advance - analysisFrames) <= 128;
		}
		// A delayed start may expose only short, distinctive bursts before the
		// prefix ends. Require two runs of three strong matches on the same
		// timeline. This can start alignment, never authorize the output gate.
		function confirmsSparseOpening(evidence) {
			if (seekAt != null || recovery || evidence.strongRun < 3) return false;
			const { at, time } = evidence;
			if (!openingAnchor || time - openingAnchor.time > evidenceWindow) {
				openingAnchor = {
					at,
					time
				};
				return false;
			}
			const progress = (at - openingAnchor.at) / sampleRate;
			return progress >= Math.max(.48, 3 * analysisInterval) && Math.abs(progress - (time - openingAnchor.time)) <= 256 / ctx.sampleRate;
		}
		function measureNativeAudio(probe, playbackTime, delay) {
			const expected = Math.max(0, p.getCurrentTime() - delay);
			const result = Number.isFinite(expected) ? inspectWaveform(reference, probe, expected, sampleRate) : undefined;
			if (recovery?.probe) {
				recovery.probe.blocks++;
				if (!result) recovery.probe.ambiguousBlocks++;
				else if (result.silent) recovery.probe.silentBlocks++;
			}
			const matching = result?.match;
			const matchedTime = matching ? matching.at / sampleRate : Infinity;
			if (result?.mismatch || matching && Math.abs(matchedTime - expected) > .45) {
				mismatches++;
				sourceEvidence = undefined;
				openingAnchor = undefined;
				return "mismatch";
			}
			// At low sample rates eight blocks can span most of a second. Keep
			// separated opening bursts on the stricter clock-checked path.
			const maxGap = seekAt == null && !recovery ? .35 : evidenceGap;
			if (sourceEvidence && playbackTime - sourceEvidence.time > maxGap) sourceEvidence = undefined;
			if (!matching || sourceEvidence && !advancesByBlock(sourceEvidence.at, matching.at)) return;
			const previousRun = sourceEvidence && playbackTime - sourceEvidence.time < 1.5 * analysisInterval && followsBlock(matching.at - sourceEvidence.at) ? sourceEvidence.strongRun : 0;
			sourceEvidence = {
				firstAt: sourceEvidence?.firstAt ?? matching.at,
				at: matching.at,
				time: playbackTime,
				count: (sourceEvidence?.count ?? 0) + 1,
				strongRun: matching.quality >= .95 ? previousRun + 1 : 0
			};
		}
		function startAlignmentSeek(near) {
			if (!output || !clip || nativeOutputStarted || seekAt != null || near + .8 >= clip.duration) return false;
			seekAt = time();
			lastAdjust = ctx.currentTime;
			output.delay.delayTime.value = 0;
			seekNative(video.currentTime + near - p.getCurrentTime() + .38);
			return true;
		}
		function monitorNative() {
			if (!output || !source || monitor || terminal) return;
			output.refresh();
			splitter = ctx.createChannelSplitter(2);
			const nativeSplitter = ctx.createChannelSplitter(2);
			merger = ctx.createChannelMerger(2);
			source.connect(splitter).connect(merger, 0, 0);
			output.delay.connect(nativeSplitter).connect(merger, 0, 1);
			monitor = ctx.createScriptProcessor(analysisFrames, 2, 1);
			mutedSink = ctx.createGain();
			mutedSink.gain.value = 0;
			merger.connect(monitor).connect(mutedSink).connect(ctx.destination);
			monitor.onaudioprocess = compare;
			analysis = {
				nativeSplitter,
				delay: output.delay
			};
		}
		function disconnectAnalysis() {
			if (monitor) monitor.onaudioprocess = null;
			// Remove the owned native input before changing or releasing the route.
			try {
				if (analysis) analysis.delay.disconnect(analysis.nativeSplitter);
			} catch {}
			try {
				if (splitter) source?.disconnect(splitter);
			} catch {}
			try {
				monitor?.disconnect();
				splitter?.disconnect();
				merger?.disconnect();
				mutedSink?.disconnect();
				analysis?.nativeSplitter.disconnect();
			} catch {}
			analysis = undefined;
			monitor = undefined;
			splitter = undefined;
			merger = undefined;
			mutedSink = undefined;
		}
		function startBridge(event) {
			const queuedId = successor(currentId)?.videoId;
			if (source || terminal) return;
			if (playerPaused(p, video)) {
				// The player can pause before the media element reports it. Mute the
				// previous handoff's delayed tail now, without waiting for a poll.
				output?.updateRetained(p, event);
				stop("paused");
				return;
			}
			if (queuedId !== next.videoId) {
				stop("next item changed");
				return;
			}
			if (!clip || clip.duration < 7 || ctx.state !== "running" || video.muted || adSeen || preloadAd) {
				add("bridge-skipped", {
					decoded: clip?.duration ?? 0,
					context: ctx.state,
					preloadAd
				});
				return;
			}
			const tail = output?.delay.delayTime.value ?? 0;
			const exactEnd = output?.verifiedEnd(currentId);
			if (!output) {
				output = makeOutput(video, ctx);
			}
			ownsOutput = true;
			output.setTrack(next.videoId);
			gain = output.master;
			source = ctx.createBufferSource();
			source.buffer = clip;
			source.playbackRate.value = 1;
			bridgeGate = ctx.createGain();
			source.connect(bridgeGate).connect(gain);
			stride = Math.max(1, Math.round(clip.sampleRate / 6e3));
			sampleRate = ctx.sampleRate / stride;
			reference = sample(clip.getChannelData(0));
			bridgeAt = exactEnd != null && exactEnd > ctx.currentTime + .01 ? exactEnd : ctx.currentTime + tail;
			nativeResource = readNativeResource(video);
			nativeEmpty = video.readyState === 0;
			output.gate.gain.cancelScheduledValues(ctx.currentTime);
			output.gate.gain.setValueAtTime(0, bridgeAt);
			source.onended = () => {
				if (terminal) return;
				syncNativeResource();
				observeNativeOutput();
				if (handoff && ctx.currentTime >= handoff.at && nativeReady()) completeHandoff();
				else reconcileNative();
			};
			bridging = true;
			watchNativeSeek();
			source.start(bridgeAt);
			monitorNative();
			state.endedEpoch = Date.now() + Math.round((bridgeAt - ctx.currentTime) * 1e3);
			add("bridge-start", {
				seconds: clip.duration,
				...clipInfo,
				sabrBytes: sabrPrefix.contiguousBytes,
				decodeFailures,
				verifiedEnd: bridgeAt === exactEnd
			});
		}
		function completeHandoff() {
			if (terminal || handoffCompleted) return;
			handoffCompleted = true;
			state.successes++;
			add("native-handoff", handoff?.diagnostic);
			stop("waveform transition complete");
		}
		function hasNextMedia() {
			return nativeConfirmed && label(p.getVideoData()?.video_id) === "next";
		}
		function nativePlayable(requireNormalRate = true) {
			return !video.paused && !video.ended && !video.seeking && video.readyState >= 3 && (!requireNormalRate || video.playbackRate === 1) && p.querySelector("video") === video && label(p.getVideoData()?.video_id) === "next";
		}
		function nativeReady() {
			return nativePlayable();
		}
		function observeNativeReadiness() {
			const ready = nativeReady();
			if (!ready && (analysisReady || recovery?.probe && !pendingSeek)) invalidateAlignment();
			analysisReady = ready;
			return ready;
		}
		function observeNativeOutput() {
			// The Web Audio clock controls the gates. Bookkeeping can run later,
			// but the controller relinquishes position ownership at the gate time.
			if (!nativeOutputStarted && handoff && ctx.currentTime >= handoff.at) {
				nativeGateCursor = nativeSeek?.cursor;
				nativeOutputStarted = true;
				nativeSeek = undefined;
			}
		}
		function invalidateAlignment(event, drain = true) {
			analysisReady = false;
			pairedRun = 0;
			calibration = undefined;
			proactiveBlocks = 0;
			sourceEvidence = undefined;
			openingAnchor = undefined;
			if (recovery?.probe) {
				recovery.probe.verifiedAt = undefined;
				// The recovery seek itself may temporarily lower readiness.
				if (!pendingSeek) recovery.probe.alignedSource = false;
			}
			alignedWindows.length = 0;
			lastAlignedBlock = undefined;
			if (monitor && drain) drainOnResume = true;
			if (!handoff) return;
			observeNativeOutput();
			if (nativeOutputStarted) {
				stop("native handoff interrupted", event);
				return;
			}
			const now = ctx.currentTime;
			bridgeGate?.gain.cancelScheduledValues(now);
			bridgeGate?.gain.setValueAtTime(1, now);
			output?.gate.gain.cancelScheduledValues(now);
			output?.gate.gain.setValueAtTime(0, now);
			handoff = undefined;
		}
		function retireNativeOperations() {
			observeNativeOutput();
			if (nativeOutputStarted) {
				stop("native player changed");
				return;
			}
			nativeConfirmed = false;
			pendingSeek = undefined;
			nativeSeek = undefined;
			seekAt = undefined;
			seekDone = false;
			corrections = 0;
			if (recovery) {
				recovery.probe = undefined;
				recoveryCheck = undefined;
				recovery.playableDeadline = undefined;
			}
			invalidateAlignment();
		}
		function syncNativeResource() {
			if (!nativeResource) return;
			const current = readNativeResource(video);
			const empty = video.readyState === 0;
			if (!sameNativeResource(nativeResource, current) || empty && !nativeEmpty) {
				nativeResource = current;
				retireNativeOperations();
			}
			nativeEmpty = empty;
		}
		function reconcileNative() {
			if (terminal || recovery || !output) return;
			// A newer seek can supersede ours without a second `seeking` event.
			// Never use prefix recovery to overwrite that newer playback position.
			if (video.seeking && !pendingSeek) {
				stop("external seek");
				return;
			}
			if (!observeNativePosition()) return;
			if (shouldStopForPause()) {
				pauseTransition();
				return;
			}
			if (nativeOutputStarted) {
				stop("native playback resumed");
				return;
			}
			startRecovery(false);
		}
		function startRecovery(paused) {
			if (!output) return;
			recovery ??= { heard: heardPrefixPosition() };
			recovery.paused = paused;
			handoff = undefined;
			output.gate.gain.cancelScheduledValues(ctx.currentTime);
			output.gate.gain.setValueAtTime(0, ctx.currentTime);
			output.delay.delayTime.value = 0;
			if (!nativeConfirmed || paused) invalidateAlignment();
			watchNativeSeek();
			if (paused) {
				output.setRecoveryRate(false);
				recovery.probe = undefined;
				recoveryCheck = undefined;
				recovery.playableDeadline = undefined;
				source?.stop();
				disconnectAnalysis();
				add("pause-recovery", { heardSeconds: recovery.heard });
			} else recoverPosition();
		}
		function recoverPosition() {
			if (!recovery) return;
			if (recovery.paused) {
				if (shouldStopForPause() || !nativePlayable(false)) return;
				// Waveform verification runs at the original speed under the mute.
				// Release restores the latest rate without changing the heard position.
				output?.setRecoveryRate(true);
				recovery.paused = false;
				recovery.resumedAt = time();
				monitorNative();
			}
			if (time() - (recovery.resumedAt ?? 0) > transitionTimeoutMs) {
				stop("transition timed out");
				return;
			}
			if (!hasNextMedia()) {
				const position = p.getCurrentTime();
				releasePlayableNative(recovery, Math.abs(position - recovery.heard) <= analysisInterval);
				return;
			}
			if (recovery.probe) {
				const probe = recovery.probe;
				const position = p.getCurrentTime();
				const reached = nativeReady() && position >= recovery.heard;
				const expired = time() >= probe.deadline;
				if (reached && probe.verifiedAt != null && ctx.currentTime - probe.verifiedAt <= Math.max(.18, 3 * analysisInterval)) {
					recoveryCheck = "waveform";
					stop("native position fallback");
				} else if (reached && !expired && probe.alignedSource && seekDone && !pendingSeek && !shouldStopForPause() && position - recovery.heard <= Math.max(.12, 2 * analysisInterval) && atSeekTarget(video.currentTime - probe.target, position - probe.playerTarget)) {
					recoveryCheck = "settled";
					stop("native position fallback");
				} else if (expired || reached && position > recovery.heard + analysisInterval) {
					stop("native position unverified");
				}
				return;
			}
			// The native player may still be buffering, or finishing an earlier
			// alignment seek. Do not overwrite that request while it is pending.
			if (pendingSeek) {
				releasePlayableNative(recovery);
				return;
			}
			const nativeTime = p.getCurrentTime();
			if (!Number.isFinite(nativeTime) || !Number.isFinite(video.currentTime)) {
				if (nativeReady()) stop("native position unavailable");
				return;
			}
			const { heard } = recovery;
			if (!nativeSeek && Math.abs(nativeTime - heard) <= analysisInterval) {
				if (nativeReady()) stop("native position fallback");
				return;
			}
			// Verify actual audio just before the heard boundary, while it is still
			// covered by the prefix. A shared opening alone cannot approve output.
			const lead = Math.min(heard, Math.max(.8, 13 * analysisInterval));
			const target = Math.max(0, video.currentTime + (heard - lead) - nativeTime);
			const ranges = video.seekable;
			for (let i = 0; i < ranges.length; i++) {
				if (target < ranges.start(i) || target > ranges.end(i)) continue;
				const alignedSource = !!nativeSeek && seekAt != null && seekDone && recovery.resumedAt == null && nativeReady() && !shouldStopForPause() && !!clip && clip.duration - heard <= 128 / ctx.sampleRate;
				seekDone = false;
				sourceEvidence = undefined;
				recoveryCheck = "inconclusive";
				recovery.probe = {
					target,
					playerTarget: heard - lead,
					alignedSource,
					blocks: 0,
					silentBlocks: 0,
					ambiguousBlocks: 0,
					deadline: time() + recoveryTimeoutMs + Math.ceil(lead * 1e3)
				};
				if (!seekNative(target)) return;
				add("fallback-seek", {
					heardSeconds: heard,
					nativeSeconds: nativeTime,
					targetSeconds: target,
					...alignmentDiagnostics()
				});
				return;
			}
			// Do not mute a playable source for the transition timeout when the
			// heard position cannot be reached by a seek.
			releasePlayableNative(recovery, nativeTime >= heard);
		}
		function restoreNativePosition(reason) {
			const transaction = nativeSeek;
			if (!transaction || nativeOutputStarted || reason === "native position fallback" || reason === "external seek" || !sameNativeResource(transaction.resource, readNativeResource(video)) || p.querySelector("video") !== video || label(p.getVideoData()?.video_id) !== "next") return;
			const position = readNativePosition();
			if (!positionStillOwned(position)) return;
			const target = heardNativeTarget(position) ?? transaction.origin;
			if (atSeekTarget(position.position, target)) return;
			try {
				const ranges = video.seekable;
				for (let i = 0; i < ranges.length; i++) {
					if (target < ranges.start(i) || target > ranges.end(i)) continue;
					if (mediaTimeWatch?.isWatching()) mediaTimeWatch.write(target);
					else video.currentTime = target;
					return target;
				}
			} catch {}
			return undefined;
		}
		function heardNativeTarget(position) {
			if (!nativeConfirmed || recovery?.probe || pendingSeek || !lastAlignedBlock) return;
			const heard = recovery?.heard ?? heardPrefixPosition();
			const songTime = p.getCurrentTime();
			const lastMatch = lastAlignedBlock.prefix / sampleRate;
			const alignedThrough = lastMatch + analysisInterval;
			const recent = Math.max(.2, 4 * analysisInterval);
			const delay = output?.delay.delayTime.value ?? 0;
			// Agreement between clocks alone is insufficient after a tentative seek.
			if (!Number.isFinite(songTime) || Math.abs(heard - alignedThrough) > recent || Math.abs(songTime - delay - heard) > recent) return;
			return position.position + heard - songTime;
		}
		function pauseTransition(event) {
			if (recovery?.paused) return;
			observeNativeOutput();
			const position = readNativePosition();
			if (!nativeOutputStarted && positionStillOwned(position) && (!video.paused && !video.ended || recovery?.resumedAt != null || !recovery && nativeSeek && nativeConfirmed && heardNativeTarget(position) == null)) {
				// Neither committing nor rolling back a tentative seek is justified
				// until we can listen at the heard position. Stop the audible prefix
				// now and verify the resume point when the user starts playback again.
				startRecovery(true);
			} else stop("paused", event);
		}
		function heardPrefixPosition() {
			return Math.min(clip?.duration ?? 0, Math.max(0, ctx.currentTime - bridgeAt));
		}
		function releasePlayableNative(request, positionReached = false) {
			if (nativePlayable()) {
				const now = time();
				request.playableDeadline ??= now + recoveryTimeoutMs;
				if (positionReached && Math.abs(p.getCurrentTime() - request.heard) <= analysisInterval) stop("native position fallback");
				else if (positionReached || now >= request.playableDeadline) stop("native position unavailable");
			}
		}
		function shouldStopForPause() {
			return bridging ? playerPaused(p, video) : video.paused && !video.ended;
		}
		const onMedia = (event) => {
			const { type } = event;
			const track = label(p.getVideoData?.()?.video_id);
			syncNativeResource();
			if (type === "emptied") {
				// A same-URL reload may already have metadata when the event arrives.
				// Neither seek ownership nor source identity survives that boundary.
				retireNativeOperations();
				return;
			}
			if (type === "waiting") invalidateAlignment(event);
			if (type === "seeking") {
				if (!pendingSeek || pendingSeek.sawSeeking || !ownsSeek()) {
					stop("external seek");
					return;
				}
				pendingSeek.sawSeeking = true;
			}
			if (type === "ratechange" && video.playbackRate !== 1) {
				observeNativeOutput();
				if (bridging && !nativeOutputStarted) {
					if (recovery?.paused) return;
					if (shouldStopForPause()) {
						pauseTransition(event);
						return;
					}
					if (recovery?.resumedAt != null) {
						output?.setRecoveryRate(true);
						return;
					}
				}
				stop("playback rate changed", event);
				return;
			}
			// Honor an actual player pause without confusing media startup/buffering
			// with a user request to stop the independently playing prefix.
			if (type === "pause" && shouldStopForPause() && (track === "current" || track === "next" && bridging)) {
				pauseTransition(event);
				return;
			}
			if (type === "pause" && bridging) invalidateAlignment(event);
			if (type === "ended" && track === "current" && ended == null) {
				ended = time();
				try {
					startBridge(event);
				} catch {
					stop("bridge could not start");
				}
			}
		};
		const onSeeked = () => {
			syncNativeResource();
			if (!pendingSeek && bridging && nativeEmpty) return;
			if (!ownsSeek()) {
				stop("external seek");
				return;
			}
			seekDone = true;
			// A seek can complete while ScriptProcessor still holds pre-seek input.
			// Let those blocks drain before using them for another correction.
			lastAdjust = ctx.currentTime;
			pendingSeek = undefined;
			if (nativeSeek) nativeSeek.cursor = readNativePosition();
		};
		const onVolume = () => {
			output?.update();
		};
		function alignmentDiagnostics() {
			return {
				...clipInfo,
				sabrBytes: sabrPrefix.contiguousBytes,
				decodeFailures,
				nativeConfirmed,
				seekPending: Boolean(pendingSeek),
				comparedBlocks,
				ambiguousBlocks,
				silentBlocks,
				mismatches,
				corrections,
				matches: alignedWindows.length,
				tightRun: lastAlignedBlock?.tightRun ?? 0,
				pairedRun,
				pairedMatches
			};
		}
		function stop(reason, event) {
			if (terminal) return;
			terminal = true;
			observeNativeOutput();
			const diagnostics = recovery && reason.startsWith("native position") ? {
				heardSeconds: recovery.heard,
				nativeSeconds: p.getCurrentTime(),
				mediaSeconds: video.currentTime,
				recoveryCheck,
				probeBlocks: recovery.probe?.blocks ?? 0,
				probeSilentBlocks: recovery.probe?.silentBlocks ?? 0,
				probeAmbiguousBlocks: recovery.probe?.ambiguousBlocks ?? 0,
				...alignmentDiagnostics()
			} : undefined;
			const restored = restoreNativePosition(reason);
			nativeSeek = undefined;
			pendingSeek = undefined;
			mediaTimeWatch?.restore();
			if (!handoffCompleted) {
				state.fallbacks++;
				add("fallback", {
					reason,
					...diagnostics,
					restoreSeconds: restored ?? null
				});
			}
			try {
				source?.stop();
			} catch {}
			disconnectAnalysis();
			continuationController?.abort();
			clearInterval(timer);
			for (const name of eventNames) video.removeEventListener(name, onMedia, name === "ended");
			video.removeEventListener("seeked", onSeeked);
			video.removeEventListener("volumechange", onVolume);
			// A cancelled preload must not drop the previous handoff's remaining
			// audio delay or unmute a position held during a player pause.
			if (output && ownsOutput) {
				if (nativeOutputStarted && reason !== "external seek" && reason !== "native player changed" && reason !== "queue changed" && reason !== "disabled") {
					output.retain(p, {
						cursor: nativeGateCursor,
						event
					});
					if (handoffCompleted && completeClip && clip) output?.watchEnd(clip, bridgeAt);
				} else if (bridging && reason === "external seek" && !video.paused && !video.ended && p.querySelector("video") === video && !p.classList.contains("ad-showing") && playerPaused(p, video)) {
					const id = p.getVideoData()?.video_id;
					if (!id || id === next.videoId)
 // Keep the user's new position muted until the player resumes.
					output.retain(p, { heldPosition: video.currentTime });
					else output.release();
				} else output.release();
			}
			try {
				source?.disconnect();
				bridgeGate?.disconnect();
			} catch {}
			// Pear owns this AudioContext; never close it during patch cleanup.
			sabrPrefix.clear();
			rangePrefix.clear();
			clip = undefined;
			if (window.fetch === fetchWrapper) window.fetch = rawFetch;
			if (XMLHttpRequest.prototype.open === openWrapper) XMLHttpRequest.prototype.open = rawOpen;
			for (const [xhr, listener] of xhrListeners) xhr.removeEventListener("loadend", listener);
			xhrListeners.clear();
			for (const reader of readers) reader.cancel().catch(() => {});
			readers.clear();
			state.active = false;
			cancelActive = undefined;
		}
		window.fetch = fetchWrapper;
		XMLHttpRequest.prototype.open = openWrapper;
		// Observe the end before the player's normal target listeners advance the
		// queue and change the per-song ID used to validate this prepared prefix.
		for (const name of eventNames) video.addEventListener(name, onMedia, name === "ended");
		video.addEventListener("seeked", onSeeked);
		video.addEventListener("volumechange", onVolume);
		const timer = setInterval(() => {
			const track = label(p.getVideoData?.()?.video_id);
			adSeen ||= p?.classList.contains("ad-showing");
			if (track === "next" && boundary == null) boundary = time();
			if (adSeen || p.querySelector("video") !== video) {
				stop("native player changed");
				output?.release();
				return;
			}
			if (output) output.refresh();
			syncNativeResource();
			observeNativeOutput();
			if (recovery && video.seeking && !pendingSeek) {
				stop("external seek");
				return;
			}
			if (!observeNativePosition()) return;
			if (track === "other" && p.getVideoData?.()?.video_id) {
				stop("queue changed");
				output?.release();
				return;
			}
			if (!ended && track === "current" && time() >= nextQueueCheck) {
				nextQueueCheck = time() + 200;
				const actualNext = successor(currentId)?.videoId;
				if (actualNext !== next.videoId) {
					stop("next item changed");
					return;
				}
			}
			if (bridging && ctx.state !== "running") {
				stop("audio context stopped");
				return;
			}
			if (bridging && shouldStopForPause()) {
				pauseTransition();
				return;
			}
			if (bridging && (!recovery || recovery.probe)) observeNativeReadiness();
			if (recovery) {
				recoverPosition();
				return;
			}
			if (handoff?.diagnostic.proactiveBlocks && !nativeOutputStarted && !stableClocks(ctx.currentTime)) invalidateAlignment();
			if (handoff && ctx.currentTime >= handoff.at + .12) {
				completeHandoff();
				return;
			}
			if (preload == null && track === "current" && ended == null && !playerPaused(p, video) && canPrepare(p.getDuration(), p.getCurrentTime(), preloadWindow)) {
				const endpoint = next.navigationEndpoint?.watchEndpoint;
				const vars = {
					video_id: next.videoId,
					start: 0,
					external_list: true
				};
				if (endpoint?.playlistId) vars.list = endpoint.playlistId;
				if (endpoint?.playerParams) vars.player_params = endpoint.playerParams;
				preload = time();
				try {
					p.preloadVideoByPlayerVars(vars);
				} catch {
					stop("preload unavailable");
				}
			}
			if (boundary != null && !bridging) stop("normal playback resumed");
			else if (time() > transitionTimeoutMs && !handoffCompleted) stop("transition timed out");
		}, 28);
		cancelActive = stop;
	}
	return {
		status: () => ({
			active: state.active,
			attempts: state.attempts,
			successes: state.successes,
			fallbacks: state.fallbacks,
			...state.last
		}),
		stop: () => {
			clearInterval(launcher);
			document.removeEventListener("peard:audio-source-created", onAudioSource);
			cancelActive?.("disabled");
			output?.release();
		}
	};
}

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
