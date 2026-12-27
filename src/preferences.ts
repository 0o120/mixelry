export function preference<T>(key: string, value: T, valid?: (v: T) => boolean): T {
  try {
    const saved = JSON.parse(localStorage.getItem('mixelry:' + key) ?? 'null')
    if (saved === null || typeof saved !== typeof value || Array.isArray(saved) !== Array.isArray(value))
      return value
    if (typeof saved === 'number' && !Number.isFinite(saved)) return value
    return valid && !valid(saved) ? value : saved
  } catch {
    return value
  }
}
export function remember(key: string, v: unknown) {
  try {
    localStorage.setItem('mixelry:' + key, JSON.stringify(v))
    return true
  } catch {
    return false
  }
}
