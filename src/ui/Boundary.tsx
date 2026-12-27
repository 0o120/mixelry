import { Component, useEffect, useSyncExternalStore, type ReactNode } from 'react'
import { AlertTriangle } from 'lucide-react'
import { message } from '../studio'
import { Btn, Dialog, type Props } from './common'

type Surface = 'editor' | 'dialog' | 'inspector' | 'library' | 'studio'
type Scope = Props & { area: Surface; children: ReactNode }
type Failure = { error?: string }

/** Keep the transport and take writer mounted if an optional editor fails.
 * In particular, a missing lazy module must not force a reload mid-take. */
export class Boundary extends Component<Scope, Failure> {
  state: Failure = {}
  static getDerivedStateFromError(error: unknown) {
    return { error: message(error) || 'This part of the studio did not finish loading.' }
  }
  render() {
    const { area, u, children } = this.props
    if (!this.state.error) return children
    if (area === 'studio')
      return <Rescue u={u} error={this.state.error} reset={() => this.setState({ error: undefined })} />
    const detail = (
      <details>
        <summary>Technical details</summary>
        <p>{this.state.error}</p>
      </details>
    )
    if (area === 'dialog')
      return (
        <Dialog u={u} title="Panel unavailable">
          <p role="alert">
            This panel could not open. Close it to return to your session. Check the connection or reload
            after saving a portable copy.
          </p>
          {detail}
        </Dialog>
      )
    return (
      <div className="unavailable stack" role="alert">
        <strong>Could not open the {area}</strong>
        <p>You can continue the session. Check the connection or reload after saving.</p>
        <Btn
          title={'Dismiss unavailable ' + area}
          onClick={() => {
            if (area === 'editor') u.dock = undefined
            if (area === 'inspector') u.inspector = false
            if (area === 'library') u.sidebar = undefined
            u.notify()
          }}
        >
          Back to the timeline
        </Btn>
        {detail}
      </div>
    )
  }
}

function Rescue({ u, error, reset }: Props & { error: string; reset: () => void }) {
  useSyncExternalStore(u.subscribe, u.snapshot)
  const busy = u.capture.busy || u.midi.recording || u.live.recording
  useEffect(() => {
    u.cancel()
    u.stop()
    u.midi.panic()
    if (u.audition) u.compare()
  }, [u])
  useEffect(() => {
    if (!busy) u.capture.disarmAll()
  }, [u, busy])
  const disabled = busy || !!u.job || u.booting
  return (
    <main className="rescue">
      <section className="stack">
        <AlertTriangle />
        <h1>Keep your session open</h1>
        <p role="alert">
          The studio could not draw this view. Before reloading, download the current project with its history
          and check that the file arrived.
        </p>
        <p>{busy ? 'Finishing the take…' : u.files.status}</p>
        {u.capture.incomplete && (
          <p className="hot">The recording was interrupted. Open Recovery after returning to the timeline.</p>
        )}
        {u.files.missing.length > 0 && (
          <p>Some media is missing. Restore the timeline to locate the originals.</p>
        )}
        <div className="flex wrap">
          <Btn
            title="Rescue full project"
            className="primary"
            disabled={disabled || !!u.files.missing.length}
            onClick={() => void u.files.portable(true)}
          >
            Download full project
          </Btn>
          <Btn
            title="Return to timeline"
            disabled={disabled}
            onClick={() => {
              u.inspector = false
              u.sidebar = undefined
              u.dock = undefined
              u.open()
              u.selected = []
              u.noteSelection = []
              u.fit({ start: 0, end: 480000 })
              reset()
            }}
          >
            Return to timeline
          </Btn>
        </div>
        {u.job && (
          <div className="flex">
            <span>{u.job.name}</span>
            {!u.job.finalizing && (
              <Btn title="Cancel" onClick={() => u.job?.controller.abort()}>
                Cancel
              </Btn>
            )}
          </div>
        )}
        {u.toast && <p role="status">{u.toast.text}</p>}
        <details>
          <summary>Technical details</summary>
          <p>{error}</p>
        </details>
      </section>
    </main>
  )
}
