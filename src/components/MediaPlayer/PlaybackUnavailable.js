import Link from 'next/link'
import { ChevronLeftIcon } from '@heroicons/react/20/solid'
import { SECONDARY_CLASSES } from '@components/MediaPages/details/Primitives'

const WORDS = {
  'no-video': {
    heading: 'Nothing to play yet',
    body: 'There is no video for this title right now. It will play here once one arrives.',
  },
  unreachable: {
    heading: "This video can't be reached right now",
    body: 'Its file may be being replaced, or the server that holds it may be offline. Try again in a few minutes.',
  },
}

/**
 * What the player page shows when there is nothing it can play: what is
 * wrong, in plain words, and the way back to the title's own page. The
 * player page has no navigation bar, so without this link the only way out
 * is the browser's Back button.
 *
 * - `no-video`: the title has no video (a folder that holds only its
 *   artwork, a file that is being replaced).
 * - `unreachable`: it has one, and the check of its address failed.
 *
 * @param {Object} props
 * @param {'no-video'|'unreachable'} props.reason
 * @param {string|null} [props.backHref] - the title's own page
 * @param {string|null} [props.title] - the title's display name, for the link's words
 * @param {import('react').ReactNode} [props.children] - shown above the words (the poster)
 */
export default function PlaybackUnavailable({ reason, backHref = null, title = null, children = null }) {
  const words = WORDS[reason] || WORDS.unreachable
  return (
    <div className="w-96 max-w-full px-4" data-playback-unavailable={reason}>
      {children}
      <h1 className="mt-4 text-lg font-bold text-white">{words.heading}</h1>
      <p className="mt-1 text-sm text-white/80">{words.body}</p>
      {backHref ? (
        <Link href={backHref} className={`${SECONDARY_CLASSES} mt-5`}>
          <ChevronLeftIcon className="size-5" aria-hidden="true" />
          {title ? `Back to ${title}` : 'Back to the details page'}
        </Link>
      ) : null}
    </div>
  )
}
