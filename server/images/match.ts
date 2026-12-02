import { normalizeTitle } from '../../src/lib/normalize.js'
import type { PosterLookup } from './types.js'

export const MIN_CONFIDENCE = 0.6

export function scoreMatch(wanted: PosterLookup, candidate: { title: string; year: number | null }): number {
  const left = normalizeTitle(wanted.title)
  const right = normalizeTitle(candidate.title)
  const compact = left.replaceAll(' ', '')
  const exact = left.length > 0 && (left === right || compact === right.replaceAll(' ', ''))
  if (!exact && !(left.length > 0 && (right.includes(left) || left.includes(right)))) return 0
  let score = exact ? 0.7 : 0.45
  if (wanted.year !== null && candidate.year !== null) {
    const diff = Math.abs(wanted.year - candidate.year)
    if (diff === 0) score += 0.3
    else if (diff === 1 && exact) score += 0.15
    else if (diff !== 1) score -= 0.3
  }
  return Math.max(0, Math.min(1, score))
}

export function onlyCandidate<T extends { title: string; year: number | null }>(wanted: PosterLookup, candidates: T[]): { item: T; confidence: number } | null {
  if (wanted.year === null || candidates.length !== 1) return null
  const item = candidates[0]
  if (item === undefined || item.year !== wanted.year) return null
  return { item, confidence: MIN_CONFIDENCE }
}

export function bestMatch<T extends { title: string; year: number | null }>(wanted: PosterLookup, candidates: T[]): { item: T; confidence: number } | null {
  let best: { item: T; confidence: number } | null = null
  for (const item of candidates) {
    const confidence = scoreMatch(wanted, item)
    if (best === null || confidence > best.confidence) best = { item, confidence }
  }
  if (best === null || best.confidence < MIN_CONFIDENCE) return null
  return best
}
