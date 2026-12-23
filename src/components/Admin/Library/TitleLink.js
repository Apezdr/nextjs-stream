import Image from 'next/image'
import Link from 'next/link'
import { FOCUS, SMALL } from './styles'

/** A title's poster, name and one line about it, linking to its editor. */
export default function TitleLink({ href, title, detail, posterURL, notes = [], children }) {
  return (
    <Link href={href} className={`group/title flex min-h-14 items-center gap-3 rounded ${FOCUS}`}>
      {posterURL ? (
        <Image src={posterURL} alt="" width={36} height={54} className="h-[54px] w-9 shrink-0 rounded bg-gray-200 object-cover" />
      ) : (
        <span aria-hidden="true" className="flex h-[54px] w-9 shrink-0 items-center justify-center rounded bg-gray-200 font-bold text-gray-500">
          {title.replace(/^(The|A|An) /, '').charAt(0)}
        </span>
      )}
      <span className="min-w-0">
        <strong className="block font-semibold text-gray-900 group-hover/title:text-indigo-700 group-hover/title:underline">{title}</strong>
        {detail ? <span className={SMALL}>{detail}</span> : null}
        {children}
        {notes.length > 0 ? <span className="block text-[13px] font-medium text-amber-700">{notes.join(', ')}</span> : null}
      </span>
    </Link>
  )
}
