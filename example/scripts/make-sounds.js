#!/usr/bin/env node
// Generates the example app's test clips into assets/sounds. WAV files are written
// here; M4A (AAC) copies are made with macOS's afconvert. Run from the example folder:
//   node scripts/make-sounds.js
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '..', 'assets', 'sounds');
fs.mkdirSync(OUT, { recursive: true });

// Writes 16-bit PCM WAV. `channels` is an array of Float32Arrays of equal length.
function writeWav(name, sampleRate, channels) {
  const frames = channels[0].length;
  const n = channels.length;
  const data = Buffer.alloc(frames * n * 2);
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < n; c++) {
      const s = Math.max(-1, Math.min(1, channels[c][i]));
      data.writeInt16LE(Math.round(s * 32767), (i * n + c) * 2);
    }
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(n, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * n * 2, 28);
  header.writeUInt16LE(n * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  const file = path.join(OUT, name);
  fs.writeFileSync(file, Buffer.concat([header, data]));
  return file;
}

function render(sampleRate, seconds, fn) {
  const out = new Float32Array(Math.round(sampleRate * seconds));
  for (let i = 0; i < out.length; i++) out[i] = fn(i / sampleRate, i);
  return out;
}

// A deterministic noise source, so the files are the same on every run.
function noise(seed) {
  let x = seed;
  return () => {
    x = (x * 1664525 + 1013904223) >>> 0;
    return x / 2 ** 31 - 1;
  };
}

const tone = (f, t) => Math.sin(2 * Math.PI * f * t);
// A 3 ms fade-in and an exponential decay, so clips start and end without clicks.
const env = (t, len, decay) => Math.min(1, t / 0.003) * Math.exp(-t / decay) * (t < len ? 1 : 0);

function m4a(wavFile) {
  const out = wavFile.replace(/\.wav$/, '.m4a');
  execFileSync('afconvert', ['-f', 'm4af', '-d', 'aac', '-b', '128000', wavFile, out]);
  return out;
}

// 30 ms click, 44.1 kHz mono: the shortest case, the one ExoPlayer used to lose.
const rnd = noise(1);
writeWav('click.wav', 44100, [render(44100, 0.03, (t) => 0.8 * rnd() * env(t, 0.03, 0.006))]);

// 45 ms tick, 48 kHz mono.
writeWav('tick.wav', 48000, [
  render(48000, 0.045, (t) => 0.7 * tone(2000, t) * env(t, 0.045, 0.012)),
]);

// 150 ms hit, 48 kHz stereo, a falling thump.
{
  const r = noise(2);
  const thump = (t) => tone(160 * Math.exp(-t * 6), t) * env(t, 0.15, 0.05);
  writeWav('hit.wav', 48000, [
    render(48000, 0.15, (t) => 0.8 * thump(t) + 0.15 * r() * env(t, 0.15, 0.01)),
    render(48000, 0.15, (t) => 0.8 * thump(t) + 0.15 * r() * env(t, 0.15, 0.01)),
  ]);
}

// Countdown beeps: 3, 2, 1 rise in pitch, then a longer "go".
const beep = (f, len) => render(44100, len, (t) => 0.6 * tone(f, t) * env(t, len, len / 3));
writeWav('count3.wav', 44100, [beep(660, 0.15)]);
writeWav('count2.wav', 44100, [beep(784, 0.15)]);
writeWav('count1.wav', 44100, [beep(880, 0.15)]);
writeWav('go.wav', 44100, [beep(1320, 0.4)]);

// 22.05 kHz mono whoosh, to exercise sample-rate conversion at load time.
{
  const r = noise(3);
  let lp = 0;
  writeWav('whoosh-22k.wav', 22050, [
    render(22050, 0.6, (t) => {
      const cutoff = 0.05 + 0.4 * Math.sin((Math.PI * t) / 0.6);
      lp += cutoff * (r() - lp);
      return 1.2 * lp * Math.sin((Math.PI * t) / 0.6);
    }),
  ]);
}

// 500 ms two-tone chime, stereo, shipped as M4A (AAC).
{
  const chime = (t) =>
    0.4 * tone(1046.5, t) * env(t, 0.5, 0.15) +
    0.4 * tone(1568, Math.max(0, t - 0.08)) * env(Math.max(0, t - 0.08), 0.42, 0.15);
  const wav = writeWav('chime.wav', 44100, [render(44100, 0.5, chime), render(44100, 0.5, chime)]);
  m4a(wav);
  fs.unlinkSync(wav);
}

// 2 s rising sweep, the longest supported clip.
{
  let phase = 0;
  writeWav('sweep.wav', 44100, [
    render(44100, 2, (t) => {
      phase += (2 * Math.PI * (300 + 900 * (t / 2))) / 44100;
      return 0.5 * Math.sin(phase) * Math.min(1, t / 0.01, (2 - t) / 0.05);
    }),
  ]);
}

// 32 s of slow chords for the background music track played through expo-audio.
{
  const sr = 44100;
  const chords = [
    [220, 277.18, 329.63],
    [196, 246.94, 293.66],
    [174.61, 220, 261.63],
    [196, 246.94, 293.66],
  ];
  const music = render(sr, 32, (t) => {
    const k = Math.floor(t / 4) % chords.length;
    const local = t % 4;
    const fade = Math.min(1, local / 0.3, (4 - local) / 0.3);
    return 0.18 * fade * chords[k].reduce((s, f) => s + tone(f, t), 0);
  });
  const wav = writeWav('music.wav', sr, [music, music]);
  m4a(wav);
  fs.unlinkSync(wav);
}

console.log(`wrote ${fs.readdirSync(OUT).join(', ')} to ${OUT}`);
