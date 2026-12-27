import { createRoot } from 'react-dom/client'
import { lazy, Suspense, useEffect, useSyncExternalStore } from 'react'
import { AlertTriangle, LoaderCircle, X } from 'lucide-react'
import { Studio } from './studio'
import { Boundary } from './ui/Boundary'
import { Timeline } from './ui/Timeline'
import { Titlebar, TransportBar, Status } from './ui/Transport'
import { Btn, type Props } from './ui/common'
import { Shelf } from './ui/Shelf'
import { Workspace, Inspector } from './ui/Workspace'
const Panels = lazy(async () => ({ default: (await import('./ui/Panels')).Panels }))
import { installKeys } from './commands'
import { installWheel } from './ui/wheel'
import './style.css'

function App({ u }: Props) {
  useSyncExternalStore(u.subscribe, u.snapshot)
  useEffect(() => installWheel(u), [u])
  useEffect(() => installKeys(u), [u])
  useEffect(() => {
    const media = window.matchMedia('(max-width: 960px)')
    const resize = () => u.syncWidth(media.matches)
    resize()
    media.addEventListener('change', resize)
    return () => media.removeEventListener('change', resize)
  }, [u])
  useEffect(() => {
    document.title = u.song.name + ' · mixelry'
  }, [u.song.name])
  return (
    <div
      className="app"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        void u.files.import(Array.from(e.dataTransfer.files))
      }}
    >
      <input
        ref={(el) => {
          u.files.fileInput = el ?? undefined
        }}
        aria-label="Choose audio or project files"
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? [])
          e.currentTarget.value = ''
          void u.files.import(files)
        }}
      />
      <Titlebar u={u} />
      <TransportBar u={u} />
      <main>
        {u.compact && (u.sidebar || u.inspector) && (
          <button className="dismiss-overlay" aria-label="Close side panel" onClick={u.closeOverlay} />
        )}
        {u.sidebar && (
          <Boundary u={u} area="library">
            <Shelf u={u} />
          </Boundary>
        )}
        <div className="center">
          <Timeline u={u} />
          <Workspace u={u} />
        </div>
        {u.inspector && (
          <Boundary u={u} area="inspector">
            <Inspector u={u} />
          </Boundary>
        )}
      </main>
      <Status u={u} />
      {(u.panel || u.contextMenu) && (
        <Boundary u={u} area="dialog" key={u.panel ?? 'menu'}>
          <Suspense
            fallback={
              <div className="busy">
                <div>Opening…</div>
              </div>
            }
          >
            <Panels u={u} />
          </Suspense>
        </Boundary>
      )}
      {u.toast?.alert && (
        <div className="toast warning" role="alert">
          <AlertTriangle />
          <span>{u.toast.text}</span>
          <Btn
            title="Dismiss"
            onClick={() => {
              u.toast = undefined
              u.notify()
            }}
          >
            <X />
          </Btn>
        </div>
      )}
      {(u.job || u.booting) && (
        <div className="busy">
          <div>
            <LoaderCircle className="spin" />
            <span>{u.job?.name ?? 'Opening studio'}</span>
            {u.job && (
              <>
                <progress max={1} value={u.job.progress || undefined} />
                {!u.job.finalizing && (
                  <Btn title="Cancel" onClick={() => u.job?.controller.abort()}>
                    Cancel
                  </Btn>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

const studio = new Studio()
createRoot(document.getElementById('root')!).render(
  <Boundary u={studio} area="studio">
    <App u={studio} />
  </Boundary>,
)
void studio.files.start()

import './panels.css'
import './piano.css'
import './mixer.css'

if (import.meta.env.MODE === 'probe')
  void import('../tests/probe').then((m) => m.attachProbe(studio.transport))
import './responsive.css'
