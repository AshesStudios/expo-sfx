import { Asset } from 'expo-asset';

import type { SoundSource } from './ExpoSfx.types';
import ExpoSfxModule from './ExpoSfxModule';
import { createSfx } from './sfx';

// SoundPool and AVAudioFile read local files, so every source is first copied to a
// local file by expo-asset: from the app's resources in a release build, from the
// dev server in a development build, or downloaded for a remote URI. A file:// URI is
// used as it is.
async function resolveUri(source: SoundSource): Promise<string> {
  const asset = Asset.fromModule(source);
  await asset.downloadAsync();
  if (!asset.localUri) throw new Error('expo-asset returned no local copy');
  return asset.localUri;
}

const sfx = createSfx(ExpoSfxModule, resolveUri);

export const {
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
} = sfx;

export type { Sound } from './sfx';
export * from './ExpoSfx.types';
