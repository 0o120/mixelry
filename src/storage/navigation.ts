import type { Project } from '../model'

export type Navigation = {
  id: string
  head: string
  move?: { from: string; inFlight?: string; count: number; newest: string }
}

/** Holds identifiers only. A new revision never qualifies as a cursor move.
 * Identity comparisons keep the edit hot path independent of history size. */
export function savePointer(p: Project, saved?: Project, publishing?: Project): Navigation {
  const intent: Navigation = { id: p.id, head: p.head }
  const same = (other: Project) =>
    other.id === p.id && other.revisions === p.revisions && other.assets === p.assets
  if (saved && same(saved) && (!publishing || same(publishing)) && p.revisions.length) {
    intent.move = {
      from: saved.head,
      inFlight: publishing?.head,
      count: p.revisions.length,
      newest: p.revisions[p.revisions.length - 1].id,
    }
  }
  return intent
}
/** Recover a tab's last Undo or Redo only against the exact already saved
 * history it saw. The caller must hold the write lease, check for staged
 * saves and missing files, and save the new pointer before confirming it. */
export function resumeHead(p: Project, intent?: Navigation): Project {
  const move = intent?.move
  if (
    !intent ||
    intent.id !== p.id ||
    intent.head === p.head ||
    !move ||
    move.count !== p.revisions.length ||
    move.newest !== p.revisions.at(-1)?.id ||
    (p.head !== move.from && p.head !== move.inFlight) ||
    !p.revisions.some((r) => r.id === intent.head)
  )
    return p
  return { ...p, head: intent.head }
}
