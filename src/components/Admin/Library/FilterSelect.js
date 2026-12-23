'use client'

import { useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { FILTERS, viewHref } from '@src/lib/adminLibrary/view'

/** Which titles the list shows. The choice is in the address, so it survives Back. */
export default function FilterSelect({ view }) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  return (
    <label className="flex items-center gap-2 text-sm text-gray-700">
      Show
      <select
        value={view.filter}
        onChange={(event) => {
          const filter = event.target.value
          startTransition(() => router.push(viewHref(view, { filter }), { scroll: false }))
        }}
        aria-busy={isPending}
        className="min-h-11 rounded-md border border-gray-300 bg-white py-0 pl-3 pr-9 text-sm text-gray-900 focus:border-indigo-500 focus:ring-indigo-500"
      >
        {FILTERS.map(({ value, label }) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
    </label>
  )
}
