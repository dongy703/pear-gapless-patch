# Pear Gapless

**[한국어](README.ko.md)** · [Windows setup & rollback](docs/windows.md) · [Measurements](docs/measurements.md) · [Upstream PR #4878](https://github.com/pear-devs/pear-desktop/pull/4878)

I built this patch for [Pear Desktop](https://github.com/pear-devs/pear-desktop) because a loading pause in the middle of a continuous album breaks the transition between songs. It plays the opening of the next track while the player loads, then matches the two waveforms to switch back at the same point in the music.

The two songs never crossfade. Silence in the recording stays in the recording.

**Windows · Experimental · MIT** — This is an independent patch. I submitted the gapless engine to Pear Desktop in [PR #4878](https://github.com/pear-devs/pear-desktop/pull/4878). The Windows installer tools and sidebar behavior live in this repository.

## The 13-second problem

A short interlude exposed a bug. The first transition needed at least five seconds to settle. By then, the interlude had less than ten seconds left, so the old preload rule skipped the following track.

I changed the rule for tracks up to 42 seconds long. They can start preparing their successor with more than two seconds left. In one live run, the interlude displayed as 13 seconds lasted 12.301 seconds on the player clock. The next song was ready with **3.87 seconds to spare**.

![Playback timeline. Preparation began at 5.82 seconds, finished at 8.43 seconds and the interlude ended at 12.301 seconds.](docs/interlude.svg)

## How the handoff works

1. **Prepare.** The patch reads a bounded WebM/Opus opening from the active player's preload. It keeps the audio in memory.
2. **Bridge.** At a natural track end, the prepared audio plays through Pear's own Web Audio context while the player loads the same track.
3. **Align.** The engine requires 24 unambiguous waveform matches, at least five seconds of playback and an offset below 1.5 ms. It schedules both volume changes on the same audio clock.
4. **Check the last frame.** When the entire short track fits in the preload, the engine can verify its final 1,024 samples per channel against the native signal. This can compensate for up to 50 ms of late end notification without cutting the tail.

[Controller](src/gapless/controller.mjs) · [Waveform matching](src/gapless/waveform.mjs) · [Audio graph](src/gapless/audio-graph.mjs) · [Engine notes](src/gapless/README.md)

## What I measured

In an isolated Electron test with synthetic Opus audio, the verified transition added **0 samples of silence** in three runs with native startup delays of 0, 350 and 1,200 ms. The next recording's own 2.5 ms of silence remained intact. In a separate live check, both transitions around the interlude completed. The live check used player diagnostics, so it cannot establish a 0 ms gap at the speakers.

[See the measurements, the fallback case and the test method.](docs/measurements.md)

## Try it

- **Listen on Windows.** Read the [setup and rollback guide](docs/windows.md) first. The patch modifies `app.asar`. The launcher can also change two shortcuts. Compatibility depends on the build hashes for Pear Desktop 3.12.0 and 3.12.1.
- **Play saved playlists in order.** The sidebar ▶ button starts at the first track in saved order. Shuffle inside the playlist remains available.
- **Run the tests without modifying Pear.** From a fresh clone with Node.js 24, npm and Python 3.10+ on Windows, run the following commands. The Electron fixtures use generated audio and isolated profiles.

```powershell
npm ci
npm run check
npm run check:repair
npm test
```

## Limits

- Only natural queue advances are supported. Turn off Crossfade. Manual skips, seeks, playback-rate changes, ads and queue edits can interrupt preparation.
- A bridge needs at least seven seconds of decoded audio. Tracks around five seconds long cannot reliably play gaplessly on both sides. A slow preload can still miss a longer track's end.
- Missing data, buffering, uncertain waveform matches or changes to the player's undocumented interfaces can leave a gap. The 0-sample result applies to the tested conditions.
- This project contains patch code, tests and recovery tools. It does not include Pear Desktop, recordings or account data. Check the [YouTube Terms of Service](https://www.youtube.com/static?template=terms) before using it.

## License

[MIT](LICENSE). The [original Pear Desktop notice](src/gapless/LICENSE) is preserved. The [source manifest](src/gapless/upstream.json) records the TypeScript revision and the hashes of the ported modules and tests.
