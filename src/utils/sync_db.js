// Server-only, not 'use server': that made getServerSettings(), which returns
// every webhook ID, a Server Action anyone holding its action ID could call
// with no admin check. The admin settings page and the admin API call these.
import 'server-only'

import clientPromise from '@src/lib/mongodb'
import { getAllWebhookConfigs } from '@src/utils/webhookServer'
import {
  fileServerPrefixPath,
  fileServerURLWithPrefixPath,
  getAllServers,
  nodeJSURL,
  organizrURL,
  syncMoviesURL,
  syncTVURL,
} from '@src/utils/config'
import {
  AutoSyncManager,
  AutoCaptionsManager,
  CaptionCheckManager,
  JitServeSettingsManager,
  getLastSynced,
} from './admin_database'
import { formatServerLabel } from '@src/utils/serverLabel'

async function getFileServerImportSettings() {
  const client = await clientPromise
  const result = await client.db('app_config').collection('settings').findOne({
    name: 'fileServerImportSettings',
  })
  return result ?? 'No fileServerImportSettings found'
}

const autoSync = new AutoSyncManager()
const autoCaptions = new AutoCaptionsManager()
const captionCheck = new CaptionCheckManager()
const jitServe = new JitServeSettingsManager()

async function getServerSettings() {
  const lastSyncTime = await getLastSynced()
  const fileImportSettings = await getFileServerImportSettings()
  const automaticSyncEnabled = await autoSync.getAutoSync()
  const jitServeConfig = await jitServe.getJitServeSettings()
  const autoCaptionsConfig = await autoCaptions.getAutoCaptions()
  const captionCheckConfig = await captionCheck.getCaptionCheck()
  const servers = getAllServers()
  const webhookConfigs = await getAllWebhookConfigs()
  const webhookKeys = webhookConfigs.map((config) => ({
    key: config.webhookId,
    envKey: config.envKey,
    serverId: config.serverId,
    type: config.isWildcard ? 'wildcard' : 'server',
    label: config.isWildcard
      ? `Wildcard (${config.envKey})`
      : `${config.serverId === 'default' ? 'Server Default' : formatServerLabel(config.serverId)} (${config.envKey})`,
  }))
  const webhookIds = webhookKeys.map((entry) => entry.key).join(',')

  return {
    webhookIds: webhookIds,
    webhookKeys,
    fileImport: fileImportSettings,
    // Urls
    servers: servers,
    //fileServerURL: fileServerURLWithPrefixPath(''),
    //fileServerPrefixPath: fileServerPrefixPath,
    organizrURL: organizrURL,
    nodeJSURL: nodeJSURL,
    syncTVURL: syncTVURL,
    syncMoviesURL: syncMoviesURL,
    // Settings
    syncAggressiveness: 'Full',
    automaticSyncEnabled: automaticSyncEnabled,
    autoCaptionsConfig: autoCaptionsConfig,
    captionCheckConfig: captionCheckConfig,
    jitServeConfig: jitServeConfig,
    lastSyncTime: lastSyncTime,
    automated: {
      runDownloadTmdbImages: {
        frequency: {
          unit: 'minutes',
          value: 7,
        },
      },
      generatePosterCollage: {
        frequency: {
          unit: 'hours',
          value: 3,
        },
      },
      runGenerateList: {
        frequency: {
          unit: 'minutes',
          value: 1,
        },
      },
      autoSync: {
        frequency: {
          unit: 'minutes',
          value: 1,
        },
      },
    },
  }
}

export { getServerSettings, getFileServerImportSettings }
