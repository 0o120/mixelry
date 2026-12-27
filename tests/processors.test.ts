import { test } from 'node:test'
import { strict as a } from 'node:assert'
import { fx, newProject, newTrack, songTemplate, update } from '../src/domain'
import { processorIssues, resolveProcessor, safeMode, switchSafeMode } from '../src/processors'
import { runtimeState } from '../src/processor-state'
import { validateProject } from '../src/storage/validate'

test('legacy effect state migration scales matching envelopes, LFOs, macro targets and retains unknown numeric fields', () => {
  const song = songTemplate(),
    t = newTrack('audio', 'Channel')
  const node = fx('tremolo')
  a.equal(node.stateVersion, 1)
  node.params = { depthPercent: 42, rate: 6, spread: 0.5, hostValue: 104 }
  node.stateVersion = 0
  const key = 'fx:' + node.id + ':depthPercent'
  t.effects.push(node)
  t.automation.push({
    param: key,
    points: [{ frame: 0, value: 73, curve: 0.5 }],
    lfo: { shape: 'sine', periodTicks: 440, depth: 30 },
  })
  t.macros = [{ id: 'depth', name: 'Depth', value: 0.9, targets: [{ param: key, amount: 25 }] }]
  song.tracks.push(t)
  const issue = processorIssues(song)[0]
  a.equal(issue.status, 'upgrade')
  const next = update(song, (s) => resolveProcessor(s, issue))
  const output = next.tracks[0]
  a.equal(output.effects[0].params.depth, 0.42)
  a.equal(output.effects[0].params.hostValue, 104)
  a.equal(output.effects[0].stateVersion, 1)
  a.equal(output.automation[0].points[0].value, 0.73)
  a.equal(output.automation[0].lfo!.depth, 0.3)
  a.equal(output.macros![0].targets[0].amount, 0.25)
  a.equal(output.automation[0].param, 'fx:' + node.id + ':depth')
  a.equal(node.params.depthPercent, 42)
  a.equal(processorIssues(next).length, 0)
  validateProject(newProject(next))
})
test('unknown layers and effects are reported individually, statically replaced and undoable without loss of prior states', () => {
  const s = songTemplate(),
    t = newTrack('instrument', 'One')
  s.tracks.push(t)
  const bad = {
    type: 'phase',
    stateVersion: 9,
    params: { color: 1 },
    layers: [{ type: 'future-tone', params: { amount: 24 } }],
  }
  t.instrument = bad
  t.effects = [{ ...fx('tremolo'), stateVersion: 9 }, fx('eq')]
  t.effects[1].enabled = false
  a.equal(runtimeState(bad), undefined)
  a.equal(runtimeState(t.effects[0]), undefined)
  const issues = processorIssues(s)
  a.deepEqual(
    issues.map((v) => v.status),
    ['unreadable', 'unreadable', 'missing'],
  )
  const safe = update(s, switchSafeMode)
  a.equal(safeMode(safe), true)
  a.ok(safe.tracks[0].effects.every((e) => !e.enabled))
  a.throws(() => update(safe, (d) => resolveProcessor(d, issues[0], 'eq')), /safe-mode/)
  const restored = update(safe, switchSafeMode)
  a.deepEqual(restored.tracks[0].effects, t.effects)
  const fixed = update(restored, (d) => {
    resolveProcessor(d, issues[2], 'fm')
    resolveProcessor(d, issues[1], 'synth')
    resolveProcessor(d, issues[0], 'delay')
  })
  a.equal(fixed.tracks[0].instrument!.layers![0].type, 'fm')
  a.equal(fixed.tracks[0].effects[0].type, 'delay')
  a.equal(bad.layers[0].type, 'future-tone')
  a.equal(processorIssues(fixed).length, 0)
  validateProject(newProject(fixed))
})
