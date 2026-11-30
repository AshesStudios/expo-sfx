import { SfxError } from '../ExpoSfx.types';
import WebModule from '../ExpoSfxModule.web';
import { createSfx } from '../sfx';

// The web build plays nothing: loads resolve so apps run, and play() reports
// UNSUPPORTED once and returns false.
it('loads, then reports UNSUPPORTED once and returns false on every play', async () => {
  const sfx = createSfx(WebModule, async (s) => String(s));
  const errors: SfxError[] = [];
  sfx.addErrorListener((e) => errors.push(e));
  const sound = await sfx.load(5);
  expect(sfx.play(sound)).toBe(false);
  expect(sfx.play(sound)).toBe(false);
  await new Promise((r) => setTimeout(r, 0));
  expect(errors.map((e) => e.code)).toEqual(['UNSUPPORTED']);
  expect(sfx.getDiagnostics()).toMatchObject({ platform: 'web', loadedSounds: 1 });
});
