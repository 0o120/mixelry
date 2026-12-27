import { RATE, type Sources, type AudioClip, type Clip } from './model'

type OverviewItem = Pick<Clip, 'kind' | 'start' | 'length' | 'muted'>
/** The drawing budget only applies to full pixels underneath stacked audio.
 * Small edits sharing a pixel represent different moments. All of those
 * edits must contribute, especially individual impulses. Return the lowest
 * visible layer per pixel. The last item is the layer picked under a pointer.
 * Use a successor table so a covered column is skipped for every older clip. */
export function audioLayers(
  items: readonly OverviewItem[],
  origin: number,
  ppf: number,
  width: number,
  limit = 8,
) {
  const n = Math.ceil(width)
  const lowest = new Int32Array(n)
  const depth = new Uint8Array(n)
  const next = new Uint32Array(n + 1)
  for (let x = 0; x <= n; x++) next[x] = x
  const available = (x: number) => {
    while (next[x] !== x) {
      next[x] = next[next[x]]
      x = next[x]
    }
    return x
  }
  for (let j = items.length - 1; j > 0; j--) {
    const c = items[j]
    if (c.kind !== 'audio' || c.muted) continue
    const start = Math.max(0, Math.ceil((c.start - origin) * ppf))
    const end = Math.min(n, Math.floor((c.start + c.length - origin) * ppf))
    if (end <= start) continue
    for (let x = available(start); x < end; x = available(x + 1)) {
      if (++depth[x] === limit) {
        lowest[x] = j
        next[x] = available(x + 1)
      }
    }
  }
  return lowest
}

/** A row of contiguous cuts can use the original source pyramid for its
 * waveform when the boundaries are too small to show handles. The actual
 * clips remain separate for picking, playback, saving and accessibility. */
export function overviewClips(items: Clip[], sources: Sources, ppf: number, selection: ReadonlySet<string>) {
  const eligible = (c: Clip): c is AudioClip =>
    c.kind === 'audio' &&
    c.length * ppf < 4 &&
    !c.reverse &&
    c.speed === 1 &&
    !c.take &&
    !c.picture &&
    !c.fadeIn &&
    !c.fadeOut &&
    !c.warp?.length &&
    !c.automation?.length &&
    !selection.has(c.id)
  let output: Clip[] | undefined
  for (let i = 0; i < items.length;) {
    const c = items[i]
    if (!eligible(c) || !sources[c.assetId]) {
      output?.push(c)
      i++
      continue
    }
    const rate = sources[c.assetId].rate
    let end = c.start + c.length,
      j = i + 1
    while (j < items.length) {
      const b = items[j]
      if (
        b.start !== end ||
        !eligible(b) ||
        b.assetId !== c.assetId ||
        b.muted !== c.muted ||
        b.gainDb !== c.gainDb ||
        b.channel !== c.channel ||
        b.channelRight !== c.channelRight ||
        b.color !== c.color ||
        b.offset !== c.offset + ((b.start - c.start) * rate) / RATE
      )
        break
      end += b.length
      j++
    }
    if (j > i + 1) {
      output ??= items.slice(0, i)
      output.push({ ...c, length: end - c.start, name: (j - i).toLocaleString() + ' clips' })
    } else output?.push(c)
    i = j
  }
  return output ?? items
}
