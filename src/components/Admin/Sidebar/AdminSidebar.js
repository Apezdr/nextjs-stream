'use client'

import { memo } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import useSWR from 'swr'
import {
  BugAntIcon,
  CalendarIcon,
  Cog8ToothIcon,
  FingerPrintIcon,
  HomeIcon,
  IdentificationIcon,
  InformationCircleIcon,
  RectangleStackIcon,
  TrashIcon,
  UsersIcon,
} from '@heroicons/react/24/outline'
import { ArrowLeftIcon, PauseIcon, PlayIcon } from '@heroicons/react/20/solid'
import Logo from '@src/app/logo'
import { buildURL, classNames, fetcher } from '@src/utils'
import { siteTitle } from '@src/utils/config'
import MinimalServerStats from '@components/Admin/Stats/MinimalServerStats'
import { MinimalizedServerProcesses } from '@components/Admin/Stats/ServerProcesses'

// `badge` says what is waiting for an admin there, or null when nothing is
const NAVIGATION = [
  { name: 'Dashboard', href: '/admin', icon: HomeIcon },
  {
    name: 'Library',
    href: '/admin/media',
    icon: RectangleStackIcon,
    badge: ({ daysOfRoom }) =>
      daysOfRoom === null || daysOfRoom === undefined
        ? null
        : {
            text: daysOfRoom < 1 ? '<1 day' : `${daysOfRoom} ${daysOfRoom === 1 ? 'day' : 'days'}`,
            meaning: 'of room left on the media drive',
          },
  },
  { name: 'Calendar', href: '/admin/calendar', icon: CalendarIcon },
  { name: 'Identity', href: '/admin/identity', icon: FingerPrintIcon },
  {
    name: 'Users',
    href: '/admin/users',
    icon: UsersIcon,
    badge: ({ usersToApprove }) => (usersToApprove > 0 ? { text: usersToApprove, meaning: 'waiting for approval' } : null),
  },
  { name: 'Roles', href: '/admin/roles', icon: IdentificationIcon },
  {
    name: 'Deletion Requests',
    href: '/admin/deletion-requests',
    icon: TrashIcon,
    badge: ({ deletionRequests }) => (deletionRequests > 0 ? { text: deletionRequests, meaning: 'open' } : null),
  },
  { name: 'Settings', href: '/admin/settings', icon: Cog8ToothIcon },
  { name: 'Logs', href: '/admin/logs', icon: InformationCircleIcon },
  { name: 'Client Errors', href: '/admin/client-errors', icon: BugAntIcon },
]

// Both copies of the sidebar (desktop and phone) share this one request
const SIDEBAR_URL = '/api/authenticated/admin/sidebar'
const REFRESH_MS = 20_000
const MAX_WATCHING = 3

const HEADING = 'px-2 text-xs font-semibold leading-6 text-gray-400'
const LINK = 'flex items-center gap-x-3 rounded-md p-2 text-sm font-semibold leading-6'

const NavItem = memo(function NavItem({ href, name, icon: Icon, current, badgeText, badgeMeaning }) {
  return (
    <li>
      <Link
        href={href}
        aria-current={current ? 'page' : undefined}
        className={classNames(LINK, current ? 'bg-gray-800 text-white' : 'text-gray-400 hover:bg-gray-800 hover:text-white')}
      >
        <Icon aria-hidden="true" className="h-6 w-6 shrink-0" />
        <span className="flex-1">{name}</span>
        {badgeText ? (
          <span
            title={`${badgeText} ${badgeMeaning}`}
            className="rounded-full bg-amber-400/15 px-2 text-xs font-semibold leading-5 text-amber-300"
          >
            {badgeText}
            <span className="sr-only"> {badgeMeaning}</span>
          </span>
        ) : null}
      </Link>
    </li>
  )
})

/** Who is watching now, one line each; nothing at all when nobody is. */
function WatchingNow({ watching }) {
  if (watching.length === 0) return null
  const more = watching.length - MAX_WATCHING
  return (
    <li>
      <h2 id="watching-now" className={HEADING}>
        Watching now
      </h2>
      <ul aria-labelledby="watching-now" className="mt-1">
        {watching.slice(0, MAX_WATCHING).map(({ userId, name, title, paused }) => {
          const Icon = paused ? PauseIcon : PlayIcon
          return (
            <li key={userId}>
              <Link
                href="/admin#live-activity"
                title={`${name}: ${title}`}
                className="flex items-center gap-x-3 rounded-md px-2 py-1 text-sm text-gray-400 hover:bg-gray-800 hover:text-white"
              >
                <Icon aria-hidden="true" className={classNames('h-4 w-4 shrink-0', paused ? 'text-gray-500' : 'text-emerald-400')} />
                <span className="min-w-0 truncate">
                  <span className="font-semibold text-gray-200">{name}</span> {title}
                </span>
                {paused ? <span className="sr-only">, paused</span> : null}
              </Link>
            </li>
          )
        })}
        {more > 0 ? (
          <li>
            <Link href="/admin#live-activity" className="block rounded-md px-2 py-1 pl-9 text-sm text-gray-400 hover:bg-gray-800 hover:text-white">
              {more} more
            </Link>
          </li>
        ) : null}
      </ul>
    </li>
  )
}

/** The admin sidebar's contents: the same on a desktop's fixed panel and in a phone's drawer. */
export default function AdminSidebar({ className }) {
  const pathname = usePathname()
  const { data } = useSWR(buildURL(SIDEBAR_URL), fetcher, { refreshInterval: REFRESH_MS })
  const counts = data ?? {}

  return (
    <div className={classNames('flex grow flex-col gap-y-5 overflow-y-auto bg-gray-900 px-4 pb-4', className)}>
      <div className="flex h-16 shrink-0 items-center self-center">
        <Logo siteTitle={siteTitle} />
      </div>
      <nav aria-label="Admin" className="flex flex-1 flex-col">
        <ul className="flex flex-1 flex-col gap-y-7">
          <li>
            <ul className="space-y-1">
              {NAVIGATION.map(({ name, href, icon, badge }) => {
                const waiting = badge?.(counts)
                return (
                  <NavItem
                    key={href}
                    name={name}
                    href={href}
                    icon={icon}
                    current={pathname === href || (href !== '/admin' && pathname.startsWith(`${href}/`))}
                    badgeText={waiting?.text}
                    badgeMeaning={waiting?.meaning}
                  />
                )
              })}
            </ul>
          </li>
          <WatchingNow watching={counts.watching ?? []} />
          <li className="mt-auto space-y-4">
            <MinimalizedServerProcesses />
            <div className="px-2">
              <h2 className="mb-2 text-xs font-semibold leading-6 text-gray-400">Server Status</h2>
              <MinimalServerStats />
            </div>
            <a href="/list" className={classNames(LINK, 'text-gray-400 hover:bg-gray-800 hover:text-white')}>
              <ArrowLeftIcon aria-hidden="true" className="h-6 w-6 shrink-0" />
              Go back to Site
            </a>
          </li>
        </ul>
      </nav>
    </div>
  )
}
