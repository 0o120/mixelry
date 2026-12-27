import type { Input, VideoSample, VideoSampleSink } from 'mediabunny'
import type { Asset, Blobs } from '../../model'
import { interpolate, pictureTime, startOf, transition, type Item } from './items'

type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
type Frame = {
  width: number
  height: number
  draw: (ctx: Context, x: number, y: number, width: number, height: number) => void
}
type Reader = { at: (time: number) => Promise<Frame>; close: () => void }

function imageFrame(image: ImageBitmap | HTMLVideoElement, width: number, height: number): Frame {
  return { width, height, draw: (ctx, x, y, w, h) => ctx.drawImage(image, x, y, w, h) }
}

class Movie implements Reader {
  private input: Input
  private sink: VideoSampleSink
  private iter?: AsyncGenerator<VideoSample, void>
  private current?: VideoSample
  private next?: VideoSample
  private elapsed = 0
  private closed = false
  constructor(input: Input, sink: VideoSampleSink) {
    this.input = input
    this.sink = sink
  }
  private reset() {
    void this.iter?.return().catch(() => {})
    this.iter = undefined
    this.current?.close()
    this.next?.close()
    this.current = this.next = undefined
  }
  private async read() {
    const result = await this.iter!.next()
    if (this.closed) {
      if (!result.done) result.value.close()
      throw new DOMException('Picture closed', 'AbortError')
    }
    return result.done ? undefined : result.value
  }
  async at(time: number) {
    // Half a project sample avoids drifting to a neighbor at 23.976/29.97.
    const t = time + 0.5 / 48000
    if (!this.current || this.current.timestamp > t || Math.abs(t - this.elapsed) > 0.4) {
      this.reset()
      this.iter = this.sink.samples(t)
      this.current = await this.read()
      this.next = await this.read()
    }
    while (this.next && this.next.timestamp <= t) {
      this.current?.close()
      this.current = this.next
      this.next = await this.read()
    }
    this.elapsed = t
    if (!this.current) throw new Error('No decoded video frame at this time.')
    const frame = this.current
    return {
      width: frame.displayWidth,
      height: frame.displayHeight,
      draw: (ctx: Context, x: number, y: number, w: number, h: number) => frame.draw(ctx, x, y, w, h),
    }
  }
  close() {
    this.closed = true
    this.reset()
    this.input.dispose()
  }
}

async function browserMovie(blob: Blob): Promise<Reader> {
  const url = URL.createObjectURL(blob)
  const element = document.createElement('video')
  element.muted = true
  element.playsInline = true
  element.preload = 'auto'
  function close() {
    element.pause()
    element.removeAttribute('src')
    element.load()
    URL.revokeObjectURL(url)
  }
  function wait(type: 'loadeddata' | 'seeked') {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(fail, 8000)
      function clear() {
        clearTimeout(timer)
        element.removeEventListener(type, ready)
        element.removeEventListener('error', fail)
      }
      function ready() {
        clear()
        resolve()
      }
      function fail() {
        clear()
        reject(new Error('The video decoder is unavailable. Try another browser or export the audio only.'))
      }
      element.addEventListener(type, ready)
      element.addEventListener('error', fail)
    })
  }
  try {
    const ready = wait('loadeddata')
    element.src = url
    await ready
  } catch (error) {
    close()
    throw error
  }
  return {
    async at(time) {
      const target = Math.max(0, Math.min(element.duration - 1e-5, time))
      if (Math.abs(element.currentTime - target) > 0.0001) {
        const ready = wait('seeked')
        element.currentTime = target
        await ready
      }
      return imageFrame(element, element.videoWidth, element.videoHeight)
    },
    close,
  }
}

async function open(asset: Asset, blob: Blob): Promise<Reader> {
  const file = blob.slice(0, blob.size, asset.metadata?.pictureMime)
  if (asset.metadata?.pictureKind === 'still') {
    const bitmap = await createImageBitmap(file)
    const frame = imageFrame(bitmap, bitmap.width, bitmap.height)
    return { at: async () => frame, close: () => bitmap.close() }
  }
  const { Input, BlobSource, MP4, WEBM, MATROSKA, QTFF, VideoSampleSink } = await import('./reader')
  const input = new Input({ source: new BlobSource(file), formats: [MP4, WEBM, MATROSKA, QTFF] })
  try {
    const track = await input.getPrimaryVideoTrack()
    if (track && (await track.canDecode())) return new Movie(input, new VideoSampleSink(track))
  } catch (error) {
    input.dispose()
    throw error
  }
  input.dispose()
  if (typeof document !== 'undefined') return browserMovie(file)
  throw new Error(
    'Video decoding is unavailable for ' + asset.name + '. Try Chrome or Edge, or export audio only.',
  )
}

function title(ctx: Context, item: Extract<Item, { kind: 'title' }>, x: number, y: number, zoom: number) {
  const { width, height } = ctx.canvas
  const font = item.size * height * zoom
  ctx.font = '600 ' + font + 'px "Segoe UI", Arial, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const lines = item.text.split('\n').slice(0, 12)
  const row = font * 1.2
  const widest = Math.min(width * 0.94, Math.max(...lines.map((line) => ctx.measureText(line).width)))
  if (item.background) {
    ctx.fillStyle = item.background
    ctx.fillRect(
      x - widest * 0.5 - font * 0.3,
      y - row * lines.length * 0.5,
      widest + font * 0.6,
      row * lines.length,
    )
  }
  ctx.fillStyle = item.color
  for (let i = 0; i < lines.length; i++)
    ctx.fillText(lines[i], x, y + (i - (lines.length - 1) * 0.5) * row, width * 0.94)
}

/** Stateful readers retain a current frame and one look-ahead frame. Reuse
 * sequential decodes while playing or printing. Reopen on distant seeks. */
export class PictureRenderer {
  private readers = new Map<string, Reader>()
  private assets: Record<string, Asset>
  private blobs: Blobs
  private closed = false
  constructor(assets: Record<string, Asset>, blobs: Blobs) {
    this.assets = assets
    this.blobs = blobs
  }
  close() {
    this.closed = true
    for (const reader of this.readers.values()) reader.close()
    this.readers.clear()
  }
  private async source(item: Exclude<Item, { kind: 'title' }>, frame: number) {
    const asset = this.assets[item.assetId]
    const blob = this.blobs.get(item.assetId)
    if (!asset || !blob) throw new Error('Missing picture source. Relink the original media.')
    const key = item.id + '/' + item.assetId
    let reader = this.readers.get(key)
    if (!reader) {
      reader = await open(asset, blob)
      if (this.closed) {
        reader.close()
        throw new DOMException('Picture closed', 'AbortError')
      }
      this.readers.set(key, reader)
    }
    const start = Number(asset.metadata?.videoStart || 0)
    const last = start + Math.max(0, Number(asset.metadata?.pictureDuration || 1) - 1) / 48000
    const time = Math.min(last, pictureTime(item, asset, frame))
    return reader.at(time)
  }
  async paint(ctx: Context, items: Item[], frame: number) {
    const { width, height } = ctx.canvas
    ctx.fillStyle = '#07090b'
    ctx.fillRect(0, 0, width, height)
    const active = new Set<string>()
    for (const item of items) {
      const t = frame - startOf(item)
      const dissolve = transition(item, t)
      if (dissolve <= 0) continue
      const state = interpolate(item, t)
      const x = state.x * width,
        y = state.y * height
      ctx.save()
      try {
        ctx.globalAlpha = state.opacity * (item.transition === 'dissolve' ? dissolve : 1)
        if (item.transition === 'wipe') {
          ctx.beginPath()
          ctx.rect(0, 0, width * dissolve, height)
          ctx.clip()
        } else if (item.transition === 'slide') {
          ctx.translate(width * (dissolve - 1), 0)
        }
        if (state.brightness !== 1 || state.saturation !== 1) {
          if (!('filter' in ctx))
            throw new Error('Canvas filters are unavailable. Reset brightness and saturation to 100%.')
          ctx.filter = 'brightness(' + state.brightness + ') saturate(' + state.saturation + ')'
        }
        if (item.kind === 'title') {
          title(ctx, item, x, y, state.zoom)
        } else {
          active.add(item.id + '/' + item.assetId)
          const image = await this.source(item, frame)
          const scale =
            state.zoom *
            (item.fit === 'cover' ? Math.max : Math.min)(width / image.width, height / image.height)
          const w = image.width * scale,
            h = image.height * scale
          image.draw(ctx, x - w / 2, y - h / 2, w, h)
        }
      } finally {
        ctx.restore()
      }
    }
    for (const [id, reader] of this.readers) {
      if (active.has(id)) continue
      reader.close()
      this.readers.delete(id)
    }
    if (this.closed) throw new DOMException('Picture closed', 'AbortError')
  }
}
