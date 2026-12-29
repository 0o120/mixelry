import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Keyboard, Search } from 'lucide-react'
import { bindings, commands, execute, keyName, setBinding, shortcut, type Action } from '../commands'
import { remember } from '../studio'
import { bindingIssue } from '../shortcuts'
import { Btn, Dialog, type Props } from './common'

export function ContextMenu({ u }: Props) {
  const el = useRef<HTMLDivElement>(null)
  const menu = u.contextMenu
  const choices = commands(u).filter((cmd) => cmd.scope === menu?.kind)
  useLayoutEffect(() => {
    const root = el.current
    if (!root || !menu) return
    const r = root.getBoundingClientRect()
    root.style.left = Math.max(5, Math.min(menu.x, innerWidth - r.width - 8)) + 'px'
    root.style.top = Math.max(5, Math.min(menu.y, innerHeight - r.height - 8)) + 'px'
    const trigger = document.activeElement
    root.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true })
    const close = (e: Event) => {
      if (!root.contains(e.target as Node)) {
        u.contextMenu = undefined
        u.notify()
      }
    }
    window.addEventListener('pointerdown', close, true)
    window.addEventListener('focusin', close)
    return () => {
      window.removeEventListener('pointerdown', close, true)
      window.removeEventListener('focusin', close)
      if (trigger instanceof HTMLElement && trigger.isConnected && root.contains(document.activeElement))
        trigger.focus({ preventScroll: true })
    }
  }, [u, menu])
  if (!menu) return null
  return (
    <div
      className="context-menu"
      role="menu"
      aria-label={menu.kind + ' commands'}
      ref={el}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          e.preventDefault()
          u.contextMenu = undefined
          u.notify()
          return
        }
        const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End']
        if (!keys.includes(e.key)) return
        const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
        const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
        const next =
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? buttons.length - 1
              : (at + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
        e.preventDefault()
        buttons[next]?.focus()
      }}
    >
      {choices.map((cmd) => (
        <button key={cmd.id} role="menuitem" disabled={cmd.enabled === false} onClick={() => execute(u, cmd)}>
          <span>{cmd.title}</span>
          {shortcut(cmd) && <kbd>{shortcut(cmd)}</kbd>}
        </button>
      ))}
    </div>
  )
}
export function CommandPanel({ u }: Props) {
  const [query, setQuery] = useState(''),
    [idx, setIdx] = useState(0)
  const [listening, setListening] = useState<string>()
  const [error, setError] = useState('')
  const keymap = u.panel === 'shortcuts'
  const options = commands(u).filter(
    (c) =>
      [c.title, shortcut(c), c.keywords].join(' ').toLowerCase().includes(query.trim().toLowerCase()) &&
      (keymap || c.enabled !== false),
  )
  const el = useRef<HTMLDivElement>(null)
  useEffect(() => {
    el.current?.querySelector('.highlighted')?.scrollIntoView({ block: 'nearest' })
  }, [idx])
  function activate(cmd: Action) {
    if (keymap) {
      setListening(cmd.id)
      setError('')
      return
    }
    execute(u, cmd)
  }
  return (
    <Dialog u={u} title={keymap ? 'Keyboard shortcuts' : 'Command palette'}>
      <label className="search">
        <Search />
        <input
          data-dialog-focus=""
          type="search"
          placeholder="Search commands"
          aria-label="Search commands"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setIdx(0)
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault()
              setIdx((idx + (e.key === 'ArrowUp' ? -1 : 1) + options.length) % Math.max(1, options.length))
            }
            if (e.key === 'Enter' && options[idx]) {
              e.preventDefault()
              if (keymap) (el.current?.children[idx] as HTMLElement)?.focus()
              activate(options[idx])
            }
          }}
        />
      </label>
      {keymap && (
        <p>
          Select a command and press a combination. Backspace clears the binding. Browser and system shortcuts
          may be reserved.
        </p>
      )}
      {error && (
        <p role="alert" className="hot">
          {error}
        </p>
      )}
      <div className="command-list" ref={el}>
        {options.map((cmd, i) => (
          <button
            className={idx === i ? 'highlighted' : ''}
            key={cmd.id}
            onClick={() => activate(cmd)}
            onFocus={() => setIdx(i)}
            onBlur={() => {
              if (cmd.id === listening) setListening(undefined)
            }}
            onKeyDown={(e) => {
              if (listening !== cmd.id) return
              e.preventDefault()
              e.stopPropagation()
              if (e.key === 'Escape') {
                setListening(undefined)
                return
              }
              let key = keyName(e)
              if (!key) return
              if (key === 'Backspace') key = ''
              const issue = bindingIssue(commands(u), cmd.id, key)
              if (issue) {
                setError(issue)
                return
              }
              const saved = setBinding(cmd.id, key)
              setError(saved ? '' : 'Shortcut changed for this tab. Browser storage is unavailable.')
              setListening(undefined)
              u.notify()
            }}
          >
            <span>{cmd.title}</span>
            {listening === cmd.id ? <kbd>Press keys…</kbd> : shortcut(cmd) && <kbd>{shortcut(cmd)}</kbd>}
          </button>
        ))}
        {!options.length && <p>No commands match this search.</p>}
      </div>
      <div className="flex" style={{ flexWrap: 'wrap' }}>
        <Btn title="Browse tools" onClick={() => u.open('tools')}>
          Tools
        </Btn>
        <Btn title="Command sequences" onClick={() => u.open('sequences')}>
          Command sequences
        </Btn>
        <span className="spacer" />
        {keymap ? (
          <Btn
            title="Restore default keys"
            onClick={() => {
              for (const k of Object.keys(bindings)) delete bindings[k]
              remember('keymap', {})
              setListening(undefined)
              setError('')
              u.notify()
            }}
          >
            Restore default keys
          </Btn>
        ) : (
          <Btn title="Shortcuts" onClick={() => u.open('shortcuts')}>
            <Keyboard />
            Edit keyboard shortcuts
          </Btn>
        )}
      </div>
    </Dialog>
  )
}
