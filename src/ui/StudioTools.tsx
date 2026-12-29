import { useRef, useState } from 'react'
import {
  AudioLines,
  AudioWaveform,
  Blocks,
  BookOpen,
  ChevronRight,
  Clapperboard,
  Command,
  Disc3,
  Drum,
  FileAudio,
  Files,
  Film,
  FolderInput,
  GitBranch,
  Headphones,
  Keyboard,
  ListMusic,
  ListRestart,
  Mic,
  Music,
  PanelsTopLeft,
  Piano,
  Radio,
  Search,
  SlidersHorizontal,
  Split,
  SquareStack,
  Volume2,
  type LucideIcon,
} from 'lucide-react'
import type { Panel, Studio } from '../studio'
import { Btn, Dialog, type Props } from './common'
import './studio-tools.css'

const categories = ['Record and edit', 'Music and MIDI', 'Mix and deliver', 'Picture', 'Live'] as const
type Group = (typeof categories)[number]
type Tool = {
  name: string
  hint: string
  group: Group
  keywords?: string
  icon: LucideIcon
  open: Panel | 'drums' | 'takes' | 'scenes' | 'vocal-notes'
}
const items: Tool[] = [
  {
    group: categories[0],
    name: 'Separate source',
    hint: 'Preview vocals, drums, bass or accompaniment from a mixed clip.',
    keywords: 'stems split isolate music AI model Spleeter download',
    icon: Split,
    open: 'separation',
  },
  {
    group: categories[0],
    name: 'Vocal studio',
    hint: 'Tune a voice live, detect a key and compare the result on a track.',
    keywords: 'auto tune autotune vocals retune pitch correction natural hard headphones microphone',
    icon: Mic,
    open: 'vocal',
  },
  {
    group: categories[0],
    name: 'Backing vocals',
    hint: 'Create harmonies and doubles or align a second vocal take.',
    keywords: 'chorus backing vocals harmony alignment timing',
    icon: AudioLines,
    open: 'backing',
  },
  {
    group: categories[0],
    name: 'Vocal note editor',
    hint: 'Inspect individual notes and correct their pitch on a recording.',
    keywords: 'manual pitch tuning vibrato note timing',
    icon: AudioWaveform,
    open: 'vocal-notes',
  },
  {
    group: categories[0],
    name: 'Take lanes',
    hint: 'Swipe phrases across a loop recording and linked microphones.',
    keywords: 'comp performance passes',
    icon: SquareStack,
    open: 'takes',
  },
  {
    group: categories[0],
    name: 'Drum timing',
    hint: 'Review transients and move hits across a whole kit.',
    keywords: 'group guides attack align quantize phase',
    icon: Drum,
    open: 'drums',
  },
  {
    group: categories[0],
    name: 'Alternate arrangements',
    hint: 'Try a different ending, compare and promote a version.',
    keywords: 'parts sections scratch pad',
    icon: GitBranch,
    open: 'arrangements',
  },
  {
    group: categories[0],
    name: 'Command sequences',
    hint: 'Run several edits from one shortcut and undo them together.',
    keywords: 'macro automation keys',
    icon: Command,
    open: 'sequences',
  },
  {
    group: categories[0],
    name: 'Recording input',
    hint: 'Set up a microphone, channel routing and punch recording.',
    keywords: 'multitrack monitor click',
    icon: Mic,
    open: 'input',
  },
  {
    group: categories[1],
    name: 'Keep last phrase',
    hint: 'Recover a MIDI idea you played before pressing Record.',
    keywords: 'retrospective capture history',
    icon: ListRestart,
    open: 'phrase',
  },
  {
    group: categories[1],
    name: 'Chords and harmony',
    hint: 'Guide bass and keyboard parts from a chord lane.',
    icon: Music,
    open: 'harmony',
  },
  {
    group: categories[1],
    name: 'Grooves and note chain',
    hint: 'Shape timing, velocity and generated notes without losing the input.',
    keywords: 'quantize swing humanize transpose patterns',
    icon: AudioWaveform,
    open: 'groove',
  },
  {
    group: categories[1],
    name: 'Articulations',
    hint: 'Assign techniques to notes and map them to instruments.',
    keywords: 'keyswitch expressions library orchestral',
    icon: Piano,
    open: 'articulations',
  },
  {
    group: categories[1],
    name: 'WebCLAP plug-ins',
    hint: 'Render an audio effect or play a MIDI part through a browser instrument.',
    keywords: 'wclap wasm plugin host processor effect VST download',
    icon: Blocks,
    open: 'webclap',
  },
  {
    group: categories[1],
    name: 'Windows VST3 lab',
    hint: 'Experimental Open Utility prints with the separate local developer kit.',
    keywords: 'Windows x64 host compatibility test',
    icon: Blocks,
    open: 'vst3',
  },
  {
    group: categories[1],
    name: 'Playable instrument patch',
    hint: 'Save a reusable instrument, its effects and macro controls.',
    keywords: 'rack mxpatch sampler',
    icon: Blocks,
    open: 'patch',
  },
  {
    group: categories[1],
    name: 'MIDI devices',
    hint: 'Manage ports, keyboard input and controller mappings.',
    keywords: 'learn clock',
    icon: Keyboard,
    open: 'midi',
  },
  {
    group: categories[2],
    name: 'Mixer snapshots',
    hint: 'Copy a balance to another passage with adjustable ramps.',
    keywords: 'automation punch capture',
    icon: SlidersHorizontal,
    open: 'snapshots',
  },
  {
    group: categories[2],
    name: 'Cue mix',
    hint: 'Set independent headphone balances for two performers.',
    keywords: 'monitor outputs tracking',
    icon: Headphones,
    open: 'cue',
  },
  {
    group: categories[2],
    name: 'Batch export',
    hint: 'Queue stems and game assets, then verify a previous delivery.',
    keywords: 'matrix ZIP WAV variants loop',
    icon: Files,
    open: 'batch',
  },
  {
    group: categories[2],
    name: 'Album mastering',
    hint: 'Sequence approved mixes, review updates and deliver gapless files.',
    keywords: 'loudness cue CD release',
    icon: Disc3,
    open: 'release',
  },
  {
    group: categories[2],
    name: 'Spatial audio',
    hint: 'Map channels and objects, check a stereo fold and export a bed.',
    keywords: 'surround 5.1 7.1 ADM BW64',
    icon: Volume2,
    open: 'spatial',
  },
  {
    group: categories[2],
    name: 'Portable prints',
    hint: 'Send rendered channels with an independent editable source version.',
    keywords: 'processor compatibility missing device',
    icon: Volume2,
    open: 'portable-print',
  },
  {
    group: categories[2],
    name: 'Import tracks',
    hint: 'Bring selected channels into this mix while protecting existing edits.',
    keywords: 'session merge mixelry',
    icon: FolderInput,
    open: 'transfer',
  },
  {
    group: categories[2],
    name: 'DAWproject exchange',
    hint: 'Transfer an editable session and review format limitations.',
    keywords: 'cross daw interoperable export import',
    icon: PanelsTopLeft,
    open: 'dawproject',
  },
  {
    group: categories[3],
    name: 'Dialogue and effects',
    hint: 'Rehearse lines, choose recorded takes and spot effects to frames.',
    keywords: 'ADR replacement cue sheet streamer actors',
    icon: Clapperboard,
    open: 'adr',
  },
  {
    group: categories[3],
    name: 'Picture changes',
    hint: 'Compare two EDLs and audition the proposed recut on a new branch.',
    keywords: 'reconform CMX 3600',
    icon: Film,
    open: 'conform',
  },
  {
    group: categories[3],
    name: 'Import AAF audio',
    hint: 'Resolve embedded or linked media and review its placement.',
    keywords: 'editor sequence tracks timecode',
    icon: FileAudio,
    open: 'aaf',
  },
  {
    group: categories[4],
    name: 'Performance',
    hint: 'Launch scenes, set weighted follow actions and capture the result.',
    keywords: 'conditional clips grid pads',
    icon: Radio,
    open: 'scenes',
  },
  {
    group: categories[4],
    name: 'Show setlist',
    hint: 'Prepare backing tracks, live patches, holds and cue changes.',
    keywords: 'stage rehearsal schedule',
    icon: ListMusic,
    open: 'show',
  },
]

function requirement(u: Studio, tool: Tool) {
  if (tool.open === 'vocal-notes' && u.sourceClip?.kind !== 'audio') return 'Select a vocal clip.'
  if (tool.open === 'takes' || tool.open === 'drums' || tool.open === 'separation') {
    const c = u.sourceClip
    if (!c || c.kind !== 'audio' || (tool.open === 'separation' && u.selected.length > 1))
      return tool.open === 'takes' ? 'Select a loop take.' : 'Select an audio clip.'
    if (tool.open === 'takes' && !c.take) return 'Select a loop take.'
    if (u.track?.locked && tool.open !== 'separation') return 'Unlock the selected track.'
  }
  return ''
}

export function StudioTools({ u }: Props) {
  const [group, choose] = useState<Group>('Record and edit')
  const [query, search] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const shown = items.filter((t) =>
    terms.length
      ? terms.every((w) => [t.group, t.keywords, t.name, t.hint].join(' ').toLowerCase().includes(w))
      : t.group === group,
  )
  if (terms.length) {
    // Prefer a tool's name to an incidental mention in its description.
    const score = (tool: Tool) => {
      const name = tool.name.toLowerCase()
      if (name === terms.join(' ')) return 1000
      return terms.reduce(
        (n, term) =>
          n +
          (name.startsWith(term)
            ? 100
            : name.includes(term)
              ? 60
              : tool.keywords?.toLowerCase().includes(term)
                ? 20
                : 0),
        0,
      )
    }
    shown.sort((a, b) => score(b) - score(a))
  }
  function launch(t: Tool) {
    if (requirement(u, t)) return
    if (t.open === 'vocal-notes') return u.openPitch()
    if (t.open === 'takes' || t.open === 'scenes' || t.open === 'drums') {
      u.focusSource()
      u.open()
      u.pitchRequest = false
      u.drumRequest = t.open === 'drums'
      u.dock = t.open === 'takes' ? 'edit' : t.open === 'scenes' ? 'performance' : 'analysis'
      u.dockHeight = Math.max(395, u.dockHeight)
      u.dockSession++
      u.notify()
    } else u.open(t.open)
  }
  return (
    <Dialog
      u={u}
      title="Studio tools"
      wide
      footer={
        <div className="tools-footer">
          <Btn title="Studio guide" onClick={() => u.open('help')}>
            <BookOpen />
            Studio guide
          </Btn>
          <Btn title="Command palette" onClick={() => u.open('palette')}>
            <Keyboard />
            Command palette
          </Btn>
        </div>
      }
    >
      <label className="search tools-search">
        <Search />
        <input
          data-dialog-focus=""
          aria-label="Find a tool"
          type="search"
          ref={searchRef}
          value={query}
          placeholder="Search tools, such as stems, harmony or AAF"
          onChange={(e) => {
            search(e.target.value)
            if (list.current) list.current.scrollTop = 0
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              const item = shown[0]
              if (item && !requirement(u, item)) {
                e.preventDefault()
                launch(item)
              }
            } else if (e.key === 'ArrowDown') {
              e.preventDefault()
              list.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus()
            }
          }}
        />
      </label>
      <div className="tool-browser">
        <div role="group" aria-label="Workflow categories" className="tool-groups">
          {categories.map((label) => (
            <button
              type="button"
              key={label}
              aria-pressed={!terms.length && group === label}
              onClick={() => {
                choose(label)
                search('')
                if (list.current) list.current.scrollTop = 0
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div
          role="group"
          aria-label="Tools"
          ref={list}
          className="tool-choices"
          onKeyDown={(e) => {
            if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
            e.preventDefault()
            const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')]
            const next = buttons.indexOf(e.target as HTMLButtonElement) + (e.key === 'ArrowUp' ? -1 : 1)
            if (next < 0) searchRef.current?.focus()
            else buttons[next]?.focus()
          }}
        >
          {!shown.length && <p role="status">No matching tools. Try a shorter search.</p>}
          {shown.map((t) => {
            const Icon = t.icon
            const missing = requirement(u, t)
            return (
              <button type="button" key={t.name} disabled={!!missing} onClick={() => launch(t)}>
                <Icon aria-hidden="true" />
                <span>
                  <strong>{t.name}</strong>
                  <small>
                    {t.hint}
                    {missing && <em> {missing}</em>}
                  </small>
                </span>
                <ChevronRight aria-hidden="true" />
              </button>
            )
          })}
        </div>
      </div>
      {!!terms.length && shown[0] && requirement(u, shown[0]) && (
        <small className="tool-hint">
          <AudioLines /> {requirement(u, shown[0])} You can return to the timeline with Escape.
        </small>
      )}
    </Dialog>
  )
}
