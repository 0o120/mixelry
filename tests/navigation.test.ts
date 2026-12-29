import test from 'node:test'
import assert from 'node:assert/strict'
import { commit, newProject, head } from '../src/domain'
import { resumeHead, savePointer } from '../src/storage/navigation'

test('saved Undo and Redo recover only when every referenced revision is already part of the current history', () => {
  const a = newProject()
  const b = commit(a, { ...head(a).song, name: 'One' }, 'Rename')
  const c = commit(b, { ...head(b).song, name: 'Two' }, 'Rename again')
  const undo = { ...c, head: b.head },
    twice = { ...c, head: a.head }
  const pending = savePointer(undo, c)
  assert.equal(resumeHead(c, pending).head, b.head)
  assert.equal(resumeHead(undo, pending), undo)
  assert.equal(resumeHead(twice, pending), twice)
  const redo = savePointer(c, twice, undo)
  assert.equal(resumeHead(undo, redo).head, c.head)
  assert.equal(resumeHead(twice, redo).head, c.head)
  assert.equal(savePointer(c, b).move, undefined)
  assert.equal(savePointer(undo, c, b).move, undefined)
  assert.equal(savePointer({ ...c, assets: { ...c.assets } }, c).move, undefined)
  const newer = commit(c, { ...head(c).song, name: 'Another tab' }, 'New edit')
  assert.equal(resumeHead(newer, pending), newer)
  assert.equal(resumeHead(c, { ...pending, head: 'absent' }), c)
  assert.equal(resumeHead(c, { ...pending, move: { ...pending.move!, newest: 'elsewhere' } }), c)
  assert.equal(resumeHead(c, { ...pending, id: 'other' }), c)
  assert.equal(resumeHead(c, { ...pending, move: undefined }), c)
  assert.equal(JSON.stringify(pending).includes('Rename'), false)
})
