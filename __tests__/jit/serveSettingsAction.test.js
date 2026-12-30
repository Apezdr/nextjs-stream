jest.mock('next/cache', () => ({
  revalidatePath: jest.fn(),
  refresh: jest.fn(),
}))

jest.mock('@src/utils/admin_database', () => {
  const setJitServeSettings = jest.fn()
  return {
    AutoSyncManager: jest.fn().mockImplementation(() => ({})),
    SyncAggressivenessManager: jest.fn().mockImplementation(() => ({})),
    AutoCaptionsManager: jest.fn().mockImplementation(() => ({})),
    CaptionCheckManager: jest.fn(() => ({})),
    JitServeSettingsManager: jest.fn().mockImplementation(() => ({ setJitServeSettings })),
    __mockSetJitServeSettings: setJitServeSettings,
  }
})

jest.mock('@src/utils/jit/serveSettings', () => ({
  invalidateCachedJitServeSettings: jest.fn(),
}))

jest.mock('@src/utils/jit/health', () => ({
  invalidateTranscoderHealthCache: jest.fn(),
}))

// The caller is an admin here; adminActionAuthorization.test.js covers refusals.
jest.mock('@src/lib/roles/gates', () => ({
  adminGate: { action: jest.fn().mockResolvedValue({ id: 'admin-1', role: 'admin' }) },
}))

import { refresh, revalidatePath } from 'next/cache'
import { __mockSetJitServeSettings as mockSetJitServeSettings } from '@src/utils/admin_database'
import { invalidateCachedJitServeSettings } from '@src/utils/jit/serveSettings'
import { invalidateTranscoderHealthCache } from '@src/utils/jit/health'
import { updateEpisodePreviews, updateJitServeSettings } from '@src/utils/actions/admin_settings'

function settingsForm(mode, maxQueued = '') {
  const formData = new FormData()
  formData.set('jitServeMode', mode)
  formData.set('jitServeMaxQueued', maxQueued)
  return formData
}

describe('updateJitServeSettings', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  test('clears delivery caches and invalidates every player route after the write', async () => {
    await updateJitServeSettings(settingsForm('prefer'))

    expect(mockSetJitServeSettings).toHaveBeenCalledWith({ mode: 'prefer', maxQueued: null })
    expect(invalidateCachedJitServeSettings).toHaveBeenCalledTimes(1)
    expect(invalidateTranscoderHealthCache).toHaveBeenCalledTimes(1)
    expect(revalidatePath.mock.calls).toEqual([
      ['/list/movie/[title]/play', 'page'],
      ['/list/tv/[title]/[season]/[episode]/play', 'page'],
    ])

    const writeOrder = mockSetJitServeSettings.mock.invocationCallOrder[0]
    expect(invalidateCachedJitServeSettings.mock.invocationCallOrder[0]).toBeGreaterThan(
      writeOrder
    )
    expect(revalidatePath.mock.invocationCallOrder[0]).toBeGreaterThan(writeOrder)
  })

  test('does not invalidate anything when validation rejects the mutation', async () => {
    await expect(updateJitServeSettings(settingsForm('invalid'))).rejects.toThrow(
      'Invalid JIT serve mode'
    )

    expect(mockSetJitServeSettings).not.toHaveBeenCalled()
    expect(invalidateCachedJitServeSettings).not.toHaveBeenCalled()
    expect(invalidateTranscoderHealthCache).not.toHaveBeenCalled()
    expect(revalidatePath).not.toHaveBeenCalled()
  })
})

describe('updateEpisodePreviews', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  test.each([
    ['true', true],
    ['false', false],
  ])('saves %s and nothing of the delivery settings, then forgets the old answer', async (enabled, expected) => {
    const formData = new FormData()
    formData.set('enabled', enabled)
    await updateEpisodePreviews(formData)

    expect(mockSetJitServeSettings.mock.calls).toEqual([[{ episodeClipsFromProcessor: expected }]])
    expect(invalidateCachedJitServeSettings.mock.invocationCallOrder[0]).toBeGreaterThan(
      mockSetJitServeSettings.mock.invocationCallOrder[0]
    )
    expect(refresh).toHaveBeenCalledTimes(1)
  })
})
