import { preference, remember } from './preferences'

export const defaults = {
  play: 'Space',
  record: 'R',
  rewind: 'Home',
  end: 'End',
  loop: 'L',
  click: 'M',
  panic: 'Ctrl+Shift+M',
  back: 'J',
  forward: 'K',
  fineBack: 'Shift+J',
  fineForward: 'Shift+K',
  tempoLane: 'Shift+T',
  range: 'Shift+G',
  grid: 'G',
  toggleSnap: 'Alt+G',
  measureSnap: '1',
  halfSnap: '2',
  quarterSnap: '3',
  eighthSnap: '4',
  sixteenthSnap: '5',
  snap32: '6',
  snap64: '7',
  snapOff: '`',
  playRange: 'Shift+Space',
  marker: 'Ctrl+/',
  playNextMarker: 'Ctrl+Space',
  playPrevMarker: 'Ctrl+Shift+Space',
  caretBack: 'Ctrl+ArrowLeft',
  caretAhead: 'Ctrl+ArrowRight',
  caretFineBack: 'Ctrl+Shift+ArrowLeft',
  caretFineAhead: 'Ctrl+Shift+ArrowRight',
  rowUp: 'ArrowUp',
  rowDown: 'ArrowDown',
  allTrack: 'Ctrl+Shift+A',
  arm: 'Ctrl+B',
  mute: 'Ctrl+M',
  solo: 'Shift+S',
  gridEarlier: 'Shift+ArrowLeft',
  gridLater: 'Shift+ArrowRight',
  undo: 'Ctrl+Z',
  redo: 'Ctrl+Shift+Z',
  save: 'Ctrl+S',
  open: 'Ctrl+O',
  new: 'Ctrl+Alt+N',
  versions: 'Ctrl+Shift+H',
  export: 'Ctrl+Shift+E',
  copy: 'Ctrl+C',
  cut: 'Ctrl+X',
  paste: 'Ctrl+V',
  all: 'Ctrl+A',
  split: 'S',
  stretch: 'Shift+E',
  join: 'Ctrl+J',
  duplicate: 'Ctrl+D',
  duplicateLink: 'Ctrl+Shift+D',
  crossfade: 'X',
  muteclip: 'Shift+M',
  earlier: 'ArrowLeft',
  later: 'ArrowRight',
  delete: 'Delete',
  edit: 'E',
  flatten: 'Ctrl+Shift+J',
  inspect: 'I',
  audio: 'Ctrl+Alt+A',
  synth: 'Ctrl+Alt+I',
  zoomIn: '=',
  zoomOut: '-',
  sampleZoom: 'Shift+F',
  fit: 'F',
  mixer: 'Ctrl+Alt+M',
  automation: 'A',
  piano: 'P',
  palette: 'Ctrl+K',
} as const
export type DefaultAction = keyof typeof defaults
export const bindings = preference<Record<string, string>>('keymap', {}, (map) =>
  Object.values(map).every((v) => typeof v === 'string' && v.length <= 100),
)
export function shortcut(cmd: { id: string; shortcut?: string }) {
  if (Object.hasOwn(bindings, cmd.id)) return bindings[cmd.id]
  // A saved custom key wins when an upgrade introduces a new default.
  return cmd.shortcut && !Object.values(bindings).includes(cmd.shortcut) ? cmd.shortcut : ''
}
export function setBinding(id: string, key: string) {
  bindings[id] = key
  remember('keymap', bindings)
}

export function keyFor(id: DefaultAction) {
  return shortcut({ id, shortcut: defaults[id] })
}
export function keyLabel(id: DefaultAction) {
  const key = keyFor(id)
  return key.replace(/\+(?!$)/g, ' ')
}
export function ariaShortcut(id: DefaultAction) {
  const key = keyFor(id)
  return key ? key.replace(/^Ctrl\+/, 'Control+') : undefined
}
export function hint(id: DefaultAction, verb: string) {
  const key = keyLabel(id)
  return key ? key + ' ' + verb : ''
}
