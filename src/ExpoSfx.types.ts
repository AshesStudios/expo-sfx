/**
 * Where a sound comes from: the number a `require('./click.wav')` returns, or a URI
 * (`file://`, `https://`, or anything else `expo-asset` can download).
 */
export type SoundSource = number | string;

/** Options for {@link configure}. They take effect only before the first load. */
export type ConfigureOptions = {
  /**
   * How many sounds can play at once across all sounds. Beyond it the oldest playing
   * voice is stopped. Default 8.
   */
  maxVoices?: number;
  /**
   * Android only. When true (the default), sounds are silent unless the ringer mode is
   * normal, matching expo-audio with `playsInSilentMode: false`. A sound silenced this
   * way counts as played.
   */
  respectRingerMode?: boolean;
  /**
   * iOS only. Whether this module sets the audio session category.
   * - `'none'` (default): leave it to the app or its music player.
   * - `'ambient'`: silenced by the silent switch, mixes with other apps' audio.
   * - `'playbackMixWithOthers'`: plays despite the silent switch, mixes with other apps' audio.
   */
  iosAudioSession?: 'none' | 'ambient' | 'playbackMixWithOthers';
};

/** Options for {@link load}. */
export type LoadOptions = {
  /**
   * How many copies of this sound can play at once; beyond it the oldest copy is
   * stopped. 0 (the default) means only the global limit applies. A source already
   * loaded keeps the limit it was first loaded with.
   */
  maxVoices?: number;
};

/** Options for {@link play}. */
export type PlayOptions = {
  /** 0 to 1, multiplied by the global volume. Default 1. */
  volume?: number;
  /** -1 (left) to 1 (right). Default 0. */
  pan?: number;
};

export type SfxErrorCode =
  /** play() was given a source or handle that is not loaded (yet, or any more). */
  | 'NOT_LOADED'
  /** Decoding or downloading a sound failed. */
  | 'LOAD_FAILED'
  /** The native player did not start a loaded sound. */
  | 'PLAY_FAILED'
  /** The iOS audio engine stopped or failed to restart. */
  | 'ENGINE'
  /** configure() was called after the first load, or with invalid values. */
  | 'CONFIG'
  /** A load finished after unloadAll() and was discarded. */
  | 'UNLOADED'
  /** This platform does not play sounds (web). */
  | 'UNSUPPORTED';

/** An error the module reports to its error listeners. */
export class SfxError extends Error {
  readonly code: SfxErrorCode;
  readonly source?: SoundSource;

  constructor(code: SfxErrorCode, message: string, source?: SoundSource) {
    super(message);
    this.name = 'SfxError';
    this.code = code;
    this.source = source;
  }
}

export type SfxErrorListener = (error: SfxError) => void;

/** Runtime state of the native side, for test benches and bug reports. */
export type SfxDiagnostics = {
  platform: string;
  /** Whether the native player has been built (it is built on the first load). */
  started: boolean;
  maxVoices: number;
  loadedSounds: number;
  /** iOS: whether the audio engine is running. */
  engineRunning?: boolean;
  /** iOS: the hardware output sample rate. */
  outputSampleRate?: number;
  /** iOS: output latency plus I/O buffer duration, in milliseconds. */
  outputLatencyMs?: number;
  /** iOS: the current audio session category. */
  sessionCategory?: string;
  /** iOS: how many times the engine has been restarted. */
  engineRestarts?: number;
  /** iOS: the main mixer's last render time in samples; advances while rendering. */
  renderSampleTime?: number;
  /** iOS: voices whose sound has not finished playing back. */
  busyVoices?: number;
  /** iOS: the last engine events (starts, failures, interruptions), as "ms event". */
  engineEvents?: string[];
  /** Android: the ringer mode the module last saw (2 is normal). */
  ringerMode?: number;
};

export type NativeErrorEvent = { code: SfxErrorCode; message: string };

export type ExpoSfxModuleEvents = {
  onError: (event: NativeErrorEvent) => void;
};
