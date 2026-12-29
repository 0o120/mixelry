import { useState } from 'react'
import { Activity, Keyboard, Mic, Search } from 'lucide-react'
import guide from '../../docs/GUIDE.md?raw'
import workflowGuide from '../../docs/WORKFLOWS.md?raw'
import { Btn, Dialog, type Props } from './common'

const chapters = [guide, workflowGuide]
  .flatMap((book) => book.split(/^## /m).slice(1))
  .map((text) => {
    const [title, ...lines] = text.split(/\r?\n/)
    const sections: string[][] = []
    for (const line of lines) {
      if (!line.trim()) continue
      if (line.startsWith('### ') || !sections.length) sections.push([])
      sections.at(-1)!.push(line)
    }
    return { title, sections }
  })
function prose(text: string) {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .split('**')
    .map((s, i) => (i % 2 ? <strong key={i}>{s}</strong> : s))
}
export function Help({ u }: Props) {
  const [query, setQuery] = useState(''),
    [chapter, setChapter] = useState(0)
  const search = query.toLowerCase().trim()
  const all = chapters.flatMap(({ title, sections }, i) => {
    if (!search && i !== chapter) return []
    const matching = sections
      .filter(
        (lines) =>
          !search ||
          title.toLowerCase().includes(search) ||
          lines.some((line) => line.toLowerCase().includes(search)),
      )
      .flat()
    return matching.length ? [{ title, matching }] : []
  })
  return (
    <Dialog u={u} title="Studio guide" wide>
      <div className="flex wrap">
        <label className="search">
          <Search />
          <input
            type="search"
            data-dialog-focus=""
            placeholder="Find in guide"
            value={query}
            aria-label="Find in guide"
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <select
          aria-label="Guide chapter"
          value={chapter}
          onChange={(e) => {
            setChapter(+e.target.value)
            setQuery('')
          }}
        >
          {chapters.map((s, i) => (
            <option key={s.title} value={i}>
              {s.title}
            </option>
          ))}
        </select>
      </div>
      <article className="guide" key={chapter + query}>
        {!all.length && <p role="status">No matching sections. Try another term or browse Studio tools.</p>}
        {all.map(({ title, matching }) => {
          return (
            <section key={title}>
              <h2>{title}</h2>
              {matching.map((line, i) => {
                if (line.startsWith('### ')) return <h3 key={i}>{line.slice(4)}</h3>
                if (line.startsWith('|---')) return null
                if (line.startsWith('|')) {
                  const [, action, keys] = line.split('|')
                  return (
                    <div key={i} className="between">
                      <span>{action}</span>
                      <kbd>{keys}</kbd>
                    </div>
                  )
                }
                return <p key={i}>{prose(line.replace(/^- /, ''))}</p>
              })}
            </section>
          )
        })}
      </article>
      <div className="flex wrap">
        <Btn title="Studio tools" onClick={() => u.open('tools')}>
          Studio tools
        </Btn>
        <Btn title="Recording input" onClick={() => u.open('input')}>
          <Mic />
          Recording input
        </Btn>
        <Btn title="Shortcuts" onClick={() => u.open('shortcuts')}>
          <Keyboard />
          Shortcuts
        </Btn>
        <Btn title="Diagnostics" onClick={() => u.open('diagnostics')}>
          <Activity />
          Diagnostics
        </Btn>
        <a href="./THIRD_PARTY.txt" target="_blank" rel="noopener">
          Credits
        </a>
      </div>
      <small>
        MP3 encoding uses LAME and the local fallback decoder uses mpg123. Both have LGPL terms. See Credits
        for notices and source links. The complete distribution also includes source downloads at
        sources/index.html.
      </small>
    </Dialog>
  )
}
