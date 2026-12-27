export type BroadcastFields = {
  description?: string
  originator?: string
  originatorReference?: string
  originationDate?: string
  originationTime?: string
}

function calendar(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false
  const [year, month, day] = date.split('-').map(Number)
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  return month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1]
}
function clock(time: string) {
  return /^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(time)
}
export function sourceFields(meta: Record<string, string> | undefined): BroadcastFields {
  const { description, originator, originatorReference, originationDate, originationTime } = meta ?? {}
  return {
    description: description?.slice(0, 256),
    originator: originator?.slice(0, 32),
    originatorReference: originatorReference?.slice(0, 32),
    originationDate: originationDate && calendar(originationDate) ? originationDate : '',
    originationTime: originationTime && clock(originationTime) ? originationTime : '',
  }
}
export function validateBroadcast(fields?: BroadcastFields) {
  if (!fields) return
  if (fields.originationDate && !calendar(fields.originationDate))
    throw new Error('Enter a valid broadcast date in YYYY-MM-DD form.')
  if (fields.originationTime && !clock(fields.originationTime))
    throw new Error('Enter broadcast time in HH:MM:SS form.')
  if (
    (fields.description?.length ?? 0) > 256 ||
    (fields.originator?.length ?? 0) > 32 ||
    (fields.originatorReference?.length ?? 0) > 32
  )
    throw new Error('Broadcast description accepts 256 characters. The two originator fields accept 32 each.')
}

/** Preserve fractional project frames until the final output sample.
 * An odd 96 kHz source reference can fall halfway between two 48 kHz frames. */
export function broadcastSample(start: number, origin: number, rate: number, projectRate: number) {
  if (!Number.isFinite(origin) || origin < 0 || origin > 1e12)
    throw new Error('Choose a supported non-negative broadcast origin.')
  const reference = Math.round(((start + origin) * rate) / projectRate)
  if (!Number.isSafeInteger(reference) || reference < 0) throw new Error('Invalid Broadcast Wave reference.')
  return reference
}
