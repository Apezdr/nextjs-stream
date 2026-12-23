'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { formatCount, formatSize, formatTitles, lastWatchedWords } from '@src/lib/adminLibrary/format'
import { setKeptAction } from '@src/lib/adminLibrary/keepActions'
import { daysOfRoom } from '@src/lib/adminLibrary/room'
import DeleteDialog from './DeleteDialog'
import TitleLink from './TitleLink'
import { BAR_BUTTON, BUTTON, CELL, DANGER_BUTTON, HEAD_CELL, SMALL, TABLE } from './styles'

const GIB = 1024 ** 3
const GOALS = [
  { label: '500 GB', bytes: 500 * GIB },
  { label: '1 TB', bytes: 1024 * GIB },
  { label: '2 TB', bytes: 2048 * GIB },
]
const ROWS_AT_A_TIME = 25
/** The bar shows two months: beyond that nobody needs to act. */
const BAR_DAYS = 60

const sum = (rows) => rows.reduce((total, row) => total + row.bytes, 0)
const daysWords = (days) => (days < 1 ? 'Less than a day' : `About ${formatCount(days)} ${days === 1 ? 'day' : 'days'}`)

function RoomCard({ room, tickedBytes, onGoal }) {
  const now = room?.days ?? null
  const after = room ? daysOfRoom(room.freeBytes + tickedBytes, room.perDayBytes) : null

  let heading = 'Room left'
  if (now !== null) {
    heading = tickedBytes > 0 ? `${daysWords(after)} of room, up from ${formatCount(now)}` : `${daysWords(now)} of room left`
  } else if (room) {
    heading = `${formatSize(room.freeBytes + tickedBytes)} free${tickedBytes > 0 ? `, up from ${formatSize(room.freeBytes)}` : ''}`
  }

  const percent = (days) => Math.min(100, (days / BAR_DAYS) * 100)
  return (
    <section aria-label="Room left" className="flex flex-wrap items-center gap-x-10 gap-y-6 rounded-lg border border-gray-200 bg-white p-6">
      <div className="min-w-0 flex-[999_1_26rem]">
        <h2 className="text-xl font-semibold text-gray-900">{heading}</h2>
        <p className="mt-1 text-sm text-gray-500">
          {room
            ? now === null
              ? `Of ${formatSize(room.totalBytes)} on ${room.drive}. Nothing new arrived this week.`
              : `${formatSize(room.freeBytes)} free of ${formatSize(room.totalBytes)} on ${room.drive}. New media took about ${formatSize(room.perDayBytes)} a day this week.`
            : 'No file server has reported its drives, so the room left isn’t known.'}
        </p>
        {now !== null ? (
          <div className="mt-3">
            <div
              role="img"
              aria-label={`Room for ${now} days now${tickedBytes > 0 ? `, ${after} without the ticked titles` : ''}`}
              className="flex h-3.5 overflow-hidden rounded-full bg-gray-200"
            >
              <span className="bg-gray-800" style={{ width: `${percent(now)}%` }} />
              <span className="bg-indigo-500 transition-[width] motion-reduce:transition-none" style={{ width: `${percent(after) - percent(now)}%` }} />
            </div>
            <div aria-hidden="true" className="relative mt-1 h-5 text-[13px] text-gray-500">
              <span className="absolute left-0">Today</span>
              <span className="absolute left-[23.3%] -translate-x-1/2">2 weeks</span>
              <span className="absolute left-1/2 -translate-x-1/2">1 month</span>
              <span className="absolute right-0">2 months</span>
            </div>
          </div>
        ) : null}
      </div>
      <div className="flex-[1_1_18rem]">
        <p id="library-goals" className="text-sm font-semibold text-gray-900">
          Tick enough to free
        </p>
        <div role="group" aria-labelledby="library-goals" className="mt-2 flex flex-wrap gap-2">
          {GOALS.map((goal) => (
            <button key={goal.label} type="button" onClick={() => onGoal(goal.bytes)} className={BUTTON}>
              {goal.label}
            </button>
          ))}
        </div>
      </div>
    </section>
  )
}

/** "Not suggested: 293 titles watched in the last 6 months, 88 on a watchlist, …" */
function notSuggestedWords({ watched, watchlist, new: arrived, kept }) {
  const parts = [
    [watched, 'watched in the last 6 months'],
    [watchlist, 'on a watchlist'],
    [arrived, 'added in the last 3 months'],
    [kept, 'you keep'],
  ].filter(([count]) => count > 0)
  if (parts.length === 0) return null
  const words = parts.map(([count, why], i) => `${i === 0 ? formatTitles(count) : formatCount(count)} ${why}`)
  return `Not suggested: ${words.join(', ')}.`
}

/**
 * What to remove when the drive is running out, best first. Titles are ticked
 * to see what they would give back, then deleted, or kept so they are never
 * suggested again.
 *
 * @param {Object} props
 * @param {Array<Object>} props.suggestions - the first suggestions, best first
 * @param {number} props.total - how many there are in all
 * @param {Object} props.notSuggested - how many titles each protection held back
 * @param {Object|null} props.room - see lib/adminLibrary/room.ts, with `drive` in words
 */
export default function SpaceTab({ suggestions, total, notSuggested, room }) {
  const [ticked, setTicked] = useState(() => new Set())
  // Kept or deleted a moment ago: gone from the list before the refreshed one arrives
  const [hidden, setHidden] = useState(() => new Set())
  const [shown, setShown] = useState(ROWS_AT_A_TIME)
  const [note, setNote] = useState(null) // { text, undo?: string[] }
  const [isDeleting, setIsDeleting] = useState(false)
  const [isPending, startTransition] = useTransition()
  const router = useRouter()

  const open = suggestions.filter((row) => !hidden.has(row.key))
  const tickedRows = open.filter((row) => ticked.has(row.key))
  const tickedBytes = sum(tickedRows)
  const protectedWords = notSuggestedWords(notSuggested)

  const tick = (key) => {
    const next = new Set(ticked)
    if (!next.delete(key)) next.add(key)
    setTicked(next)
    setNote(null)
  }

  const tickToGoal = (goal) => {
    const next = new Set()
    let bytes = 0
    for (const row of open) {
      if (bytes >= goal) break
      next.add(row.key)
      bytes += row.bytes
    }
    setTicked(next)
    setShown(Math.max(shown, next.size))
    setNote(bytes < goal && next.size > 0 ? { text: `These are all the suggestions there are: ${formatSize(bytes)} in total.` } : null)
  }

  const hide = (keys, isHidden) =>
    setHidden((current) => {
      const next = new Set(current)
      for (const key of keys) isHidden ? next.add(key) : next.delete(key)
      return next
    })

  const setKept = (keys, kept, text) => {
    hide(keys, kept)
    setNote(kept ? { text, undo: keys } : { text })
    startTransition(async () => {
      try {
        await setKeptAction(keys, kept)
      } catch {
        hide(keys, !kept)
        setNote({ text: 'That could not be saved. Try again.', failed: true })
      }
    })
  }

  const keep = (rows) => {
    setTicked((current) => {
      const next = new Set(current)
      for (const row of rows) next.delete(row.key)
      return next
    })
    const names = rows.length === 1 ? rows[0].title : formatTitles(rows.length)
    setKept(rows.map((row) => row.key), true, `Keeping ${names}. ${rows.length === 1 ? 'It' : 'They'} won’t be suggested again.`)
  }

  const closeDelete = (deletedKeys) => {
    setIsDeleting(false)
    if (deletedKeys.length === 0) return
    hide(deletedKeys, true)
    setNote(null)
    startTransition(() => router.refresh())
  }

  return (
    <div className="space-y-4">
      <RoomCard room={room} tickedBytes={tickedBytes} onGoal={tickToGoal} />

      <div role="status">
        {note ? (
          <p className={`flex flex-wrap items-center gap-x-3 text-sm font-semibold ${note.failed ? 'text-red-700' : 'text-green-800'}`}>
            {note.text}
            {note.undo ? (
              <button
                type="button"
                disabled={isPending}
                onClick={() => setKept(note.undo, false, 'Undone.')}
                className="min-h-11 font-semibold text-indigo-700 underline disabled:opacity-50"
              >
                Undo
              </button>
            ) : null}
          </p>
        ) : null}
      </div>

      <p className="text-sm text-gray-500">
        Best first: the most space for the title least likely to be missed. {protectedWords}
      </p>

      {open.length === 0 ? (
        <p className="rounded-lg border border-gray-200 bg-white p-6 text-center text-sm text-gray-600">
          Nothing to suggest: every title is new, was watched lately, is on a watchlist, or is one you keep.
        </p>
      ) : (
        <>
          <table className={TABLE}>
            <thead>
              <tr>
                <th scope="col" className={`${HEAD_CELL} w-12`}>
                  <span className="sr-only">Tick</span>
                </th>
                <th scope="col" className={HEAD_CELL}>Title</th>
                <th scope="col" className={`${HEAD_CELL} hidden sm:table-cell`}>Size</th>
                <th scope="col" className={`${HEAD_CELL} hidden sm:table-cell`}>Last watched</th>
                <th scope="col" className={`${HEAD_CELL} hidden md:table-cell`}>Added</th>
                <th scope="col" className={HEAD_CELL}>
                  <span className="sr-only">Keep</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {open.slice(0, shown).map((row) => (
                <tr key={row.key} className="group hover:bg-gray-50">
                  <td className={`${CELL} pr-0`}>
                    <label className="-mx-3 flex h-11 w-11 items-center justify-center">
                      <input
                        type="checkbox"
                        checked={ticked.has(row.key)}
                        onChange={() => tick(row.key)}
                        aria-label={`Tick ${row.title}`}
                        className="h-5 w-5 rounded border-gray-400 text-indigo-600 focus:ring-indigo-600"
                      />
                    </label>
                  </td>
                  <th scope="row" className={`${CELL} font-normal`}>
                    <TitleLink href={row.href} title={row.title} detail={row.detail} posterURL={row.posterURL}>
                      <span className={`${SMALL} sm:hidden`}>
                        {formatSize(row.bytes)}, {lastWatchedWords(row.watched)}
                      </span>
                    </TitleLink>
                  </th>
                  <td className={`${CELL} hidden whitespace-nowrap tabular-nums sm:table-cell`}>
                    {formatSize(row.bytes)}
                    {row.rate ? <span className={SMALL}>{row.rate}</span> : null}
                  </td>
                  <td className={`${CELL} hidden sm:table-cell`}>
                    {row.watched}
                    {row.people ? <span className={SMALL}>{row.people}</span> : null}
                  </td>
                  <td className={`${CELL} hidden md:table-cell`}>{row.added}</td>
                  <td className={`${CELL} text-right`}>
                    <button type="button" onClick={() => keep([row])} disabled={isPending} aria-label={`Keep ${row.title}`} className={`${BUTTON} px-3`}>
                      Keep
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-gray-500">
            <p>
              {formatCount(Math.min(shown, open.length))} of {formatCount(Math.max(open.length, total - hidden.size))} suggestions
            </p>
            {shown < open.length ? (
              <button type="button" onClick={() => setShown(shown + ROWS_AT_A_TIME)} className={BUTTON}>
                Show more
              </button>
            ) : null}
          </div>
        </>
      )}

      {tickedRows.length > 0 ? (
        <div className="sticky bottom-4 flex flex-wrap items-center gap-3 rounded-lg bg-gray-900 px-4 py-3 text-white">
          <div className="flex-[1_1_16rem]">
            <strong role="status" className="block text-base">
              {formatTitles(tickedRows.length)}, {formatSize(tickedBytes)}
            </strong>
          </div>
          <button type="button" onClick={() => setTicked(new Set())} className={BAR_BUTTON}>
            Untick all
          </button>
          <button type="button" onClick={() => keep(tickedRows)} disabled={isPending} className={BAR_BUTTON}>
            Keep these
          </button>
          <button type="button" onClick={() => setIsDeleting(true)} disabled={isPending} className={DANGER_BUTTON}>
            Delete…
          </button>
        </div>
      ) : null}

      {isDeleting ? <DeleteDialog keys={tickedRows.map((row) => row.key)} onClose={closeDelete} /> : null}
    </div>
  )
}
