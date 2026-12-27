import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { accessibleMedia } from '../../scripts/media-a11y'
import { signalFile, decodeDownload } from './signals'
import { watch } from './support'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const field = (page: Page, name: string) => page.getByRole('spinbutton', { name, exact: true })
async function set(page: Page, name: string, value: number) {
  await field(page, name).fill(String(value))
  await field(page, name).press('Tab')
}
async function boot(page: Page) {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  return errors
}
function create(path: string, audio = true) {
  const video =
    'color=c=red:size=160x90:rate=24:duration=2,drawbox=x=0:y=0:w=iw:h=ih:color=blue:t=fill:enable=gte(t\\,1)'
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    video,
    ...(audio
      ? [
          '-f',
          'lavfi',
          '-i',
          'sine=frequency=997:sample_rate=48000:duration=2',
          '-c:a',
          'aac',
          '-b:a',
          '128k',
        ]
      : []),
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-g',
    '12',
    '-pix_fmt',
    'yuv420p',
    path,
  ])
}
async function color(page: Page, index: number) {
  return page
    .getByLabel('Project picture')
    .evaluate(
      (canvas, channel) =>
        (canvas as HTMLCanvasElement).getContext('2d')!.getImageData(10, 10, 1, 1).data[channel],
      index,
    )
}

test('picture import, linked audio, frame stepping, split, trim, detach and reload', async ({
  page,
}, info) => {
  test.skip(
    info.project.name === 'webkit',
    'Windows Playwright WebKit lacks WebCodecs for imported AAC and AVC.',
  )
  const errors = await boot(page)
  const path = info.outputPath('sync.mp4')
  create(path)
  await page.locator('input[type=file]').setInputFiles(path)
  await expect(page.getByLabel('Picture inspector')).toBeVisible()
  await expect(page.locator('.clip')).toHaveCount(1)
  await expect.poll(() => color(page, 0)).toBeGreaterThan(230)
  await expect(page.getByLabel('Picture frame rate')).toHaveValue('24')
  await expect(field(page, 'Picture length')).toHaveValue('96000')
  await button(page, 'Next frame').click()
  await expect(page.getByLabel('Picture timecode')).toHaveText('00:00:00:01')
  await button(page, 'Previous frame').click()
  await expect(page.getByLabel('Picture timecode')).toHaveText('00:00:00:00')
  await page.screenshot({ path: 'artifacts/media-' + info.project.name + '-picture.png' })
  await accessibleMedia(page, info, '.picture-dock')
  await page.locator('.position').click()
  await set(page, 'Playhead frame', 48000)
  await button(page, 'Close').click()
  await expect.poll(() => color(page, 2)).toBeGreaterThan(230)
  await button(page, 'Split picture').click()
  await expect(page.locator('.picture-row')).toHaveCount(2)
  await expect(page.locator('.clip')).toHaveCount(2)
  await expect(field(page, 'Picture start')).toHaveValue('48000')
  await button(page, 'Next frame').click()
  await button(page, 'Trim in at playhead').click()
  await expect(field(page, 'Picture start')).toHaveValue('50000')
  await button(page, 'Detach picture from audio').click()
  await set(page, 'Picture delay', 4800)
  await expect(field(page, 'Picture start')).toHaveValue('54800')
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(2)
  await button(page, 'Video').click()
  await expect(page.locator('.picture-row')).toHaveCount(2)
  await page.locator('.picture-row').last().click()
  await expect(field(page, 'Picture delay')).toHaveValue('4800')
  await expect.poll(() => color(page, 2)).toBeGreaterThan(230)
  expect(errors).toEqual([])
})

test('still and title use a picture-only timeline and keyframes without creating audio tracks', async ({
  page,
}, info) => {
  const errors = await boot(page)
  const bytes = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 160
    canvas.height = 90
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#00ff00'
    ctx.fillRect(0, 0, 160, 90)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'Green.png', mimeType: 'image/png', buffer: Buffer.from(bytes, 'base64') })
  await expect(page.locator('.picture-row')).toHaveCount(1)
  await expect(page.locator('.clip')).toHaveCount(0)
  await expect.poll(() => color(page, 1)).toBeGreaterThan(245)
  await button(page, 'Add title').click()
  await page.getByLabel('Title text').fill('Signal check')
  await page.getByLabel('Title text').press('Tab')
  await button(page, 'Add picture keyframe').click()
  await button(page, 'Next frame').click()
  await set(page, 'Picture Opacity', 75)
  await expect(page.getByLabel('Jump to keyframe').locator('option')).toHaveCount(3)
  await page.screenshot({ path: 'artifacts/media-' + info.project.name + '-title.png' })
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.busy')).toHaveCount(0)
  await button(page, 'Video').click()
  await expect(page.locator('.picture-row')).toHaveCount(2)
  await page.locator('.picture-row').last().click()
  await expect(page.getByLabel('Title text')).toHaveValue('Signal check')
  await expect.poll(() => color(page, 1)).toBeGreaterThan(245)
  expect(errors).toEqual([])
})

test('mux linked picture and sound with exact sample count, timestamps and verified audio fallback', async ({
  page,
}, info) => {
  test.skip(info.project.name === 'webkit', 'Windows WebKit does not offer AAC and AVC WebCodecs.')
  const errors = await boot(page)
  const path = info.outputPath('mux.mp4')
  create(path)
  await page.locator('input[type=file]').setInputFiles(path)
  await button(page, 'Export video').click()
  const dialog = page.getByRole('dialog', { name: 'Export video' })
  await expect(dialog.getByLabel('Video format')).toBeVisible({ timeout: 15000 })
  const choices = await dialog
    .getByLabel('Video format')
    .locator('option')
    .evaluateAll((options) => options.map((o) => (o as HTMLOptionElement).value))
  if (['chromium', 'chrome', 'msedge'].includes(info.project.name)) expect(choices).toEqual(['mp4', 'webm'])
  else expect(choices).toContain('webm')
  await page.screenshot({ path: 'artifacts/media-' + info.project.name + '-video-export.png' })
  await accessibleMedia(page, info)
  for (const format of choices) {
    await dialog.getByLabel('Video format').selectOption(format)
    await dialog.getByLabel('Resolution').selectOption('640')
    const waiting = page.waitForEvent('download', { timeout: 14000 })
    await button(page, 'Render video').click()
    const file = await waiting
    const out = info.outputPath('render.' + format)
    await file.saveAs(out)
    const probe = JSON.parse(
      execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', out], {
        encoding: 'utf8',
      }),
    )
    expect(probe.streams[0].codec_name).toBe(format === 'mp4' ? 'h264' : 'vp9')
    expect(probe.streams[0].width).toBe(640)
    expect(probe.streams[0].height).toBe(360)
    expect(probe.streams[1].codec_name).toBe(format === 'mp4' ? 'aac' : 'opus')
    expect(probe.streams[1].sample_rate).toBe('48000')
    expect(Math.abs(Number(probe.format.duration) - 2)).toBeLessThan(0.01)
    const colors = execFileSync('ffmpeg', [
      '-v',
      'error',
      '-i',
      out,
      '-an',
      '-vf',
      'scale=1:1',
      '-fps_mode',
      'passthrough',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      'pipe:1',
    ])
    expect(colors.length).toBe(48 * 3)
    for (let i = 0; i < 48; i++) expect(colors[i * 3 + (i < 24 ? 0 : 2)]).toBeGreaterThan(230)
    const audio = execFileSync('ffmpeg', [
      '-v',
      'error',
      '-i',
      out,
      '-vn',
      '-ac',
      '1',
      '-f',
      'f32le',
      'pipe:1',
    ])
    expect(audio.length / 4).toBe(96000)
    const samples = new Float32Array(audio.buffer, audio.byteOffset, audio.length / 4)
    let cross = 0,
      a = 0,
      b = 0
    for (let i = 0; i < samples.length; i++) {
      const expected = Math.sin((2 * Math.PI * 997 * i) / 48000)
      a += expected ** 2
      b += samples[i] ** 2
      cross += expected * samples[i]
    }
    expect(cross / Math.sqrt(a * b)).toBeGreaterThan(0.98)
    await button(page, 'Export video').click()
  }
  await button(page, 'Export aligned WAV').click()
  await expect(page.getByLabel('BWF time reference')).toBeChecked()
  await expect(field(page, 'Start frame')).toHaveValue('0')
  await expect(field(page, 'End frame')).toHaveValue('96000')
  expect(errors).toEqual([])
})

test('variable-rate silent picture seeks by timestamp and survives a portable move to another origin', async ({
  page,
  browser,
  baseURL,
}, info) => {
  test.skip(info.project.name === 'webkit', 'Windows Playwright WebKit lacks the AVC decoder.')
  const errors = await boot(page)
  const path = info.outputPath('timing.mp4')
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=red:size=160x90:rate=24:duration=1,drawbox=x=0:y=0:w=iw:h=ih:color=blue:t=fill:enable=gte(n\\,12),setpts=if(lt(N\\,12)\\,N\\,12+2*(N-12))',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-g',
    '12',
    '-pix_fmt',
    'yuv420p',
    '-fps_mode',
    'vfr',
    path,
  ])
  await page.locator('input[type=file]').setInputFiles(path)
  await expect(page.getByLabel('Picture inspector')).toContainText('variable')
  await expect(page.locator('.clip')).toHaveCount(0)
  for (const [time, channel] of [
    [24000, 2],
    [12000, 0],
    [52800, 2],
    [0, 0],
  ]) {
    await page.locator('.position').click()
    await set(page, 'Playhead frame', time)
    await button(page, 'Close').click()
    await expect.poll(() => color(page, channel)).toBeGreaterThan(230)
  }
  await button(page, 'Save portable project').click()
  const download = page.waitForEvent('download')
  await button(page, 'Download full history').click()
  const data = readFileSync(await (await download).path())
  const context = await browser.newContext({ acceptDownloads: true })
  try {
    const fresh = await context.newPage()
    const other = new URL(baseURL!)
    other.port = String(+other.port + 1)
    other.pathname = other.pathname === '/' ? '/mixelry/' : '/'
    const issues = watch(fresh)
    await fresh.goto(other.href)
    await expect(fresh.locator('.busy')).toHaveCount(0)
    await fresh
      .locator('input[type=file]')
      .setInputFiles({ name: 'Time.mixelry', mimeType: 'application/octet-stream', buffer: data })
    await expect(fresh.locator('.toast')).toContainText('Portable project opened')
    await button(fresh, 'Video').click()
    await expect(fresh.getByLabel('Picture inspector')).toContainText('variable')
    await expect.poll(() => color(fresh, 0)).toBeGreaterThan(230)
    await button(fresh, 'Export video').click()
    await fresh.getByLabel('Resolution').selectOption('640')
    const film = fresh.waitForEvent('download')
    await button(fresh, 'Render video').click()
    const out = await (await film).path()
    const probe = JSON.parse(
      execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', out], { encoding: 'utf8' }),
    )
    expect(probe.streams).toHaveLength(1)
    expect(probe.streams[0].codec_type).toBe('video')
    const colors = execFileSync('ffmpeg', [
      '-v',
      'error',
      '-i',
      out,
      '-vf',
      'scale=1:1',
      '-fps_mode',
      'passthrough',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      'pipe:1',
    ])
    expect(colors.length).toBeGreaterThan(30 * 3)
    expect(colors[3 * 11]).toBeGreaterThan(230)
    expect(colors[3 * 12 + 2]).toBeGreaterThan(230)
    expect(issues).toEqual([])
  } finally {
    await context.close()
  }
  expect(errors).toEqual([])
})

test('local video encoding limitations leave aligned WAV delivery working', async ({ page }) => {
  const errors = await boot(page)
  await page.locator('input[type=file]').setInputFiles(signalFile('Pulse stereo.flac'))
  await expect(page.locator('.clip')).toHaveCount(1)
  await button(page, 'Video').click()
  await button(page, 'Add title').click()
  await button(page, 'Export video').click()
  const dialog = page.getByRole('dialog', { name: 'Export video' })
  await expect(dialog.getByRole('status')).toHaveCount(0)
  if (!(await page.evaluate(() => !!window.VideoEncoder))) {
    await expect(dialog.getByRole('alert')).toContainText('unavailable')
  }
  await button(page, 'Export aligned WAV').click()
  const download = page.waitForEvent('download')
  await button(page, 'Render mix').click()
  const output = await (await download).path()
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', output, '-f', 'f32le', 'pipe:1'], {
    maxBuffer: 2 ** 22,
  })
  expect(raw.length).toBe(144000 * 2 * 4)
  expect(errors).toEqual([])
})

test('picture strip supports reversible drags, keyboard nudges, selection and accessible controls', async ({
  page,
}, info) => {
  const errors = await boot(page)
  await button(page, 'Video').click()
  await button(page, 'Add title').click()
  const row = page.locator('.picture-row').first()
  await expect(row).toBeVisible()
  const bar = row.locator('i')
  const rect = (await bar.boundingBox())!
  const x = rect.x + rect.width / 4,
    y = rect.y + rect.height / 2
  for (const cancel of [true, false]) {
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + rect.width / 3, y, { steps: 4 })
    if (cancel) await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect(field(page, 'Picture start')).toHaveValue(cancel ? '0' : '48000')
  }
  await row.focus()
  await page.keyboard.press('Shift+ArrowRight')
  await expect(field(page, 'Picture start')).toHaveValue('49600')
  await button(page, 'Duplicate picture').click()
  await expect(page.locator('.picture-row')).toHaveCount(2)
  await expect(field(page, 'Picture start')).toHaveValue('193600')
  await button(page, 'Undo').click()
  await expect(page.locator('.picture-row')).toHaveCount(1)
  await expect(field(page, 'Picture start')).toHaveValue('49600')
  await accessibleMedia(page, info, '.picture-dock')
  await row.click()
  if (await page.locator('.shelf').isVisible()) await button(page, 'Toggle library').click()
  await page.setViewportSize({ width: 760, height: 680 })
  await expect(page.getByLabel('Project picture')).toBeVisible()
  await page.screenshot({ path: 'artifacts/media-' + info.project.name + '-video-compact.png' })
  expect(errors).toEqual([])
})

if (process.env.MX_LONG_VIDEO === '1') {
  test('sustained video synchronization across fractional-rate frames and codec boundaries', async ({
    page,
  }, info) => {
    test.setTimeout(360000)
    const errors = await boot(page)
    const duration = 96.125
    const input = info.outputPath('long.mp4')
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=red:size=160x90:rate=30000/1001:duration=' +
        duration +
        ',drawbox=x=0:y=0:w=iw:h=ih:color=blue:t=fill:enable=gte(mod(n\\,120)\\,60)',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=997:sample_rate=48000:duration=' + duration,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-g',
      '60',
      '-preset',
      'ultrafast',
      '-c:a',
      'aac',
      '-b:a',
      '160k',
      input,
    ])
    // The lavfi video generator ends only on a whole frame. The coded
    // soundtrack still ends at exactly 96.125 s. Check both independent
    // clocks before asserting the full-program export duration.
    const count = Math.ceil((duration * 30000) / 1001)
    const streams = JSON.parse(
      execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', input], { encoding: 'utf8' }),
    ).streams
    expect(streams[0].time_base).toBe('1/30000')
    expect(Number(streams[0].nb_frames)).toBe(count)
    expect(Number(streams[0].duration_ts)).toBe(count * 1001)
    expect(streams[1].time_base).toBe('1/48000')
    expect(Number(streams[1].duration_ts)).toBe(duration * 48000)
    const pictureSamples = Math.round((count * 1001 * 48000) / 30000)
    expect(pictureSamples - duration * 48000).toBe(210)
    await page.locator('input[type=file]').setInputFiles(input)
    await expect(page.locator('.clip')).toHaveCount(1)
    await expect(page.locator('.clip')).toHaveAccessibleName(
      new RegExp('0 to ' + duration * 48000 + ' frames'),
    )
    await expect(field(page, 'Picture length')).toHaveValue(String(pictureSamples))
    await expect(page.getByLabel('Picture frame rate')).toHaveValue(String(30000 / 1001))
    await button(page, 'Export video').click()
    const dialog = page.getByRole('dialog', { name: 'Export video' })
    await dialog.getByLabel('Resolution').selectOption('640')
    await button(page, 'Render video').click()
    await button(page, 'Cancel').click()
    await expect(page.locator('.toast')).toContainText('Cancelled')
    for (const format of ['mp4', 'webm']) {
      await button(page, 'Export video').click()
      await dialog.getByLabel('Video format').selectOption(format)
      await dialog.getByLabel('Resolution').selectOption('640')
      const event = page.waitForEvent('download', { timeout: 160000 })
      const begin = performance.now()
      await button(page, 'Render video').click()
      const path = await (await event).path()
      const elapsed = performance.now() - begin
      const colors = execFileSync('ffmpeg', [
        '-v',
        'error',
        '-i',
        path,
        '-an',
        '-vf',
        'scale=1:1',
        '-fps_mode',
        'passthrough',
        '-pix_fmt',
        'rgb24',
        '-f',
        'rawvideo',
        'pipe:1',
      ])
      expect(colors.length).toBe(count * 3)
      const mismatches: number[] = []
      for (let i = 0; i < count; i++) {
        if (colors[3 * i + (i % 120 >= 60 ? 2 : 0)] < 230) mismatches.push(i)
      }
      expect(mismatches).toEqual([])
      const raw = execFileSync(
        'ffmpeg',
        ['-v', 'error', '-i', path, '-vn', '-ac', '1', '-f', 'f32le', 'pipe:1'],
        { maxBuffer: 32 * 1024 ** 2 },
      )
      expect(raw.length / 4).toBe(pictureSamples)
      const samples = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4)
      const correlations: number[] = []
      for (const start of [1000, Math.floor(samples.length / 2), samples.length - 50000]) {
        let cross = 0,
          a = 0,
          b = 0
        for (let i = start; i < start + 48000; i++) {
          const signal = Math.sin((2 * Math.PI * 997 * i) / 48000)
          cross += signal * samples[i]
          a += signal ** 2
          b += samples[i] ** 2
        }
        correlations.push(cross / Math.sqrt(a * b))
      }
      console.log(
        JSON.stringify({
          format,
          duration,
          elapsedMs: Math.round(elapsed),
          videoFrames: count,
          samples: samples.length,
          sourceAudioFrames: duration * 48000,
          trailingPeak: samples.subarray(-96).reduce((v, x) => Math.max(v, Math.abs(x)), 0),
          correlations,
        }),
      )
      expect(Math.min(...correlations)).toBeGreaterThan(0.98)
      // Perceptual codecs ring briefly after the cut. The final 2 ms
      // should be at least 20 dB below the original 0.125-peak tone.
      expect(samples.subarray(-96).every((x) => Math.abs(x) < 0.0125)).toBe(true)
    }
    // No codec ringing is permissible on the lossless aligned track.
    await button(page, 'Export video').click()
    await button(page, 'Export aligned WAV').click()
    await expect(field(page, 'End frame')).toHaveValue(String(pictureSamples))
    await expect(page.getByLabel('BWF time reference')).toBeChecked()
    await page.getByRole('combobox', { name: 'Bit depth', exact: true }).selectOption('32')
    const transfer = page.waitForEvent('download')
    await button(page, 'Render mix').click()
    const aligned = decodeDownload(await (await transfer).path())
    expect(aligned.frames).toBe(pictureSamples)
    const finish = duration * 48000 * 2
    expect(aligned.samples.subarray(finish - 192, finish).some((x) => Math.abs(x) > 0.05)).toBe(true)
    expect(aligned.samples.subarray(finish).every((x) => x === 0)).toBe(true)
    expect(errors).toEqual([])
  })
}

test('picture trim and split retain dissolve phase, wipe coverage and final key values', async ({ page }) => {
  const errors = await boot(page)
  const image = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 160
    canvas.height = 90
    const g = canvas.getContext('2d')!
    g.fillStyle = '#00ff00'
    g.fillRect(0, 0, 160, 90)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'Uniform.png', mimeType: 'image/png', buffer: Buffer.from(image, 'base64') })
  await expect.poll(() => color(page, 1)).toBeGreaterThan(245)
  await set(page, 'Picture fade in', 2)
  const seek = async (frame: number) => {
    await page.locator('.position').click()
    await set(page, 'Playhead frame', frame)
    await button(page, 'Close').click()
  }
  await seek(24000)
  await expect.poll(() => color(page, 1)).toBeGreaterThan(65)
  await expect.poll(() => color(page, 1)).toBeLessThan(78)
  await button(page, 'Split picture').click()
  await expect(page.locator('.picture-row')).toHaveCount(2)
  await seek(30000)
  await expect.poll(() => color(page, 1)).toBeGreaterThan(81)
  await expect.poll(() => color(page, 1)).toBeLessThan(91)
  await button(page, 'Trim in at playhead').click()
  await seek(48000)
  await expect.poll(() => color(page, 1)).toBeGreaterThan(125)
  await expect.poll(() => color(page, 1)).toBeLessThan(139)
  await page.getByLabel('Transition', { exact: true }).selectOption('wipe')
  await expect.poll(() => color(page, 1)).toBeGreaterThan(244)
  const coverage = () =>
    page.getByLabel('Project picture').evaluate((el) => {
      const canvas = el as HTMLCanvasElement
      const g = canvas.getContext('2d')!
      const row = g.getImageData(0, Math.floor(canvas.height / 2), canvas.width, 1).data
      let lit = 0
      for (let i = 1; i < row.length; i += 4) if (row[i] > 128) lit++
      return lit / canvas.width
    })
  await expect.poll(coverage).toBeCloseTo(0.5, 2)
  await page.getByLabel('Transition', { exact: true }).selectOption('slide')
  await seek(72000)
  await expect.poll(coverage).toBeCloseTo(0.75, 2)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.busy')).toHaveCount(0)
  await button(page, 'Video').click()
  await seek(48000)
  await expect.poll(coverage).toBeCloseTo(0.5, 2)
  expect(errors).toEqual([])
})

if (process.env.MX_VIDEO_AUDIT === '1') {
  test('native file output keeps a 29.97 fps picture after its shorter delayed audio ends', async ({
    page,
  }, info) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, 'showSaveFilePicker', {
        value: async () => {
          const root = await navigator.storage.getDirectory()
          return root.getFileHandle('test-movie.mp4', { create: true })
        },
      })
    })
    const errors = watch(page)
    const source = info.outputPath('delayed-source.mp4')
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=red:size=160x90:rate=30000/1001:duration=2.5,drawbox=x=0:y=0:w=iw:h=ih:color=blue:t=fill:enable=gte(t\\,1.5)',
      '-itsoffset',
      '0.300',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=997:sample_rate=48000:duration=1.5',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-g',
      '15',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      source,
    ])
    const probe = (path: string) =>
      JSON.parse(
        execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', path], { encoding: 'utf8' }),
      ).streams
    const original = probe(source)
    const duration = Math.round(Number(original[0].duration) * 48000)
    const latency = Math.round(Number(original[1].start_time) * 48000)
    expect(duration).toBe(120120)
    expect(latency).toBeGreaterThan(13000)
    await page.goto('./')
    await expect(page.locator('.busy')).toHaveCount(0)
    await page.locator('input[type=file]').setInputFiles(source)
    await expect(field(page, 'Picture start')).toHaveValue('0')
    await expect(field(page, 'Picture length')).toHaveValue('120120')
    await expect(field(page, 'Picture delay')).toHaveValue(String(-latency))
    await page.locator('.position').click()
    await set(page, 'Playhead frame', 105600)
    await button(page, 'Close').click()
    await expect.poll(() => color(page, 2)).toBeGreaterThan(225)
    await button(page, 'Export video').click()
    await page.getByLabel('Resolution').selectOption('640')
    await page.getByLabel('Video format').selectOption('mp4')
    await button(page, 'Save video as').click()
    await expect(page.locator('.toast')).toContainText('Video saved · 75 frames', { timeout: 30000 })
    const download = page.waitForEvent('download')
    await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory()
      const a = document.createElement('a')
      a.href = URL.createObjectURL(await (await root.getFileHandle('test-movie.mp4')).getFile())
      a.download = 'checked.mp4'
      document.body.append(a)
      a.click()
      a.remove()
    })
    const out = info.outputPath('printed.mp4')
    await (await download).saveAs(out)
    const rendered = probe(out)
    expect(+rendered[0].nb_frames).toBe(75)
    expect(Math.abs(+rendered[0].duration - duration / 48000)).toBeLessThan(0.001)
    const pixels = execFileSync('ffmpeg', [
      '-v',
      'error',
      '-i',
      out,
      '-an',
      '-vf',
      'scale=1:1',
      '-fps_mode',
      'passthrough',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      'pipe:1',
    ])
    expect(pixels.length).toBe(225)
    for (let i = 0; i < 75; i++) expect(pixels[i * 3 + (i < 45 ? 0 : 2)]).toBeGreaterThan(225)
    const decode = (path: string) => {
      const data = execFileSync('ffmpeg', [
        '-v',
        'error',
        '-i',
        path,
        '-vn',
        '-ac',
        '1',
        '-f',
        'f32le',
        'pipe:1',
      ])
      return new Float32Array(data.buffer, data.byteOffset, data.length / 4)
    }
    const raw = decode(source),
      printed = decode(out)
    expect(printed.length).toBe(duration)
    expect(printed.subarray(0, 11000).every((v) => Math.abs(v) < 0.0005)).toBeTruthy()
    expect(printed.subarray(98000).every((v) => Math.abs(v) < 0.0005)).toBeTruthy()
    let a = 0,
      b = 0,
      ab = 0
    for (let i = 4096; i < raw.length - 4096; i++) {
      const x = raw[i],
        y = printed[i + latency]
      a += x * x
      b += y * y
      ab += x * y
    }
    const correlation = ab / Math.sqrt(a * b)
    console.log(JSON.stringify({ duration, latency, correlation, pictureFrames: pixels.length / 3 }))
    expect(correlation).toBeGreaterThan(0.985)
    await button(page, 'Detach picture from audio').click()
    await expect(field(page, 'Picture length')).toHaveValue('120120')
    await expect.poll(() => color(page, 2)).toBeGreaterThan(225)
    expect(errors).toEqual([])
  })
}
