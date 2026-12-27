/** Run with npx tsx scripts/storageBrowser.ts --midi chromium firefox webkit.
 * Synthetic, nonmusical event probes only. No MIDI devices or audio contexts. */
import assert from 'node:assert/strict'
import type { Page } from '@playwright/test'
import type { MidiJournal } from '../src/midi-journal'

type Fixture = typeof import('./storageMidiEntry')
type Packet = { data: string; stamp: string }
async function checkpoint(
  page: Page,
  id: string,
  criteria: { events?: number; pass?: number; frame?: number; active?: boolean },
  timeout = 7000,
) {
  await page.evaluate(
    async ({ id, criteria, timeout }) => {
      const started = performance.now()
      while (true) {
        const take = (await window.fixture.pendingMidiTakes()).find((t) => t.id === id)
        if (
          take &&
          Object.entries(criteria).every(([key, value]) => take[key as keyof typeof take] === value)
        )
          return
        if (performance.now() - started > timeout)
          throw Error(
            'Missing MIDI checkpoint ' +
              JSON.stringify({ criteria, take, warnings: window.midiSpec?.warnings }),
          )
        await new Promise((resolve) => setTimeout(resolve, timeout > 7000 ? 500 : 25))
      }
    },
    { id, criteria, timeout },
  )
}

async function staleWriter(first: Page, second: Page) {
  const key = { projectId: 'midi-fence', id: 'fence-test' }
  const prior = await first.evaluate(async (key) => {
    const s = window.fixture as Fixture
    return s.saveMidiCheckpoint({
      ...key,
      initial: { trackId: 'source', start: 0, clock: s.songTemplate() },
      entries: [[1200, 0, 0, 0, 33, 45, null]],
      frame: 4200,
      pass: 0,
      sealed: false,
    })
  }, key)
  await second.evaluate(async ({ projectId }) => {
    const lease = await window.storeRead<{ owner: string; native: boolean; expires: number }>(
      'leases',
      projectId,
    )
    if (lease.native) throw Error('Expected an IDB-only writer')
    await window.storeWrite('leases', projectId, { ...lease, expires: Date.now() - 1 })
    if (!(await window.fixture.acquireWriter(projectId))) throw Error('Expected replacement ownership')
  }, key)
  const blocked = await first.evaluate(
    async ({ key, prior }) => {
      const s = window.fixture
      const write = await s
        .saveMidiCheckpoint(
          { ...key, previous: prior.stamp, entries: [[7182, 0, 2]], frame: 7182, pass: 0, sealed: true },
          prior.owner,
        )
        .then(
          () => false,
          () => true,
        )
      const remove = await s.discardMidiTake({ ...key, stamp: prior.stamp }).then(
        () => false,
        () => true,
      )
      return { write, remove }
    },
    { key, prior },
  )
  assert.deepEqual(blocked, { write: true, remove: true })
  const after = await second.evaluate(async ({ projectId }) => {
    const s = window.fixture
    const [info] = await s.pendingMidiTakes(projectId)
    const take = await s.recoverMidiTake(info)
    await s.discardMidiTake(info)
    await s.releaseWriter(projectId)
    return { duration: take.clip.notes[0].duration, active: info.active, stamp: info.stamp }
  }, key)
  assert.deepEqual(after, { duration: 120, active: false, stamp: prior.stamp })
}
declare global {
  interface Window {
    midiSpec: { journal: MidiJournal; position: { frame: number; pass: number }; warnings: string[] }
  }
}
export async function runMidi(first: Page, second: Page, fallback: boolean) {
  const projectId = 'journal-piano'
  const started = await first.evaluate(async (projectId) => {
    const s = window.fixture as Fixture
    if (!(await s.acquireWriter(projectId))) throw Error('Missing writer')
    const audio = await s.beginTake({
      projectId,
      trackId: 'line',
      start: 47,
      rate: 48000,
      channels: 1,
      name: 'Line.wav',
    })
    await s.appendTake(audio, 0, [new Float32Array([0.125, -0.25])])
    const song = s.songTemplate('PRIVATE')
    song.loopEnabled = true
    song.loop = { start: 12000, end: 36000 }
    Object.assign(song.tempo[0], { device: 'PRIVATE' })
    const position = { frame: 34300, pass: 0 },
      warnings: string[] = []
    const journal = new s.MidiJournal({
      projectId,
      trackId: 'keys',
      song,
      start: 24750,
      cursor: () => 0,
      pass: () => 0,
      position: () => position,
      warn: (v) => warnings.push(v),
    })
    const begin = performance.now()
    window.midiSpec = { journal, position, warnings }
    journal.add(
      Object.assign({ kind: 'note' as const, channel: 15, pitch: 84, velocity: 37 }, { port: 'PRIVATE' }),
      26000,
      0,
    )
    journal.add({ kind: 'control', channel: 15, cc: -1, value: -7281 }, 26500, 0)
    journal.release(28500, 0)
    journal.add({ kind: 'note', channel: 0, pitch: 58, velocity: 11 }, 30000, 0)
    journal.add({ kind: 'note', channel: 0, pitch: 58, velocity: 0, releaseVelocity: 89 }, 32000, 0)
    journal.add({ kind: 'note', channel: 3, pitch: 33, velocity: 19 }, 33000, 0)
    return { audio, id: journal.id, begin }
  }, projectId)
  await checkpoint(first, started.id, { events: 6, frame: 34300 })
  const active = await first.evaluate(async (projectId) => {
    const s = window.fixture
    const [take] = await s.pendingMidiTakes(projectId)
    let refused = ''
    try {
      await s.recoverMidiTake(take)
    } catch (e) {
      refused = (e as Error).message
    }
    return { at: performance.now(), take, refused }
  }, projectId)
  assert.equal(active.take.active, true)
  assert.equal(active.take.pass, 0)
  assert.match(active.refused, /Stop the active/)
  const other = await second.evaluate(async () => {
    const s = window.fixture
    const [entry] = await s.pendingMidiTakes()
    const blocked = await Promise.all(
      [s.recoverMidiTake(entry), s.discardMidiTake(entry), s.downloadMidiTake(entry)].map((p) =>
        p.then(
          () => false,
          () => true,
        ),
      ),
    )
    return { entry, blocked }
  })
  assert.deepEqual(other.entry, active.take)
  assert.deepEqual(other.blocked, [true, true, true])
  // Atomic playhead/pass sample with no further key messages.
  await first.evaluate(() => {
    Object.assign(window.midiSpec.position, { frame: 17750, pass: 3 })
  })
  await checkpoint(first, started.id, { pass: 3 })
  const durable = await first.evaluate(async () => {
    const [take] = await window.fixture.pendingMidiTakes()
    const rows = await Promise.all(
      [
        ['midi1.header', take.id],
        ['midi1.clock', take.id],
        ['midi1.batch', take.id, 0],
      ].map((key) => window.storeRead<Packet>('takeChunks', key)),
    )
    return {
      take,
      batches: JSON.parse(rows[0].data).batches,
      privateData: JSON.stringify(rows).includes('PRIVATE'),
      warnings: window.midiSpec.warnings,
    }
  })
  assert.equal(durable.take.frame, 17750)
  assert.equal(durable.take.events, 6)
  assert.notEqual(durable.take.stamp, active.take.stamp)
  assert.equal(durable.batches, 1)
  assert.equal(durable.privateData, false)
  assert.deepEqual(durable.warnings, [])
  if (fallback) await staleWriter(first, second)
  // No seal, no release and no application unload code.
  await first.close()
  const realExpiry = fallback && process.argv.includes('--wait-lease')
  if (fallback && !realExpiry) {
    await second.evaluate(async (id) => {
      const lease = await window.storeRead<{ owner: string; native: boolean; expires: number }>('leases', id)
      if (lease.native) throw Error('Expected IDB-only writer')
      await window.storeWrite('leases', id, { ...lease, expires: Date.now() - 1 })
    }, projectId)
  }
  await checkpoint(second, started.id, { active: false }, realExpiry ? 55000 : 7000)
  const recovery = await second.evaluate(async (old) => {
    const s = window.fixture as Fixture
    const [entry] = await s.pendingMidiTakes()
    const wrong = await s.pendingMidiTakes('unrelated')
    const noProject = (await s.recentProjects()).length === 0
    const staleBlocked = await s.discardMidiTake(old).then(
      () => false,
      () => true,
    )
    await s.cleanup()
    const recovered = await s.recoverMidiTake(entry)
    const smf = await s.downloadMidiTake(entry)
    const parsed = s.readMidi(new Uint8Array(await smf.arrayBuffer()))
    const clip = parsed.tracks[0].clips[0]
    if (clip.kind !== 'midi') throw Error('Wrong MIDI download format')
    const { notes, controllers, start, length } = recovered.clip
    return {
      staleBlocked,
      wrong,
      noProject,
      remaining: (await s.pendingMidiTakes()).length,
      start,
      length,
      notes: notes.map((n) => [
        n.tick,
        n.duration,
        n.channel,
        n.pitch,
        n.velocity,
        n.releaseVelocity ?? null,
      ]),
      controllers,
      division: parsed.smf?.division,
      download: clip.notes.map((n) => [n.pitch, n.releaseVelocity ?? null]),
    }
  }, active.take)
  assert.deepEqual(recovery, {
    staleBlocked: true,
    wrong: [],
    noProject: true,
    remaining: 1,
    start: 12000,
    length: 24000,
    notes: [
      [0, 960, 3, 33, 19, null],
      [560, 100, 15, 84, 37, null],
      [720, 80, 0, 58, 11, 89],
    ],
    controllers: [{ tick: 580, channel: 15, cc: -1, value: -7281 }],
    division: 30720,
    download: [
      [33, 0],
      [84, 0],
      [58, 89],
    ],
  })
  const damaged = await second.evaluate(async () => {
    const s = window.fixture
    const [entry] = await s.pendingMidiTakes()
    const store = 'takeChunks'
    const checks: boolean[] = []
    for (const key of [
      ['midi1.header', entry.id],
      ['midi1.clock', entry.id],
      ['midi1.batch', entry.id, 0],
    ]) {
      const raw = await window.storeRead<Packet>(store, key)
      await window.storeWrite(store, key, { ...raw, data: raw.data + ' ' })
      checks.push(
        await s.recoverMidiTake(entry).then(
          () => false,
          () => true,
        ),
      )
      if (key[0] === 'midi1.header') {
        checks.push((await s.pendingMidiTakes())[0].damaged === true)
        checks.push(
          await s.discardMidiTake(entry).then(
            () => false,
            () => true,
          ),
        )
      }
      await window.storeWrite(store, key, raw)
    }
    const key = ['midi1.batch', entry.id, 0]
    const batch = await window.storeRead<Packet>(store, key)
    await window.storeWrite(store, key)
    checks.push(
      await s.recoverMidiTake(entry).then(
        () => false,
        () => true,
      ),
    )
    await window.storeWrite(store, ['midi1.batch', entry.id, 1], batch)
    checks.push(
      await s.recoverMidiTake(entry).then(
        () => false,
        () => true,
      ),
    )
    await window.storeWrite(store, key, batch)
    checks.push(
      await s.recoverMidiTake(entry).then(
        () => false,
        () => true,
      ),
    )
    await window.storeWrite(store, ['midi1.batch', entry.id, 1])
    checks.push((await s.recoverMidiTake(entry)).clip.notes.length === 3)
    return checks
  })
  assert.deepEqual(damaged, Array(9).fill(true))
  const result = await second.evaluate(
    async ({ projectId, started }) => {
      const s = window.fixture as Fixture
      if (!(await s.acquireWriter(projectId))) throw Error('Missing writer')
      const song = s.songTemplate()
      const target = { trackId: 'instrument', setId: 'set', sceneId: 'cell', overdub: true }
      const warnings: string[] = []
      const config = {
        projectId,
        trackId: target.trackId,
        start: 100,
        song,
        target,
        cursor: () => 1300,
        warn: (v: string) => warnings.push(v),
      }
      const large = new s.MidiJournal(config)
      const startedAt = performance.now()
      for (let i = 0; i < 1027; i++)
        large.add({ kind: 'control', channel: 13, cc: 255, value: i % 128 }, 120 + i)
      const pushMs = performance.now() - startedAt
      await large.seal(1800)
      const info = (await s.pendingMidiTakes()).find((t) => t.id === large.id)!
      const replay = await s.recoverMidiTake(info)
      const full = await window.storeRead<Packet>('takeChunks', ['midi1.header', info.id])
      const one = await window.storeRead<Packet>('takeChunks', ['midi1.batch', info.id, 0])
      const second = await window.storeRead<Packet>('takeChunks', ['midi1.batch', info.id, 1])
      await window.storeWrite('takeChunks', ['midi1.batch', info.id, 1], one)
      const duplicateBlocked = await s.recoverMidiTake(info).then(
        () => false,
        () => true,
      )
      await window.storeWrite('takeChunks', ['midi1.batch', info.id, 1], second)
      await large.discard()
      const removed = !(await window.storeRead('takeChunks', ['midi1.batch', info.id, 2]))
      const journal = new s.MidiJournal(config)
      window.midiSpec = { journal, position: { frame: 1300, pass: 0 }, warnings }
      journal.add({ kind: 'note', channel: 1, pitch: 12, velocity: 85 }, 200, 0)
      const original = (await s.pendingMidiTakes()).find((t) => t.id === started.id)!
      await s.discardMidiTake(original)
      const audio = await s.recoverTake(started.audio)
      await s.discardTake(started.audio)
      return {
        batches: JSON.parse(full.data).batches,
        target: info.target,
        active: info.active,
        count: replay.clip.controllers.length,
        first: Math.round(replay.clip.controllers[0].tick * 25),
        last: replay.clip.controllers.at(-1)!.value,
        duplicateBlocked,
        removed,
        pushMs,
        audio: [...audio.pcm.channels[0]],
        id: journal.id,
        warnings: [...warnings],
      }
    },
    { projectId, started },
  )
  const { pushMs, id, ...checked } = result
  assert.deepEqual(checked, {
    batches: 3,
    target: { trackId: 'instrument', setId: 'set', sceneId: 'cell', overdub: true },
    active: false,
    count: 1027,
    first: 20,
    last: 2,
    duplicateBlocked: true,
    removed: true,
    audio: [0.125, -0.25],
    warnings: [],
  })
  await checkpoint(second, id, { frame: 1300 })
  const fault = await second.evaluate(async () => {
    const s = window.fixture
    const { journal, warnings } = window.midiSpec
    const [before] = await s.pendingMidiTakes()
    journal.add({ kind: 'note', channel: 1, pitch: 12, velocity: 0, releaseVelocity: 109 }, 1789, 0)
    // The test-only worker throws on this final header write, after the
    // second batch has been enqueued in the same transaction.
    await journal.seal(55013, 0)
    const [after] = await s.pendingMidiTakes()
    const replay = await s.recoverMidiTake(after)
    const retained = await window.storeRead('takeChunks', ['midi1.batch', journal.id, 1])
    await journal.discard()
    return {
      warnings,
      identical: before.stamp === after.stamp,
      active: after.active,
      retained: !!retained,
      duration: replay.clip.notes[0].duration,
      left: await s.pendingMidiTakes(),
      projects: await s.recentProjects(),
    }
  })
  assert.equal(fault.warnings.length, 1)
  assert.match(fault.warnings[0], /storage is full|Quota/i)
  assert.equal(fault.identical, true)
  assert.equal(fault.active, false)
  assert.equal(fault.retained, false)
  assert.equal(fault.duration, 44)
  assert.deepEqual(fault.left, [])
  assert.deepEqual(fault.projects, [])
  console.log(
    second.context().browser()?.browserType().name(),
    fallback ? 'IDB lease' : 'native locks',
    'MIDI recovery passed',
    { firstCheckpointMs: Math.round(active.at - started.begin), queue1027ms: pushMs },
  )
}
