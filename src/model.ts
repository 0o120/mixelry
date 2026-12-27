/** All arrangement times are integer 48 kHz frames in half-open intervals.
 * Source offsets are native frames (fractional after cuts). Musical times use PPQ. */
export const RATE = 48000
export const PPQ = 960
export type ID = string
export type Range = { start: number; end: number }
export type Tempo = { tick: number; bpm: number; ramp?: boolean; endBpm?: number }
export type Meter = {
  tick: number
  beats: number
  unit: number
  smfClocks?: number
  smfThirtySeconds?: number
}
export type Marker = {
  id: ID
  name: string
  frame: number
  end?: number
  color?: string
  trackIds?: ID[]
  smfCue?: boolean
}
/** SMF order hints retain otherwise ambiguous event order at a shared tick.
 * smfZero stores the editable positive duration assigned to an instantaneous event. */
export type Note = {
  id: ID
  tick: number
  duration: number
  pitch: number
  velocity: number
  channel?: number
  probability?: number
  releaseVelocity?: number
  smfOn?: number
  smfOff?: number
  smfZero?: number
  smfOffAsOn?: boolean
}
export type Controller = { tick: number; channel: number; cc: number; value: number; smfOrder?: number }
export type Point = { frame: number; value: number; curve: number; phaseStart?: number; phaseEnd?: number }
export type Modulation = {
  source: 'cc' | 'follower' | 'notes'
  trackId: string
  depth: number
  channel?: number
  cc?: number
  attack?: number
  release?: number
  bipolar?: boolean
}
export type Lane = {
  param: string
  points: Point[]
  disabled?: boolean
  mod?: Modulation
  lfo?: { shape: 'sine' | 'triangle' | 'square' | 'saw'; depth: number; periodTicks: number; phase?: number }
}
export type Vca = {
  id: string
  name: string
  gainDb: number
  members: string[]
  automation: Lane[]
  muted?: boolean
}
export type Cell = {
  id: string
  trackId: string
  clips: Clip[]
  mode: 'toggle' | 'gate' | 'once'
  loop: boolean
  follow?: 'next' | 'stop'
  cycles: number
  gainDb: number
  mapping?: number
}
export type Scene = { id: string; name: string; cells: Cell[]; mapping?: number }
export type LiveSet = { id: string; name: string; scenes: Scene[] }
export type Entry = {
  assetId: string
  favorite?: boolean
  rating?: number
  tags?: string[]
  collection?: string
  bpm?: number
  key?: number
  license?: string
}
export type Macro = { id: string; name: string; value: number; targets: { param: string; amount: number }[] }
export type Effect = {
  stateVersion?: number
  locked?: boolean
  id: ID
  type: string
  enabled: boolean
  params: Record<string, number>
  wet?: number
  sidechain?: ID
  assetId?: ID
  parallel?: string
  safeBypass?: boolean
}
export type Send = { to: ID; db: number; pre: boolean }
export type Zone = {
  channel?: number
  channelRight?: number
  tune?: number
  pan?: number
  assetId: ID
  root: number
  low: number
  high: number
  minVelocity?: number
  maxVelocity?: number
  offset?: number
  end?: number
  loopStart?: number
  loopEnd?: number
  group?: number
  gainDb?: number
  roundRobin?: number
}
export type Instrument = {
  stateVersion?: number
  type: string
  params: Record<string, number>
  assetId?: ID
  outputs?: Record<string, ID>
  layers?: Instrument[]
  zones?: Zone[]
}
export type CommonClip = {
  id: ID
  name: string
  start: number
  length: number
  fadeIn: number
  fadeOut: number
  gainDb: number
  muted?: boolean
  color?: string
  startTick?: number
  lengthTicks?: number
  group?: ID
  automation?: Lane[]
  fadeRange?: { inStart: number; inEnd: number; outStart: number; outEnd: number }
  fadeShape?: 'linear' | 'power' | 'smooth'
}
export type StretchSource = {
  assetId: ID
  rendered: ID
  renderedLength: number
  /** Native phase of the printed window after extending a fractional cut. */
  renderOffset?: number
  length: number
  offset: number
  speed: number
  warp?: { frame: number; source: number }[]
}
export type AudioClip = CommonClip & {
  kind: 'audio'
  stretchSource?: StretchSource
  picture?: import('./media/video/types').PictureStyle
  assetId: ID
  offset: number
  speed: number
  reverse?: boolean
  hits?: number[]
  take?: { group: ID; index: number; rating: number }
  channel?: number
  channelRight?: number
  warp?: { frame: number; source: number }[]
}
/** Hidden events use ticks relative to the untrimmed part. Cut notes keep
 * only their original timing. A live note with that ID owns the payload. */
export type MidiHidden = {
  notes?: { index: number; note: Note }[]
  controllers?: { index: number; event: Controller }[]
  cuts?: { id: ID; tick: number; duration: number }[]
}
export type MidiWindow = { before: number; after: number; active?: MidiHidden }
export type Pattern = { name: string; notes: Note[]; controllers: Controller[]; midiHidden?: MidiHidden }
export type MidiClip = CommonClip & {
  midiWindow?: MidiWindow
  patternName?: string
  variations?: Pattern[]
  kind: 'midi'
  startTick: number
  lengthTicks: number
  notes: Note[]
  controllers: Controller[]
}
export type Clip = AudioClip | MidiClip
export type Frozen = {
  kind: 'audio' | 'instrument'
  clips: Clip[]
  instrument?: Instrument
  effects: Effect[]
  automation: Lane[]
  trimDb?: number
  polarity?: boolean
}
export type MidiInput = {
  trackId: string
  transpose: number
  velocity: number
  channel?: number
  generator?: {
    mode: 'up' | 'down' | 'bounce' | 'echo' | 'chord'
    stepTicks?: number
    gate?: number
    octaves?: number
    repeats?: number
    decay?: number
    intervals?: number[]
  }
}
export type Playlist = { id: string; name: string; clips: Clip[] }
export type Track = {
  playlistId?: string
  playlistName?: string
  playlists?: Playlist[]
  id: ID
  name: string
  kind: 'audio' | 'instrument' | 'bus' | 'return' | 'master'
  color: string
  clips: Clip[]
  effects: Effect[]
  sends: Send[]
  automation: Lane[]
  gainDb: number
  pan: number
  muted: boolean
  solo: boolean
  soloSafe?: boolean
  panMode?: 'balance' | 'dual' | 'mono'
  panRight?: number
  panLaw?: 0 | -3 | -4.5 | -6
  output: ID
  instrument?: Instrument
  polarity?: boolean
  width?: number
  trimDb?: number
  midiInput?: MidiInput
  locked?: boolean
  hidden?: boolean
  height?: number
  notes?: string
  group?: ID
  frozen?: Frozen
  faderGroup?: string
  folder?: string
  icon?: string
  macros?: Macro[]
}
export type CueMix = { gainDb: number; click?: boolean; tracks: Record<string, { db: number; pre: boolean }> }
export type Reference = { id: ID; assetId: ID; start: number; offset: number; gainDb: number }
export type Song = {
  smf?: { division: number; offset?: number[]; endTick?: number }
  collapsedFolders?: string[]
  references?: Reference[]
  cue?: CueMix
  collection?: Entry[]
  clickSettings?: { accent: number; level: number; highHz: number; lowHz: number; subdivisions: number }
  loopFade?: number
  liveSets?: LiveSet[]
  vcas?: Vca[]
  picture?: import('./media/video/types').PictureClip[]
  pictureRate?: number
  name: string
  rate: number
  tempo: Tempo[]
  keys?: { tick: number; fifths: number; minor: boolean }[]
  meters: Meter[]
  markers: Marker[]
  tracks: Track[]
  master: Track
  loop: Range
  loopEnabled: boolean
  notes: string
}
export type PCM = { rate: number; channels: Float32Array[]; stream?: import('./media/types').StreamSource }
export type Sources = Record<ID, PCM>
export type Asset = {
  id: ID
  name: string
  rate: number
  frames: number
  channels: number
  codec: string
  size: number
  bits?: number
  metadata?: Record<string, string>
  incomplete?: boolean
}
export type MediaFile = { asset: Asset; blob: Blob; pcm: PCM; paging?: import('./media/residency').PcmPaging }
export type Revision = {
  id: ID
  parent: ID | null
  label: string
  time: number
  song: Song
  branch: string
  snapshot?: string
  note?: string
  tags?: string[]
}
export type Project = {
  schema: 1
  id: ID
  head: ID
  revisions: Revision[]
  assets: Record<ID, Asset>
}
export type Library = Map<ID, MediaFile>
export type Blobs = Map<ID, Blob>
export type Progress = (fraction: number) => void
export type Job = { progress?: Progress; signal?: AbortSignal }
