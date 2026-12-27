// The sound of the simulated audio clips: a made-up voice that sings a few phrases. Nobody was recorded.

const RATE = 22050;
/** Start and end of each phrase in beats, and its pitch in hertz. */
const PHRASES = [[0, 1.6, 220], [2, 2.7, 262], [3, 5.4, 196], [6, 7.3, 247], [8, 8.5, 262], [8.75, 9.25, 262], [9.5, 11.6, 294], [12.5, 15.2, 220]];
const BEATS = 32;

/** @param {string} name another name gives another melody @param {number} tempo @returns {ArrayBuffer} a WAV file */
export function vocalFile(name, tempo) {
  const count = Math.round((BEATS * 60 * RATE) / tempo);
  const buffer = new ArrayBuffer(44 + count * 2);
  const view = new DataView(buffer);
  const text = (at, letters) => [...letters].forEach((letter, i) => view.setUint8(at + i, letter.charCodeAt(0)));
  text(0, 'RIFF'); view.setUint32(4, 36 + count * 2, true); text(8, 'WAVEfmt '); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, RATE, true); view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, 'data'); view.setUint32(40, count * 2, true);
  const higher = 1 + (name.length % 3) * 0.12;
  let turn = 0;
  for (let i = 0; i < count; i++) {
    const beat = ((i * tempo) / (60 * RATE)) % 16;
    const [start, end, pitch] = PHRASES.find(([a, b]) => beat >= a && beat < b) ?? [];
    if (pitch === undefined) continue;
    turn += (pitch * higher * (1 + 0.006 * Math.sin((i / RATE) * 34))) / RATE;
    const level = Math.min(1, (beat - start) / 0.06, (end - beat) / 0.3) * (0.55 + 0.45 * Math.sin((Math.PI * (beat - start)) / (end - start)));
    const open = 0.2 + 0.8 * Math.sin((Math.PI * (beat - start)) / (end - start));
    let v = 0;
    for (let k = 1; k <= 9; k++) v += (Math.sin(2 * Math.PI * k * turn) * (k === 1 ? 1 : open)) / k;
    view.setInt16(44 + i * 2, Math.round(9000 * level * v), true);
  }
  return buffer;
}
