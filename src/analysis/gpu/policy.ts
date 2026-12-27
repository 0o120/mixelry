import type { TileRequest } from '../spectrum'

/** Per-size crossovers in docs/ACCELERATION.md. Use the slower case of
 * the power and single-channel sweeps, and avoid extrapolating to
 * unsupported transform sizes. These gates only affect visual tiles. */
export function eligible(request: TileRequest, floor: number) {
  const { fft, rows, columns, channel, from, to } = request
  if (!Number.isFinite(floor) || floor < -90 || columns < 1 || rows < 32 || rows > 640) return false
  const stride = (to - from) / columns
  if (!(stride > 0 && stride <= Math.min(2048, fft / 2))) return false
  const minimum =
    fft === 256 && channel === 'power'
      ? 512
      : fft === 512
        ? 512
        : fft === 1024
          ? 256
          : fft === 2048
            ? 96
            : fft === 4096 || fft === 8192
              ? 32
              : fft === 16384
                ? 16
                : Infinity
  return columns >= minimum * (rows < 128 && fft <= 1024 ? 2 : 1)
}

/** When the device is cold, don't pay device+shader setup on a small
 * request. Render that preview on CPU while preparing the next one. */
export function waitForSetup(request: TileRequest, deviceReady: boolean) {
  return request.columns * request.fft >= (deviceReady ? 2 ** 20 : 2 ** 23)
}
