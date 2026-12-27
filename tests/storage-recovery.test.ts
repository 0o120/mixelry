import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mediaKey, storedAddress, storedBytes } from '../src/storage/mediaStore'
import { restoreRetained, searchRetained } from '../src/storage'
import { MAX_PAYLOAD } from '../src/storage/validate'
import { checkStart, type TakeStart } from '../src/storage/takes'

test('browser recovery accepts only canonical generated media names and the current registry layout', async () => {
  const key = 'e1baee33-17d6-4718-abe1-5e92f9231578'
  const id = 'a'.repeat(64)
  const address = { id, key, mode: 'idb' as const, size: 1024, created: Date.now() }
  assert.ok(mediaKey(key))
  assert.ok(storedAddress(address, id))
  assert.ok(storedAddress({ ...address, mode: 'opfs' }, id))
  assert.equal(storedAddress({ ...address }, 'b'.repeat(64)), false)
  for (const name of [
    '../' + key,
    '/' + key,
    key + '/source',
    key.toUpperCase(),
    key + '\n',
    'sample.wav',
    key.replace('-4718-', '-7718-'),
    key.replace('-abe1-', '-2be1-'),
  ]) {
    assert.equal(mediaKey(name), false)
    assert.equal(storedAddress({ ...address, key: name }, id), false)
    await assert.rejects(storedBytes({ ...address, key: name }), /stored media address/)
  }
  for (const invalid of [
    null,
    [],
    {},
    false,
    { ...address, size: 0 },
    { ...address, size: MAX_PAYLOAD + 1 },
    { ...address, created: NaN },
    { ...address, mode: 'other' },
    { ...address, extra: 'future' },
    Object.assign(Object.create({ id }), { key, mode: 'idb', size: 1, created: 0, extra: true }),
  ]) {
    assert.equal(storedAddress(invalid, id), false)
  }
})

test('cancelled retained media operations acquire no writer or database handle', async () => {
  const controller = new AbortController()
  controller.abort()
  const signal = controller.signal
  await assert.rejects(searchRetained('fixture', [], { signal }), { name: 'AbortError' })
  await assert.rejects(
    restoreRetained(
      { projectId: 'fixture', generation: '', matches: [], checked: 0, unreadable: 0 },
      { signal },
    ),
    { name: 'AbortError' },
  )
})

test('recording journal routes require available native channels and an explicit distinct stereo pair', () => {
  const take = (channels: number, channel?: number, channelRight?: number): TakeStart => ({
    projectId: 'session',
    trackId: 'input',
    name: 'Probe.wav',
    start: 0,
    rate: 48000,
    channels,
    placement: { offset: 0, routes: [{ id: 'input', channel, channelRight }] },
  })
  for (const valid of [take(1), take(1, 0), take(2, 1, 0), take(4, 3, 1), take(32, 0, 31)]) checkStart(valid)
  for (const invalid of [
    take(1, 1),
    take(1, 0, 1),
    take(4, 4, 1),
    take(4, undefined, 2),
    take(4, 1, 1),
    take(4, 2, 4),
    take(4, -1, 1),
    take(4, 1, -1),
    take(4, 2, 1.5),
    take(4, NaN, 0),
    take(32, 31, 32),
  ]) {
    assert.throws(() => checkStart(invalid), /take channel route/)
  }
})
