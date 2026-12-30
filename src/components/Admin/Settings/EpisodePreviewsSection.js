import { getProcessorsWithoutPreviews } from '@src/lib/episodePreviews'
import { updateEpisodePreviews } from '@src/utils/actions/admin_settings'
import SettingToggle from './SettingToggle'

/**
 * Whether media processors make the TV app's episode previews where no
 * transcoder can, and which of them are not up to it. Waits for them, so render
 * it in a Suspense boundary.
 */
export default async function EpisodePreviewsSection({ enabled }) {
  const problems = enabled ? await getProcessorsWithoutPreviews() : []

  return (
    <section className="w-full py-6 text-left" aria-label="Episode previews">
      <SettingToggle
        label="Episode Previews"
        enabled={enabled}
        save={updateEpisodePreviews}
        failure="Failed to save the episode previews"
      />
      <p className="mt-1 text-xs text-gray-500">
        While choosing an episode, the TV app plays 15 seconds of it. A transcoder makes that clip where there is one.
        Turn this on to have the media processor make it everywhere else. That is little work for most episodes and a
        lot for HDR ones, which use much of the server&apos;s CPU for a few seconds each.
      </p>
      {problems.map(({ id, label, problem }) => (
        <p key={id} className="mt-3 text-xs text-amber-700">
          <span className="font-medium">{label}: </span>
          {problem}
        </p>
      ))}
    </section>
  )
}

export function EpisodePreviewsSkeleton() {
  return (
    <div className="w-full animate-pulse space-y-3 py-6" role="status" aria-label="Loading episode previews">
      <div className="h-5 w-40 rounded bg-gray-200" />
      <div className="h-8 rounded bg-gray-100" />
    </div>
  )
}
