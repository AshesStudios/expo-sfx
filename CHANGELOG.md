# Changelog

All notable changes to this package are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.1] - 2026-11-30

### Fixed

- `setVolume(NaN)` set the global volume to 0 and silently muted every sound; a value
  that is not a finite number is now reported as `CONFIG` and the volume is unchanged.
- `play()` with a `pan` of `NaN` played the sound hard left, and with a `volume` of
  `NaN` skipped it while returning `true`; a non-finite volume or pan is now reported as
  `PLAY_FAILED` and the sound is not played.
- An unknown `iosAudioSession` passed to `configure()` was ignored on Android and
  reported as a late `configure()` call on iOS; it is now reported as `CONFIG` on both
  platforms and no options change.
- The package no longer ships the repository's ESLint configuration.

## [0.1.0] - 2026-11-30

### Added

- Initial release: `configure`, `load`, `preload`, synchronous `play` with volume and
  pan, `unload`, `unloadAll`, global volume and mute, error listeners and diagnostics.
- Android implementation on `SoundPool` (`USAGE_GAME`, `CONTENT_TYPE_SONIFICATION`),
  with an optional ringer-mode check and per-sound voice limits.
- iOS implementation on `AVAudioEngine` with a pool of `AVAudioPlayerNode`s, buffers
  converted to one format at load time, and recovery from route changes, interruptions
  and media services resets.
- Web no-op implementation.

### Fixed

- iOS: the engine is restarted within a quarter second when another library (such as
  expo-audio after its last player stops) deactivates the shared audio session, which
  had stopped it without notice and made the next play wait about 124 ms.

[Unreleased]: https://github.com/AshesStudios/expo-sfx/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/AshesStudios/expo-sfx/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/AshesStudios/expo-sfx/releases/tag/v0.1.0
