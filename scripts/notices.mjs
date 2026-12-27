import { readFile, writeFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
const read = (path) => readFile(path, 'utf8')
const lock = JSON.parse(await read('package-lock.json'))
const notices = [await read('THIRD_PARTY.md')]
const mit = (await read('node_modules/immer/LICENSE')).replace(
  /Copyright .*Michel Weststrate/,
  'Copyright (c) Ethan Halsall',
)
const sections = new Map()
function add(label, body) {
  if (body.length < 100) throw Error('Incomplete license text for ' + label)
  const names = sections.get(body) ?? []
  sections.set(body, [...names, label])
}
for (const [folder, spec] of Object.entries(lock.packages)) {
  if (!folder || spec.dev) continue
  const name = folder.split('node_modules/').at(-1)
  if (name.startsWith('@types/') || name === 'csstype') continue
  const manifest = JSON.parse(await read(join(folder, 'package.json')))
  if (manifest.version !== spec.version) throw Error('Installed version does not match lockfile for ' + name)
  const label = name + ' ' + manifest.version + ' — ' + (spec.license ?? manifest.license)
  const files = (await readdir(folder)).filter((f) => /^(licen[sc]e|copying|notice)(\.|$)/i.test(f)).sort()
  if (name === 'onnxruntime-web' || name === 'onnxruntime-common') {
    add(label, await read('docs/licenses/onnxruntime.txt'))
    if (name === 'onnxruntime-web')
      add('ONNX Runtime 1.31.1 · component notices', await read('docs/licenses/onnx-third-party.txt'))
  } else if (name === 'guid-typescript') {
    const isc = (await read('node_modules/lucide-react/LICENSE')).split(/\r?\n---/)[0]
    add(
      label,
      isc.replace(/Copyright .*Lucide Icons and Contributors/, 'Copyright (c) nicolas (NicolasDeveloper)'),
    )
  } else if (name === 'signalsmith-stretch') {
    add(label, await read('docs/licenses/signalsmith-stretch.txt'))
    add('Signalsmith Linear', await read('docs/licenses/signalsmith-linear.txt'))
  } else if (name === 'mpg123-decoder' || name === '@wasm-audio-decoders/common') add(label, mit)
  else if (!files.length) throw Error('Check licensing of ' + name)
  for (const file of files) add(label + ' · ' + file, await read(join(folder, file)))
}
for (const file of [
  '@wasm-audio-decoders/common/src/puff/puff.h',
  '@mediabunny/flac-encoder/licenses/libflac/COPYING.Xiph',
  '@mediabunny/mp3-encoder/licenses/lame/COPYING',
  '@mediabunny/mp3-encoder/licenses/lame/LICENSE',
  '@mediabunny/mp3-encoder/README.md',
  '@mediabunny/flac-encoder/README.md',
])
  add(file, await read('node_modules/' + file))
add('mpg123 · GNU LGPL 2.1', await read('src/media/mpg123-COPYING.txt'))
for (const file of ['emscripten-LICENSE.txt', 'musl-COPYRIGHT.txt', 'compiler-rt-LICENSE.txt']) {
  add('Emscripten 4.0.21 · ' + file, await read('src/media/' + file))
}
for (const [body, labels] of sections) notices.push(labels.join('\n') + '\n\n' + body)
await writeFile('dist/THIRD_PARTY.txt', notices.join('\n' + '='.repeat(70) + '\n\n'))
console.log('Bundled legal texts', sections.size)
