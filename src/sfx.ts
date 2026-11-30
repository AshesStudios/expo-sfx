import type {
  ConfigureOptions,
  LoadOptions,
  NativeErrorEvent,
  PlayOptions,
  SfxDiagnostics,
  SfxErrorListener,
  SoundSource,
} from './ExpoSfx.types';
import { SfxError } from './ExpoSfx.types';
import { PlayStatus } from './PlayStatus';

/** A loaded sound. Get one from load() and pass it to play() and unload(). */
export interface Sound {
  readonly source: SoundSource;
}

/** The native module as the JS layer uses it; tests pass a fake. */
export interface NativeSfx {
  configure(maxVoices: number, respectRingerMode: boolean, iosAudioSession: string): boolean;
  load(uri: string, maxVoices: number): Promise<number>;
  unload(id: number): Promise<void>;
  unloadAll(): Promise<void>;
  play(id: number, volume: number, pan: number): number;
  getDiagnostics(): SfxDiagnostics;
  addListener(event: 'onError', listener: (event: NativeErrorEvent) => void): { remove(): void };
}

/** Turns a source into a local file:// URI the native side can read. */
export type ResolveUri = (source: SoundSource) => Promise<string>;

class SoundHandle implements Sound {
  unloaded = false;

  constructor(
    readonly source: SoundSource,
    readonly id: number
  ) {}
}

const DEFAULT_MAX_VOICES = 8;

// Callers check Number.isFinite first: NaN has no place in the range.
function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

const IOS_AUDIO_SESSIONS = ['none', 'ambient', 'playbackMixWithOthers'];

function describe(source: SoundSource): string {
  return typeof source === 'number' ? `asset ${source}` : source;
}

function asError(e: unknown): Error {
  return e instanceof Error ? e : new Error(String(e));
}

/**
 * Builds the module's API around a native module and a URI resolver. The package
 * exports one instance built from the real native module and expo-asset; tests build
 * their own.
 */
export function createSfx(native: NativeSfx, resolveUri: ResolveUri) {
  const loaded = new Map<SoundSource, SoundHandle>();
  const loading = new Map<SoundSource, Promise<Sound>>();
  const listeners = new Set<SfxErrorListener>();
  let volume = 1;
  let muted = false;
  // Bumped by unloadAll(), so loads that finish after it are discarded.
  let epoch = 0;

  // Every failure goes to the listeners, or to console.warn when there are none, so
  // nothing fails silently.
  function report(error: SfxError): void {
    if (listeners.size === 0) {
      console.warn(`[expo-sfx] ${error.code}: ${error.message}`);
      return;
    }
    for (const listener of listeners) {
      try {
        listener(error);
      } catch (e) {
        console.warn('[expo-sfx] an error listener threw', e);
      }
    }
  }

  native.addListener('onError', (event) => report(new SfxError(event.code, event.message)));

  /**
   * Sets the voice limit and platform options. Call it before the first load; once a
   * sound is loaded the native player is built and a later call is reported as a
   * CONFIG error and ignored.
   */
  function configure(options: ConfigureOptions = {}): void {
    const maxVoices = options.maxVoices ?? DEFAULT_MAX_VOICES;
    if (!Number.isInteger(maxVoices) || maxVoices < 1) {
      report(new SfxError('CONFIG', `maxVoices must be a positive integer, got ${maxVoices}`));
      return;
    }
    const iosAudioSession = options.iosAudioSession ?? 'none';
    if (!IOS_AUDIO_SESSIONS.includes(iosAudioSession)) {
      report(
        new SfxError(
          'CONFIG',
          `iosAudioSession must be one of ${IOS_AUDIO_SESSIONS.join(', ')}, got ${iosAudioSession}`
        )
      );
      return;
    }
    let applied: boolean;
    try {
      applied = native.configure(maxVoices, options.respectRingerMode ?? true, iosAudioSession);
    } catch (e) {
      report(new SfxError('CONFIG', `configure failed: ${asError(e).message}`));
      return;
    }
    if (!applied) {
      report(
        new SfxError('CONFIG', 'configure() was called after the first load; options unchanged')
      );
    }
  }

  /**
   * Loads a sound and resolves with its handle. Loading a source that is loaded or
   * loading already returns the same handle. A failed load rejects with an SfxError
   * (LOAD_FAILED) and is forgotten, so a later call retries.
   */
  function load(source: SoundSource, options: LoadOptions = {}): Promise<Sound> {
    const done = loaded.get(source);
    if (done) return Promise.resolve(done);
    const inFlight = loading.get(source);
    if (inFlight) return inFlight;

    const maxVoices = Math.max(0, Math.floor(options.maxVoices ?? 0));
    const startedIn = epoch;
    const promise = (async (): Promise<Sound> => {
      let id: number;
      try {
        const uri = await resolveUri(source);
        id = await native.load(uri, maxVoices);
      } catch (e) {
        throw new SfxError(
          'LOAD_FAILED',
          `loading ${describe(source)} failed: ${asError(e).message}`,
          source
        );
      }
      if (startedIn !== epoch) {
        native
          .unload(id)
          .catch((e) =>
            report(
              new SfxError(
                'UNLOADED',
                `freeing discarded ${describe(source)} failed: ${asError(e).message}`,
                source
              )
            )
          );
        throw new SfxError(
          'UNLOADED',
          `${describe(source)} finished loading after unloadAll() and was discarded`,
          source
        );
      }
      const sound = new SoundHandle(source, id);
      loaded.set(source, sound);
      return sound;
    })();
    loading.set(source, promise);
    const forget = () => {
      if (loading.get(source) === promise) loading.delete(source);
    };
    promise.then(forget, forget);
    return promise;
  }

  /**
   * Loads several sounds. Never rejects: failures go to the error listeners and the
   * result lists what happened to each source, in order.
   */
  async function preload(
    sources: readonly SoundSource[],
    options: LoadOptions = {}
  ): Promise<PromiseSettledResult<Sound>[]> {
    const results = await Promise.allSettled(sources.map((s) => load(s, options)));
    for (const r of results) {
      if (r.status === 'rejected') {
        report(
          r.reason instanceof SfxError
            ? r.reason
            : new SfxError('LOAD_FAILED', asError(r.reason).message)
        );
      }
    }
    return results;
  }

  /**
   * Plays a loaded sound, from the same JS turn: the native call is synchronous.
   * Accepts a handle or the source it was loaded from. Never throws. Returns true when
   * the sound started or was silenced on purpose (muted, zero volume, Android ringer
   * mode); false otherwise, and the reason goes to the error listeners. A sound that is
   * not loaded is skipped, not loaded on demand.
   */
  function play(target: Sound | SoundSource, options?: PlayOptions): boolean {
    try {
      const sound = target instanceof SoundHandle ? target : loaded.get(target as SoundSource);
      if (!sound || sound.unloaded) {
        const source = target instanceof SoundHandle ? target.source : (target as SoundSource);
        report(new SfxError('NOT_LOADED', `${describe(source)} is not loaded`, source));
        return false;
      }
      const optVolume = options?.volume ?? 1;
      const optPan = options?.pan ?? 0;
      if (!Number.isFinite(optVolume) || !Number.isFinite(optPan)) {
        report(
          new SfxError(
            'PLAY_FAILED',
            `${describe(sound.source)} not played: volume and pan must be finite numbers, ` +
              `got volume ${optVolume} and pan ${optPan}`,
            sound.source
          )
        );
        return false;
      }
      if (muted) return true;
      const v = clamp(optVolume, 0, 1) * volume;
      if (v === 0) return true;
      const pan = clamp(optPan, -1, 1);
      const status = native.play(sound.id, v, pan);
      switch (status) {
        case PlayStatus.STARTED:
        case PlayStatus.SILENCED:
          return true;
        case PlayStatus.UNSUPPORTED:
          return false;
        case PlayStatus.NOT_LOADED:
          report(
            new SfxError(
              'NOT_LOADED',
              `${describe(sound.source)} is not loaded on the native side`,
              sound.source
            )
          );
          return false;
        default:
          report(
            new SfxError(
              'PLAY_FAILED',
              `${describe(sound.source)} did not start (status ${status})`,
              sound.source
            )
          );
          return false;
      }
    } catch (e) {
      report(new SfxError('PLAY_FAILED', `play threw: ${asError(e).message}`));
      return false;
    }
  }

  /** Frees one sound. Playing it afterwards reports NOT_LOADED. */
  async function unload(sound: Sound): Promise<void> {
    if (!(sound instanceof SoundHandle) || sound.unloaded) return;
    sound.unloaded = true;
    if (loaded.get(sound.source) === sound) loaded.delete(sound.source);
    await native.unload(sound.id);
  }

  /** Frees every sound, including loads still in flight when it is called. */
  async function unloadAll(): Promise<void> {
    epoch++;
    for (const sound of loaded.values()) sound.unloaded = true;
    loaded.clear();
    loading.clear();
    await native.unloadAll();
  }

  /**
   * Sets the volume every sound is multiplied by, 0 to 1. A value that is not a finite
   * number is reported as CONFIG and leaves the volume unchanged.
   */
  function setVolume(value: number): void {
    if (!Number.isFinite(value)) {
      report(new SfxError('CONFIG', `setVolume needs a finite number, got ${value}`));
      return;
    }
    volume = clamp(value, 0, 1);
  }

  function getVolume(): number {
    return volume;
  }

  /** Mutes or unmutes every sound. A muted play() makes no native call. */
  function setMuted(value: boolean): void {
    muted = value;
  }

  function isMuted(): boolean {
    return muted;
  }

  /** Whether a source is loaded and can be played now. */
  function isLoaded(source: SoundSource): boolean {
    return loaded.has(source);
  }

  /**
   * Routes every error the module reports to `listener`. While at least one listener
   * is registered, errors no longer go to console.warn.
   */
  function addErrorListener(listener: SfxErrorListener): { remove(): void } {
    listeners.add(listener);
    return { remove: () => listeners.delete(listener) };
  }

  /** Native state, for test benches and bug reports. */
  function getDiagnostics(): SfxDiagnostics {
    return native.getDiagnostics();
  }

  return {
    configure,
    load,
    preload,
    play,
    unload,
    unloadAll,
    setVolume,
    getVolume,
    setMuted,
    isMuted,
    isLoaded,
    addErrorListener,
    getDiagnostics,
  };
}

export type Sfx = ReturnType<typeof createSfx>;
