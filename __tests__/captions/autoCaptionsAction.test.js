const mockRefresh = jest.fn()
jest.mock('next/cache', () => ({ revalidatePath: jest.fn(), refresh: () => mockRefresh() }))

const mockSetAutoCaptions = jest.fn()
const mockGetAutoCaptions = jest.fn()
const mockSetCaptionCheck = jest.fn()
jest.mock('@src/utils/admin_database', () => ({
  AutoSyncManager: jest.fn(() => ({})),
  SyncAggressivenessManager: jest.fn(() => ({})),
  JitServeSettingsManager: jest.fn(() => ({})),
  CaptionCheckManager: jest.fn(() => ({ setCaptionCheck: (value) => mockSetCaptionCheck(value) })),
  AutoCaptionsManager: jest.fn(() => ({
    getAutoCaptions: () => mockGetAutoCaptions(),
    setAutoCaptions: (value) => mockSetAutoCaptions(value),
  })),
}))
jest.mock('@src/utils/jit/serveSettings', () => ({ invalidateCachedJitServeSettings: jest.fn() }))
jest.mock('@src/utils/jit/health', () => ({ invalidateTranscoderHealthCache: jest.fn() }))
// The caller is an admin here; adminActionAuthorization.test.js covers refusals.
jest.mock('@src/lib/roles/gates', () => ({ adminGate: { action: jest.fn().mockResolvedValue({ id: 'admin-1' }) } }))
const mockGetCaptionServers = jest.fn()
jest.mock('@src/lib/captions/captionServers', () => ({ getCaptionServers: () => mockGetCaptionServers() }))

import { updateAutoCaptions, updateCaptionCheck } from '@src/utils/actions/admin_settings'

const model = (name, overrides = {}) => ({ name, label: name, multilingual: false, problem: null, warning: null, ...overrides })
const form = ({ enabled = true, model: name = 'base.en', languages = ['en'] } = {}) => {
  const data = new FormData()
  data.set('enabled', String(enabled))
  data.set('model', name)
  languages.forEach((language) => data.append('languages', language))
  return data
}

beforeEach(() => {
  jest.clearAllMocks()
  mockGetAutoCaptions.mockResolvedValue({ enabled: true, languages: ['en'], model: 'base.en' })
  mockGetCaptionServers.mockResolvedValue([
    {
      label: 'Default',
      error: null,
      models: [model('base.en'), model('small.en', { problem: 'Needs memory' }), model('big', { multilingual: true })],
    },
  ])
})

describe('updateAutoCaptions', () => {
  it('saves a model a processor offers, with its languages, and refreshes the page', async () => {
    expect(await updateAutoCaptions(form({ model: 'big', languages: ['en', 'es'] }))).toEqual({})
    expect(mockSetAutoCaptions).toHaveBeenCalledWith({ enabled: true, languages: ['en', 'es'], model: 'big' })
    expect(mockRefresh).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a model nobody offers', { model: '../../etc/passwd' }, /offers this caption model/],
    ['no model', { model: '' }, /offers this caption model/],
    ['a model no server can run', { model: 'small.en' }, /can't run/],
    ['another language with an English-only model', { languages: ['en', 'es'] }, /only knows English/],
    ['captions on with no language', { languages: [] }, /at least one language/],
  ])('refuses %s, saving nothing', async (_what, choice, reason) => {
    const { error } = await updateAutoCaptions(form(choice))
    expect(error).toMatch(reason)
    expect(mockSetAutoCaptions).not.toHaveBeenCalled()
    expect(mockRefresh).not.toHaveBeenCalled()
  })

  it('with no processor answering, saves the rest and refuses only a change of model', async () => {
    mockGetCaptionServers.mockResolvedValue([{ label: 'Default', error: 'did not answer', models: [] }])

    expect(await updateAutoCaptions(form({ enabled: false }))).toEqual({})
    expect(mockSetAutoCaptions).toHaveBeenCalledWith({ enabled: false, languages: ['en'], model: 'base.en' })
    expect((await updateAutoCaptions(form({ model: 'big' }))).error).toMatch(/offers this caption model/)
  })
})

describe('updateCaptionCheck', () => {
  it.each(['true', 'false'])('saves %s and refreshes the page', async (enabled) => {
    const data = new FormData()
    data.set('enabled', enabled)
    await updateCaptionCheck(data)
    expect(mockSetCaptionCheck).toHaveBeenCalledWith({ enabled: enabled === 'true' })
    expect(mockRefresh).toHaveBeenCalledTimes(1)
  })
})
