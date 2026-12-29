/** Independent deflated ZIP fixture. Only procedural test noise, impulses
 * and overlapping single-key MIDI calibration events. */
import { crc32, deflateRawSync } from 'node:zlib'
import { wave } from './e2e/signals'

export const title = 'Shared probe & test'
export const metadata =
  '<?xml version="1.0" encoding="UTF-8"?><MetaData><Title>Shared probe &amp; test</Title><Artist>Lab</Artist><Comment>Generated observations</Comment></MetaData>'
export const fixtureXml =
  '<?xml version="1.0" encoding="UTF-8"?>' +
  [
    '<Project version="1.0"><Application name="Calibration fixture" version="1.0"/>',
    '<Transport><Tempo id="rate" unit="bpm" value="120"/><TimeSignature id="meter" numerator="4" denominator="4"/></Transport>',
    '<Structure>',
    '<Track name="Tape 44" contentType="audio" id="sourceA" color="#3c89a2"><Channel id="c1" audioChannels="2" destination="mix" role="regular">',
    '<Mute value="false"/><Pan id="pan1" unit="normalized" value="0.25"/>',
    '<Sends><Send destination="aux" type="pre"><Volume value="0.25" unit="linear"/></Send></Sends>',
    '<Volume id="vol1" value="0.5" unit="linear"/></Channel></Track>',
    '<Track name="Room 48" contentType="audio" id="sourceB"><Channel id="c2" audioChannels="1" role="regular" destination="mix"/> </Track>',
    '<Track name="Pulse events" contentType="notes" id="sourceC"><Channel role="regular" id="c3" destination="mix"><Devices>',
    '<Vst3Plugin deviceName="Unavailable probe" deviceRole="instrument" deviceVendor="Test" id="device"><State path="plugins/probe.bin"/></Vst3Plugin>',
    '</Devices></Channel></Track>',
    '<Track name="Auxiliary" contentType="audio" id="return"><Channel role="effect" id="aux" destination="mix"/></Track>',
    '<Track name="Master" id="main"><Channel role="master" id="mix"/></Track>',
    '</Structure>',
    '<Arrangement name="Observed"><Lanes timeUnit="beats">',
    '<Lanes track="sourceA"><Clips><Clip time="0.25" duration="1.25" playStart="0.25" contentTimeUnit="seconds" name="Left &amp; right" fadeTimeUnit="seconds" fadeInTime="0.02" fadeOutTime="0.05">',
    '<Audio sampleRate="44100" channels="2" duration="2" timeUnit="seconds"><File path="audio/first.wav"/></Audio>',
    '</Clip></Clips><Points unit="normalized"><Target parameter="pan1"/><RealPoint time="0" value="0.25" interpolation="linear"/><RealPoint time="2" value="0.75" interpolation="hold"/></Points></Lanes>',
    '<Lanes track="sourceB"><Clips timeUnit="seconds"><Clip time="1.2" duration="0.625" playStart="0.125" name="Room" enable="false">',
    '<Audio sampleRate="48000" channels="1" duration="2"><File path="audio/second.wav"/></Audio>',
    '</Clip></Clips></Lanes>',
    '<Lanes track="sourceC"><Clips><Clip time="4" duration="2.5" contentTimeUnit="beats" name="Pulse"><Lanes><Notes>',
    '<Note time="0" duration="1" channel="2" key="54" vel="1" rel="0"/>',
    '<Note time="0.125" duration="0.5" channel="2" key="54" vel="0.5"/>',
    '</Notes><Points><Target expression="channelController" channel="2" controller="11"/>',
    '<IntegerPoint time="0.25" value="87"/><IntegerPoint time="1.125" value="10"/></Points>',
    '<Points><Target expression="pitchBend" channel="2"/><IntegerPoint time="1.5" value="-384"/></Points>',
    '</Lanes></Clip></Clips></Lanes></Lanes>',
    '<Markers timeUnit="seconds"><Marker time="0.125" name="Start"/></Markers>',
    '<TempoAutomation timeUnit="beats" unit="bpm"><Target parameter="rate"/><RealPoint time="0" value="120" interpolation="hold"/><RealPoint time="4" value="90" interpolation="linear"/><RealPoint time="8" value="110" interpolation="hold"/></TempoAutomation>',
    '<TimeSignatureAutomation timeUnit="beats"><Target parameter="meter"/><TimeSignaturePoint time="0" numerator="4" denominator="4"/><TimeSignaturePoint time="4" numerator="7" denominator="8"/></TimeSignatureAutomation>',
    '</Arrangement></Project>',
  ].join('')

export function rawZip(files: [string, Buffer][], compress = true) {
  const pieces: Buffer[] = [],
    central: Buffer[] = []
  let offset = 0
  for (const [path, data] of files) {
    const name = Buffer.from(path)
    const payload = compress ? deflateRawSync(data) : data
    const head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50)
    head.writeUInt16LE(20, 4)
    head.writeUInt16LE(0x0800, 6)
    head.writeUInt16LE(compress ? 8 : 0, 8)
    head.writeUInt32LE(crc32(data), 14)
    head.writeUInt32LE(payload.length, 18)
    head.writeUInt32LE(data.length, 22)
    head.writeUInt16LE(name.length, 26)
    pieces.push(head, name, payload)
    const record = Buffer.alloc(46)
    record.writeUInt32LE(0x02014b50)
    record.writeUInt16LE(20, 4)
    head.copy(record, 6, 4, 30)
    record.writeUInt32LE(offset, 42)
    central.push(record, name)
    offset += head.length + name.length + payload.length
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(
    central.reduce((n, b) => n + b.length, 0),
    12,
  )
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...pieces, ...central, end])
}

export function fixture(xml = fixtureXml) {
  return rawZip([
    ['project.xml', Buffer.from(xml)],
    ['metadata.xml', Buffer.from(metadata)],
    ['audio/first.wav', wave(44100, 2, 79, 2)],
    ['audio/second.wav', wave(48000, 2, 13, 1)],
    ['plugins/probe.bin', Buffer.from('Inert payload. No plug-in is installed or executed.')],
  ])
}
