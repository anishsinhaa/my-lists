import { useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { PosterImage } from '@/components/common/PosterImage'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { thumbnailUrl } from '@/design/archive'
import { statusLabel, STATUS_TABLE } from '@/design/statusConfig'
import { FILTER_CONFIG } from '@/features/lists/filters/filterConfig'
import { externalRatingLabel } from '@/lib/rating'
import { ApiError } from '@/services/http/apiFetch'
import { createItem, draftItem } from '@/services/sheets/itemApi'
import { fetchLists } from '@/services/sheets/listsApi'
import { listsCache } from '@/services/sheets/listsCache'
import { LIST_KIND, MAIN_TAB_IDS, TAB_NAME, type MainTabId } from '@/types/lists'
import type { ItemDraft } from '@/types/api'

const control = 'min-h-11 w-full rounded-md border border-(--border) bg-(--surface) px-3 text-base'

interface FormState {
  tab: MainTabId
  title: string
  year: string
  genre: string
  status: string
  creator: string
  franchise: string
  platform: string
  imdbRating: string
  myRating: string
  description: string
  notes: string
  poster: string | null
}

function defaultStatus(tab: MainTabId): string {
  return tab === 'books' ? 'Want to buy' : 'Want to'
}

function asTab(value: string): MainTabId {
  const found = MAIN_TAB_IDS.find((id) => id === value)
  return found ?? 'movies'
}

function formFromDraft(draft: ItemDraft): FormState {
  return {
    tab: draft.tab,
    title: draft.title,
    year: draft.year === null ? '' : String(draft.year),
    genre: draft.genre,
    status: draft.status,
    creator: draft.creator,
    franchise: draft.franchise,
    platform: draft.platform,
    imdbRating: draft.imdbRating === null ? '' : String(draft.imdbRating),
    myRating: draft.myRating === null ? '' : String(draft.myRating),
    description: draft.description,
    notes: draft.notes,
    poster: draft.poster,
  }
}

function withTab(current: FormState, next: MainTabId): FormState {
  const allowed = STATUS_TABLE[next].some((row) => row.value === current.status)
  return { ...current, tab: next, status: allowed ? current.status : defaultStatus(next), platform: next === 'games' ? current.platform : '' }
}

function yearOf(value: string): number | null | undefined {
  const trimmed = value.trim()
  if (trimmed.length === 0) return null
  if (!/^\d{4}$/.test(trimmed)) return undefined
  const year = Number(trimmed)
  if (year < 1880 || year > 2100) return undefined
  return year
}

function ratingOf(value: string): number | null | undefined {
  const trimmed = value.trim()
  if (trimmed.length === 0) return null
  const number = Number(trimmed)
  if (!Number.isFinite(number) || number < 0 || number > 10) return undefined
  const rounded = Math.round(number * 10) / 10
  if (Math.abs(rounded * 10 - Math.round(rounded * 10)) > 1e-6) return undefined
  return rounded
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5 text-sm">
      <span className="text-xs font-medium text-(--ink-muted)">{label}</span>
      {children}
    </label>
  )
}

export function AddItemModal({ listId, onClose }: { listId?: MainTabId; onClose: () => void }) {
  const queryClient = useQueryClient()
  const [query, setQuery] = useState('')
  const [tabChoice, setTabChoice] = useState<MainTabId | 'auto'>(listId ?? 'auto')
  const [form, setForm] = useState<FormState | null>(null)
  const [warning, setWarning] = useState<string | null>(null)
  const [already, setAlready] = useState(false)
  const [force, setForce] = useState(false)
  const [finding, setFinding] = useState(false)
  const [saving, setSaving] = useState(false)
  const busy = finding || saving

  async function find() {
    const text = query.trim()
    if (text.length === 0 || busy) return
    setFinding(true)
    try {
      const result = await draftItem({ query: text, ...(tabChoice === 'auto' ? {} : { tab: tabChoice }) })
      setForm(formFromDraft(result.draft))
      setWarning(result.warning ?? null)
      setAlready(result.alreadyInList)
      setForce(false)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not look that up')
    } finally {
      setFinding(false)
    }
  }

  async function save() {
    if (form === null || busy) return
    const title = form.title.trim()
    if (title.length === 0) {
      toast.error('Add a title first')
      return
    }
    const year = yearOf(form.year)
    const myRating = ratingOf(form.myRating)
    const imdbRating = ratingOf(form.imdbRating)
    if (year === undefined) {
      toast.error('Enter a four-digit year')
      return
    }
    if (myRating === undefined || imdbRating === undefined) {
      toast.error('Ratings go from 0 to 10')
      return
    }
    setSaving(true)
    try {
      await createItem({
        tab: form.tab,
        title,
        year,
        genre: form.genre.trim(),
        status: form.status,
        description: form.description.trim(),
        notes: form.notes.trim(),
        poster: form.poster,
        creator: form.creator.trim() || null,
        franchise: form.franchise.trim() || null,
        platform: form.tab === 'games' ? form.platform.trim() || null : null,
        imdbRating,
        myRating,
        ...(force ? { force: true } : {}),
      })
      const fresh = await fetchLists({ refresh: true })
      queryClient.setQueryData(['lists'], fresh)
      listsCache.save(fresh)
      toast.success(`Added ${title}`)
      onClose()
    } catch (error) {
      if (error instanceof ApiError && error.code === 'conflict') {
        setAlready(true)
        toast.error('Already in this list')
        return
      }
      toast.error(error instanceof Error ? error.message : 'Could not add that title')
    } finally {
      setSaving(false)
    }
  }

  const labels = form === null ? null : FILTER_CONFIG[form.tab]
  return (
    <Dialog open onOpenChange={(next) => { if (!next && !saving) onClose() }}>
      <DialogContent className="max-h-[min(92dvh,44rem)] overflow-y-auto pb-[max(1.5rem,env(safe-area-inset-bottom))]" showCloseButton>
        <DialogTitle className="font-(--font-display) text-2xl">Add a title</DialogTitle>
        <DialogDescription>{form === null ? 'Name it, then check the details before it goes on a list.' : 'Edit anything before saving.'}</DialogDescription>
        {form === null ? (
          <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); void find() }}>
            <Field label="What do you want to add?">
              <input autoFocus className={control} disabled={finding} placeholder="e.g. dune 2 want to movie, finished severance 9.2, playing elden ring pc" value={query} onChange={(event) => setQuery(event.target.value)} />
            </Field>
            <Field label="List">
              <select aria-label="List" className={control} disabled={finding} value={tabChoice} onChange={(event) => setTabChoice(event.target.value === 'auto' ? 'auto' : asTab(event.target.value))}>
                <option value="auto">Auto</option>
                {MAIN_TAB_IDS.map((id) => <option key={id} value={id}>{TAB_NAME[id]}</option>)}
              </select>
            </Field>
            <button type="submit" className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-md border border-[#8c6b3a] bg-[linear-gradient(180deg,#d7b56a,#8d6840)] px-4 text-sm font-medium text-[#1a1208] disabled:opacity-50" disabled={busy || query.trim().length === 0}>
              {finding ? <><Loader2 aria-hidden="true" className="size-4 animate-spin" /> Looking up details…</> : 'Find & fill'}
            </button>
            {finding ? <p className="text-xs text-(--ink-muted)" role="status">Looking up details…</p> : null}
          </form>
        ) : labels === null ? null : (
          <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); void save() }}>
            {warning !== null ? <p className="rounded-md border border-(--border) bg-(--surface-2) p-3 text-sm text-(--ink-muted)" role="status">{warning}</p> : null}
            {already ? <p className="rounded-md border border-(--brass) bg-(--surface-2) p-3 text-sm" role="status">This title is already on your {TAB_NAME[form.tab]} list.</p> : null}
            <div className="grid gap-4 sm:grid-cols-[7rem_minmax(0,1fr)]">
              <PosterImage alt="" byline={form.creator} className="mx-auto w-28 sm:w-full" kind={LIST_KIND[form.tab]} src={thumbnailUrl(form.poster, 'w342')} title={form.title.trim().length === 0 ? 'Untitled' : form.title} />
              <div className="space-y-4">
                <Field label="Title">
                  <input className={control} value={form.title} onChange={(event) => { setForm({ ...form, title: event.target.value }); setAlready(false); setForce(false) }} />
                </Field>
                <Field label="List">
                  <select aria-label="List" className={control} value={form.tab} onChange={(event) => { setForm(withTab(form, asTab(event.target.value))); setAlready(false); setForce(false) }}>
                    {MAIN_TAB_IDS.map((id) => <option key={id} value={id}>{TAB_NAME[id]}</option>)}
                  </select>
                </Field>
                <Field label="Status">
                  <select aria-label="Status" className={control} value={form.status} onChange={(event) => setForm({ ...form, status: event.target.value })}>
                    {STATUS_TABLE[form.tab].map((row) => <option key={row.value} value={row.value}>{statusLabel(form.tab, row.value)}</option>)}
                    {STATUS_TABLE[form.tab].some((row) => row.value === form.status) ? null : <option value={form.status}>{form.status}</option>}
                  </select>
                </Field>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Year">
                <input className={control} inputMode="numeric" value={form.year} onChange={(event) => setForm({ ...form, year: event.target.value })} />
              </Field>
              <Field label="Genre">
                <input className={control} value={form.genre} onChange={(event) => setForm({ ...form, genre: event.target.value })} />
              </Field>
              <Field label={labels.creatorLabel}>
                <input className={control} value={form.creator} onChange={(event) => setForm({ ...form, creator: event.target.value })} />
              </Field>
              <Field label={labels.franchiseLabel}>
                <input className={control} value={form.franchise} onChange={(event) => setForm({ ...form, franchise: event.target.value })} />
              </Field>
              {form.tab === 'games' ? (
                <div className="sm:col-span-2">
                  <Field label="Platform">
                    <input className={control} value={form.platform} onChange={(event) => setForm({ ...form, platform: event.target.value })} />
                  </Field>
                </div>
              ) : null}
              <Field label={`${externalRatingLabel(form.tab)} rating`}>
                <input className={control} inputMode="decimal" value={form.imdbRating} onChange={(event) => setForm({ ...form, imdbRating: event.target.value })} />
              </Field>
              <Field label="My rating">
                <input className={control} inputMode="decimal" placeholder="Optional" value={form.myRating} onChange={(event) => setForm({ ...form, myRating: event.target.value })} />
              </Field>
            </div>
            <Field label="About">
              <textarea aria-label="About" className="min-h-24 w-full rounded-md border border-(--border) bg-(--surface) p-3 text-base" value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} />
            </Field>
            <Field label="My notes">
              <textarea aria-label="My notes" className="min-h-20 w-full rounded-md border border-(--border) bg-(--surface) p-3 text-base" value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} />
            </Field>
            {already ? (
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input checked={force} type="checkbox" onChange={(event) => setForce(event.target.checked)} />
                Add another copy
              </label>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <button type="button" className="inline-flex min-h-11 items-center rounded-md border border-(--border) px-4 text-sm" disabled={busy} onClick={() => setForm(null)}>Back</button>
              <button type="submit" className="inline-flex min-h-11 flex-1 items-center justify-center rounded-md border border-[#8c6b3a] bg-[linear-gradient(180deg,#d7b56a,#8d6840)] px-4 text-sm font-medium text-[#1a1208] disabled:opacity-50" disabled={busy || form.title.trim().length === 0}>
                {saving ? 'Saving…' : 'Save to list'}
              </button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
