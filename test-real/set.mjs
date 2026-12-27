// The Live Set used by the checks: ordinary things, and the odd ones that have caused trouble.
export const TYPES = ['Lowpass', 'Highpass', 'Bandpass', 'Notch', 'Morph'];
const f = Math.fround;

export const liveSet = {
  scenes: 8,
  tracks: ({ device, param, chain, track }) => [
    track('Bass', 1, [
      device('Auto Filter', 'AutoFilter', 2, [
        param('Frequency'), param('Resonance', { max: 1.25 }), param('Filter Type', { max: 4, value: 0, items: TYPES }),
        param('LFO Phase', { max: 360 }), param('Env Amount', { min: -127, max: 127, value: 0 }),
        // Live keeps these as 32-bit numbers, so the limits are not round.
        param('Odd Range', { min: f(-0.1), max: f(0.7), value: 0 }), param('Tiny Range', { min: 0, max: f(0.0001), value: 0 }),
        param('Wide Range', { min: 20, max: 20000, value: 20 }),
      ]),
      device('Dub Rack', 'InstrumentGroupDevice', 1, [param('Dirt', { original: 'Macro 1', max: 127 }), param('Macro 2', { max: 127 })], {
        macros: 2, chains: [chain('Low', [device('Operator', 'Operator', 1, [param('Volume')])]), chain('High', [])],
      }),
    ]),
    // Live gives a name of digits back as a number.
    track('808', 1, [device('CC Control', 'MidiCcControl', 4, [param('Mod Wheel', { max: 127, value: 0 }), param('Bank', { min: 1, max: 128, value: 1, items: Array.from({ length: 128 }, (_, i) => `Bank ${i + 1}`) })]),
      device('Operator', 'Operator', 1, [param('Volume')])]),
    track('Vocal', 0, [
      device('Utility', 'StereoGain', 2, [param('Gain', { min: -1, max: 1, value: 0 }), param('Off By Macro', { enabled: 0 })]),
      device('Big Synth', 'PluginDevice', 2, []),
      device('Wavetable-like VST', 'PluginDevice', 2, Array.from({ length: 70 }, (_, i) => param(`Knob ${i + 1}`))),
    ]),
    track('Drums', 1, [], { foldable: 1 }),
    track('Helper', 1, [device('Producer_Pal', 'MxDeviceMidiEffect', 4, [])]),
  ],
};
