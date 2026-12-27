import type { Receipt } from './delivery'

export function reportBlob(receipt: Receipt) {
  const report = {
    ...receipt,
    frameUnits: '48 kHz project frames, end exclusive. Report frames use the output rate.',
    measurements:
      'Pre-quantization and pre-codec. Stereo RMS is the channel mean. Null levels indicate silence or insufficient duration.',
  }
  return new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' })
}
