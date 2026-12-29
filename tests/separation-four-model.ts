/** Developer benchmark only. No imports from the application into this file's callers at boot. */
export const revision = '486643021f18a4d057d282fff1d11b89a30e9887'
export const delivery = 'https://us.aws.cdn.hf.co/xet-bridge-us/6a59a17ec576ea285245c409/'
const path = 'https://huggingface.co/Best-Practice/spleeter-4stems-onnx/resolve/' + revision + '/'
export const profiles = [
  {
    name: 'vocals',
    bytes: 39361004,
    sha256: '341bd47da8a0ea590178e9d342cbd6ac168cf05f0bf8ce6a62d1ef18f8358701',
  },
  {
    name: 'drums',
    bytes: 39361003,
    sha256: 'fe832ff1b9ea54b7d3fd8256fa464e21dbccb3cafa83d4f72d3ee2d5dc21f997',
  },
  {
    name: 'bass',
    bytes: 39361002,
    sha256: 'be84af108ec6a5b538d35fd5643799393c4c0bbfa21f2ea1308ca1364a076d81',
  },
  {
    name: 'other',
    bytes: 39361003,
    sha256: '9fa7fc4ecbe8d75f0b3c9fea65a0c8b7a32518a7c0ed55339036ad342fb8bedd',
  },
].map((p) => ({ ...p, url: path + p.name + '.onnx' }))
export async function identify(bytes: ArrayBuffer) {
  const data = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(data), (b) => b.toString(16).padStart(2, '0')).join('')
}
export async function verify(data: ArrayBuffer, index: number) {
  const profile = profiles[index]
  if (!profile || data.byteLength !== profile.bytes || (await identify(data)) !== profile.sha256)
    throw Error('Unrecognized model bytes at graph ' + index)
}
