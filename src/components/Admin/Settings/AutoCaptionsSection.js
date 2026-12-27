import { captionModelChoices } from '@src/lib/captions/captionModels'
import { getCaptionServers } from '@src/lib/captions/captionServers'
import AutoCaptionsSettings from './AutoCaptionsSettings'

/** The caption settings with the models the media processors can run. Waits for them, so render it in a Suspense boundary. */
export default async function AutoCaptionsSection({ config }) {
  const servers = await getCaptionServers()

  return (
    <AutoCaptionsSettings
      enabled={config?.enabled}
      languages={config?.languages}
      model={config?.model}
      choices={captionModelChoices(servers)}
      servers={servers.map(({ id, label, error, status, statusReason, gpuBackend, model, models }) => ({
        id,
        label,
        error,
        status,
        statusReason,
        gpuBackend,
        // The model it makes captions with, not the one picked in the form
        model: models.find(({ name }) => name === model) ?? null,
      }))}
    />
  )
}

export function AutoCaptionsSkeleton() {
  return (
    <div className="w-full animate-pulse space-y-4 pt-6" role="status" aria-label="Loading the caption settings">
      <div className="h-5 w-32 rounded bg-gray-200" />
      <div className="h-20 rounded-md bg-gray-100" />
      <div className="h-20 rounded-md bg-gray-100" />
      <div className="h-20 rounded-md bg-gray-100" />
      <div className="h-32 rounded bg-gray-100" />
    </div>
  )
}
