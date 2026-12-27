import { act, fireEvent, render, screen, within } from '@testing-library/react'

const mockSave = jest.fn()
jest.mock('@src/utils/actions/admin_settings', () => ({ updateAutoCaptions: (data) => mockSave(data) }))
const mockRefresh = jest.fn()
const mockRouter = { refresh: () => mockRefresh() }
jest.mock('next/navigation', () => ({ useRouter: () => mockRouter }))
const mockToast = { success: jest.fn(), error: jest.fn() }
jest.mock('react-toastify', () => ({
  toast: { success: (...args) => mockToast.success(...args), error: (...args) => mockToast.error(...args) },
}))

import AutoCaptionsSettings from '@components/Admin/Settings/AutoCaptionsSettings'

const choice = (name, label, overrides = {}) => ({
  name,
  label,
  note: null,
  downloadBytes: 488_000_000,
  memoryBytes: 832 * 1024 * 1024,
  multilingual: false,
  unusable: false,
  remarks: [],
  ...overrides,
})
const CHOICES = [choice('base.en', 'Base'), choice('small.en', 'Small'), choice('big', 'Big', { multilingual: true })]
const ready = { id: 'default', label: 'Default', error: null, status: 'ready', statusReason: null, gpuBackend: 'vulkan', model: { label: 'Base', downloadBytes: 148_000_000, downloading: false } }

const show = (props = {}) =>
  render(
    <AutoCaptionsSettings enabled languages={['en']} model="base.en" choices={CHOICES} servers={[ready]} {...props} />
  )
const save = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  })
  return mockSave.mock.calls.at(-1)?.[0]
}

beforeEach(() => {
  jest.clearAllMocks()
  mockSave.mockResolvedValue({})
})

it('saves the chosen model', async () => {
  show()
  expect(screen.getByRole('radio', { name: 'Base' })).toBeChecked()
  fireEvent.click(screen.getByRole('radio', { name: 'Small' }))
  expect((await save()).get('model')).toBe('small.en')
  expect(mockToast.success).toHaveBeenCalled()
})

it('shows what each model needs', () => {
  show()
  expect(screen.getByRole('radio', { name: 'Small' })).toHaveAccessibleDescription(
    /English only · 488 MB download · about 832 MB of memory/
  )
})

it('offers other languages only with a model that knows them, and remembers them across a change', async () => {
  show({ languages: ['en', 'es'], model: 'big' })
  const spanish = screen.getByRole('checkbox', { name: /Spanish/ })
  expect(spanish).toBeChecked()

  fireEvent.click(screen.getByRole('radio', { name: 'Small' }))
  expect(spanish).toBeDisabled()
  expect(spanish).not.toBeChecked()
  expect((await save()).getAll('languages')).toEqual(['en'])

  fireEvent.click(screen.getByRole('radio', { name: 'Big' }))
  expect(spanish).toBeChecked()
  expect((await save()).getAll('languages')).toEqual(['en', 'es'])
})

it('does not enable captions with no language the model knows', async () => {
  show({ languages: ['es'] })
  await save()
  expect(mockSave).not.toHaveBeenCalled()
  expect(mockToast.error).toHaveBeenCalledWith(expect.stringMatching(/at least one language/))
})

it('cannot choose a model no server can run, but keeps the one in use', () => {
  const remarks = [{ server: null, text: 'Needs about 832 MB of memory; this server allows 448 MB' }]
  const choices = [CHOICES[0], choice('small.en', 'Small', { unusable: true, remarks })]
  const { unmount } = show({ choices })
  expect(screen.getByRole('radio', { name: 'Small' })).toBeDisabled()
  expect(screen.getByText(/this server allows 448 MB/)).toBeInTheDocument()
  unmount()

  show({ choices, model: 'small.en' })
  expect(screen.getByRole('radio', { name: 'Small' })).toBeEnabled()
})

it('says why the save was refused', async () => {
  mockSave.mockResolvedValue({ error: 'Big only knows English' })
  show()
  await save()
  expect(mockToast.error).toHaveBeenCalledWith('Big only knows English')
  expect(mockToast.success).not.toHaveBeenCalled()
})

it('keeps the model in use, and every language, while no processor answers', async () => {
  show({ choices: [], languages: ['en', 'es'], servers: [{ id: 'default', label: 'Default', error: 'Its media processor did not answer' }] })
  expect(screen.queryByRole('radio')).toBeNull()
  expect(screen.getByText(/can't be changed now/)).toBeInTheDocument()
  expect(screen.getByText(/did not answer/)).toBeInTheDocument()
  const data = await save()
  expect(data.get('model')).toBe('base.en')
  expect(data.getAll('languages')).toEqual(['en', 'es'])
})

it.each([
  ['ready', {}, 'Default: ready to make captions with Base, GPU (Vulkan)'],
  [
    'downloading',
    { status: 'preparing', model: { label: 'Small', downloadBytes: 488_000_000, downloading: true } },
    'Default: downloading Small (488 MB) now. A caption asked for before it is here waits for it. This line updates by itself.',
  ],
  [
    'about to download',
    { status: 'preparing', model: { label: 'Small', downloadBytes: 488_000_000, downloading: false } },
    /^Default: will start downloading Small \(488 MB\) within a minute\./,
  ],
  [
    'preparing a model it does not list',
    { status: 'preparing', model: null },
    /^Default: will start downloading the chosen model within a minute\./,
  ],
  [
    'unable to run it',
    { status: 'unavailable', statusReason: 'Needs about 832 MB of memory; this server allows 448 MB', gpuBackend: 'none' },
    "Default: can't make captions, no GPU. Needs about 832 MB of memory; this server allows 448 MB",
  ],
  ['off', { status: 'disabled', gpuBackend: 'none' }, 'Default: captions are off, no GPU'],
])('says what a server is doing when it is %s', (_what, server, words) => {
  show({ servers: [{ ...ready, ...server }] })
  expect(within(screen.getByRole('list', { name: /Caption engine/ })).getByRole('listitem')).toHaveTextContent(words)
})

it('names the model the server uses, not the one picked but not saved', () => {
  show()
  fireEvent.click(screen.getByRole('radio', { name: 'Small' }))
  expect(screen.getByRole('listitem')).toHaveTextContent('ready to make captions with Base')
})

it('looks again while a server downloads its model, and stops once it is ready', () => {
  jest.useFakeTimers()
  try {
    const preparing = { ...ready, status: 'preparing' }
    const { rerender } = show({ servers: [preparing] })
    jest.advanceTimersByTime(20_000)
    expect(mockRefresh).toHaveBeenCalledTimes(2)

    rerender(<AutoCaptionsSettings enabled languages={['en']} model="base.en" choices={CHOICES} servers={[ready]} />)
    jest.advanceTimersByTime(60_000)
    expect(mockRefresh).toHaveBeenCalledTimes(2)
  } finally {
    jest.useRealTimers()
  }
})
