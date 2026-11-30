import { NativeModule, requireNativeModule } from 'expo';

import type { ExpoSfxModuleEvents, SfxDiagnostics } from './ExpoSfx.types';

export declare class ExpoSfxNativeModule extends NativeModule<ExpoSfxModuleEvents> {
  /** Returns false once the player is built; options then stay as they were. */
  configure(maxVoices: number, respectRingerMode: boolean, iosAudioSession: string): boolean;
  /** Decodes the file at `uri` (a file:// URI) and resolves with its id. */
  load(uri: string, maxVoices: number): Promise<number>;
  unload(id: number): Promise<void>;
  unloadAll(): Promise<void>;
  /** Synchronous. Returns a PlayStatus (see PlayStatus.ts). Never throws on purpose. */
  play(id: number, volume: number, pan: number): number;
  getDiagnostics(): SfxDiagnostics;
}

export default requireNativeModule<ExpoSfxNativeModule>('ExpoSfx');
