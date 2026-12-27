// The simulated Set. Names, ranges and stepped values follow Live's own devices closely enough
// for trying Curve, but they are not a complete copy of each device's parameter list.
// "Example Synth" and "Example Echo" stand in for third-party plug-ins and are not real products.

import { bendToCurve } from './events.mjs';

const ON = ['Off', 'On'];
const percent = (name, value) => ({ name, value, min: 0, max: 1, unit: '%' });
const range = (name, value, min, max, unit = '') => ({ name, value, min, max, unit });
const stepped = (name, value, items) => ({ name, value, min: 0, max: items.length - 1, items });
const deviceOn = () => stepped('Device On', 1, ON);

const autoFilter = () => ({
  kind: 'AutoFilter2', label: 'Auto Filter', type: 2,
  params: [
    deviceOn(),
    stepped('Filter Type', 0, ['Lowpass', 'Highpass', 'Bandpass', 'Notch', 'Morph']),
    range('Frequency', 0.62, 0, 1, 'Hz'), percent('Resonance', 0.2), range('Drive', 0, 0, 24, 'dB'),
    range('LFO Amount', 0, -1, 1, '%'), percent('LFO Rate', 0.3),
    stepped('LFO Waveform', 0, ['Sine', 'Triangle', 'Square', 'Random']), percent('Dry/Wet', 1),
  ],
});

const operator = () => ({
  kind: 'Operator', label: 'Operator', type: 1,
  params: [
    deviceOn(), stepped('Algorithm', 0, Array.from({ length: 11 }, (_, i) => `Alg. ${i + 1}`)),
    range('Transpose', 0, -48, 48, 'st'), percent('Osc-A Level', 0.85), percent('Osc-B Level', 0.4),
    range('Filter Freq', 0.55, 0, 1, 'Hz'), percent('Filter Res', 0.15), percent('Tone', 0.7), range('Volume', -12, -36, 12, 'dB'),
  ],
});

const reverb = () => ({
  kind: 'Reverb', label: 'Reverb', type: 2,
  params: [deviceOn(), range('Predelay', 0.2, 0, 1, 'ms'), percent('Room Size', 0.6), percent('Decay Time', 0.45), percent('Diffusion', 0.7), percent('Dry/Wet', 0.35)],
});

const delay = (wet) => ({
  kind: 'Delay', label: 'Delay', type: 2,
  params: [deviceOn(), percent('Feedback', 0.45), range('Filter Freq', 0.5, 0, 1, 'Hz'), percent('Dry/Wet', wet)],
});

const compressor = () => ({
  kind: 'Compressor2', label: 'Compressor', type: 2,
  params: [deviceOn(), range('Threshold', -12, -60, 0, 'dB'), percent('Ratio', 0.5), range('Output Gain', 0, -36, 36, 'dB'), percent('Dry/Wet', 1)],
});

const simpler = (name) => ({
  kind: 'OriginalSimpler', label: 'Simpler', name, type: 1, settings: { voices: 8 },
  params: [deviceOn(), range('Filter Freq', 1, 0, 1, 'Hz'), range('Transpose', 0, -48, 48, 'st'), range('Volume', -12, -36, 36, 'dB')],
});

const drumRack = () => ({
  kind: 'DrumGroupDevice', label: 'Drum Rack', type: 1,
  params: [deviceOn(), range('Macro 1', 0, 0, 127), range('Macro 2', 0, 0, 127)],
  chains: [['Kick', 36], ['Snare', 38], ['Closed Hat', 42]].map(([name, note]) => ({ name, note, devices: [simpler(name)] })),
});

const echoRack = () => ({
  kind: 'AudioEffectGroupDevice', label: 'Audio Effect Rack', name: 'Echo throws', type: 2,
  params: [deviceOn(), range('Macro 1', 0, 0, 127)],
  chains: [{ name: 'Dry', devices: [] }, { name: 'Echo', devices: [delay(1)] }],
});

const exampleSynth = () => ({
  kind: 'PluginDevice', label: 'Example Synth', type: 1,
  params: [
    deviceOn(), percent('Cutoff', 0.5), percent('Resonance', 0.1), percent('Env Amount', 0.3), percent('Wavetable Position', 0),
    percent('Mix', 1),
  ],
});

const exampleEcho = () => ({ kind: 'PluginDevice', label: 'Example Echo', type: 2, params: [deviceOn()] });

const session = (slot, name, bars, extra = {}) => ({ slot, name, length: bars * 4, ...extra });
/** Kick, snare and hats, as [pitch, beat, length, velocity]. */
const beat = (bars, kickEvery = 1) => [
  ...Array.from({ length: (bars * 4) / kickEvery }, (_, i) => [36, i * kickEvery, 0.25, 110]),
  ...Array.from({ length: bars * 2 }, (_, i) => [38, i * 2 + 1, 0.25, 100]),
  ...Array.from({ length: bars * 8 }, (_, i) => [42, i / 2, 0.25, i % 2 ? 60 : 90]),
];
const arranged = (start, length, name, extra = {}) => ({ start, length, name, looping: false, ...extra });

/** @typedef {{withGroup?:boolean}} DemoOptions */

/** @param {DemoOptions} [options] a plain description that model.mjs builds into a Set */
export function demoSet({ withGroup = false } = {}) {
  const tracks = [
    {
      name: 'Drums', midi: true, volume: 0.85, devices: [drumRack(), compressor()],
      session: [session(0, 'Beat', 4, { notes: beat(4) }), session(1, 'Beat with fills', 4, { notes: [...beat(4), [36, 14.5, 0.25, 90], [36, 15.25, 0.25, 70]] }), session(2, 'Half time', 2, { notes: beat(2, 4) })],
      arrangement: [arranged(0, 32, 'Beat'), arranged(32, 32, 'Beat with fills')],
    },
    {
      name: 'Bass', midi: true, volume: 0.8, devices: [operator(), autoFilter()],
      session: [session(0, 'Bassline', 4, { notes: [[33, 0, 1.5, 110], [33, 2.5, 0.5, 80], [36, 4, 2, 100], [40, 7, 1, 95], [33, 8, 3, 110], [45, 12, 1, 120], [43, 14, 2, 90]] }), session(1, 'Bassline opening', 4, {
        envelopes: { 'd1/p2': [{ time: 0, value: 0.2, curve: bendToCurve(-0.6, true) }, { time: 12, value: 0.8 }, { time: 16, value: 0.3 }] },
      })],
      arrangement: [arranged(0, 64, 'Bassline')],
      lanes: { 'd1/p2': [{ time: 0, value: 0.3 }, { time: 32, value: 0.55 }, { time: 32, value: 0.4 }, { time: 64, value: 0.7 }] },
    },
    {
      name: 'Pad', midi: true, volume: 0.7, devices: [exampleSynth(), autoFilter(), exampleEcho()],
      session: [session(0, 'Chords', 8)],
      // The second clip starts at 15|3.5 and ends at 20|4.75, so it does not line up with the bars.
      arrangement: [arranged(16, 32, 'Chords'), arranged(58.5, 21.25, 'Chords, late')],
      lanes: { volume: [{ time: 0, value: 0.5 }, { time: 16, value: 0.7 }] },
    },
    {
      name: 'Vocal', midi: false, volume: 0.85, devices: [autoFilter(), echoRack(), reverb()],
      session: [session(1, 'Vocal loop', 4), session(2, 'Vocal take (not warped)', 4, { warping: false })],
      arrangement: [arranged(9, 17.25, 'Vocal verse')],
    },
  ];
  if (withGroup) {
    tracks.push({ name: 'Backing', group: true, midi: false, volume: 0.85, devices: [compressor()] });
    tracks.push({ name: 'Strings', midi: true, memberOf: tracks.length - 1, volume: 0.6, devices: [operator()] });
  }
  return {
    name: 'Curve demo', tempo: 122, meter: { num: 4, den: 4 }, loop: { on: true, start: 0, length: 64 },
    scenes: ['Intro', 'Build', 'Drop', 'Break', '', ''],
    locators: [['Intro', 0], ['Drop', 32]],
    tracks,
    returns: [{ name: 'A-Reverb', volume: 0.85, devices: [reverb()] }, { name: 'B-Delay', volume: 0.75, devices: [delay(1)] }],
    main: { name: 'Main', volume: 0.85, devices: [compressor()] },
  };
}
