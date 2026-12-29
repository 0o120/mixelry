import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { accessibleMedia } from '../../scripts/media-a11y'
import { decodePcm, inspectPcm } from '../../src/media/pcm'
import { pack } from '../../src/storage/archive'
import { spatialFixture } from '../spatial-fixtures'
import { watch } from './support'

const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const select = (p: Page, name: string) => p.getByRole('combobox', { name, exact: true })
const editor = (p: Page) => p.getByRole('dialog', { name: 'Spatial audio' })
const saved = (p: Page) => expect(p.locator('.save-status')).toHaveText('Saved in this browser')
const number = async (p: Page, name: string, n: number) => {
  const input = p.getByRole('spinbutton', { name, exact: true })
  await input.fill(String(n))
  await input.press('Enter')
}
async function open(p: Page) {
  await p.keyboard.press('Control+k')
  await p.getByRole('searchbox', { name: 'Search commands' }).fill('Spatial audio')
  await p.keyboard.press('Enter')
  await expect(editor(p)).toBeVisible()
}
async function setup(page: Page, fresh = false, frames = 2401, steady = false) {
  const errors = watch(page)
  const f = await spatialFixture(
    '7.1.4',
    frames,
    12,
    48000,
    steady
      ? (planes) => {
          for (const [i, p] of planes.entries()) p.fill(i === 2 ? 0.125 : i === 3 ? 0.5 : 0)
        }
      : undefined,
  )
  if (fresh) delete f.song.spatial
  const blob = await pack(f.project, new Map([[f.asset.id, f.blob]]), true)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.getByLabel('Choose audio or project files', { exact: true }).setInputFiles({
    name: 'Spatial.mixelry',
    mimeType: 'application/x-mixelry',
    buffer: Buffer.from(await blob.arrayBuffer()),
  })
  await expect(page.locator('.clip').first()).toBeVisible()
  await saved(page)
  return { f, errors }
}
async function download(p: Page) {
  const wait = p.waitForEvent('download', { timeout: 20000 })
  await button(p, 'Print speaker bed').click()
  return new Blob([new Uint8Array(readFileSync(await (await wait).path()))])
}

test('build a twelve-channel file map from Export, print, undo a change and reload the exact assignment', async ({
  page,
}, info) => {
  const { f, errors } = await setup(page, true)
  await button(page, 'Export').click()
  await button(page, 'Spatial audio').click()
  await select(page, 'Speaker layout').selectOption('7.1.4')
  await select(page, 'New send source').selectOption(f.track.id)
  await button(page, 'Map media in order').click()
  await expect(select(page, 'Signal send 12')).toHaveValue('11')
  await expect(select(page, 'Speaker send 12')).toHaveValue('TBR')
  await button(page, 'Measure channels').click()
  await expect(page.locator('.sp-report')).toContainText('Measured')
  await expect(page.locator('.sp-meter').last()).toContainText('-8.5')
  await page.screenshot({ path: info.outputPath('speaker-map.png') })
  await accessibleMedia(page, info)
  const fold = page.waitForEvent('download')
  await button(page, 'Save stereo fold-down').click()
  const stereo = await decodePcm(new Uint8Array(readFileSync(await (await fold).path())))
  expect(stereo.pcm.channels.length).toBe(2)
  expect(stereo.pcm.channels[0][37]).toBeCloseTo(f.planes[0][37] * 10 ** (-12 / 20), 7)
  expect(stereo.pcm.channels[1][37 + 3 * 41]).toBe(0)
  const b = await download(page)
  const layout = await inspectPcm(b)
  expect(layout.channels).toBe(12)
  expect(layout.metadata.channelMask).toBe('0x2d63f')
  const report = await decodePcm(b)
  for (const [i, p] of f.planes.entries()) expect(report.pcm.channels[i]).toEqual(p)
  await number(page, 'Gain dB send 1', -9)
  await page.keyboard.press('Escape')
  await saved(page)
  await page.keyboard.press('Control+z')
  await saved(page)
  await page.reload()
  await expect(page.locator('.clip').first()).toBeVisible()
  await open(page)
  await expect(page.getByRole('spinbutton', { name: 'Gain dB send 1', exact: true })).toHaveValue('0')
  await expect(select(page, 'Speaker send 12')).toHaveValue('TBR')
  await select(page, 'WAV depth').selectOption('24')
  const second = await download(page)
  expect((await inspectPcm(second)).bits).toBe(24)
  const reopened = await decodePcm(second)
  for (const [i, p] of f.planes.entries()) expect(reopened.pcm.channels[i]).toEqual(p)
  expect(errors).toEqual([])
})

test('profiles stay independent and equal-power pairs, polarity and mute survive narrow layouts', async ({
  page,
}, info) => {
  const { f, errors } = await setup(page)
  await open(page)
  await button(page, 'Duplicate profile').click()
  await select(page, 'Speaker send 1').selectOption('pair-SL')
  await number(page, 'Pan percent send 1', -50)
  await button(page, 'Invert polarity send 1').click()
  await button(page, 'Mute send 2').click()
  await page.setViewportSize({ width: 760, height: 700 })
  await expect(page.locator('.sp-app')).toBeVisible()
  expect(
    await page.locator('.dialog-content').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  ).toBeTruthy()
  await page.screenshot({ path: info.outputPath('pairs-compact.png') })
  const out = await decodePcm(await download(page))
  expect(out.pcm.channels[0].every((x) => !x)).toBeTruthy()
  expect(out.pcm.channels[1].every((x) => !x)).toBeTruthy()
  expect(out.pcm.channels[6][37]).toBeCloseTo(-Math.cos(Math.PI / 8) / 32, 7)
  expect(out.pcm.channels[7][37]).toBeCloseTo(-Math.sin(Math.PI / 8) / 32, 7)
  await select(page, 'Spatial profile').selectOption(f.profile.id)
  await expect(select(page, 'Speaker send 1')).toHaveValue('FL')
  await expect(button(page, 'Mute send 2')).toHaveAttribute('aria-pressed', 'false')
  expect(errors).toEqual([])
})

test('fold-down is an explicit temporary audition, closed on edits and Escape, with no new project clips', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'This host has no live AudioWorklet in WebKit.')
  await page.addInitScript(() => {
    const connect = AudioNode.prototype.connect
    const probes: AnalyserNode[] = []
    const values = new Float32Array(2048)
    Object.defineProperty(window, 'spatialLevel', {
      value: () =>
        Math.max(
          0,
          ...probes.map((probe) => {
            probe.getFloatTimeDomainData(values)
            return values.reduce((a, b) => a + b, 0) / values.length
          }),
        ),
    })
    AudioNode.prototype.connect = function (
      this: AudioNode,
      target: AudioNode | AudioParam,
      ...rest: number[]
    ) {
      if (target instanceof AudioDestinationNode) {
        const zero = this.context.createGain()
        zero.gain.value = 0
        const analyser = this.context.createAnalyser()
        analyser.fftSize = values.length
        probes.push(analyser)
        Reflect.apply(connect, zero, [target])
        Reflect.apply(connect, analyser, [zero])
        return Reflect.apply(connect, this, [analyser, ...rest])
      }
      return Reflect.apply(connect, this, [target, ...rest])
    } as typeof connect
  })
  const { errors } = await setup(page, false, 144000, true)
  const level = () => page.evaluate(() => Reflect.get(window, 'spatialLevel')() as number)
  await open(page)
  await button(page, 'Prepare fold-down').click()
  await expect(page.locator('.sp-report')).toContainText('Fold-down ready')
  await button(page, 'Play fold-down').click()
  await expect(button(page, 'Stop fold-down')).toBeVisible()
  await expect.poll(level).toBeCloseTo(0.125 * Math.SQRT1_2 * 10 ** (-12 / 20), 5)
  await number(page, 'Fold dB', -16)
  await expect(button(page, 'Prepare fold-down')).toBeVisible()
  await button(page, 'Prepare fold-down').click()
  await button(page, 'Play fold-down').click()
  await expect(button(page, 'Stop fold-down')).toBeVisible()
  await expect.poll(level).toBeCloseTo(0.125 * Math.SQRT1_2 * 10 ** (-16 / 20), 5)
  await page.keyboard.press('Escape')
  await expect(editor(page)).toHaveCount(0)
  await expect(page.locator('.clip')).toHaveCount(1)
  await expect(button(page, 'Play')).toBeVisible()
  expect(errors).toEqual([])
})

test('motion keyframes, keyboard and dial edits produce isolated ADM objects and a panned speaker print after reopen', async ({
  page,
}, info) => {
  const { f, errors } = await setup(page, true, 48001)
  await open(page)
  await button(page, 'Start empty').click()
  await select(page, 'New send source').selectOption(f.track.id)
  await button(page, 'Objects').click()
  await button(page, 'Add object').click()
  await select(page, 'Signal object').selectOption('6')
  const name = page.getByRole('textbox', { name: 'Object name' })
  await name.fill('Independent probe')
  await name.press('Enter')
  const dial = page.getByRole('slider', { name: 'Position around listener' })
  await dial.press('Shift+ArrowUp')
  await expect(dial).toHaveAttribute('aria-valuenow', '10')
  await number(page, 'Azimuth degrees', 30)
  await number(page, 'Insert frame', 24000)
  await button(page, 'Add point').click()
  const box = await dial.boundingBox()
  await page.mouse.click(box!.x + box!.width * 0.86, box!.y + box!.height * 0.5)
  const angle = page.getByRole('spinbutton', { name: 'Azimuth degrees' })
  expect(Math.abs(Number(await angle.inputValue()) + 90)).toBeLessThan(2)
  await number(page, 'Azimuth degrees', -30)
  await button(page, 'Measure channels').click()
  await expect(page.locator('.sp-report')).toContainText('Measured')
  await page.screenshot({ path: info.outputPath('motion.png') })
  await accessibleMedia(page, info)
  await page.keyboard.press('Escape')
  await saved(page)
  await page.reload()
  await expect(page.locator('.clip').first()).toBeVisible()
  await open(page)
  await button(page, 'Objects').click()
  await expect(name).toHaveValue('Independent probe')
  await select(page, 'Point').selectOption('24000')
  await expect(angle).toHaveValue('-30')
  const wait = page.waitForEvent('download')
  await button(page, 'Export ADM BW64').click()
  const bytes = readFileSync(await (await wait).path())
  expect(bytes.toString('ascii', 0, 4)).toBe('BW64')
  expect(bytes.includes('Independent probe')).toBeTruthy()
  const out = await decodePcm(new Uint8Array(bytes))
  expect(out.bits).toBe(24)
  expect(out.pcm.channels.length).toBe(7)
  expect(out.pcm.channels.slice(0, 6).every((c) => !c.some((v) => v !== 0))).toBeTruthy()
  expect(out.pcm.channels[6]).toEqual(f.planes[6])
  const bed = await decodePcm(await download(page))
  const first = 37 + 6 * 41,
    last = f.frames - 1 - 6 * 23
  expect(bed.pcm.channels.length).toBe(6)
  expect(bed.pcm.channels[0][first]).toBeGreaterThan(0.215)
  expect(bed.pcm.channels[1][last]).toBe(f.planes[6][last])
  expect(errors).toEqual([])
})

test('height profile distributes a zenith object across four upper channels, leaving the horizon silent', async ({
  page,
}, info) => {
  const { f, errors } = await setup(page, true)
  await open(page)
  await select(page, 'Speaker layout').selectOption('7.1.4')
  await button(page, 'Start empty').click()
  await select(page, 'New send source').selectOption(f.track.id)
  await button(page, 'Objects').click()
  await button(page, 'Add object').click()
  await select(page, 'Signal object').selectOption('9')
  await number(page, 'Elevation degrees', 90)
  const out = await decodePcm(await download(page))
  for (const c of out.pcm.channels.slice(0, 8)) expect(c.every((v) => Math.abs(v) < 1e-12)).toBeTruthy()
  for (const c of out.pcm.channels.slice(8)) expect(c).toEqual(f.planes[9].map((v) => v * 0.5))
  await page.screenshot({ path: info.outputPath('height.png') })
  await accessibleMedia(page, info)
  expect(errors).toEqual([])
})

test('direct output waits for writes, aborts on cancellation and capacity failure, then retries cleanly', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const data = document.createElement('div')
    data.id = 'spatial-sink-state'
    data.dataset.mode = 'hold'
    data.dataset.aborted = '0'
    data.dataset.closed = '0'
    window.addEventListener('DOMContentLoaded', () => document.body.append(data))
    Object.defineProperty(window, 'showSaveFilePicker', {
      value: async () => ({
        createWritable: async () => {
          let finish: (() => void) | undefined
          let position = 0
          return {
            async write(chunk: { data: Uint8Array; position: number }) {
              if (position !== chunk.position) throw Error('Out of order')
              position += chunk.data.length
              data.dataset.length = String(position)
              if (data.dataset.mode === 'hold')
                await new Promise<void>((resolve) => {
                  finish = resolve
                })
              if (data.dataset.mode === 'fail' && chunk.position) throw Error('Simulated capacity failure')
            },
            async close() {
              data.dataset.closed = String(1 + Number(data.dataset.closed))
            },
            async abort() {
              data.dataset.aborted = String(1 + Number(data.dataset.aborted))
              finish?.()
            },
          }
        },
      }),
    })
  })
  const { errors, f } = await setup(page, false, 48001)
  await open(page)
  const state = page.locator('#spatial-sink-state')
  await page.getByRole('checkbox', { name: 'Direct save' }).check()
  await button(page, 'Print speaker bed').click()
  await expect(state).toHaveAttribute('data-length', '80')
  await button(page, 'Cancel spatial render').click()
  await expect(state).toHaveAttribute('data-aborted', '1')
  await expect(state).toHaveAttribute('data-closed', '0')
  await state.evaluate((el) => el.setAttribute('data-mode', 'fail'))
  await button(page, 'Print speaker bed').click()
  await expect(editor(page).getByRole('alert')).toContainText('Simulated capacity failure')
  await expect(state).toHaveAttribute('data-aborted', '2')
  await expect(state).toHaveAttribute('data-closed', '0')
  await state.evaluate((el) => el.setAttribute('data-mode', 'pass'))
  await button(page, 'Print speaker bed').click()
  await expect(page.locator('.sp-report')).toContainText('Saved bed')
  await expect(state).toHaveAttribute('data-length', String(80 + f.frames * 12 * 4))
  await expect(state).toHaveAttribute('data-closed', '1')
  expect(errors).toEqual([])
})
