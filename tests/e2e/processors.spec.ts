import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { fx, newProject, midiClip, newTrack, head, songTemplate } from '../../src/domain'
import { pack } from '../../src/storage/archive'
import { validateProject } from '../../src/storage/validate'
import type { Project } from '../../src/model'
import { watch } from './support'
import { decodeDownload } from './signals'

const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
async function archive(p: Page) {
  await btn(p, 'Save portable project').click()
  const event = p.waitForEvent('download')
  await btn(p, 'Download full history').click()
  const bytes = readFileSync(await (await event).path())
  const project = JSON.parse(bytes.toString('utf8', 48, 48 + bytes.readUInt32LE(12))).project as Project
  validateProject(project)
  return project
}
test('unknown insert, newer voice and supported earlier tremolo preserve the original branch through safe mode and replacement', async ({
  page,
}, info) => {
  const errors = watch(page)
  const s = songTemplate('State recovery'),
    t = newTrack('instrument', 'Synth test')
  const part = midiClip(s, 0, 'One event', 1)
  part.notes = [{ id: 'probe', pitch: 62, tick: 0, duration: 960, velocity: 95 }]
  t.clips.push(part)
  t.instrument = { type: 'phase', stateVersion: 80, params: { color: 0.51 } }
  t.effects = [
    { ...fx('tremolo'), stateVersion: 0, params: { rate: 3, depthPercent: 50, spread: 0.2 } },
    Object.assign(
      { ...fx('eq'), type: 'external-processor', params: { gain: 12 } },
      { opaque: { note: 'retain these bytes', location: 'urn:mixelry:only-a-data-field' } },
    ),
    { ...fx('delay'), enabled: false },
  ]
  s.tracks.push(t)
  const original = newProject(s)
  const bytes = await pack(original, new Map(), true)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.locator('input[aria-label="Choose audio or project files"]').setInputFiles({
    name: 'Processor test.mixelry',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(await bytes.arrayBuffer()),
  })
  await expect(btn(page, 'Unavailable processors · 2')).toBeVisible()
  await btn(page, 'Export').click()
  await expect(page.getByRole('dialog')).toHaveAccessibleName('Review unavailable processors')
  await btn(page, 'Review processors').click()
  await expect(page.locator('.processor-issue')).toHaveCount(3)
  await btn(page, 'Safe mode · bypass all inserts').click()
  await expect(btn(page, 'Upgrade tremolo')).toBeDisabled()
  await btn(page, 'Close').click()
  const safe = await archive(page)
  expect(head(safe).song.tracks[0].effects.map((e) => e.enabled)).toEqual([false, false, false])
  expect(safe.revisions[0]).toEqual(original.revisions[0])
  // Portable downloads and browser persistence have independent completion.
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await btn(page, 'Safe mode on').click()
  await btn(page, 'Restore bypassed inserts').click()
  await btn(page, 'Upgrade tremolo').click()
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-processor-review.png' })
  await page.getByLabel('Replacement for external-processor').selectOption('eq')
  await btn(page, 'Replace external-processor').click()
  await page.getByLabel('Replacement for phase').selectOption('synth')
  await btn(page, 'Replace phase').click()
  await expect(page.locator('.processor-issue')).toHaveCount(0)
  await btn(page, 'Close').click()
  const copy = await archive(page)
  const channel = head(copy).song.tracks[0]
  expect(channel.instrument?.type).toBe('synth')
  expect(channel.effects.map((e) => e.type)).toEqual(['tremolo', 'eq', 'delay'])
  expect(channel.effects.map((e) => e.enabled)).toEqual([true, true, false])
  expect(channel.effects[0].params.depth).toBe(0.5)
  expect(channel.effects[0].stateVersion).toBe(1)
  expect(copy.revisions[0]).toEqual(original.revisions[0])
  await btn(page, 'Undo').click()
  await expect(btn(page, 'Unavailable processors · 1')).toBeVisible()
  await btn(page, 'Redo').click()
  await btn(page, 'Export').click()
  const mix = page.waitForEvent('download')
  await btn(page, 'Render mix').click()
  const output = info.outputPath('audible.wav')
  await (await mix).saveAs(output)
  expect(decodeDownload(output).samples.some((v) => Math.abs(v) > 0.02)).toBeTruthy()
  expect(errors).toEqual([])
})
