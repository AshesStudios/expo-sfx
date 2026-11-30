import * as Sfx from '@ashesstudios/expo-sfx';
import type { SfxDiagnostics, SfxError, SoundSource } from '@ashesstudios/expo-sfx';
import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio';
import { useEffect, useRef, useState } from 'react';
import { Pressable, SafeAreaView, ScrollView, StyleSheet, Text, View } from 'react-native';

// The device test bench. Every play goes through onPressIn, so a sound starts on touch
// down. Results, errors and native state are shown on screen for the acceptance runs.

const CLIPS: { name: string; source: SoundSource }[] = [
  { name: 'click 30ms', source: require('./assets/sounds/click.wav') },
  { name: 'tick 45ms', source: require('./assets/sounds/tick.wav') },
  { name: 'hit stereo', source: require('./assets/sounds/hit.wav') },
  { name: 'whoosh 22k', source: require('./assets/sounds/whoosh-22k.wav') },
  { name: 'chime m4a', source: require('./assets/sounds/chime.m4a') },
  { name: 'sweep 2s', source: require('./assets/sounds/sweep.wav') },
];
const COUNT = [
  require('./assets/sounds/count3.wav'),
  require('./assets/sounds/count2.wav'),
  require('./assets/sounds/count1.wav'),
  require('./assets/sounds/go.wav'),
];
const MUSIC = require('./assets/sounds/music.m4a');

function nameOf(source: SoundSource): string {
  const clip = CLIPS.find((c) => c.source === source);
  if (clip) return clip.name.replace(/ /g, '-');
  const i = COUNT.indexOf(source);
  return i >= 0 ? ['count3', 'count2', 'count1', 'go'][i] : String(source);
}

// Options that only take effect before the first load. Changing them needs an app
// restart, since configure() is fixed once a sound is loaded.
type Setup = {
  respectRingerMode: boolean;
  iosAudioSession: 'none' | 'ambient' | 'playbackMixWithOthers';
  callSetAudioMode: boolean;
  keepAudioSessionActive: boolean;
};
const SESSIONS: Setup['iosAudioSession'][] = ['none', 'ambient', 'playbackMixWithOthers'];

// With EXPO_PUBLIC_BENCH_AUTORUN=1 the bench loads the clips with the default options,
// plays each one and a burst, and logs the results to the Metro console, for a smoke run
// on a simulator or emulator that nobody taps.
async function autorun() {
  const errors: string[] = [];
  const sub = Sfx.addErrorListener((e) => errors.push(`${e.code}: ${e.message}`));
  Sfx.configure({ maxVoices: 12 });
  const t0 = Date.now();
  const results = await Sfx.preload([...CLIPS.map((c) => c.source), ...COUNT]);
  const loaded = results.filter((r) => r.status === 'fulfilled').length;
  console.log(`[bench] loaded ${loaded}/${results.length} in ${Date.now() - t0} ms`);
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const timings: number[] = [];
  let started = 0;
  const timed = (source: SoundSource) => {
    const t = performance.now();
    if (Sfx.play(source)) started++;
    timings.push(performance.now() - t);
  };
  for (const c of CLIPS) {
    timed(c.source);
    await wait(300);
  }
  for (let i = 0; i < 20; i++) {
    timed(CLIPS[1].source);
    await wait(50);
  }
  await wait(1000);
  const sorted = [...timings].sort((x, y) => x - y);
  console.log(
    `[bench] plays ${timings.length}, started ${started}, play() ms median ${sorted[
      sorted.length >> 1
    ].toFixed(3)} max ${sorted[sorted.length - 1].toFixed(3)}`
  );
  console.log(`[bench] diagnostics ${JSON.stringify(Sfx.getDiagnostics())}`);
  console.log(`[bench] errors ${JSON.stringify(errors)}`);
  sub.remove();
}

type Stats = { plays: number; failed: number; lastMs: number; maxMs: number; totalMs: number };

export default function App() {
  const [setup, setSetup] = useState<Setup>({
    respectRingerMode: true,
    iosAudioSession: 'none',
    callSetAudioMode: true,
    keepAudioSessionActive: false,
  });
  const [ready, setReady] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [stats, setStats] = useState<Stats>({
    plays: 0,
    failed: 0,
    lastMs: 0,
    maxMs: 0,
    totalMs: 0,
  });
  const [diag, setDiag] = useState<SfxDiagnostics | null>(null);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [pan, setPan] = useState(0);
  const [busy, setBusy] = useState('');
  const [music, setMusic] = useState<'off' | 'playing' | 'paused'>('off');
  const musicPlayer = useRef<AudioPlayer | null>(null);
  const cueRef = useRef<AudioPlayer | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  const log = (line: string) =>
    setErrors((e) => [`${new Date().toISOString().slice(11, 23)} ${line}`, ...e].slice(0, 30));

  useEffect(() => {
    const sub = Sfx.addErrorListener((e: SfxError) => {
      console.log(`[bench] error ${e.code}: ${e.message}`);
      log(`${e.code}: ${e.message}`);
    });
    const poll = setInterval(() => setDiag(Sfx.getDiagnostics()), 1000);
    if (process.env.EXPO_PUBLIC_BENCH_AUTORUN === '1') {
      setReady('autorun: see the Metro console');
      autorun().catch((e) => console.log(`[bench] autorun failed: ${String(e)}`));
    }
    return () => {
      sub.remove();
      clearInterval(poll);
      timers.current.forEach(clearTimeout);
      musicPlayer.current?.remove();
      cueRef.current?.remove();
    };
  }, []);

  const start = () => {
    setReady('loading…');
    Sfx.configure({
      maxVoices: 12,
      respectRingerMode: setup.respectRingerMode,
      iosAudioSession: setup.iosAudioSession,
    });
    if (setup.callSetAudioMode) {
      // The audio mode the apps that use this module set for expo-audio.
      setAudioModeAsync({ playsInSilentMode: false, interruptionMode: 'mixWithOthers' }).catch(
        (e) => log(`setAudioModeAsync: ${String(e)}`)
      );
    }
    cuePlayer();
    const started = Date.now();
    console.log(`[bench] start ${JSON.stringify(setup)}`);
    Sfx.preload([...CLIPS.map((c) => c.source), ...COUNT]).then((results) => {
      const ok = results.filter((r) => r.status === 'fulfilled').length;
      setReady(`${ok}/${results.length} loaded in ${Date.now() - started} ms`);
      console.log(`[bench] loaded ${ok}/${results.length} ${JSON.stringify(Sfx.getDiagnostics())}`);
    });
  };

  // Plays and times the synchronous call.
  const play = (source: SoundSource) => {
    // Read before the play, so a stopped engine shows up before play() restarts it.
    const before = Sfx.getDiagnostics();
    const t0 = performance.now();
    const ok = Sfx.play(source, { volume: 1, pan });
    const ms = performance.now() - t0;
    // Mirrored to the Metro console, to follow a device run from the computer.
    console.log(
      `[bench] play ${nameOf(source)} ok=${ok} ms=${ms.toFixed(3)} running=${before.engineRunning} ` +
        `restarts=${before.engineRestarts} render=${before.renderSampleTime} busy=${before.busyVoices}`
    );
    setStats((s) => ({
      plays: s.plays + 1,
      failed: s.failed + (ok ? 0 : 1),
      lastMs: ms,
      maxMs: Math.max(s.maxMs, ms),
      totalMs: s.totalMs + ms,
    }));
  };

  const later = (ms: number, fn: () => void) => {
    timers.current.push(setTimeout(fn, ms));
  };

  const rapid = () => {
    setBusy('rapid');
    for (let i = 0; i < 30; i++) later(i * 100, () => play(CLIPS[1].source));
    later(3000, () => setBusy(''));
  };

  const countdown = () => {
    setBusy('countdown');
    COUNT.forEach((source, i) => later(i * 1000, () => play(source)));
    later(COUNT.length * 1000, () => setBusy(''));
  };

  const waitThenPlay = () => {
    setBusy('waiting 5 s');
    later(5000, () => {
      play(CLIPS[0].source);
      setBusy('');
    });
  };

  const toggleMusic = () => {
    if (!musicPlayer.current) {
      musicPlayer.current = createAudioPlayer(MUSIC, {
        keepAudioSessionActive: setup.keepAudioSessionActive,
      });
      musicPlayer.current.loop = true;
    }
    const p = musicPlayer.current;
    console.log(`[bench] music ${music === 'playing' ? 'pause' : 'play'}`);
    if (music === 'playing') {
      p.pause();
      setMusic('paused');
    } else {
      p.play();
      setMusic('playing');
    }
  };

  // A 2 s music cue that then stops, so expo-audio deactivates the audio session after
  // it (unless another player keeps it active). Play an effect afterwards to check the
  // engine survived. One player is loaded ahead and reused: in a development build a
  // new player fetches the file from Metro, which can take longer than the cue.
  const cuePlayer = () => {
    if (!cueRef.current) {
      cueRef.current = createAudioPlayer(MUSIC, {
        keepAudioSessionActive: setup.keepAudioSessionActive,
      });
    }
    return cueRef.current;
  };

  const musicCue = async () => {
    const cue = cuePlayer();
    if (!cue.isLoaded) {
      setBusy('music still loading; tap the cue again');
      console.log('[bench] cue skipped: music not loaded yet');
      return;
    }
    try {
      await cue.seekTo(0);
    } catch (e) {
      log(`cue seek: ${String(e)}`);
    }
    cue.play();
    setBusy('music cue');
    // What expo-audio reports 1 s in, so a silent cue shows in the log as well.
    later(1000, () =>
      console.log(
        `[bench] cue at 1s playing=${cue.playing} time=${cue.currentTime} ` +
          `sfx=${JSON.stringify(Sfx.getDiagnostics())}`
      )
    );
    later(2000, () => {
      cue.pause();
      setBusy('cue stopped; tap an effect');
      console.log('[bench] music cue stopped');
    });
    // expo-audio deactivates the session about 100 ms after the cue stops; this shows
    // the engine's state after that, before anything is tapped.
    later(2600, () => console.log(`[bench] after cue ${JSON.stringify(Sfx.getDiagnostics())}`));
  };

  const avg = stats.plays ? stats.totalMs / stats.plays : 0;

  return (
    <SafeAreaView style={styles.root}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.title}>expo-sfx bench</Text>
        {ready === '' ? (
          <Section title="Setup (before the first load; restart the app to change)">
            <View style={styles.grid}>
              <Btn
                label={`ringer mode: ${setup.respectRingerMode ? 'respect' : 'ignore'}`}
                onPressIn={() =>
                  setSetup({ ...setup, respectRingerMode: !setup.respectRingerMode })
                }
              />
              <Btn
                label={`iOS session: ${setup.iosAudioSession}`}
                onPressIn={() =>
                  setSetup({
                    ...setup,
                    iosAudioSession:
                      SESSIONS[(SESSIONS.indexOf(setup.iosAudioSession) + 1) % SESSIONS.length],
                  })
                }
              />
              <Btn
                label={`setAudioModeAsync: ${setup.callSetAudioMode ? 'yes' : 'no'}`}
                onPressIn={() => setSetup({ ...setup, callSetAudioMode: !setup.callSetAudioMode })}
              />
              <Btn
                label={`music keepAudioSessionActive: ${setup.keepAudioSessionActive}`}
                onPressIn={() =>
                  setSetup({ ...setup, keepAudioSessionActive: !setup.keepAudioSessionActive })
                }
              />
              <Btn label="start" onPressIn={start} />
            </View>
          </Section>
        ) : (
          <Text>
            {ready} · ringer {setup.respectRingerMode ? 'respect' : 'ignore'} · iOS session{' '}
            {setup.iosAudioSession} · setAudioMode {setup.callSetAudioMode ? 'yes' : 'no'} · keep
            session {String(setup.keepAudioSessionActive)}
          </Text>
        )}
        <Text>{busy || ' '}</Text>

        <Section title="Clips (touch down plays)">
          <View style={styles.grid}>
            {CLIPS.map((c) => (
              <Btn key={c.name} label={c.name} onPressIn={() => play(c.source)} />
            ))}
          </View>
        </Section>

        <Section title="Timing">
          <View style={styles.grid}>
            <Btn label="10/s for 3 s" onPressIn={rapid} />
            <Btn label="3-2-1-go" onPressIn={countdown} />
            <Btn label="wait 5 s, click" onPressIn={waitThenPlay} />
          </View>
        </Section>

        <Section title="Music (expo-audio)">
          <View style={styles.grid}>
            <Btn
              label={music === 'playing' ? 'pause music' : 'play music'}
              onPressIn={toggleMusic}
            />
            <Btn label="2 s music cue" onPressIn={musicCue} />
          </View>
        </Section>

        <Section title="Mix">
          <View style={styles.grid}>
            <Btn
              label={muted ? 'unmute' : 'mute'}
              onPressIn={() => {
                Sfx.setMuted(!muted);
                setMuted(!muted);
              }}
            />
            <Btn
              label={`volume ${volume}`}
              onPressIn={() => {
                const v = volume <= 0.25 ? 1 : volume - 0.25;
                Sfx.setVolume(v);
                setVolume(v);
              }}
            />
            <Btn label={`pan ${pan}`} onPressIn={() => setPan(pan >= 1 ? -1 : pan + 1)} />
          </View>
        </Section>

        <Section title="Stats">
          <Text>
            plays {stats.plays}, returned false {stats.failed}
            {'\n'}play() call: last {stats.lastMs.toFixed(3)} ms, avg {avg.toFixed(3)} ms, max{' '}
            {stats.maxMs.toFixed(3)} ms
          </Text>
          <Text style={styles.mono}>{diag ? JSON.stringify(diag, null, 1) : ''}</Text>
        </Section>

        <Section title="Errors">
          {errors.length === 0 ? <Text>none</Text> : null}
          {errors.map((e, i) => (
            <Text key={i} style={styles.mono}>
              {e}
            </Text>
          ))}
        </Section>
      </ScrollView>
    </SafeAreaView>
  );
}

function Section(props: { title: string; children: React.ReactNode }) {
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{props.title}</Text>
      {props.children}
    </View>
  );
}

function Btn(props: { label: string; onPressIn: () => void }) {
  return (
    <Pressable
      onPressIn={props.onPressIn}
      style={({ pressed }) => [styles.btn, pressed && styles.btnPressed]}>
      <Text style={styles.btnText}>{props.label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#eee' },
  content: { padding: 16, paddingTop: 48 },
  title: { fontSize: 26, fontWeight: '600', marginBottom: 4 },
  section: { marginTop: 16, backgroundColor: '#fff', borderRadius: 10, padding: 12 },
  sectionTitle: { fontSize: 17, fontWeight: '600', marginBottom: 8 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  btn: {
    backgroundColor: '#2d5be3',
    borderRadius: 8,
    paddingVertical: 14,
    paddingHorizontal: 12,
    minWidth: 100,
  },
  btnPressed: { backgroundColor: '#1a3a99' },
  btnText: { color: '#fff', textAlign: 'center', fontWeight: '600' },
  mono: { fontFamily: 'Courier', fontSize: 11 },
});
