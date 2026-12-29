import type { Studio } from '../studio'

const input = new WeakMap<Studio, { file: File; links: File[] }>()

/** Only explicit user-picked files can ever become linked media. */
export function openAaf(u: Studio, file: File, links: File[] = []) {
  input.set(u, { file, links: [...links] })
  u.open('aaf')
}

export function takeAaf(u: Studio) {
  const data = input.get(u)
  input.delete(u)
  return data
}
