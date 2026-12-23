'use client'

import { useState, useTransition } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { MagnifyingGlassIcon } from '@heroicons/react/20/solid'
import { LIBRARY_PATH, readView, viewHref } from '@src/lib/adminLibrary/view'

function SearchBox({ view, onLibrary }) {
  const router = useRouter()
  const [text, setText] = useState(view.q)
  const [isPending, startTransition] = useTransition()

  // On the list, a search narrows what is already chosen there; from anywhere else it starts afresh
  const search = (q) =>
    startTransition(() => router.push(viewHref(onLibrary ? view : readView({}), { q, tab: 'titles' })))

  return (
    <form
      role="search"
      aria-busy={isPending}
      onSubmit={(event) => {
        event.preventDefault()
        search(text.trim())
      }}
      className="relative flex flex-1"
    >
      <label htmlFor="library-search" className="sr-only">
        Find a movie or show
      </label>
      <MagnifyingGlassIcon aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-0 h-full w-5 text-gray-400" />
      <input
        id="library-search"
        type="search"
        value={text}
        onChange={(event) => {
          setText(event.target.value)
          // Emptied (the field's own × does this too): back to the whole list
          if (!event.target.value && view.q) search('')
        }}
        enterKeyHint="search"
        placeholder="Find a movie or show"
        className="block h-full w-full border-0 bg-transparent py-0 pl-8 pr-0 text-base text-gray-900 placeholder:text-gray-500 focus:ring-0 sm:text-sm"
      />
    </form>
  )
}

/** The top bar's search, on every admin page: it opens the Library with what it found. */
export default function LibrarySearch() {
  const onLibrary = usePathname() === LIBRARY_PATH
  const searchParams = useSearchParams()
  const view = readView(onLibrary ? Object.fromEntries(searchParams) : {})
  // A new box when the address's search changes (Back, "Clear"), so it shows that search
  return <SearchBox key={view.q} view={view} onLibrary={onLibrary} />
}
