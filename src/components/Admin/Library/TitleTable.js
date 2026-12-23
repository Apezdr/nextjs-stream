import Link from 'next/link'
import { editorHref, formatDetail, formatLastWatched, formatMonth, formatRate, formatSize, lastWatchedWords } from '@src/lib/adminLibrary/format'
import { firstDirection, viewHref } from '@src/lib/adminLibrary/view'
import StopKeepingButton from './StopKeepingButton'
import TitleLink from './TitleLink'
import { CELL, FOCUS, HEAD_CELL, SMALL, TABLE } from './styles'

const COLUMNS = [
  { label: 'Title', sort: 'title', width: 'sm:w-[42%]' },
  { label: 'Quality', width: 'hidden md:table-cell' },
  { label: 'Size', sort: 'size', width: '' },
  { label: 'Last watched', sort: 'watched', width: 'hidden sm:table-cell' },
  { label: 'Added', sort: 'added', width: 'hidden md:table-cell' },
]

function HeadCell({ column, view }) {
  if (!column.sort) return <th scope="col" className={`${HEAD_CELL} ${column.width}`}>{column.label}</th>
  const sorted = view.sort === column.sort
  const other = view.direction === 'asc' ? 'desc' : 'asc'
  const href = viewHref(view, { sort: column.sort, direction: sorted ? other : firstDirection(column.sort) })
  return (
    <th
      scope="col"
      aria-sort={sorted ? (view.direction === 'asc' ? 'ascending' : 'descending') : 'none'}
      className={`${HEAD_CELL} ${column.width}`}
    >
      <Link href={href} scroll={false} className={`inline-flex min-h-11 items-center gap-1 hover:text-gray-900 ${FOCUS}`}>
        {column.label}
        {sorted ? <span aria-hidden="true">{view.direction === 'asc' ? '↑' : '↓'}</span> : null}
      </Link>
    </th>
  )
}

export const peopleWords = (viewers) => (viewers === 0 ? null : viewers === 1 ? '1 person' : `${viewers} people`)

/** One page of the library. Every column that has an order can be sorted by. */
export default function TitleTable({ rows, view, now }) {
  const showsKept = view.filter === 'kept'
  return (
    <table className={TABLE}>
      <thead>
        <tr>
          {COLUMNS.map((column) => (
            <HeadCell key={column.label} column={column} view={view} />
          ))}
          {showsKept ? (
            <th scope="col" className={HEAD_CELL}>
              <span className="sr-only">Stop keeping</span>
            </th>
          ) : null}
        </tr>
      </thead>
      <tbody>
        {rows.map((title) => {
          const rate = formatRate(title)
          const watched = formatLastWatched(title.lastWatchedAt, now)
          return (
            <tr key={title.key} className="group hover:bg-gray-50">
              <th scope="row" className={`${CELL} font-normal`}>
                <TitleLink
                  href={editorHref(title)}
                  title={title.title}
                  detail={formatDetail(title)}
                  posterURL={title.posterURL}
                  notes={title.notes}
                >
                  <span className={`${SMALL} first-letter:uppercase sm:hidden`}>{lastWatchedWords(watched)}</span>
                </TitleLink>
              </th>
              <td className={`${CELL} hidden md:table-cell`}>{title.quality ?? '—'}</td>
              <td className={`${CELL} whitespace-nowrap tabular-nums`}>
                {title.bytes > 0 ? formatSize(title.bytes) : '—'}
                {rate ? <span className={SMALL}>{rate}</span> : null}
              </td>
              <td className={`${CELL} hidden sm:table-cell`}>
                {watched}
                {title.viewers > 0 ? <span className={SMALL}>{peopleWords(title.viewers)}</span> : null}
              </td>
              <td className={`${CELL} hidden md:table-cell`}>{formatMonth(title.addedAt)}</td>
              {showsKept ? (
                <td className={`${CELL} text-right`}>
                  <StopKeepingButton titleKey={title.key} title={title.title} />
                </td>
              ) : null}
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}
