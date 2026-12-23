import Link from 'next/link'
import { withApprovedUser } from '@components/HOC/ApprovedUser'
import { organizrURL, getAllServers } from '@src/utils/config'
import { getLastSynced } from '@src/utils/admin_database'
import { formatServerLabel } from '@src/utils/serverLabel'
import { adminGate } from '@src/lib/roles/gates'
import { getRoom } from '@src/lib/adminLibrary/arrivals'
import {
  editorHref,
  formatAgo,
  formatCount,
  formatDetail,
  formatLastWatched,
  formatMonth,
  formatRate,
  formatSize,
  formatTitles,
} from '@src/lib/adminLibrary/format'
import { suggestRemovals } from '@src/lib/adminLibrary/ranking'
import { formatDaysLeft, isRoomLow } from '@src/lib/adminLibrary/room'
import { listLibraryTitles } from '@src/lib/adminLibrary/titles'
import { applyView, PAGE_SIZE, readView, viewHref } from '@src/lib/adminLibrary/view'
import SyncButton from '@components/Admin/Media/SyncButton'
import FilterSelect from '@components/Admin/Library/FilterSelect'
import LibraryMenu from '@components/Admin/Library/LibraryMenu'
import SpaceTab from '@components/Admin/Library/SpaceTab'
import TitleTable, { peopleWords } from '@components/Admin/Library/TitleTable'
import { BUTTON, FOCUS } from '@components/Admin/Library/styles'

// Far more than anyone frees in one go; the page says how many there are in all
const SUGGESTIONS_SENT = 100

const KINDS = [
  { label: 'All', kind: null },
  { label: 'Movies', kind: 'movie' },
  { label: 'TV', kind: 'tv' },
]

function Tab({ href, current, children }) {
  return (
    <Link
      href={href}
      aria-current={current ? 'page' : undefined}
      className={`inline-flex min-h-12 shrink-0 items-center gap-2 border-b-2 text-sm font-semibold ${FOCUS} ${
        current ? 'border-indigo-600 text-indigo-700' : 'border-transparent text-gray-500 hover:text-gray-700'
      }`}
    >
      {children}
    </Link>
  )
}

function PageLink({ href, disabled, children }) {
  if (disabled) {
    return (
      <span aria-disabled="true" className={`${BUTTON} pointer-events-none opacity-50`}>
        {children}
      </span>
    )
  }
  return (
    <Link href={href} className={BUTTON}>
      {children}
    </Link>
  )
}

function Titles({ titles, view, now }) {
  const { rows, total, page, pages } = applyView(titles, view)
  const first = (page - 1) * PAGE_SIZE + 1
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div role="group" aria-label="Type" className="inline-flex overflow-hidden rounded-md border border-gray-300 bg-white">
          {KINDS.map(({ label, kind }) => (
            <Link
              key={label}
              href={viewHref(view, { kind })}
              scroll={false}
              aria-current={view.kind === kind ? 'true' : undefined}
              className={`inline-flex min-h-[42px] items-center border-r border-gray-200 px-4 text-sm font-semibold last:border-r-0 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-600 ${
                view.kind === kind ? 'bg-indigo-50 text-indigo-700' : 'text-gray-700 hover:bg-gray-50'
              }`}
            >
              {label}
            </Link>
          ))}
        </div>
        <FilterSelect view={view} />
        {view.q ? (
          <p className="flex items-center gap-3 text-sm text-gray-700">
            <span>
              Matching “<strong className="font-semibold text-gray-900">{view.q}</strong>”
            </span>
            <Link href={viewHref(view, { q: '' })} className={`font-semibold text-indigo-700 hover:underline ${FOCUS}`}>
              Clear
            </Link>
          </p>
        ) : null}
      </div>

      {rows.length === 0 ? (
        <p className="rounded-lg border border-gray-200 bg-white p-6 text-center text-sm text-gray-600">
          {view.filter === 'kept' && !view.q
            ? 'You aren’t keeping any titles. Choose Keep on the Free up space tab and they are listed here.'
            : 'No title matches.'}{' '}
          <Link href={viewHref(readView({}))} className="font-semibold text-indigo-700 hover:underline">
            Show everything
          </Link>
        </p>
      ) : (
        <>
          <TitleTable rows={rows} view={view} now={now} />
          <nav aria-label="Pages" className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm tabular-nums text-gray-500">
              {formatCount(first)}–{formatCount(first + rows.length - 1)} of {formatCount(total)}
            </p>
            {pages > 1 ? (
              <div className="flex gap-3">
                <PageLink href={viewHref(view, { page: page - 1 })} disabled={page <= 1}>
                  Previous
                </PageLink>
                <PageLink href={viewHref(view, { page: page + 1 })} disabled={page >= pages}>
                  Next
                </PageLink>
              </div>
            ) : null}
          </nav>
        </>
      )}
    </div>
  )
}

function Space({ titles, room, now }) {
  const { suggestions, notSuggested } = suggestRemovals(titles, room?.serverId ?? null, now)
  const drive = getAllServers().length > 1 ? `${formatServerLabel(room?.serverId)}’s media drive` : 'the media drive'
  return (
    <SpaceTab
      total={suggestions.length}
      notSuggested={notSuggested}
      room={room && { ...room, drive }}
      suggestions={suggestions.slice(0, SUGGESTIONS_SENT).map(({ title, freesBytes }) => ({
        key: title.key,
        href: editorHref(title),
        title: title.title,
        detail: formatDetail(title),
        posterURL: title.posterURL,
        bytes: freesBytes,
        rate: formatRate(title),
        watched: formatLastWatched(title.lastWatchedAt, now),
        people: peopleWords(title.viewers),
        added: formatMonth(title.addedAt),
      }))}
    />
  )
}

/** The room is extra: the list must open even when the file servers' status cannot be read. */
async function readRoom() {
  try {
    return await getRoom()
  } catch (error) {
    console.error('Library: could not work out the room left:', error)
    return null
  }
}

async function loadLibrary() {
  const [titles, room, lastSynced] = await Promise.all([listLibraryTitles(), readRoom(), getLastSynced()])
  return { titles, room, lastSynced, now: Date.now() }
}

async function LibraryPage({ searchParams }) {
  await adminGate.page()

  const view = readView((await searchParams) ?? {})
  const { titles, room, lastSynced, now } = await loadLibrary()
  const synced = formatAgo(lastSynced, now)

  return (
    <div className="mx-auto max-w-6xl space-y-5 px-4 py-8 text-gray-700 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Library</h1>
          <p className="text-sm text-gray-500">
            {formatTitles(titles.length)}, {formatSize(titles.reduce((bytes, title) => bytes + title.bytes, 0))}.{' '}
            {synced ? `Synced ${synced}.` : 'Never synced.'}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <SyncButton />
          <LibraryMenu organizrURL={organizrURL} />
        </div>
      </div>

      <nav aria-label="Library" className="flex gap-7 overflow-x-auto shadow-[inset_0_-1px_0] shadow-gray-200">
        <Tab href={viewHref(readView({}))} current={view.tab === 'titles'}>
          All titles
        </Tab>
        <Tab href={viewHref(readView({}), { tab: 'space' })} current={view.tab === 'space'}>
          Free up space
          {isRoomLow(room) ? (
            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[13px] text-amber-800">{formatDaysLeft(room.days)}</span>
          ) : null}
        </Tab>
      </nav>

      {view.tab === 'space' ? <Space titles={titles} room={room} now={now} /> : <Titles titles={titles} view={view} now={now} />}
    </div>
  )
}

export default withApprovedUser(LibraryPage)
