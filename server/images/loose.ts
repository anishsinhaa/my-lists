export function looseTitleHit<T extends { title: string }>(query: string, results: readonly T[]): T | null {
  const word = query.trim().split(/\s+/)[0]?.toLowerCase() ?? ''
  if (word.length === 0) return null
  for (const item of results) {
    if (item.title.trim().toLowerCase().startsWith(word)) return item
  }
  return null
}
