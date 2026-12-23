'use client'

import Link from 'next/link'
import { Menu, MenuButton, MenuItem, MenuItems } from '@headlessui/react'
import { EllipsisHorizontalIcon } from '@heroicons/react/24/outline'
import { BUTTON } from './styles'

const ITEM = 'flex min-h-11 items-center rounded-md px-3 text-sm font-medium text-gray-700 data-[focus]:bg-gray-100'

/** What is done to the library now and then, out of the way of what is done every time. */
export default function LibraryMenu({ organizrURL }) {
  return (
    <Menu as="div" className="relative">
      <MenuButton className={`${BUTTON} px-2.5`}>
        <span className="sr-only">More</span>
        <EllipsisHorizontalIcon aria-hidden="true" className="h-6 w-6" />
      </MenuButton>
      <MenuItems className="absolute right-0 z-10 mt-2 w-56 rounded-lg border border-gray-200 bg-white p-1.5 shadow-lg focus:outline-none">
        <MenuItem>
          <Link href="/admin/media/movies/new" className={ITEM}>
            Add a movie by hand
          </Link>
        </MenuItem>
        <MenuItem>
          <Link href="/admin/media/tv/new" className={ITEM}>
            Add a show by hand
          </Link>
        </MenuItem>
        {organizrURL ? (
          <MenuItem>
            <a href={organizrURL} target="_blank" rel="noreferrer" className={ITEM}>
              Open Organizr
            </a>
          </MenuItem>
        ) : null}
      </MenuItems>
    </Menu>
  )
}
