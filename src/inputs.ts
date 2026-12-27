import type { InputRoute } from './takes'

export type ChannelChoice = number | [number, number] | undefined
export const choiceId = (v: ChannelChoice) =>
  v === undefined ? 'pair' : Array.isArray(v) ? v.join('-') : String(v)
export const inputRoute = (id: string, selection: ChannelChoice): InputRoute =>
  Array.isArray(selection)
    ? { id, channel: selection[0], channelRight: selection[1] }
    : selection === undefined
      ? { id }
      : { id, channel: selection }

export function inputOptions(count: number) {
  const result: { label: string; choice: ChannelChoice }[] = [
    { label: count > 2 ? 'Stereo 1 + 2' : count === 2 ? 'Stereo pair' : 'Mono', choice: undefined },
  ]
  if (count > 1)
    for (let i = 0; i < count; i++)
      result.push({ label: count === 2 ? (i ? 'Right mono' : 'Left mono') : 'Mono ' + (i + 1), choice: i })
  for (let i = 2; i + 1 < count; i += 2)
    result.push({ label: 'Stereo ' + (i + 1) + ' + ' + (i + 2), choice: [i, i + 1] })
  return result
}
export function minimumInputs(routes: InputRoute[]) {
  let result = 0
  for (const route of routes) {
    if (route.channel !== undefined) result = Math.max(result, route.channel + 1)
    if (route.channelRight !== undefined) result = Math.max(result, route.channelRight + 1)
  }
  return result || undefined
}
export function outputChannels(route: ChannelChoice, count: number) {
  if (Array.isArray(route)) return route
  if (route !== undefined) return [route]
  return count > 1 ? [0, 1] : [0]
}

export function inputBank(count: number, mode: 'mono' | 'stereo') {
  const routes: ChannelChoice[] = []
  for (let i = 0; i < count;) {
    if (mode === 'mono' || i === count - 1) {
      routes.push(i)
      i++
    } else {
      routes.push(i === 0 ? undefined : [i, i + 1])
      i += 2
    }
  }
  return routes
}

/** Match the clip's mono/pair semantics without allocating arrays on each
 * meter refresh. Never show another input when a device disappears. */
export function inputLevel(
  choice: ChannelChoice,
  side: number,
  count: number,
  peaks: ArrayLike<number> | undefined,
) {
  const ch = Array.isArray(choice) ? choice[side] : (choice ?? (count > 1 ? side : 0))
  if (ch >= count || !peaks) return 0
  return peaks[ch] ?? 0
}
export function inputLabel(choice: ChannelChoice, count: number) {
  if (Array.isArray(choice)) return choice[0] + 1 + '+' + (choice[1] + 1)
  return choice === undefined ? (count > 1 ? '1+2' : '1') : String(choice + 1)
}
