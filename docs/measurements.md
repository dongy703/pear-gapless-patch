# Measuring the gap between tracks

[English overview](../README.md) · [한국어 소개](../README.ko.md) · [한국어 요약](#한국어-요약)

The question was whether a late `ended` notification could add silence **after** the last sample of an interlude. Getting a smaller number by cutting off the previous song or trimming the next song's intro would be a failure.

## Controlled experiment

I used the same pair of synthetic WebM/Opus tracks in an isolated Electron profile. The player reported its buffering state while the next native source started. I recorded the internal audio output with an AudioWorklet at 48 kHz and compared 1,024 samples on each side of the transition with the decoded references.

The table reports the distance between the end of the first reference and the start of the second. It excludes the **120 silent frames (2.5 ms)** already in the next recording. The middle track was approximately 13 seconds long. Each cell represents one run.

| Native startup delay | Before end verification | With end verification |
| ---: | ---: | ---: |
| 0 ms | 400 frames · 8.33 ms | 0 frames · 0 ms |
| 350 ms | 624 frames · 13 ms | 0 frames · 0 ms |
| 1,200 ms | 624 frames · 13 ms | 0 frames · 0 ms |

Both versions already played a prepared opening during startup. That explains why a 1,200 ms startup delay did not produce a 1,200 ms gap in the first column.

In a separate 350 ms run, I injected a `waiting` event during the interlude. The engine discarded the timing estimate and used its normal scheduling path. Both handoffs completed, with 528 additional frames (11 ms) at the second boundary. The engine does not trim a guessed amount of silence when timing is uncertain.

The comparison used the Windows ports of [the short-track change](https://github.com/dongy703/pear-desktop/commit/39949ccb86e5a9196804238f0ad05d6890f43b5a) and [the verified-end change](https://github.com/dongy703/pear-desktop/commit/220f58d97f266845ec5927dfa01427d924e33181). These measurements came from a separate diagnostic run. The repository's automated tests exercise the behavior, but do not regenerate this table.

## Live playback check

In a separate Windows run on Pear Desktop 3.12.1, I played three consecutive album tracks. The player displayed the middle track as 13 seconds. Its reported duration was 12.301 seconds. The engine started preparing the successor at 5.82 seconds and had usable audio at 8.43 seconds.

Both handoffs completed without fallback. End verification ran on the transition **out of** the interlude. These are player diagnostics. No system audio or speaker output was captured for this run.

## Check the implementation

On Windows with Node 24.23.0, Electron 45.3.2 and Playwright 1.65.1, **195 tests passed without retries** in a three-worker run. The engine source is recorded in the [manifest](../src/gapless/upstream.json). After `npm ci`, run the focused cases from the repository root.

```powershell
npx playwright test tests/gapless.electron.test.mjs --grep "13-second interlude" --workers=1
npx playwright test tests/gapless.regression.test.mjs --grep "interlude|preload cutoff" --workers=1
```

- [Real Opus playback](../tests/gapless.electron.test.mjs) checks two natural handoffs, including a successor prepared with less than ten seconds left.
- [Controlled-clock tests](../tests/gapless.regression.test.mjs) check timing, mismatched channels, silence, delayed notifications, partial downloads, interruptions and cleanup.
- [The audio graph](../src/gapless/audio-graph.mjs) checks the final waveform against the original signal before the delay. The controller falls back when the evidence is insufficient.

## 한국어 요약

합성 음원을 이용해 인터루드의 마지막 샘플과 다음 곡의 첫 샘플 사이에 재생기가 더한 공백을 측정했습니다. 기본 재생을 0ms, 350ms, 1,200ms 늦췄을 때 보정 전에는 각각 400, 624, 624샘플의 공백이 생겼습니다. 보정 후에는 세 조건 모두 0샘플이었고 다음 음원에 원래 있던 무음 120샘플은 보존됐습니다. 각 조건은 한 번씩 측정했습니다.

인터루드 도중 버퍼링 신호를 넣은 대조 실험에서는 보정이 꺼지고 기존 방식으로 전환돼 11ms가 추가됐습니다. 실제 앨범에서는 두 전환의 성공 여부를 앱 안에서 확인했습니다. 이 결과로 모든 음원과 기기의 무음 길이를 보장할 수는 없습니다.
