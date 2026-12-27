// The caption models an admin can choose, put together from what each media
// processor says it can run. Pure: the settings form and its Server Action
// both use it.

/** One model as a processor lists it (GET /api/captions/health, `models`). */
export interface ProcessorCaptionModel {
  name: string
  label: string
  note: string | null
  downloadBytes: number | null
  memoryBytes: number | null
  /** false: it knows only English */
  multilingual: boolean
  installed: boolean
  downloading: boolean
  /** Why this server cannot run it, or null */
  problem: string | null
  /** What to know before choosing it on this server, or null */
  warning: string | null
}

/** One processor's answer, or why there is none. */
export interface CaptionServer {
  id: string
  label: string
  /** Why its models are not known, or null */
  error: string | null
  status: string | null
  statusReason: string | null
  gpuBackend: string | null
  /** The name of the model it makes captions with */
  model: string | null
  models: ProcessorCaptionModel[]
}

export interface CaptionModelChoice {
  name: string
  label: string
  note: string | null
  downloadBytes: number | null
  memoryBytes: number | null
  multilingual: boolean
  /** No server that answered can run it */
  unusable: boolean
  /** What servers say against it. `server` is null when there is only one server to speak of */
  remarks: { server: string | null; text: string }[]
}

/**
 * Every model some processor lists, in the order they list them. The setting
 * is one for all servers, so a model that only some can run can still be
 * chosen, with the others named.
 */
export function captionModelChoices(servers: CaptionServer[]): CaptionModelChoice[] {
  const answering = servers.filter((server) => !server.error)
  const names = new Set(answering.flatMap((server) => server.models.map((model) => model.name)))

  return [...names].map((name) => {
    const offers = answering.map((server) => {
      const model = server.models.find((candidate) => candidate.name === name)
      return {
        server: server.label,
        model,
        // A model set by hand is listed by every processor on the same settings;
        // one that lists it no more is on another version.
        problem: model ? model.problem : 'Does not offer this model',
      }
    })
    const { label, note, downloadBytes, memoryBytes, multilingual } = offers.find((offer) => offer.model)!.model!

    const remarks = offers.flatMap(({ server, model, problem }) => {
      const text = problem ?? model?.warning
      return text ? [{ server: servers.length > 1 ? server : null, text }] : []
    })

    return {
      name,
      label,
      note,
      downloadBytes,
      memoryBytes,
      multilingual,
      unusable: offers.every((offer) => offer.problem !== null),
      remarks,
    }
  })
}

/** A download's size as sites and browsers give it: "488 MB" */
export function formatDownload(bytes: number): string {
  return `${Math.round(bytes / 1e6)} MB`
}

/** Memory in the units container limits are written in ("448m"), like the processor's own remarks */
export function formatMemory(bytes: number): string {
  return `${Math.round(bytes / 1024 ** 2)} MB`
}
