/** Generated, nonmusical control signals only. No third-party samples. */
function word(value: number) {
  const out = Buffer.alloc(2)
  out.writeUInt16LE(value & 65535)
  return out
}
function integer(value: number) {
  const out = Buffer.alloc(4)
  out.writeUInt32LE(value)
  return out
}
function text(value: string, length = 20) {
  const out = Buffer.alloc(length)
  out.write(value, 'ascii')
  return out
}
function chunk(id: string, ...parts: Buffer[]) {
  const payload = Buffer.concat(parts)
  return Buffer.concat([text(id, 4), integer(payload.length), payload, Buffer.alloc(payload.length & 1)])
}
function list(id: string, ...parts: Buffer[]) {
  return chunk('LIST', text(id, 4), ...parts)
}
function preset(name: string, program: number, bank: number, index: number) {
  return Buffer.concat([text(name), word(program), word(bank), word(index), Buffer.alloc(12)])
}
function bags(zones: number[][][]) {
  const pointers: Buffer[] = [],
    ops: Buffer[] = []
  for (const zone of zones) {
    pointers.push(word(ops.length / 2), word(0))
    for (const [id, value] of zone) ops.push(word(id), word(value))
  }
  pointers.push(word(ops.length / 2), word(0))
  ops.push(word(0), word(0))
  return { pointers: Buffer.concat(pointers), ops: Buffer.concat(ops) }
}
function sample(name: string, start: number, pitch: number, tune: number) {
  return Buffer.concat([
    text(name),
    integer(start),
    integer(start + 4800),
    integer(start + 64),
    integer(start + 4000),
    integer(48000),
    Buffer.from([pitch, tune & 255]),
    word(0),
    word(1),
  ])
}

export function fontFixture(depth: 16 | 24 = 16) {
  const samples = Buffer.alloc(2 * (4800 + 46) * 2)
  const extra = Buffer.alloc(samples.length / 2)
  for (let i = 0; i < 4800; i++) {
    samples.writeInt16LE(Math.round(11400 * Math.sin((2 * Math.PI * 997 * i) / 48000)), i * 2)
    samples.writeInt16LE(Math.round(8300 * Math.cos((2 * Math.PI * 1709 * i) / 48000)), (4846 + i) * 2)
    extra[i] = 90
    extra[i + 4846] = 185
  }
  const ph = bags([
    [[48, 60]],
    [
      [43, 60 | (72 << 8)],
      [41, 0],
    ],
    [[41, 1]],
  ])
  const instrument = bags([
    [
      [34, -12000],
      [38, -4000],
    ],
    [
      [44, 1 | (63 << 8)],
      [54, 1],
      [17, -500],
      [53, 0],
    ],
    [
      [44, 64 | (127 << 8)],
      [17, 500],
      [52, 20],
      [53, 1],
    ],
    [
      [17, -500],
      [58, 69],
      [51, -12],
      [53, 0],
    ],
    [
      [17, 500],
      [53, 1],
    ],
  ])
  return chunk(
    'RIFF',
    text('sfbk', 4),
    list(
      'INFO',
      chunk('ifil', word(2), word(4)),
      chunk('INAM', text('Synthetic bank')),
      chunk('IENG', text('mixelry')),
      chunk('ICOP', text('Generated signals')),
    ),
    list('sdta', chunk('smpl', samples), ...(depth === 24 ? [chunk('sm24', extra)] : [])),
    list(
      'pdta',
      chunk('phdr', preset('Velocity lab', 0, 0, 0), preset('Stereo lab', 12, 1, 2), preset('EOP', 0, 0, 3)),
      chunk('pbag', ph.pointers),
      chunk('pmod', Buffer.alloc(10)),
      chunk('pgen', ph.ops),
      chunk('inst', text('Velocity'), word(0), text('Stereo'), word(3), text('EOI'), word(5)),
      chunk('ibag', instrument.pointers),
      chunk('imod', Buffer.alloc(10)),
      chunk('igen', instrument.ops),
      chunk(
        'shdr',
        sample('Tone 997', 0, 60, 7),
        sample('Tone 1709', 4846, 64, -5),
        text('EOS'),
        Buffer.alloc(26),
      ),
    ),
  )
}

export const sfzFixture = [
  '// Local measurement fixture',
  '<control> default_path=samples/',
  '<global> ampeg_attack=0.002 ampeg_sustain=80 ampeg_release=0.06',
  '<group> key=C4 seq_length=2',
  '<region> seq_position=1 sample=Signal A.wav pan=-100 tune=5',
  '<region> seq_position=2 sample=Signal B.wav pan=100 tune=-5',
  '<group> lokey=C#4 hikey=D4 pitch_keycenter=D4 volume=-4',
  '<region> sample=Signal A.wav offset=10 end=399 loop_mode=loop_continuous loop_start=31 loop_end=299',
].join('\n')
