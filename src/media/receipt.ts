import type { Receipt } from './delivery'

export function reportBlob(receipt: Receipt) {
  const report = {
    ...receipt,
    ...(receipt.mode === 'matrix'
      ? {
          format: undefined,
          settings: undefined,
          batch:
            'Each matrix.settings entry describes its own output. File SHA-256 covers the complete encoded bytes.',
        }
      : {}),
    frameUnits: '48 kHz project frames, end exclusive. Report frames use the output rate.',
    measurements:
      'Pre-quantization and pre-codec. Stereo RMS is the channel mean. Null levels indicate silence or insufficient duration.',
  }
  return new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' })
}
