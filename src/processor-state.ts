import type { Effect, Instrument } from './model'
import { VOCAL } from './vocal/settings'
import { vocalReady } from './vocal/dsp/kernel'
import { localPlugins, restorePlugin } from './engine/plugins'

export const pluginVersion = (id: string) =>
  id === VOCAL ? 1 : localPlugins.find((m) => m.id === id)?.version
/** Only descriptors statically present in this build can interpret a
 * version. Unknown built-ins are separately gated by the engine registry.
 * Preserve host parameters such as attack and gain when migrating. */
export function runtimeState<T extends Effect | Instrument>(node: T): T | undefined {
  const version = node.stateVersion
  if (node.type === VOCAL) return vocalReady && (version === undefined || version === 1) ? node : undefined
  if (version === undefined) return node
  const identified = localPlugins.find((m) => m.id === node.type)
  if (!identified) return node
  if (identified.version === version) return node
  if (!Number.isSafeInteger(version) || version < 0 || version > identified.version) return
  try {
    const { module, state } = restorePlugin({ id: node.type, version, params: node.params })
    if (!module) return
    const params = { ...node.params, ...state.params }
    if (node.type === 'phase' && version === 0) delete params.tone
    if (node.type === 'tremolo' && version === 0) delete params.depthPercent
    return { ...node, params, stateVersion: state.version }
  } catch {
    return undefined
  }
}
