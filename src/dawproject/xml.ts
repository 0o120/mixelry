import { LIMIT, requireValid, type ExchangeReport } from './types'
export type Unit = 'beats' | 'seconds'

export function xmlTree(raw: string, expected: 'Project' | 'MetaData') {
  const body = raw.trimStart().replace(/^<\?xml\s+[^?]*\?>/, '')
  requireValid(
    !/<!\s*(?:DOCTYPE|ENTITY)|<\?/i.test(body),
    'DAWproject XML declarations, external entities and instructions are not allowed.',
  )
  let elements = 0
  for (let i = 0; i < raw.length; i++)
    if (raw.charCodeAt(i) === 60 && raw[i + 1] !== '/' && ++elements > LIMIT.nodes)
      throw Error('Too many XML elements in DAWproject.')
  const doc = new DOMParser().parseFromString(raw, 'application/xml')
  const root = doc.documentElement
  requireValid(
    root?.tagName === expected && !doc.getElementsByTagName('parsererror').length,
    'Malformed ' + expected + ' XML.',
  )
  const ids = new Map<string, Element>()
  const stack: { node: Element; depth: number }[] = [{ node: root, depth: 0 }]
  while (stack.length) {
    const { node, depth } = stack.pop()!
    requireValid(
      depth <= LIMIT.depth && !node.namespaceURI && node.attributes.length <= 48,
      'Unsupported XML nesting or namespace.',
    )
    requireValid(
      !/^(?:script|iframe|object|embed|html|style|svg|link|base)$/i.test(node.tagName),
      'Executable or linked XML content is forbidden.',
    )
    for (const attribute of node.attributes) {
      requireValid(
        attribute.value.length <= 16384 &&
          !/^(?:href|xlink:href|xml:base|onload|onerror)$/i.test(attribute.name),
        'Invalid XML attribute or external reference.',
      )
    }
    const key = node.getAttribute('id')
    if (key !== null) {
      requireValid(
        key.length > 0 && key.length <= 256 && !/\s/.test(key) && !ids.has(key),
        'Missing or duplicate DAWproject ID.',
      )
      ids.set(key, node)
    }
    for (const child of node.children) stack.push({ node: child, depth: depth + 1 })
  }
  if (expected === 'Project') {
    for (const node of root.querySelectorAll(
      'Clip[reference], Channel[destination], Send[destination], Target[parameter], [track]',
    )) {
      for (const key of ['reference', 'destination', 'parameter', 'track']) {
        if (node.hasAttribute(key))
          requireValid(ids.has(attr(node, key)), 'Unresolved DAWproject ' + key + ' reference.')
      }
    }
  }
  return { root, ids }
}
export function attr(node: Element | undefined, key: string, fallback = '') {
  const value = node?.getAttribute(key)
  return value === null || value === undefined ? fallback : value
}
export function label(node: Element | undefined, fallback: string) {
  const value = attr(node, 'name').trim() || fallback
  requireValid(value.length <= 4096, 'DAWproject label is too long.')
  return value
}
export function color(node: Element) {
  const value = attr(node, 'color')
  return /^#[\da-f]{6}$/i.test(value) ? value : undefined
}
export function children(node: Element | undefined, tag: string) {
  return node ? Array.from(node.children).filter((child) => child.tagName === tag) : []
}
export function one(node: Element | undefined, tag: string, required = false) {
  const rows = children(node, tag)
  requireValid(
    rows.length <= 1 && (!required || rows.length === 1),
    'Expected ' + (required ? 'one ' : 'at most one ') + tag + ' in ' + (node?.tagName ?? 'project') + '.',
  )
  return rows[0] as Element | undefined
}
export function number(node: Element, key: string, fallback?: number) {
  if (!node.hasAttribute(key) && fallback !== undefined) return fallback
  const raw = attr(node, key).trim()
  const n = Number(raw)
  requireValid(
    /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$/.test(raw) &&
      Number.isFinite(n) &&
      Math.abs(n) <= LIMIT.frames,
    'Invalid ' + node.tagName + ' ' + key + '.',
  )
  return n
}
export function integer(node: Element, key: string, min: number, max: number, fallback?: number) {
  const n = number(node, key, fallback)
  requireValid(Number.isInteger(n) && n >= min && n <= max, 'Invalid ' + node.tagName + ' ' + key + '.')
  return n
}
export function bool(node: Element | undefined, key: string, fallback: boolean) {
  if (!node?.hasAttribute(key)) return fallback
  const value = attr(node, key)
  requireValid(['true', 'false', '1', '0'].includes(value), 'Invalid ' + node.tagName + ' ' + key + '.')
  return value === 'true' || value === '1'
}
export function unit(node: Element | undefined, fallback: Unit, key = 'timeUnit'): Unit {
  const value = attr(node, key, fallback)
  requireValid(value === 'beats' || value === 'seconds', 'Unsupported DAWproject time unit.')
  return value
}
export function unexpected(
  node: Element | undefined,
  allowed: string[],
  report: ExchangeReport,
  scope: string,
) {
  if (!node) return
  for (const child of node.children)
    if (!allowed.includes(child.tagName))
      report.warn(scope, child.tagName + ' is outside this exchange subset and was omitted.')
}

export function escape(value: string) {
  return value
    .replace(/[^\t\n\r\x20-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '\ufffd')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll('\r', '&#13;')
    .replaceAll('\n', '&#10;')
    .replaceAll('\t', '&#9;')
}
type Attributes = Record<string, number | boolean | string | undefined>
/** Tags come from fixed schema names only. Text and attributes are escaped. */
export function element(tag: string, attrs: Attributes = {}, body = '') {
  let xml = '<' + tag
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined) continue
    if (typeof value === 'number' && !Number.isFinite(value))
      throw Error('Invalid numeric value for ' + tag + '.')
    xml += ' ' + name + '="' + escape(String(value)) + '"'
  }
  return body ? xml + '>' + body + '</' + tag + '>' : xml + '/>'
}
export function documentXml(body: string, limit: number) {
  const data = new Blob(['<?xml version="1.0" encoding="UTF-8"?>\n', body], { type: 'application/xml' })
  requireValid(data.size <= limit, 'DAWproject XML exceeds the document size limit.')
  return data
}
/** Report unsupported vendor properties as inert text. Never round-trip a
 * foreign markup fragment through the project model or the interface. */
export function auditProperties(root: Element, report: ExchangeReport) {
  const allowed: Record<string, string> = {
    Project: 'version',
    Application: 'name version',
    Transport: '',
    Structure: '',
    Track: 'name color comment loaded contentType',
    Channel: 'role audioChannels destination solo',
    Volume: 'unit value min max',
    Pan: 'unit value min max',
    Mute: 'value',
    Enable: 'value',
    Send: 'type destination',
    Sends: '',
    Tempo: 'unit value min max',
    TimeSignature: 'numerator denominator',
    Arrangement: 'name',
    Clip: 'time duration contentTimeUnit playStart playStop loopStart loopEnd fadeTimeUnit fadeInTime fadeOutTime enable reference name color',
    Lanes: 'track timeUnit',
    Clips: 'track timeUnit',
    Notes: 'track timeUnit',
    Points: 'track timeUnit unit',
    Note: 'time duration channel key vel rel',
    Target: 'parameter expression channel key controller',
    RealPoint: 'time value interpolation',
    IntegerPoint: 'time value',
    EnumPoint: 'time value',
    Audio: 'sampleRate channels duration algorithm track timeUnit name',
    File: 'path external',
    Warps: 'track timeUnit contentTimeUnit',
    Warp: 'time contentTime',
    Marker: 'name time color',
    Markers: 'track timeUnit',
    markers: 'track timeUnit',
    TempoAutomation: 'track timeUnit unit',
    TimeSignatureAutomation: 'track timeUnit unit',
    TimeSignaturePoint: 'time numerator denominator',
  }
  const stack: Element[] = [root]
  while (stack.length) {
    const e = stack.pop()!
    const tag = e.tagName
    if (!Object.hasOwn(allowed, tag)) continue
    const valid = allowed[tag].split(' ')
    for (const a of e.attributes) {
      if (a.name === 'id' || valid.includes(a.name)) continue
      if (a.name === 'name' && ['Volume', 'Pan', 'Mute', 'Tempo', 'TimeSignature'].includes(tag)) continue
      report.warn(tag, 'The “' + a.name + '” property was omitted.')
    }
    if (attr(e, 'color') && !color(e)) report.warn(tag, 'Only six-digit RGB colors are preserved.')
    for (const child of e.children) stack.push(child)
  }
}
