# @ashesstudios/expo-sfx

Low-latency sound effects for Expo apps: UI clicks, game hits, countdown ticks, from
about 30 ms to 2 s long. Every sound is decoded into memory once, and `play()` is a
synchronous native call, so a sound starts in the same JS turn as the touch that
triggered it, even after the app has been quiet for a while.

- **Android:** `SoundPool` on a `USAGE_GAME` / `CONTENT_TYPE_SONIFICATION` stream.
- **iOS:** `AVAudioEngine` with a pool of `AVAudioPlayerNode`s on a running engine.
- **Web:** a no-op, so apps that also build for the web bundle and run.

> **Status: 0.1.0, the first release.** Tested on one Android phone and one iPhone; see
> [Device testing](#device-testing) for what was and was not covered.

Music and long-form audio are out of scope. Keep playing those with expo-audio (or
whatever you use); this module is built to run alongside it.

## Why not expo-audio for effects

On Android, expo-audio plays through ExoPlayer, which stops a player's AudioTrack after
about 2 s of idleness. The next `play()` creates a fresh track. That has been measured
at about 130 ms on a mid-range phone, and a 30 to 60 ms click ends before the track
starts. The result is that the first tap after any pause is silent, and the first beat
of a countdown is lost. SoundPool keeps decoded sounds ready to start.

On iOS, expo-audio works for effects but needs a pool of `AudioPlayer`s per sound. It
also needs care around its synchronous `play()` racing an asynchronous `seekTo(0)`, and
`keepAudioSessionActive` so the session is not deactivated between cues. Pre-decoded
buffers on a running `AVAudioEngine` avoid all three.

## Installation

```sh
npx expo install @ashesstudios/expo-sfx expo-asset
```

Peer dependencies: `expo` ^58, `expo-asset` ^58, `react-native` ^0.88. The module
contains native code, so it needs a development build or a release build, not Expo Go.

## Usage

```ts
import * as Sfx from '@ashesstudios/expo-sfx';

// Optional, and only before the first load.
Sfx.configure({ maxVoices: 12 });

// Send errors to your logger. Without a listener they go to console.warn.
Sfx.addErrorListener((e) => logger.warn(`sfx ${e.code}: ${e.message}`));

// Load early, for example at startup or when a screen mounts.
const click = require('./assets/click.wav');
await Sfx.preload([click, require('./assets/hit.wav')]);

// In a touch handler:
Sfx.play(click);
Sfx.play(click, { volume: 0.6, pan: -0.5 });

// A "sound off" setting costs nothing per call:
Sfx.setMuted(!settings.sound);
```

## API

| Function                                 | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `configure(options)`                     | `maxVoices` (default 8): sounds playing at once across all sounds; past it the oldest playing voice is stopped. `respectRingerMode` (Android, default `true`). `iosAudioSession` (`'none'` by default, `'ambient'`, `'playbackMixWithOthers'`). Takes effect only before the first load; a later call reports `CONFIG` and changes nothing.                                                                                                                                        |
| `load(source, { maxVoices? })`           | Resolves with a `Sound` handle. `source` is a `require()`d asset or a URI. A source that is loaded or loading already gives the same promise or handle. A failure rejects with an `SfxError` (`LOAD_FAILED`) and is forgotten, so the next call retries. `maxVoices` limits how many copies of this sound play at once (0, the default, means only the global limit applies).                                                                                                      |
| `preload(sources, options?)`             | Loads several sources. Never rejects. Each failure goes to the error listeners. Resolves with one `PromiseSettledResult<Sound>` per source.                                                                                                                                                                                                                                                                                                                                        |
| `play(soundOrSource, { volume?, pan? })` | Synchronous, never throws. `volume` 0 to 1 (multiplied by the global volume), `pan` -1 to 1; a value that is not a finite number is reported as `PLAY_FAILED` and the sound is not played. Returns `true` when the sound started or was silenced on purpose: muted, zero volume, or the Android ringer. Returns `false` otherwise, and the reason goes to the error listeners. A sound that is not loaded yet is skipped and reported as `NOT_LOADED`; it is not loaded on demand. |
| `unload(sound)` / `unloadAll()`          | Frees sounds. Loads still in flight when `unloadAll()` is called are discarded when they finish (`UNLOADED`).                                                                                                                                                                                                                                                                                                                                                                      |
| `setVolume(v)` / `getVolume()`           | Global volume, 0 to 1, applied in JS. A value that is not a finite number is reported as `CONFIG` and ignored.                                                                                                                                                                                                                                                                                                                                                                     |
| `setMuted(m)` / `isMuted()`              | Global mute. A muted `play()` makes no native call.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `isLoaded(source)`                       | Whether `play(source)` would find the sound.                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `addErrorListener(fn)`                   | Receives every `SfxError`, whether it comes from JS or from native events. Returns `{ remove() }`.                                                                                                                                                                                                                                                                                                                                                                                 |
| `getDiagnostics()`                       | Native state for test benches and bug reports, such as whether the engine is running, output latency and restarts.                                                                                                                                                                                                                                                                                                                                                                 |

Error codes: `NOT_LOADED`, `LOAD_FAILED`, `PLAY_FAILED`, `ENGINE` (iOS engine stopped or
failed to restart), `CONFIG`, `UNLOADED`, `UNSUPPORTED` (web, reported once).

Overlap: rapid repeats of the same sound overlap, each on its own voice, until the
sound's own limit or the global limit is reached. After that, the oldest voice is
stopped and reused.

## Audio formats

Sources are copied to a local file by `expo-asset` and decoded by the platform. That
means `SoundPool` / MediaCodec on Android and `AVAudioFile` on iOS. WAV (16-bit PCM)
and M4A (AAC) are the formats the example bench exercises. MP3, OGG and others depend on the platform
decoders and are not tested here. Clips are held decoded in memory. On iOS that is
32-bit float stereo at 48 kHz, about 384 KB per second of sound.

## Audio session, silent switch and ringer

| Platform and setting                         | Effect                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Android, `respectRingerMode: true` (default) | Silent unless the ringer mode is normal (vibrate and silent mute effects). Matches expo-audio with `playsInSilentMode: false`. `play()` returns `true`.                                                                                                                                                                                                                                                                                                                                                                       |
| Android, `respectRingerMode: false`          | Plays in every ringer mode, at the media volume.                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| iOS, `iosAudioSession: 'none'` (default)     | The module does not touch the session category. Effects follow whatever the app or its music player set, for example expo-audio's `setAudioModeAsync`. `playsInSilentMode: false` gives `ambient` or `soloAmbient`, which is silenced by the switch; `true` gives `playback`, which plays despite it. If nobody sets a category, the system default applies, which Apple documents as `soloAmbient`: silenced by the switch, and it stops other apps' audio. `getDiagnostics().sessionCategory` shows the category in effect. |
| iOS, `'ambient'`                             | The module sets `ambient`: silenced by the silent switch, mixes with other apps' audio.                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| iOS, `'playbackMixWithOthers'`               | The module sets `playback` with `mixWithOthers`: plays despite the silent switch, mixes with other apps' audio.                                                                                                                                                                                                                                                                                                                                                                                                               |

iOS gives apps no way to read the silent switch. Its effect comes entirely from the
category. Set the category in one place only: if both this module and your music player
set it, the last one wins.

## Lifecycle

- **Android.** Nothing changes on background; effects are short and finish on their
  own. The pool is released when the module is destroyed.
- **iOS.** The engine starts on the first load and keeps running in the foreground,
  because stopping it when idle brings back the start-up delay this module exists to
  avoid. It pauses in the background and starts again when the app becomes active. It
  restarts after a route change (headphones, Bluetooth), after an interruption (call,
  Siri) ends, and is rebuilt after a media services reset. Decoded sounds survive all of
  these. A `play()` while the app is in the background (JS still running) starts the
  paused engine and plays, as Android does.

### Coexisting with expo-audio on iOS

expo-audio deactivates the shared audio session about 100 ms after its last player
stops, unless a player was created with `keepAudioSessionActive: true`. On an
iPhone 16 Pro Max this was observed to stop this module's engine with no notification.
A `play()` that then had to restart it took 124 ms before the sound started. While the
app is in the foreground the module therefore checks the engine four times a second
and restarts it when it finds it stopped. In device tests, the next tap after a music
cue found the engine already running and was heard. A tap within that quarter second
can still find the engine stopped. It then restarts it itself, pays the start-up time
and reports `ENGINE`. Creating the music player with `keepAudioSessionActive: true`
keeps the session active, so the engine is never stopped this way.
`getDiagnostics().engineEvents` lists the engine's recent starts and stops.

## Device testing

Run with the example bench on an Android 16 Xiaomi phone (model 2609FRA74G) and an
iPhone 16 Pro Max, in development builds and release builds, on the phone speaker and
on Bluetooth earbuds. Every item below was heard as expected:

- the first sound after 5 s of silence, and after 10 s on Android (the case expo-audio
  lost there)
- a 3-2-1-go countdown at 1 s intervals, every beat
- 10 plays a second for 3 s, with no gaps
- rapid repeats of one sound overlapping on separate voices (shown by the iOS log; a
  short low thump is hard to judge by ear)
- effects over music playing through expo-audio, with the music undisturbed
- effects after an expo-audio music cue stops (iOS: see below)
- effects after backgrounding and returning, and after Siri or Google Assistant
- earbuds connected and disconnected mid-session, including during a 10/s burst (iOS)
- iOS Silent mode silencing effects in the `ambient` category, and the Android ringer
  set to vibrate or silent silencing them with `respectRingerMode`
- on iOS, effects kept playing while a phone call rang and during the call, in the
  `ambient` category; the call did not interrupt the session

On Android, `dumpsys audio` showed one SoundPool player with `USAGE_GAME` /
`CONTENT_TYPE_SONIFICATION` and one `started` event per play. A `play()` call took about
0.1 ms in steady state on both phones, with occasional outliers of 5 to 16 ms.

Not covered yet: a cellular call on Android, an interruption that actually interrupts
the session on iOS (the restart after it ends), a media services reset, the iOS
`playbackMixWithOthers` and `none`-with-no-category rows of the table above,
`respectRingerMode: false`, and the web build in a browser (it is covered by unit tests
only).

## Known limits

- No playback rate. On iOS, `AVAudioPlayerNode.rate` only applies under an
  `AVAudioEnvironmentNode`, so supporting rate would mean a varispeed unit per voice.
  It is left out on both platforms to keep the API identical.
- `configure()` must come before the first load, because SoundPool's stream count is
  fixed when the pool is built.
- Pan laws differ. Android uses a balance law (pan 0 leaves both channels at full
  volume, and panning turns the far side down). iOS uses `AVAudioMixerNode`'s pan.
- iOS player-node calls run inside an Objective-C exception guard, because a route
  change can stop the engine on another thread between `play()`'s running check and
  the node call. A caught exception is reported as `PLAY_FAILED` and that one sound is
  lost; without the guard the app would crash.
- Over Bluetooth, sounds arrive later than on the speaker. That is the Bluetooth
  link's own latency (encoding, radio and decoding, commonly 100 to 250 ms), which
  applies to all audio on the phone; the module adds nothing measurable on top.
- Effects longer than a couple of seconds work, but they hold memory and a voice.
  Use a streaming player for anything long.
- The web build loads nothing and plays nothing.

## Example app

`example/` is the device test bench. It has a grid of clips (WAV at 22.05, 44.1 and
48 kHz, mono and stereo, plus AAC in M4A), a 10-per-second repeat, a 3-2-1 countdown at
1 s intervals, a "wait 5 s then play" button, background music and a 2 s music cue
through expo-audio, mute, volume and pan controls, and live diagnostics and errors.

```sh
npm install && npm run build
cd example && npm install
npx expo run:android --device   # or: npx expo run:ios --device
```

`node example/scripts/make-sounds.js` regenerates the clips (macOS, for `afconvert`).

## Development

```sh
npm test        # Jest (jest-expo) unit tests of the JS layer
npm run lint
npm run build
```

## License

MIT
