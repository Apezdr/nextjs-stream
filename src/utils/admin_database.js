import clientPromise from '../lib/mongodb'
import { userQueries } from '@src/lib/userQueries'

export async function getAllUsers() {
  const users = await userQueries.findAll()
  return users
}

export async function getLastSynced() {
  const client = await clientPromise

  // ex. 2025-03-30T00:52:11.483+00:00
  const lastSyncTime = await client
    .db('app_config')
    .collection('syncInfo')
    .findOne({ _id: 'lastSyncTime' })

  if (!lastSyncTime || !lastSyncTime?.timestamp) {
    return null
  }

  return lastSyncTime.timestamp || null
}

export class AutoSyncManager {
  async getAutoSync() {
    const client = await clientPromise
    const autoSync = await client
      .db('app_config')
      .collection('settings')
      .findOne({ name: 'autoSync' })
    return autoSync.value
  }

  async setAutoSync(autoSync) {
    const client = await clientPromise
    await client
      .db('app_config')
      .collection('settings')
      .updateOne({ name: 'autoSync' }, { $set: { value: autoSync } }, { upsert: true })
    return autoSync
  }
}

const AUTO_CAPTIONS_DEFAULTS = Object.freeze({
  enabled: false,
  languages: ['en'],
  model: 'base.en',
  threads: 4,
  maxConcurrent: 1,
})

export class AutoCaptionsManager {
  async getAutoCaptions() {
    const client = await clientPromise
    const doc = await client
      .db('app_config')
      .collection('settings')
      .findOne({ name: 'autoCaptions' })
    return { ...AUTO_CAPTIONS_DEFAULTS, ...(doc?.value || {}) }
  }

  async setAutoCaptions({ enabled, languages, model }) {
    const client = await clientPromise
    const update = {}
    if (typeof enabled === 'boolean') update['value.enabled'] = enabled
    if (Array.isArray(languages)) update['value.languages'] = languages
    if (model) update['value.model'] = model
    if (Object.keys(update).length === 0) return
    await client
      .db('app_config')
      .collection('settings')
      .updateOne(
        { name: 'autoCaptions' },
        { $set: update, $setOnInsert: { name: 'autoCaptions' } },
        { upsert: true }
      )
  }
}

/** Whether the media processors check new captions against their films. They read the same document. */
export class CaptionCheckManager {
  async getCaptionCheck() {
    const client = await clientPromise
    const doc = await client
      .db('app_config')
      .collection('settings')
      .findOne({ name: 'captionCheck' })
    return { enabled: doc?.value?.enabled === true }
  }

  async setCaptionCheck({ enabled }) {
    const client = await clientPromise
    await client
      .db('app_config')
      .collection('settings')
      .updateOne({ name: 'captionCheck' }, { $set: { 'value.enabled': enabled } }, { upsert: true })
  }
}

const JIT_SERVE_DEFAULTS = Object.freeze({
  // null = no runtime override; the serve layer falls back to the
  // JIT_SERVE_MODE env var (and its own 'rescue' default).
  mode: null,
  // null = no queue ceiling override; falls back to JIT_SERVE_MAX_QUEUED.
  maxQueued: null,
  // Whether the media processor makes the TV app's episode previews where no
  // transcoder can (episodeClipBaseURL).
  episodeClipsFromProcessor: false,
})

export class JitServeSettingsManager {
  async getJitServeSettings() {
    const client = await clientPromise
    const doc = await client
      .db('app_config')
      .collection('settings')
      .findOne({ name: 'jitServe' })
    return { ...JIT_SERVE_DEFAULTS, ...(doc?.value || {}) }
  }

  /** Saves the settings that are given, and leaves the others as they are. */
  async setJitServeSettings({ mode, maxQueued, episodeClipsFromProcessor }) {
    const client = await clientPromise
    const update = {}
    // mode: 'off' | 'rescue' | 'prefer' sets an override; null clears it
    // (follow env). Anything else is a caller bug — reject upstream.
    if (mode === null || ['off', 'rescue', 'prefer'].includes(mode)) {
      update['value.mode'] = mode
    }
    if (maxQueued === null || (Number.isInteger(maxQueued) && maxQueued >= 0)) {
      update['value.maxQueued'] = maxQueued
    }
    if (typeof episodeClipsFromProcessor === 'boolean') {
      update['value.episodeClipsFromProcessor'] = episodeClipsFromProcessor
    }
    if (Object.keys(update).length === 0) return
    await client
      .db('app_config')
      .collection('settings')
      .updateOne(
        { name: 'jitServe' },
        { $set: update, $setOnInsert: { name: 'jitServe' } },
        { upsert: true }
      )
  }
}

export class SyncAggressivenessManager {
  async getSyncAggressiveness() {
    const client = await clientPromise
    const autoSync = await client
      .db('app_config')
      .collection('settings')
      .findOne({ name: 'syncAggressiveness' })
    return autoSync.value
  }

  async setSyncAggressiveness(syncAggressiveness) {
    const client = await clientPromise
    await client
      .db('app_config')
      .collection('settings')
      .updateOne(
        { name: 'syncAggressiveness' },
        { $set: { value: syncAggressiveness } },
        { upsert: true }
      )
    return syncAggressiveness
  }
}
