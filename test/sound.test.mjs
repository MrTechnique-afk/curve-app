import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { hear, measure, readSound, soundFrom } from '../engine/audio.mjs';
import { valueAt, valueBefore, validate } from '../engine/curve.mjs';
import { SOUND_SHAPES, followSound, soundOutline, soundStretches } from '../engine/follow-sound.mjs';
import { checkCall, createSoundReader } from '../live/api.mjs';
import { createLink } from '../live/link.mjs';
import { readMarkers } from '../live/sound.mjs';
import { startServer } from '../server.mjs';
import { createSimLive } from '../sim/sim-live.mjs';
import { startSimServer } from '../sim/server.mjs';

const RATE = 44100;
const BEAT = 60 / 124;

/** Kick on every beat, snare on 2 and 4, hats on eighths that are up to 6 ms late, for `bars` bars. `under`: a held chord as well. */
function drums({ bars = 4, under = 0, seed = 1 } = {}) {
  let state = seed;
  const noise = () => { state = (state * 16807) % 2147483647; return (state / 2147483647) * 2 - 1; };
  const samples = new Float32Array(Math.round(bars * 4 * BEAT * RATE));
  const add = (at, seconds, f) => { const first = Math.round(at * RATE); for (let i = 0; i < seconds * RATE && first + i < samples.length; i++) samples[first + i] += f(i / RATE); };
  const [hits, kicks] = [[], []];
  for (let i = 0; i < bars * 8; i++) {
    const t = i * BEAT * 0.5 + (i ? (noise() + 1) * 0.003 : 0);
    hits.push(t);
    if (i % 2 === 0) {
      kicks.push(t);
      let turn = 0;
      add(t, 0.3, (x) => { turn += (45 + 120 * Math.exp(-30 * x)) / RATE; return 0.6 * Math.sin(2 * Math.PI * turn) * Math.exp(-9 * x); });
    }
    if (i % 4 === 2) add(t, 0.25, (x) => 0.3 * noise() * Math.exp(-18 * x));
    add(t, 0.08, (x) => 0.1 * noise() * Math.exp(-60 * x));
  }
  if (under) for (const f of [110, 164.8, 220]) add(0, samples.length / RATE, (x) => under * (2 * ((f * x) % 1) - 1));
  return { sound: { rate: RATE, samples }, hits, kicks };
}

/** How many of the true times were found within `most` seconds, each by one of its own. */
function matches(found, truth, most) {
  const left = [...found];
  return truth.filter((t) => {
    const i = left.findIndex((x) => Math.abs(x - t) <= most);
    if (i >= 0) left.splice(i, 1);
    return i >= 0;
  }).length;
}

const tone = (seconds, level, rate = RATE) => ({ rate, samples: Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => level(i / rate) * Math.sin((2 * Math.PI * 440 * i) / rate)) });
const whole = (sound, lengthBeats, seconds) => hear([{ sound: 'a', knots: [{ t: 0, s: 0 }, { t: lengthBeats, s: seconds }] }], () => sound, lengthBeats);

/** A sound file with two channels: the samples, and silence. */
function file(kind, bits, samples, rate = 48000) {
  const bytes = bits / 8;
  const size = samples.length * 2 * bytes;
  const wav = kind === 'wav' || kind === 'float';
  const head = wav ? 44 : kind === 'sowt' ? 12 + 8 + 24 + 16 : 12 + 8 + 18 + 16;
  const view = new DataView(new ArrayBuffer(head + size));
  const text = (at, letters) => [...letters].forEach((x, i) => view.setUint8(at + i, x.charCodeAt(0)));
  if (wav) {
    text(0, 'RIFF'); view.setUint32(4, 36 + size, true); text(8, 'WAVEfmt '); view.setUint32(16, 16, true); view.setUint16(20, kind === 'float' ? 3 : 1, true);
    view.setUint16(22, 2, true); view.setUint32(24, rate, true); view.setUint16(34, bits, true); text(36, 'data'); view.setUint32(40, size, true);
  } else {
    const more = kind === 'sowt' ? 6 : 0;
    text(0, 'FORM'); text(8, more ? 'AIFC' : 'AIFF'); text(12, 'COMM'); view.setUint32(16, 18 + more); view.setUint16(20, 2); view.setUint32(22, samples.length); view.setUint16(26, bits);
    view.setUint16(28, 16383 + 15); view.setUint32(30, rate * 65536);
    if (more) text(38, 'sowt');
    text(38 + more, 'SSND'); view.setUint32(42 + more, size + 8);
  }
  const little = wav || kind === 'sowt';
  samples.forEach((v, i) => {
    const at = head + i * 2 * bytes;
    if (kind === 'float') view.setFloat32(at, v, true);
    else if (bits === 16) view.setInt16(at, Math.round(v * 32767), little);
    else { const n = Math.round(v * 8388607) & 0xffffff; [0, 1, 2].forEach((k) => view.setUint8(at + k, (n >> (8 * (little ? k : 2 - k))) & 255)); }
  });
  return view.buffer;
}

test('WAV and AIFF files of the kinds that Live writes are read, and channels are mixed', () => {
  const samples = Array.from({ length: 500 }, (_, i) => 0.8 * Math.sin(i / 7));
  for (const [kind, bits] of [['wav', 16], ['wav', 24], ['float', 32], ['aiff', 16], ['aiff', 24], ['sowt', 16]]) {
    const sound = readSound(file(kind, bits, samples));
    assert.equal(sound?.rate, 48000, kind);
    assert.equal(sound.samples.length, 500);
    samples.forEach((v, i) => assert.ok(Math.abs(sound.samples[i] - v / 2) < 1e-4, `${kind} ${bits} ${i}`));
  }
});

test('other files and damaged ones are left to the browser', () => {
  assert.equal(readSound(new ArrayBuffer(0)), null);
  assert.equal(readSound(new TextEncoder().encode('ID3 this is an MP3 file, more or less').buffer), null);
  const good = file('wav', 16, [0.1, 0.2, 0.3]);
  for (let length = 0; length < good.byteLength; length++) assert.doesNotThrow(() => readSound(good.slice(0, length)));
  const mixed = soundFrom({ sampleRate: 8000, channels: [Float32Array.of(1, 0), Float32Array.of(0, 1)] });
  assert.deepEqual([...mixed.samples], [0.5, 0.5]);
});

test('hits are found within 25 ms, and kicks are told from other hits', () => {
  for (const options of [{}, { seed: 7, bars: 3 }, { under: 0.05, seed: 3 }]) {
    const { sound, hits, kicks } = drums(options);
    const found = measure(sound, 0, 99).hits;
    const about = JSON.stringify({ ...options, found: found.length, of: hits.length });
    assert.ok(matches(found.map((x) => x.s), hits, 0.025) >= hits.length * 0.95, about);
    assert.ok(found.length <= hits.length * 1.05, about);
    const low = found.filter((x) => x.low).map((x) => x.s);
    assert.equal(matches(low, kicks, 0.025), kicks.length, about);
    assert.ok(low.length <= kicks.length * 1.1, about);
  }
});

test('a held tone and silence have no hits', () => {
  assert.deepEqual(measure(tone(4, () => 0.5), 0, 4).hits.map((x) => x.s), [0]);
  assert.equal(measure(tone(4, () => 0), 0, 4).hits.length, 0);
});

test('hits do not depend on how loud the recording is or on its rate', () => {
  const { sound, hits } = drums({ seed: 5 });
  const quiet = { ...sound, samples: sound.samples.map((x) => x * 0.05) };
  assert.ok(matches(measure(quiet, 0, 99).hits.map((x) => x.s), hits, 0.025) >= hits.length * 0.9);
  const half = { rate: RATE / 2, samples: sound.samples.filter((_, i) => i % 2 === 0) };
  assert.ok(matches(measure(half, 0, 99).hits.map((x) => x.s), hits, 0.025) >= hits.length * 0.9);
});

test('the line goes up where the sound is loud, and the opposite line goes down there', () => {
  // Two seconds are four beats at 120.
  const sound = tone(8, (t) => (t % 4 < 2 ? 0.5 : 0.005));
  const heard = whole(sound, 16, 8);
  const up = followSound(heard, { shape: 'loud', lengthBeats: 16, smooth: 0 });
  const down = followSound(heard, { shape: 'loud', lengthBeats: 16, smooth: 0, opposite: true });
  for (const t of [1, 2, 3, 9, 11]) assert.ok(valueAt(up, t) > 0.95 && valueAt(down, t) < 0.05, `${t}`);
  for (const t of [5, 6, 7, 13, 15]) assert.ok(valueAt(up, t) < 0.05 && valueAt(down, t) > 0.95, `${t}`);
  assert.ok(up.length < 30, String(up.length));
});

test('a longer time to fall leaves the line up for longer', () => {
  const heard = whole(tone(8, (t) => (t % 4 < 0.5 ? 0.5 : 0.001)), 16, 8);
  const after = [0, 0.5, 2, 4].map((smooth) => valueAt(followSound(heard, { shape: 'loud', lengthBeats: 16, smooth }), 1.6));
  for (let i = 1; i < after.length; i++) assert.ok(after[i] > after[i - 1], String(after));
});

test('brightness follows the sound and not its level, and stays where it was in silence', () => {
  const samples = Float32Array.from({ length: RATE * 6 }, (_, i) => {
    const t = i / RATE;
    return t < 2 ? 0.1 * Math.sin(2 * Math.PI * 200 * t) : t < 4 ? 0.1 * Math.sin(2 * Math.PI * 4000 * t) : 0;
  });
  const line = followSound(whole({ rate: RATE, samples }, 12, 6), { shape: 'bright', lengthBeats: 12, smooth: 0 });
  assert.ok(valueAt(line, 2) < 0.1);
  assert.ok(valueAt(line, 6) > 0.9 && valueAt(line, 10) > 0.9);
});

test('dips land on the kicks, and a short sound repeats', () => {
  const { sound, kicks } = drums({ bars: 1 });
  const line = followSound(whole(sound, 4, 4 * BEAT), { shape: 'dip', lengthBeats: 14, lowOnly: true, beats: 0.5 });
  assert.deepEqual(validate(line, 14), []);
  for (let round = 0; round < 3; round++) {
    for (const s of kicks) {
      const t = round * 4 + s / BEAT;
      if (t > 0.1) assert.ok(valueBefore(line, t - 0.03) > 0.9 && valueAt(line, t + 0.03) < 0.4, `beat ${t}`);
    }
  }
});

test('every way to follow gives a usable line of at most 1000 points, or none', () => {
  const { sound } = drums({ bars: 2, under: 0.05 });
  const silent = whole(tone(4, () => 0), 8, 4);
  for (const { id: shape } of SOUND_SHAPES) {
    for (const lengthBeats of [0.5, 3, 8, 64, 700, 2048]) {
      const line = followSound(whole(sound, 8, 8 * BEAT), { shape, lengthBeats, smooth: 0, beats: 0.25, bend: 0.4 });
      if (line.length <= 1000) assert.deepEqual(validate(line, lengthBeats), [], `${shape} ${lengthBeats}`);
      else assert.ok(shape === 'dip' || shape === 'hit', `${shape} ${lengthBeats} ${line.length}`);
    }
    assert.equal(followSound(silent, { shape, lengthBeats: 8 }), null, shape);
  }
});

const linked = (sim) => createLink((tool, args, options) => sim.call(tool, args, options), { readSoundFile: async (id) => sim.soundFile(id) });

test('a clip in the simulated Live is found, read and followed', async () => {
  const link = linked(createSimLive());
  const clips = await link.audioClips();
  assert.deepEqual(clips.map((clip) => clip.name), ['Vocal loop', 'Vocal take (not warped)']);
  const found = await link.clipSound(clips[0].path);
  assert.equal(found.lengthBeats, 16);
  assert.equal(found.pieces.length, 1);
  const sound = readSound(await link.soundFile(found.pieces[0].sound));
  const line = followSound(hear(found.pieces, () => sound, 16), { shape: 'loud', lengthBeats: 16, smooth: 0 });
  // The voice sings from beat 3 to 5.4 and is silent from 11.6 to 12.5.
  assert.ok(valueAt(line, 4.2) > 0.7 && valueAt(line, 12.2) < 0.1);
  await assert.rejects(link.clipSound('t0/s0'), /MIDI clip/);
  await assert.rejects(link.clipSound('t3/s0'), /not in Live any more/);
});

test('an unwarped clip counts in seconds', async () => {
  const { lengthBeats, pieces } = await linked(createSimLive()).clipSound('t3/s2');
  // 16 seconds at 122 bpm.
  assert.ok(Math.abs(lengthBeats - (16 * 122) / 60) < 1e-9);
  assert.ok(pieces[0].knots[0].s === 0 && Math.abs(pieces[0].knots[1].s - 16) < 1e-9);
});

test('an audio track is followed at its place in the Arrangement', async () => {
  const link = linked(createSimLive());
  assert.deepEqual(await link.audioTracks({ startBeat: 0, lengthBeats: 64 }), [{ path: 't3', name: 'Vocal', clips: 1 }]);
  assert.deepEqual(await link.audioTracks({ startBeat: 40, lengthBeats: 8 }), []);
  // The clip plays from beat 9 to 26.25.
  const { pieces } = await link.arrangedSound('t3', { startBeat: 4, lengthBeats: 16 });
  assert.equal(pieces.length, 1);
  assert.deepEqual(pieces[0].knots.map((k) => k.t), [5, 16]);
  assert.ok(Math.abs(pieces[0].knots[1].s - (11 * 60) / 122) < 1e-9);
});

/** A `call` for one arrangement clip with these properties. */
function oneClip(props, tempo = 120) {
  const objects = { 1: { arrangement_clips: ['id', 2] }, 2: { is_midi_clip: 0, name: 'x', ...props } };
  return async (tool, { operations }) => {
    let id = null;
    const results = operations.map(({ type, property, value }) => {
      if (type === 'set-id') { id = value; return id; }
      if (id === null) return { tempo, tracks: ['id 1'] }[property];
      return type === 'get-child-ids' ? ['id 2'] : objects[id][property];
    });
    return { result: { results }, isError: false };
  };
}

test('a looping clip in the Arrangement starts at its start marker, then goes round its loop', async () => {
  const markers = JSON.stringify({ warp_markers: [{ sample_time: 0, beat_time: 0 }, { sample_time: 1, beat_time: 2 }, { sample_time: 4, beat_time: 4 }] });
  const link = createLink(oneClip({ start_time: 10, end_time: 20, looping: 1, warping: 1, loop_start: 1, loop_end: 4, start_marker: 3, warp_markers: markers }));
  const { pieces } = await link.arrangedSound('t0', { startBeat: 8, lengthBeats: 10 });
  assert.deepEqual(pieces.map((p) => p.knots), [
    [{ t: 2, s: 2.5 }, { t: 3, s: 4 }],
    [{ t: 3, s: 0.5 }, { t: 4, s: 1 }, { t: 6, s: 4 }],
    [{ t: 6, s: 0.5 }, { t: 7, s: 1 }, { t: 9, s: 4 }],
    [{ t: 9, s: 0.5 }, { t: 10, s: 1 }],
  ]);
});

test('warp markers are read as text or as a list; without usable ones the clip is refused', async () => {
  const list = [{ sample_time: 1, beat_time: 2 }, { sample_time: 0, beat_time: 0 }, { sample_time: 1, beat_time: 2 }];
  const clean = [{ beat: 0, second: 0 }, { beat: 2, second: 1 }];
  for (const raw of [list, { warp_markers: list }, JSON.stringify(list), JSON.stringify({ warp_markers: list })]) assert.deepEqual(readMarkers(raw), clean);
  for (const raw of [null, 'x', 5, {}, [{}]]) assert.deepEqual(readMarkers(raw), []);
  const link = createLink(oneClip({ start_time: 0, end_time: 4, looping: 0, warping: 1, loop_start: 0, loop_end: 4, start_marker: 0, warp_markers: '' }));
  await assert.rejects(link.arrangedSound('t0', { startBeat: 0, lengthBeats: 4 }), /how this clip is warped/);
});

test('the server sends the file of a clip, and no other file', async () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'curve-sound-'));
  const sim = createSimLive();
  const live = await startSimServer({ port: 0, sim });
  const server = await startServer({ port: 0, dataDir: folder, liveUrl: live.url });
  try {
    const link = createLink((tool, args, options) => sim.call(tool, args, options));
    const [{ sound: id }] = (await link.clipSound('t3/s1')).pieces;
    const read = createSoundReader({ fetch: (address) => fetch(new URL(address, server.url)) });
    await assert.rejects(read(id), /Vocal loop\.wav is not where Live expects it/);
    const place = path.join(folder, 'my take.wav');
    writeFileSync(place, Buffer.from(sim.soundFile(id)));
    sim.setSoundFile(id, `Macintosh HD:${place}`);
    assert.deepEqual(new Uint8Array(await read(id)), new Uint8Array(sim.soundFile(id)));
    sim.setSoundFile(id, path.join(folder, 'store.json'));
    await assert.rejects(read(id), /cannot read this kind/);
    sim.setSoundFile(id, 'relative.wav');
    await assert.rejects(read(id), /does not say which file/);
    await assert.rejects(read('99999'), /not in Live any more/);
    await assert.rejects(read('../x'), /which clip/);
    const foreign = await fetch(new URL(`/sound?clip=${id}`, server.url), { headers: { 'sec-fetch-site': 'cross-site' } });
    assert.equal(foreign.status, 403);
    await foreign.arrayBuffer();
  } finally {
    await server.close();
    await live.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('reading the sound properties is allowed, and changing them is not', () => {
  const ask = (operation) => checkCall('ppal-live-api', { path: 'live_set', operations: [operation] });
  for (const property of ['file_path', 'warp_markers', 'start_marker']) {
    assert.equal(ask({ type: 'get-property', property }), null);
    assert.ok(ask({ type: 'set-property', property, value: 1 }));
  }
});

test('the places where a sound plays are found in beats, with nearby bar lines', () => {
  const step = 0.25;
  const heard = (...parts) => ({ step, lengthBeats: 32, loud: Float32Array.from({ length: 129 }, (_, i) => (parts.some(([a, b]) => i * step >= a && i * step < b) ? -12 : -100)) });
  assert.deepEqual(soundStretches(heard([16.5, 23.5]), 4), [{ start: 16, end: 24 }]);
  assert.deepEqual(soundStretches(heard([5, 6], [8, 14.2]), 4), [{ start: 4, end: 16 }]);
  assert.deepEqual(soundStretches(heard([2, 5.5], [16, 18]), 4), [{ start: 2, end: 6 }, { start: 16, end: 18 }]);
  assert.deepEqual(soundStretches(heard(), 4), []);
  const outline = soundOutline(heard([16, 24]), 32);
  assert.deepEqual([0, 15, 16, 23, 24].map((x) => outline[x] > 0), [false, false, true, true, false]);
});
