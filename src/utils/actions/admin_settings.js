'use server'

import { refresh, revalidatePath } from 'next/cache'
//import { updateSettingsInDB } from '@src/utils/sync_db'
import {
  AutoSyncManager,
  SyncAggressivenessManager,
  AutoCaptionsManager,
  CaptionCheckManager,
  JitServeSettingsManager,
} from '@src/utils/admin_database'
import { invalidateCachedJitServeSettings } from '@src/utils/jit/serveSettings'
import { invalidateTranscoderHealthCache } from '@src/utils/jit/health'
import { adminGate } from '@src/lib/roles/gates'
import { captionModelChoices } from '@src/lib/captions/captionModels'
import { getCaptionServers } from '@src/lib/captions/captionServers'

const autoSyncManager = new AutoSyncManager()
const syncAgressivenessManager = new SyncAggressivenessManager()
const autoCaptionsManager = new AutoCaptionsManager()
const captionCheckManager = new CaptionCheckManager()
const jitServeSettingsManager = new JitServeSettingsManager()

const ALLOWED_LANG_CODES = new Set([
  'en', 'es', 'fr', 'de', 'it', 'pt', 'nl', 'pl', 'ru',
  'ja', 'ko', 'zh', 'ar', 'tr', 'sv', 'da', 'fi', 'no',
])

export async function updateSyncAggressiveness(formData) {
  'use server'
  await adminGate.action()

  const syncAggressiveness = formData.get('syncAggressiveness')

  // Validate input
  if (!['Minimal', 'Standard', 'Aggressive', 'Full'].includes(syncAggressiveness)) {
    throw new Error('Invalid sync aggressiveness value')
  }

  // Update in the database
  await syncAgressivenessManager.setSyncAggressiveness(syncAggressiveness)

  // Optionally, you can redirect or provide feedback
}

export async function updateAutomaticSync(formData) {
  'use server'
  await adminGate.action()

  const automaticSyncEnabled = formData.get('automaticSyncEnabled') === 'true'

  // Update in the database
  await autoSyncManager.setAutoSync(automaticSyncEnabled)

  // Optionally, provide feedback
}

export async function updateJitServeSettings(formData) {
  'use server'
  await adminGate.action()

  // 'env' clears the runtime override (serve layer falls back to the
  // JIT_SERVE_MODE env var); the three concrete modes set it.
  const rawMode = formData.get('jitServeMode')
  if (!['env', 'off', 'rescue', 'prefer'].includes(rawMode)) {
    throw new Error('Invalid JIT serve mode')
  }
  const mode = rawMode === 'env' ? null : rawMode

  // Blank clears the queue-ceiling override; otherwise a non-negative int.
  const rawQueued = String(formData.get('jitServeMaxQueued') ?? '').trim()
  let maxQueued = null
  if (rawQueued !== '') {
    const n = Number.parseInt(rawQueued, 10)
    if (!Number.isInteger(n) || n < 0) {
      throw new Error('Invalid JIT queue ceiling — must be a non-negative integer or blank')
    }
    maxQueued = n
  }

  await jitServeSettingsManager.setJitServeSettings({ mode, maxQueued })

  // The delivery choice is embedded in the Server Component payload as the
  // player's videoURL. Clear process-local policy decisions first, then evict
  // every route shape that can hold a previously selected direct/HLS source.
  // Those are the two player routes. (The /list/[...media] catch-all used to
  // be a third: it could render a player too. It only answers 404 now.)
  invalidateCachedJitServeSettings()
  invalidateTranscoderHealthCache()
  revalidatePath('/list/movie/[title]/play', 'page')
  revalidatePath('/list/tv/[title]/[season]/[episode]/play', 'page')
}

/**
 * Save the caption settings. Returns { error } for a choice that cannot be
 * saved (production hides the message of a thrown error) and {} once saved.
 */
export async function updateAutoCaptions(formData) {
  'use server'
  await adminGate.action()

  const enabled = formData.get('enabled') === 'true'
  const rawLanguages = formData.getAll('languages')
  const languages = rawLanguages
    .map((l) => String(l).trim().toLowerCase())
    .filter((l) => ALLOWED_LANG_CODES.has(l))

  if (enabled && languages.length === 0) {
    return { error: 'Select at least one language to enable auto-captions' }
  }

  // A model has to be one a media processor offers. The one already in use is
  // left alone, so the other settings can be saved while no processor answers.
  const model = String(formData.get('model') ?? '')
  const [current, servers] = await Promise.all([autoCaptionsManager.getAutoCaptions(), getCaptionServers()])
  const choice = captionModelChoices(servers).find(({ name }) => name === model)
  if (model !== current.model) {
    if (!choice) return { error: 'No media processor that answered offers this caption model' }
    if (choice.unusable) return { error: `${choice.label} can't run on any media processor that answered` }
  }
  if (choice && !choice.multilingual && languages.some((language) => language !== 'en')) {
    return { error: `${choice.label} only knows English. Choose another model for other languages` }
  }

  await autoCaptionsManager.setAutoCaptions({ enabled, languages, model })
  // The page also shows how far each server is with the model.
  refresh()
  return {}
}

/** Whether media processors make the TV app's episode previews where no transcoder can. */
export async function updateEpisodePreviews(formData) {
  'use server'
  await adminGate.action()

  await jitServeSettingsManager.setJitServeSettings({ episodeClipsFromProcessor: formData.get('enabled') === 'true' })
  invalidateCachedJitServeSettings()
  refresh()
}

/** Turn the check of new captions on or off, for every media processor. */
export async function updateCaptionCheck(formData) {
  'use server'
  await adminGate.action()

  await captionCheckManager.setCaptionCheck({ enabled: formData.get('enabled') === 'true' })
  refresh()
}
