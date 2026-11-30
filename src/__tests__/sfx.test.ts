import { SfxError, type NativeErrorEvent, type SfxDiagnostics } from '../ExpoSfx.types';
import { PlayStatus } from '../PlayStatus';
import { createSfx, type NativeSfx } from '../sfx';

// A promise with its resolve and reject exposed, to hold a load mid-flight.
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// Distinct asset ids of our own: jest-expo maps every require()d asset to the same number.
const CLICK = 101;
const HIT = 102;
const TICK = 'file:///sounds/tick.wav';

function setup() {
  let nextId = 1;
  let nativeListener: ((e: NativeErrorEvent) => void) | undefined;
  const native = {
    configure: jest.fn((): boolean => true),
    load: jest.fn(async (_uri: string, _maxVoices: number) => nextId++),
    unload: jest.fn(async (_id: number) => {}),
    unloadAll: jest.fn(async () => {}),
    play: jest.fn((_id: number, _volume: number, _pan: number): number => PlayStatus.STARTED),
    getDiagnostics: jest.fn((): SfxDiagnostics => ({
      platform: 'test',
      started: true,
      maxVoices: 8,
      loadedSounds: 0,
    })),
    addListener: jest.fn((_event: 'onError', listener: (e: NativeErrorEvent) => void) => {
      nativeListener = listener;
      return { remove: () => {} };
    }),
  } satisfies NativeSfx;
  const resolveUri = jest.fn(async (source: number | string) =>
    typeof source === 'number' ? `file:///cache/${source}.wav` : source
  );
  const sfx = createSfx(native, resolveUri);
  const errors: SfxError[] = [];
  sfx.addErrorListener((e) => errors.push(e));
  return {
    native,
    resolveUri,
    sfx,
    errors,
    emitNative: (e: NativeErrorEvent) => nativeListener?.(e),
  };
}

describe('load', () => {
  it('resolves the source to a local URI and loads it natively', async () => {
    const { sfx, native, resolveUri } = setup();
    const sound = await sfx.load(CLICK, { maxVoices: 2 });
    expect(sound.source).toBe(CLICK);
    expect(resolveUri).toHaveBeenCalledWith(CLICK);
    expect(native.load).toHaveBeenCalledWith('file:///cache/101.wav', 2);
    expect(sfx.isLoaded(CLICK)).toBe(true);
  });

  it('shares one load between calls for the same source, in flight and after', async () => {
    const { sfx, native } = setup();
    const a = sfx.load(TICK);
    const b = sfx.load(TICK);
    expect(b).toBe(a);
    const first = await a;
    const later = await sfx.load(TICK);
    expect(later).toBe(first);
    expect(native.load).toHaveBeenCalledTimes(1);
  });

  it('loads different sources separately', async () => {
    const { sfx, native } = setup();
    const [a, b] = await Promise.all([sfx.load(CLICK), sfx.load(HIT)]);
    expect(a).not.toBe(b);
    expect(native.load).toHaveBeenCalledTimes(2);
  });

  it('rejects with LOAD_FAILED when the native load fails, and retries on the next call', async () => {
    const { sfx, native } = setup();
    native.load.mockRejectedValueOnce(new Error('bad file'));
    await expect(sfx.load(CLICK)).rejects.toMatchObject({
      code: 'LOAD_FAILED',
      source: CLICK,
    });
    expect(sfx.isLoaded(CLICK)).toBe(false);
    const sound = await sfx.load(CLICK);
    expect(sound.source).toBe(CLICK);
    expect(native.load).toHaveBeenCalledTimes(2);
  });

  it('rejects with LOAD_FAILED when the asset cannot be resolved', async () => {
    const { sfx, native, resolveUri } = setup();
    resolveUri.mockRejectedValueOnce(new Error('offline'));
    await expect(sfx.load(TICK)).rejects.toBeInstanceOf(SfxError);
    expect(native.load).not.toHaveBeenCalled();
  });

  it('discards a load that finishes after unloadAll and frees it natively', async () => {
    const { sfx, native } = setup();
    const pending = deferred<number>();
    native.load.mockReturnValueOnce(pending.promise);
    const load = sfx.load(CLICK);
    await Promise.resolve();
    await sfx.unloadAll();
    pending.resolve(42);
    await expect(load).rejects.toMatchObject({ code: 'UNLOADED' });
    expect(native.unload).toHaveBeenCalledWith(42);
    expect(sfx.isLoaded(CLICK)).toBe(false);
  });
});

describe('preload', () => {
  it('never rejects, reports each failure once and returns a result per source', async () => {
    const { sfx, native, errors } = setup();
    native.load.mockImplementation(async (uri: string) => {
      if (uri.includes('102')) throw new Error('corrupt');
      return 7;
    });
    const results = await sfx.preload([CLICK, HIT]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ code: 'LOAD_FAILED', source: HIT });
  });
});

describe('play', () => {
  it('plays a loaded sound synchronously, by handle or by source', async () => {
    const { sfx, native } = setup();
    const sound = await sfx.load(CLICK);
    expect(sfx.play(sound)).toBe(true);
    expect(sfx.play(CLICK, { volume: 0.5, pan: -0.25 })).toBe(true);
    expect(native.play).toHaveBeenNthCalledWith(1, 1, 1, 0);
    expect(native.play).toHaveBeenNthCalledWith(2, 1, 0.5, -0.25);
  });

  it('skips and reports a sound that is not loaded yet, without loading it', () => {
    const { sfx, native, errors } = setup();
    expect(sfx.play(CLICK)).toBe(false);
    expect(native.play).not.toHaveBeenCalled();
    expect(native.load).not.toHaveBeenCalled();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ code: 'NOT_LOADED', source: CLICK });
  });

  it('skips and reports a sound that is still loading', () => {
    const { sfx, native, errors } = setup();
    native.load.mockReturnValueOnce(deferred<number>().promise);
    sfx.load(CLICK);
    expect(sfx.play(CLICK)).toBe(false);
    expect(errors[0]?.code).toBe('NOT_LOADED');
  });

  it('skips and reports an unloaded handle', async () => {
    const { sfx, native, errors } = setup();
    const sound = await sfx.load(CLICK);
    await sfx.unload(sound);
    expect(native.unload).toHaveBeenCalledWith(1);
    expect(sfx.play(sound)).toBe(false);
    expect(native.play).not.toHaveBeenCalled();
    expect(errors[0]?.code).toBe('NOT_LOADED');
  });

  it('counts a native silence (Android ringer mode) as played', async () => {
    const { sfx, native, errors } = setup();
    await sfx.load(CLICK);
    native.play.mockReturnValueOnce(PlayStatus.SILENCED);
    expect(sfx.play(CLICK)).toBe(true);
    expect(errors).toHaveLength(0);
  });

  it('returns false and reports PLAY_FAILED when the native player does not start', async () => {
    const { sfx, native, errors } = setup();
    await sfx.load(CLICK);
    native.play.mockReturnValueOnce(PlayStatus.FAILED);
    expect(sfx.play(CLICK)).toBe(false);
    expect(errors[0]).toMatchObject({ code: 'PLAY_FAILED', source: CLICK });
  });

  it('reports NOT_LOADED when the native side no longer knows the sound', async () => {
    const { sfx, native, errors } = setup();
    await sfx.load(CLICK);
    native.play.mockReturnValueOnce(PlayStatus.NOT_LOADED);
    expect(sfx.play(CLICK)).toBe(false);
    expect(errors[0]?.code).toBe('NOT_LOADED');
  });

  it('returns false without reporting again on an unsupported platform', async () => {
    const { sfx, native, errors } = setup();
    await sfx.load(CLICK);
    native.play.mockReturnValue(PlayStatus.UNSUPPORTED);
    expect(sfx.play(CLICK)).toBe(false);
    expect(errors).toHaveLength(0);
  });

  it('never throws, even when the native call throws', async () => {
    const { sfx, native, errors } = setup();
    await sfx.load(CLICK);
    native.play.mockImplementationOnce(() => {
      throw new Error('boom');
    });
    expect(() => sfx.play(CLICK)).not.toThrow();
    expect(errors[0]?.code).toBe('PLAY_FAILED');
  });

  it('refuses and reports a volume or pan that is not a finite number', async () => {
    const { sfx, native, errors } = setup();
    await sfx.load(CLICK);
    expect(sfx.play(CLICK, { pan: NaN })).toBe(false);
    expect(sfx.play(CLICK, { volume: NaN })).toBe(false);
    expect(sfx.play(CLICK, { volume: Infinity })).toBe(false);
    expect(native.play).not.toHaveBeenCalled();
    expect(errors.map((e) => e.code)).toEqual(['PLAY_FAILED', 'PLAY_FAILED', 'PLAY_FAILED']);
  });

  it('clamps volume and pan', async () => {
    const { sfx, native } = setup();
    await sfx.load(CLICK);
    sfx.play(CLICK, { volume: 3, pan: -9 });
    expect(native.play).toHaveBeenLastCalledWith(1, 1, -1);
  });
});

describe('volume and mute', () => {
  it('multiplies each play by the global volume', async () => {
    const { sfx, native } = setup();
    await sfx.load(CLICK);
    sfx.setVolume(0.5);
    expect(sfx.getVolume()).toBe(0.5);
    sfx.play(CLICK, { volume: 0.5 });
    expect(native.play).toHaveBeenLastCalledWith(1, 0.25, 0);
  });

  it('makes no native call while muted and counts the play as done', async () => {
    const { sfx, native, errors } = setup();
    await sfx.load(CLICK);
    sfx.setMuted(true);
    expect(sfx.isMuted()).toBe(true);
    expect(sfx.play(CLICK)).toBe(true);
    expect(native.play).not.toHaveBeenCalled();
    sfx.setMuted(false);
    expect(sfx.play(CLICK)).toBe(true);
    expect(native.play).toHaveBeenCalledTimes(1);
    expect(errors).toHaveLength(0);
  });

  it('keeps the global volume and reports CONFIG when given NaN', async () => {
    const { sfx, native, errors } = setup();
    await sfx.load(CLICK);
    sfx.setVolume(0.5);
    sfx.setVolume(NaN);
    expect(sfx.getVolume()).toBe(0.5);
    expect(errors[0]?.code).toBe('CONFIG');
    expect(sfx.play(CLICK)).toBe(true);
    expect(native.play).toHaveBeenLastCalledWith(1, 0.5, 0);
  });

  it('makes no native call at zero volume', async () => {
    const { sfx, native } = setup();
    await sfx.load(CLICK);
    sfx.setVolume(0);
    expect(sfx.play(CLICK)).toBe(true);
    expect(native.play).not.toHaveBeenCalled();
  });

  it('still reports a missing sound while muted', () => {
    const { sfx, errors } = setup();
    sfx.setMuted(true);
    expect(sfx.play(CLICK)).toBe(false);
    expect(errors[0]?.code).toBe('NOT_LOADED');
  });
});

describe('unload', () => {
  it('unloadAll forgets every sound so they can be loaded again', async () => {
    const { sfx, native } = setup();
    await sfx.preload([CLICK, HIT]);
    await sfx.unloadAll();
    expect(native.unloadAll).toHaveBeenCalled();
    expect(sfx.isLoaded(CLICK)).toBe(false);
    await sfx.load(CLICK);
    expect(native.load).toHaveBeenCalledTimes(3);
  });

  it('unloading a handle twice frees it once', async () => {
    const { sfx, native } = setup();
    const sound = await sfx.load(CLICK);
    await sfx.unload(sound);
    await sfx.unload(sound);
    expect(native.unload).toHaveBeenCalledTimes(1);
  });
});

describe('configure', () => {
  it('passes the options with their defaults to the native side', () => {
    const { sfx, native } = setup();
    sfx.configure({ maxVoices: 12 });
    expect(native.configure).toHaveBeenCalledWith(12, true, 'none');
  });

  it('reports CONFIG when called after the native player is built', () => {
    const { sfx, native, errors } = setup();
    native.configure.mockReturnValueOnce(false);
    sfx.configure({ maxVoices: 4 });
    expect(errors[0]?.code).toBe('CONFIG');
  });

  it('rejects an unknown iOS audio session option without calling native', () => {
    const { sfx, native, errors } = setup();
    sfx.configure({ iosAudioSession: 'playback' as 'ambient' });
    expect(native.configure).not.toHaveBeenCalled();
    expect(errors[0]?.code).toBe('CONFIG');
    expect(errors[0]?.message).toContain('iosAudioSession');
  });

  it('rejects an invalid voice limit without calling native', () => {
    const { sfx, native, errors } = setup();
    sfx.configure({ maxVoices: 0 });
    expect(native.configure).not.toHaveBeenCalled();
    expect(errors[0]?.code).toBe('CONFIG');
  });
});

describe('error reporting', () => {
  it('forwards native error events to the listeners', () => {
    const { errors, emitNative } = setup();
    emitNative({ code: 'ENGINE', message: 'engine stopped' });
    expect(errors[0]).toMatchObject({ code: 'ENGINE', message: 'engine stopped' });
  });

  it('falls back to console.warn when no listener is registered', () => {
    const native = setup().native;
    const sfx = createSfx(native, async (s) => String(s));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    sfx.play(CLICK);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('NOT_LOADED'));
    warn.mockRestore();
  });

  it('keeps reporting to other listeners when one throws', () => {
    const { sfx, errors } = setup();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    sfx.addErrorListener(() => {
      throw new Error('logger broke');
    });
    sfx.play(CLICK);
    expect(errors).toHaveLength(1);
    expect(warn).toHaveBeenCalledWith('[expo-sfx] an error listener threw', expect.any(Error));
    warn.mockRestore();
  });

  it('stops calling a removed listener', () => {
    const { sfx, errors } = setup();
    const other: SfxError[] = [];
    const sub = sfx.addErrorListener((e) => other.push(e));
    sub.remove();
    sfx.play(CLICK);
    expect(errors).toHaveLength(1);
    expect(other).toHaveLength(0);
  });
});
