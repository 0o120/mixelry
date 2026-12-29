import { layouts, type Layout, type Speaker } from './model'

/** Nominal 4+5+0 and 4+7+0 listener geometry. Only upward directions
 * are offered. These are the triangles and planar side/rear trapezoids
 * of each unit-sphere hull, plus the zenith shared by the four heights. */
type Vertex = Speaker | 'zenith'
type Vec = readonly [number, number, number]
type Face = { corners: Vertex[]; weights: Vec[] }
type Wall = { a: number; b: number; corners: Speaker[] }
type Mesh = { faces: Face[]; walls: Wall[]; index: Map<Speaker, number> }
const rad = Math.PI / 180
const zenith: Speaker[] = ['TFL', 'TFR', 'TBL', 'TBR']
function unit(azimuth: number, elevation: number): Vec {
  const a = azimuth * rad,
    e = elevation * rad,
    c = Math.cos(e)
  return [Math.sin(a) * c, Math.cos(a) * c, Math.sin(e)]
}
function cross(u: Vec, v: Vec): Vec {
  return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
}
function dot(u: Vec, v: Vec) {
  return u[0] * v[0] + u[1] * v[1] + u[2] * v[2]
}
function vector(a: Vec, b: Vec, c: Vec): Vec {
  const n = cross(b, c)
  const m = dot(a, n)
  return [n[0] / m, n[1] / m, n[2] / m]
}
function geometry(layout: Layout): Mesh {
  const wide = layout === '7.1.4'
  const upper = wide ? 45 : 30,
    rear = wide ? 135 : 110
  const positions: Record<Exclude<Vertex, 'LFE'>, Vec> = {
    FL: unit(30, 0),
    FR: unit(-30, 0),
    FC: unit(0, 0),
    BL: unit(rear, 0),
    BR: unit(-rear, 0),
    SL: unit(90, 0),
    SR: unit(-90, 0),
    TFL: unit(upper, 30),
    TFR: unit(-upper, 30),
    TBL: unit(rear, 30),
    TBR: unit(-rear, 30),
    zenith: [0, 0, 1],
  }
  const faces: Face[] = [],
    walls: Wall[] = []
  function triangle(i: keyof typeof positions, j: keyof typeof positions, k: keyof typeof positions) {
    const a = positions[i],
      b = positions[j],
      c = positions[k]
    faces.push({ corners: [i, j, k], weights: [vector(a, b, c), vector(b, c, a), vector(c, a, b)] })
  }
  triangle('FC', 'FL', 'TFL')
  triangle('FC', 'FR', 'TFR')
  triangle('FC', 'TFL', 'TFR')
  if (wide) {
    triangle('FL', 'SL', 'TFL')
    triangle('FR', 'SR', 'TFR')
    triangle('BL', 'SL', 'TBL')
    triangle('BR', 'SR', 'TBR')
    triangle('SL', 'TFL', 'TBL')
    triangle('SR', 'TFR', 'TBR')
  } else {
    walls.push({ a: 30, b: rear, corners: ['FL', 'BL', 'TFL', 'TBL'] })
    walls.push({ a: 360 - rear, b: 330, corners: ['BR', 'FR', 'TBR', 'TFR'] })
  }
  walls.push({ a: rear, b: 360 - rear, corners: ['BL', 'BR', 'TBL', 'TBR'] })
  triangle('TFL', 'TFR', 'zenith')
  triangle('TFL', 'TBL', 'zenith')
  triangle('TFR', 'TBR', 'zenith')
  triangle('TBL', 'TBR', 'zenith')
  return { faces, walls, index: new Map(layouts[layout].map((id, i) => [id, i])) }
}

const meshes = new Map<Layout, Mesh>()
function normalize(g: Float64Array) {
  const n = Math.hypot(...g)
  for (let i = 0; i < g.length; i++) g[i] /= n
  return g
}
export function elevatedGains(layout: Layout, azimuth: number, elevation: number) {
  if (!layout.endsWith('.4')) throw Error('Choose four height speakers for elevated objects.')
  let mesh = meshes.get(layout)
  if (!mesh) meshes.set(layout, (mesh = geometry(layout)))
  const { faces, walls, index } = mesh
  const d = unit(azimuth, elevation)
  const gain = new Float64Array(index.size)
  for (const face of faces) {
    const weights = face.weights.map((axis) => dot(axis, d))
    if (weights.some((v) => v < -1e-10)) continue
    for (let i = 0; i < 3; i++) {
      const key = face.corners[i]
      const w = Math.max(0, weights[i])
      if (key === 'zenith') for (const top of zenith) gain[index.get(top)!] += w * 0.5
      else gain[index.get(key)!] += w
    }
    return normalize(gain)
  }
  // Both upper edges are vertically aligned with their lower pair in
  // these layouts. The bilinear quad solution then separates into one
  // horizontal sine law and one elevation ratio for the projected width.
  const angle = azimuth < 0 ? azimuth + 360 : azimuth
  for (const { a, b, corners } of walls) {
    if (angle < a || angle > b) continue
    const x = Math.sin((b - angle) * rad),
      y = Math.sin((angle - a) * rad)
    const projection = Math.sin((b - a) * rad) * d[2]
    const top =
      projection / (Math.cos(elevation * rad) * 0.5 * (x + y) + projection * (1 - Math.cos(30 * rad)))
    if (top > 1 + 1e-10) continue
    const t = Math.min(1, top)
    gain[index.get(corners[0])!] = x * (1 - t)
    gain[index.get(corners[1])!] = y * (1 - t)
    gain[index.get(corners[2])!] = x * t
    gain[index.get(corners[3])!] = y * t
    return normalize(gain)
  }
  throw Error('The object position falls outside the speaker layout.')
}
