# Gapless playback engine

These modules are the JavaScript port of my TypeScript work for [Pear Desktop PR #4878](https://github.com/pear-devs/pear-desktop/pull/4878). The [manifest](upstream.json) records the source revision and SHA-256 hashes for the 13 engine, fixture and test files. The port uses Vite's transformer to remove types and adjusts relative imports for JavaScript modules.

| Module | Responsibility |
| --- | --- |
| [controller.mjs](controller.mjs) | Check the queue, preload audio, schedule a handoff, handle user controls and clean up. |
| [audio-graph.mjs](audio-graph.mjs) | Route both sources through one audio context, verify a complete track's last frames and restore native output. |
| [waveform.mjs](waveform.mjs) | Match audio against the cached reference and reject low-energy or ambiguous matches. |
| [ump.mjs](ump.mjs) | Parse bounded media ranges for the expected track and audio format. |
| [stream.mjs](stream.mjs) | Read a copy of the player's response and cancel the patch's own continuation when its budget is exhausted. |

## Integration

The [Windows adapter](../local-entry.js) wraps `createMediaElementSource` to provide the early audio event used by the upstream plugin. It preserves the original audio context and forwards downstream connections. It also checks whether Crossfade is enabled. The [sidebar patch](../sidebar-ordered.js) runs separately and is outside the upstream PR.

A normal transition waits for natural media end. The plugin plays a prepared opening, aligns the native audio using recent waveform matches and schedules the switch on the audio clock. The next preload must wait for the current transition to finish. Partial audio, unsupported formats, player changes and uncertain timing can limit the transition. The engine uses the player's undocumented preload interface and the deprecated Web Audio `ScriptProcessorNode` for alignment.

A buffering player can have a paused media element. The controller keeps the opening audible while a known player state indicates loading, but honors an explicit pause. On resume, a newer user seek takes priority over a saved position. [Tests and measurements](../../docs/measurements.md) distinguish controlled playback from live player diagnostics.

## Build and provenance

From the repository root, `npm run build` verifies the module and sidebar hashes, then joins the modules and adapters into [the renderer](../../support/pear-gapless-renderer.js) and updates the [recipe](../../support/pear-gapless-recipe.json). `npm run check` checks the generated files, alignment and routing. Neither command modifies an installed app.

Keep the [Pear Desktop license](LICENSE) and [project license](../../LICENSE) with redistributed copies. When porting a new upstream revision, update the manifest from the reviewed source and compare the generated files before deploying.
