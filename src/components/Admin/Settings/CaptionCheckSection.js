import { getCaptionChecks } from '@src/lib/captions/captionChecks'
import { updateCaptionCheck } from '@src/utils/actions/admin_settings'
import SettingToggle from './SettingToggle'

/**
 * Whether new captions are checked against their films, and what was found.
 * Waits for the media processors, so render it in a Suspense boundary.
 */
export default async function CaptionCheckSection({ enabled }) {
  const servers = enabled ? await getCaptionChecks() : []

  return (
    <section className="w-full py-6 text-left" aria-label="Check of new captions">
      <SettingToggle
        label="Check New Captions"
        enabled={enabled}
        save={updateCaptionCheck}
        failure="Failed to save the check of new captions"
      />
      <p className="mt-1 text-xs text-gray-500">
        Compares each caption that arrives with what is said in the film, and lists the ones that look wrong. It only
        reports: no caption is changed or removed.
      </p>
      {servers.map((server) => (
        <ServerFindings key={server.id} server={server} isOnly={servers.length === 1} />
      ))}
    </section>
  )
}

function ServerFindings({ server, isOnly }) {
  const { label, error, problem, waiting, counts, items } = server
  const name = isOnly ? null : <span className="font-medium">{label}: </span>
  if (error) {
    return (
      <p className="mt-3 text-xs text-amber-700">
        {name}
        {error}
      </p>
    )
  }

  const wrong = items.filter((item) => item.wouldReject)
  const unchecked = items.filter((item) => !item.wouldReject)
  const total = counts.fits + counts.wouldReject + counts.unchecked + waiting
  const summary = [
    `${counts.fits} fit`,
    `${counts.wouldReject} look wrong`,
    counts.unchecked && `${counts.unchecked} could not be checked`,
    waiting && `${waiting} waiting`,
  ].filter(Boolean)

  return (
    <div className="mt-3 space-y-3">
      <p className="text-sm text-gray-700">
        {name}
        {total === 0 ? 'No new captions yet' : summary.join(' · ')}
      </p>
      {problem && <p className="text-xs text-amber-700">No caption can be checked now: {problem}</p>}
      {wrong.length > 0 && <CaptionList label="Captions that look wrong" items={wrong} />}
      {unchecked.length > 0 && (
        <details>
          <summary className="cursor-pointer text-xs text-gray-500">Captions that could not be checked</summary>
          <div className="mt-2">
            <CaptionList label="Captions that could not be checked" items={unchecked} />
          </div>
        </details>
      )}
    </div>
  )
}

function CaptionList({ label, items }) {
  return (
    <ul className="max-h-96 space-y-2 overflow-y-auto" aria-label={label}>
      {items.map((item) => (
        <li key={item.path} className="rounded-md border border-gray-200 p-3 text-xs leading-5">
          <span className="block text-sm font-medium text-gray-900">
            {item.title}
            {item.season !== null && item.episode !== null && ` ${episodeCode(item)}`}{' '}
            <span className="ml-1 font-normal text-gray-500">{item.languageName}</span>
          </span>
          <span className={`block ${item.wouldReject ? 'text-amber-700' : 'text-gray-700'}`}>{item.summary}</span>
          <span className="block break-all text-gray-500">{item.path.split('/').at(-1)}</span>
        </li>
      ))}
    </ul>
  )
}

const twoDigits = (number) => String(number).padStart(2, '0')
const episodeCode = ({ season, episode }) => `S${twoDigits(season)}E${twoDigits(episode)}`

export function CaptionCheckSkeleton() {
  return (
    <div className="w-full animate-pulse space-y-3 py-6" role="status" aria-label="Loading the check of new captions">
      <div className="h-5 w-40 rounded bg-gray-200" />
      <div className="h-8 rounded bg-gray-100" />
    </div>
  )
}
