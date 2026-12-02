import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Check, ChevronLeft, ChevronRight, Heart, X } from 'lucide-react'
import { toast } from 'sonner'
import { PosterImage } from '@/components/common/PosterImage'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { StatusBadge } from '@/design/StatusBadge'
import { StatusGlyph } from '@/design/icons'
import { STATUS_TABLE } from '@/design/statusConfig'
import { thumbnailUrl } from '@/design/archive'
import { parseSheetDate } from '@/lib/dates'
import { displayTitle } from '@/lib/displayTitle'
import { externalRatingLabel, formatRating } from '@/lib/rating'
import { statusLabel } from '@/design/statusConfig'
import type { ThemeId } from '@/types/theme'
import { deleteItem } from '@/services/sheets/itemApi'
import { fetchLists } from '@/services/sheets/listsApi'
import { listsCache } from '@/services/sheets/listsCache'
import { LIST_KIND, MAIN_TAB_IDS, TAB_NAME, type ListId, type MainTabId } from '@/types/lists'
import type { MediaItem } from '@/types/media'
import type { ItemPatch } from '../useSaveItem'
import { RateDialog } from './RateDialog'
import { StarRating } from './StarRating'

const ratingLink = 'text-(--ink-muted) underline-offset-2 hover:text-(--accent) hover:underline focus-visible:text-(--accent) focus-visible:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--accent)'

function addedLine(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const label = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(date)
  return `Added ${label}`
}

function shown(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const text = parseSheetDate(value).trim()
  if (text.length === 0 || text === '-' || text === '–' || text === '—') return null
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) return text.slice(0, 10)
  return text
}

function creatorLabel(listId: ListId): string {
  if (listId === 'books') return 'Author'
  if (listId === 'movies') return 'Director'
  return 'Creator'
}

function DetailGrid({ rows }: { rows: Array<{ label: string; value: string | number | null | undefined }> }) {
  const visible = rows.flatMap((row) => {
    const text = shown(row.value)
    return text === null ? [] : [{ label: row.label, text }]
  })
  if (visible.length === 0) return null
  return (
    <dl className="grid grid-cols-1 gap-y-1 text-sm min-[480px]:grid-cols-[max-content_minmax(0,1fr)] min-[480px]:gap-x-3">
      {visible.map((row) => (
        <Fragment key={row.label}>
          <dt className="text-(--ink-muted)">{row.label}</dt>
          <dd className="min-w-0 wrap-break-word">{row.text}</dd>
        </Fragment>
      ))}
    </dl>
  )
}

function TextBlock({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <p className="text-xs tracking-wide text-(--ink-muted)">{label}</p>
      <div className="text-sm leading-snug">{children}</div>
    </div>
  )
}

function NotesEditor({ value, onSave }: { value: string; onSave: (next: string) => void }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  const skipBlur = useRef(false)
  const empty = value.trim().length === 0

  function commit(next: string) {
    if (skipBlur.current) return
    skipBlur.current = true
    setEditing(false)
    if (next !== value) onSave(next)
  }

  function cancel() {
    skipBlur.current = true
    setDraft(value)
    setEditing(false)
  }

  return (
    <div className="space-y-1">
      <p className="text-xs tracking-wide text-(--ink-muted)">My notes</p>
      {editing ? (
        <div className="space-y-2">
          <textarea
            aria-label="My notes"
            autoFocus
            className="min-h-20 w-full rounded-md border border-(--border) bg-(--surface) p-2 text-base"
            placeholder="Add a note, e.g. on Season 3"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                cancel()
              }
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                commit(draft)
              }
            }}
            onBlur={() => {
              if (skipBlur.current) {
                skipBlur.current = false
                return
              }
              commit(draft)
            }}
          />
          <button type="button" className="min-h-9 rounded-full bg-(--accent) px-3 text-sm text-(--bg)" onMouseDown={(event) => event.preventDefault()} onClick={() => commit(draft)}>Save</button>
        </div>
      ) : (
        <button type="button" className={`w-full rounded-md px-1 py-1 text-left text-sm ${empty ? 'text-(--ink-muted) italic' : ''}`} onClick={() => { skipBlur.current = false; setDraft(value); setEditing(true) }}>
          {empty ? 'Add a note, e.g. on Season 3' : value}
        </button>
      )}
    </div>
  )
}

function StatusMenu({ listId, status, onPick }: { listId: ListId; status: string; onPick: (next: string) => void }) {
  const [open, setOpen] = useState(false)
  const options = STATUS_TABLE[listId]
  const current = status.trim().toLowerCase()
  return (
    <div className="space-y-2">
      {open && options.length > 0 ? (
        <div aria-label="Status" className="max-h-64 overflow-y-auto rounded-t-2xl border border-(--border) bg-(--surface) p-1 shadow-lg">
          {options.map((entry) => {
            const on = entry.value.toLowerCase() === current
            return (
              <button key={entry.value} type="button" aria-pressed={on} className="flex min-h-11 w-full items-center gap-2 rounded-md px-3 text-left text-sm aria-pressed:bg-(--accent) aria-pressed:text-(--bg)" onClick={() => { setOpen(false); if (!on) onPick(entry.value) }}>
                <StatusGlyph name={entry.icon} />
                <span className="min-w-0 flex-1">{statusLabel(listId, entry.value)}</span>
                {on ? <Check aria-hidden="true" className="size-4" /> : null}
              </button>
            )
          })}
        </div>
      ) : null}
      <div className="flex items-center gap-3">
        <StatusBadge listId={listId} size="lg" status={status} />
        {options.length === 0 ? null : (
          <button type="button" aria-expanded={open} className="min-h-11 shrink-0 px-1 text-sm text-(--ink-muted) underline-offset-2 hover:underline" onClick={() => setOpen((value) => !value)}>Change status</button>
        )}
      </div>
    </div>
  )
}

export function ItemModal({ item, items, listId, onClose, onOpen, onSave, onOpenInList, theme, readOnly = false }: {
  item: MediaItem | null
  items: MediaItem[]
  listId: ListId
  onClose: () => void
  onOpen: (item: MediaItem) => void
  onSave: (item: MediaItem, patch: ItemPatch) => Promise<void>
  onOpenInList?: () => void
  theme?: ThemeId
  readOnly?: boolean
}) {
  const queryClient = useQueryClient()
  const [saveState, setSaveState] = useState<{ id: string; phase: 'saving' | 'saved' | 'error' } | null>(null)
  const [rateFor, setRateFor] = useState<string | null>(null)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [confirmItemId, setConfirmItemId] = useState(item?.id ?? null)
  const cancelRemoveRef = useRef<HTMLButtonElement>(null)
  if ((item?.id ?? null) !== confirmItemId) {
    setConfirmItemId(item?.id ?? null)
    setConfirmRemove(false)
  }
  const wasOpen = useRef(false)
  const pushed = useRef(false)
  const closing = useRef(false)
  const locationRef = useRef('')
  const index = item === null ? -1 : items.findIndex((entry) => entry.id === item.id)
  const previous = index > 0 ? items[index - 1] : undefined
  const next = index >= 0 && index < items.length - 1 ? items[index + 1] : undefined

  useEffect(() => {
    locationRef.current = `${window.location.pathname}${window.location.search}${window.location.hash}`
  })

  useEffect(() => {
    if (saveState === null || saveState.phase === 'saving') return undefined
    const timer = window.setTimeout(() => setSaveState(null), 1600)
    return () => window.clearTimeout(timer)
  }, [saveState])

  useEffect(() => {
    if (item === null) {
      wasOpen.current = false
      pushed.current = false
      closing.current = false
      return
    }
    if (wasOpen.current) return
    wasOpen.current = true
    const current = window.history.state
    const base = typeof current === 'object' && current !== null ? current as Record<string, unknown> : {}
    window.history.pushState({ ...base, itemModal: true }, '')
    pushed.current = true
  }, [item])

  useEffect(() => {
    if (item === null) return undefined
    function onPop() {
      const desired = locationRef.current
      const here = `${window.location.pathname}${window.location.search}${window.location.hash}`
      if (here !== desired) {
        const current = window.history.state
        const base = typeof current === 'object' && current !== null ? current as Record<string, unknown> : {}
        window.history.replaceState({ ...base, itemModal: false }, '', desired)
      }
      if (closing.current) {
        closing.current = false
        wasOpen.current = false
        return
      }
      pushed.current = false
      wasOpen.current = false
      onClose()
    }
    window.addEventListener('popstate', onPop, true)
    return () => window.removeEventListener('popstate', onPop, true)
  }, [item, onClose])

  useEffect(() => {
    if (item === null) return undefined
    const onKey = (event: KeyboardEvent) => {
      const target = event.target
      if (rateFor !== null || confirmRemove) return
      if (event.altKey || event.ctrlKey || event.metaKey) return
      if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) return
      if (event.key === 'ArrowLeft' && previous !== undefined) onOpen(previous)
      if (event.key === 'ArrowRight' && next !== undefined) onOpen(next)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [confirmRemove, item, next, onOpen, previous, rateFor])

  function dismiss() {
    if (closing.current) return
    const state = window.history.state
    const modal = typeof state === 'object' && state !== null && (state as { itemModal?: unknown }).itemModal === true
    if (modal && pushed.current) {
      closing.current = true
      pushed.current = false
      onClose()
      window.history.back()
      return
    }
    onClose()
  }

  function isMainTab(id: ListId): id is MainTabId {
    return (MAIN_TAB_IDS as readonly string[]).includes(id)
  }

  async function remove() {
    if (item === null || readOnly || !isMainTab(listId) || removing) return
    const title = item.title
    setRemoving(true)
    try {
      await deleteItem({ tab: listId, titleKey: item.titleKey })
    } catch {
      setRemoving(false)
      toast.error("Couldn't remove")
      return
    }
    dismiss()
    try {
      const fresh = await fetchLists({ refresh: true })
      queryClient.setQueryData(['lists'], fresh)
      listsCache.save(fresh)
    } catch {
      // The row is already gone. The next load picks it up.
    }
    toast.success(`Removed ${title}`)
  }

  function save(patch: ItemPatch) {
    if (item === null || readOnly) return
    const id = item.id
    setSaveState({ id, phase: 'saving' })
    void Promise.resolve(onSave(item, patch)).then(() => {
      setSaveState((current) => current?.id === id ? { id, phase: 'saved' } : current)
    }).catch(() => {
      setSaveState((current) => current?.id === id ? { id, phase: 'error' } : current)
    })
  }

  const finished = shown(item?.extra['date finished'])
  const label = externalRatingLabel(listId)
  const ratingOpen = item !== null && rateFor === item.id

  return (
    <Dialog open={item !== null} onOpenChange={(open) => { if (!open) dismiss() }}>
      <DialogContent
        showCloseButton={false}
        theme={theme}
        className="item-modal gap-0 border-(--border) bg-(--bg) p-0 text-(--ink)"
        onCloseAutoFocus={(event) => event.preventDefault()}
        onInteractOutside={(event) => {
          const target = event.target
          if (!(target instanceof Element) || !target.isConnected) event.preventDefault()
        }}
      >
        {item === null ? <DialogTitle className="sr-only">Item</DialogTitle> : (
          <div className="flex h-[min(92dvh,900px)] max-h-[92dvh] min-h-0 flex-col">
            <div className="flex min-h-0 flex-1 flex-col md:grid md:grid-cols-[minmax(220px,280px)_minmax(0,1fr)] md:overflow-hidden">
            <div className="shrink-0 bg-(--surface) p-4 md:overflow-y-auto">
              <PosterImage alt="" byline={item.creator ?? (item.year === null ? '' : String(item.year))} className="mx-auto w-full max-w-56 md:max-w-none" kind={LIST_KIND[item.listId]} src={thumbnailUrl(item.poster, 'w500')} title={displayTitle(item.title, item.year)} priority />
            </div>
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 md:p-5 md:pr-12">
              <div className="min-w-0">
                <div className="flex items-start gap-2">
                  <DialogTitle className="min-w-0 flex-1 font-(--font-display) text-2xl leading-tight">{displayTitle(item.title, item.year)}</DialogTitle>
                  {readOnly ? (
                    item.favourite ? (
                      <span aria-label="Favourite" className="inline-flex size-9 shrink-0 items-center justify-center">
                        <Heart aria-hidden="true" className="size-5 fill-(--accent) text-(--accent)" />
                      </span>
                    ) : null
                  ) : (
                    <div className="flex h-9 shrink-0 items-center gap-1">
                      <p aria-live="polite" className="flex h-5 w-24 items-center justify-end gap-0.5 text-xs whitespace-nowrap">
                        {saveState?.id === item.id && saveState.phase === 'saving' ? <span className="text-(--ink-muted)">Saving…</span> : null}
                        {saveState?.id === item.id && saveState.phase === 'saved' ? <span className="inline-flex items-center gap-0.5 text-(--accent)"><Check aria-hidden="true" className="size-3" />Saved</span> : null}
                        {saveState?.id === item.id && saveState.phase === 'error' ? <span className="text-(--ink)">Couldn't save</span> : null}
                      </p>
                      <button type="button" aria-label="Favourite" aria-pressed={item.favourite} className="inline-flex size-9 shrink-0 items-center justify-center" onClick={() => save({ favourite: !item.favourite })}>
                        <Heart aria-hidden="true" className={`size-5 ${item.favourite ? 'fill-(--accent) text-(--accent)' : 'text-(--ink-muted)'}`} />
                      </button>
                    </div>
                  )}
                </div>
                <DialogDescription className="sr-only">{displayTitle(item.title, item.year)}</DialogDescription>
                <div className="mt-2"><StatusBadge listId={listId} size="sm" status={item.status} /></div>
                {item.dateAdded === null ? null : <p className="mt-1 text-sm text-(--ink-muted)">{addedLine(item.dateAdded)}</p>}
                {onOpenInList ? <button type="button" className="mt-2 min-h-11 text-sm underline" onClick={onOpenInList}>Open in list</button> : null}
              </div>
              {shown(item.why) === null ? null : <TextBlock label="About">{item.why}</TextBlock>}
              <DetailGrid rows={[
                { label: 'Year', value: item.year },
                { label: creatorLabel(listId), value: item.creator },
                { label: 'Franchise', value: item.franchise },
                { label: 'Platform', value: listId === 'games' ? item.platform : null },
                { label, value: item.imdbRating === null ? null : `${formatRating(item.imdbRating)} / 10` },
                { label: 'My rating', value: item.myRating === null ? null : `${formatRating(item.myRating)} / 10` },
                { label: 'Date finished', value: finished },
              ]} />
              {item.genres.length === 0 ? null : (
                <div className="flex flex-wrap gap-1.5">
                  {item.genres.map((genre) => <span key={genre} className="rounded-full border border-(--border) px-2 py-0.5 text-xs">{genre}</span>)}
                </div>
              )}
              {readOnly ? null : (
                <div>
                  <StarRating value={item.myRating} onChange={(myRating) => save({ myRating })} />
                  <p className="mt-1.5 text-left text-xs text-(--ink-muted)">
                    {item.myRating === null ? (
                      <button type="button" className={ratingLink} onClick={() => setRateFor(item.id)}>Rate exactly</button>
                    ) : (
                      <>{formatRating(item.myRating)} / 10 · <button type="button" className={ratingLink} onClick={() => setRateFor(item.id)}>Edit</button> · <button type="button" className={ratingLink} onClick={() => save({ myRating: null })}>Clear</button></>
                    )}
                  </p>
                </div>
              )}
              {readOnly ? (
                item.notes.trim().length === 0 ? null : <TextBlock label="My notes">{item.notes}</TextBlock>
              ) : (
                <NotesEditor key={item.id} value={item.notes} onSave={(notes) => save({ notes })} />
              )}
              {readOnly ? <StatusBadge listId={listId} size="lg" status={item.status} /> : <StatusMenu key={`${item.id}-status`} listId={listId} status={item.status} onPick={(status) => save({ status })} />}
              {readOnly || !isMainTab(listId) ? null : (
                <button type="button" className="min-h-11 self-start text-sm text-(--ink-muted) hover:text-destructive" onClick={() => setConfirmRemove(true)}>Remove from list</button>
              )}
            </div>
            </div>
            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-(--border) bg-(--bg) px-3 py-1 pb-[max(0.25rem,env(safe-area-inset-bottom))]">
              <div className="flex items-center gap-1">
                {items.length > 1 && index >= 0 ? (
                  <>
                    <button type="button" aria-keyshortcuts="ArrowLeft" aria-label={previous === undefined ? 'Previous' : `Previous: ${displayTitle(previous.title, previous.year)}`} className="inline-flex size-9 items-center justify-center rounded-md border border-(--border) disabled:opacity-30" disabled={previous === undefined} onClick={() => { if (previous !== undefined) onOpen(previous) }}>
                      <ChevronLeft aria-hidden="true" className="size-4" />
                    </button>
                    <p aria-live="polite" className="min-w-10 text-center text-xs tabular-nums text-(--ink-muted)">{index + 1} / {items.length}</p>
                    <button type="button" aria-keyshortcuts="ArrowRight" aria-label={next === undefined ? 'Next' : `Next: ${displayTitle(next.title, next.year)}`} className="inline-flex size-9 items-center justify-center rounded-md border border-(--border) disabled:opacity-30" disabled={next === undefined} onClick={() => { if (next !== undefined) onOpen(next) }}>
                      <ChevronRight aria-hidden="true" className="size-4" />
                    </button>
                  </>
                ) : null}
              </div>
              <button type="button" aria-label="Close" className="inline-flex h-9 items-center gap-1 rounded-md px-2 text-sm" onClick={dismiss}>
                <X aria-hidden="true" className="size-4" />
                Close
              </button>
            </div>
          </div>
        )}
        <DialogClose aria-label="Close" className="absolute top-3 right-3 hidden size-9 items-center justify-center rounded-md text-(--ink) md:inline-flex">
          <X aria-hidden="true" className="size-4" />
        </DialogClose>
        {item === null ? null : (
          <RateDialog
            open={ratingOpen}
            theme={theme}
            value={item.myRating}
            onCancel={() => setRateFor(null)}
            onSave={(myRating) => { setRateFor(null); save({ myRating }) }}
          />
        )}
        {item === null ? null : (
          <Dialog open={confirmRemove} onOpenChange={(open) => { if (!open && !removing) setConfirmRemove(false) }}>
            <DialogContent
              showCloseButton={false}
              theme={theme}
              className="border-(--border) bg-(--bg) text-(--ink)"
              onOpenAutoFocus={(event) => { event.preventDefault(); cancelRemoveRef.current?.focus() }}
            >
              <DialogTitle className="font-(--font-display) text-xl">Remove {item.title}?</DialogTitle>
              <DialogDescription>This deletes it from your {TAB_NAME[listId]} list in the sheet. This can't be undone.</DialogDescription>
              <div className="flex flex-wrap justify-end gap-2">
                <button ref={cancelRemoveRef} type="button" className="inline-flex min-h-11 items-center rounded-md border border-(--border) px-4 text-sm" disabled={removing} onClick={() => setConfirmRemove(false)}>Cancel</button>
                <button type="button" className="inline-flex min-h-11 items-center rounded-md bg-destructive px-4 text-sm text-white disabled:opacity-50" disabled={removing} onClick={() => void remove()}>Remove</button>
              </div>
            </DialogContent>
          </Dialog>
        )}
      </DialogContent>
    </Dialog>
  )
}
