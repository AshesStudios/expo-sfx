# Changelog

All notable changes to this package are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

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
