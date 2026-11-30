import { NativeModule, registerWebModule } from 'expo';

import type { ExpoSfxModuleEvents, SfxDiagnostics } from './ExpoSfx.types';
import { PlayStatus } from './PlayStatus';

// The web does not play sounds. Loads succeed so apps that also build for the web run
// unchanged; play() reports UNSUPPORTED once and from then on returns false quietly.
class ExpoSfxWebModule extends NativeModule<ExpoSfxModuleEvents> {
  private nextId = 1;
  private loaded = new Set<number>();
  private warned = false;

  configure(): boolean {
    return true;
  }

  async load(): Promise<number> {
    const id = this.nextId++;
    this.loaded.add(id);
    return id;
  }

  async unload(id: number): Promise<void> {
    this.loaded.delete(id);
  }

  async unloadAll(): Promise<void> {
    this.loaded.clear();
  }

  play(id: number): number {
    if (!this.loaded.has(id)) return PlayStatus.NOT_LOADED;
    if (!this.warned) {
      this.warned = true;
      this.emit('onError', {
        code: 'UNSUPPORTED',
        message: 'sound effects are not played on the web',
      });
    }
    return PlayStatus.UNSUPPORTED;
  }

  getDiagnostics(): SfxDiagnostics {
    return { platform: 'web', started: false, maxVoices: 0, loadedSounds: this.loaded.size };
  }
}

export default registerWebModule(ExpoSfxWebModule, 'ExpoSfx');
