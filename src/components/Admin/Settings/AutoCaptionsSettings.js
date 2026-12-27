'use client'

import { useEffect, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'react-toastify'
import { formatDownload, formatMemory } from '@src/lib/captions/captionModels'
import { updateAutoCaptions } from '@src/utils/actions/admin_settings'

const AVAILABLE_LANGS = [
  { code: 'en', name: 'English' },
  { code: 'es', name: 'Spanish' },
  { code: 'fr', name: 'French' },
  { code: 'de', name: 'German' },
  { code: 'it', name: 'Italian' },
  { code: 'pt', name: 'Portuguese' },
  { code: 'nl', name: 'Dutch' },
  { code: 'pl', name: 'Polish' },
  { code: 'ru', name: 'Russian' },
  { code: 'ja', name: 'Japanese' },
  { code: 'ko', name: 'Korean' },
  { code: 'zh', name: 'Chinese' },
  { code: 'ar', name: 'Arabic' },
  { code: 'tr', name: 'Turkish' },
  { code: 'sv', name: 'Swedish' },
  { code: 'da', name: 'Danish' },
  { code: 'fi', name: 'Finnish' },
  { code: 'no', name: 'Norwegian' },
]

// How often the page looks again while a server is downloading its model
const PREPARING_REFRESH_MS = 10_000

/**
 * Whether captions are made, with which model and in which languages.
 *
 * @param {Object} props
 * @param {string} props.model - The model in use
 * @param {import('@src/lib/captions/captionModels').CaptionModelChoice[]} props.choices -
 *   Empty when no media processor answered: the model in use is then kept
 * @param {Object[]} props.servers - What each server said of its caption engine
 */
export default function AutoCaptionsSettings({
  enabled = false,
  languages = [],
  model,
  choices = [],
  servers = [],
}) {
  const [isEnabled, setIsEnabled] = useState(Boolean(enabled))
  const [selectedLangs, setSelectedLangs] = useState(() => new Set(languages || []))
  const [selectedModel, setSelectedModel] = useState(model)
  const [pending, startTransition] = useTransition()
  const router = useRouter()

  // An unknown model (no processor answered) is given the benefit of the doubt
  const englishOnly = choices.find(({ name }) => name === selectedModel)?.multilingual === false
  const canUseLang = (code) => !englishOnly || code === 'en'
  // A language the model can't do stays ticked in the state, so it comes back
  // with a model that can; it is neither shown as ticked nor saved.
  const usedLangs = [...selectedLangs].filter(canUseLang)

  const preparing = servers.some(({ status }) => status === 'preparing')
  useEffect(() => {
    if (!preparing) return
    const timer = setInterval(() => router.refresh(), PREPARING_REFRESH_MS)
    return () => clearInterval(timer)
  }, [preparing, router])

  function toggleLang(code) {
    setSelectedLangs((prev) => {
      const next = new Set(prev)
      if (next.has(code)) next.delete(code)
      else next.add(code)
      return next
    })
  }

  function onSubmit(event) {
    event.preventDefault()
    if (isEnabled && usedLangs.length === 0) {
      toast.error('Select at least one language to enable auto-captions')
      return
    }
    const formData = new FormData()
    formData.set('enabled', String(isEnabled))
    formData.set('model', selectedModel)
    for (const code of usedLangs) formData.append('languages', code)

    startTransition(async () => {
      try {
        const { error } = await updateAutoCaptions(formData)
        if (error) {
          toast.error(error)
          return
        }
        toast.success(
          <div className="flex flex-col">
            <span className="font-bold">Auto-captions saved</span>
            <span className="text-xs">{new Date().toLocaleString()}</span>
          </div>,
          { autoClose: 3000, hideProgressBar: true }
        )
      } catch (err) {
        toast.error(err?.message || 'Failed to save auto-captions settings')
      }
    })
  }

  return (
    <form onSubmit={onSubmit} className="flex w-full flex-col gap-4 pt-6 text-left">
      <div className="flex w-full items-center">
        <dt className="flex-none pr-6 font-medium text-gray-900 sm:w-64">Auto-Captions</dt>
        <dd className="flex flex-auto items-center justify-end">
          <button
            type="button"
            aria-pressed={isEnabled}
            aria-label="Toggle auto-captions"
            className={`group flex w-8 cursor-pointer rounded-full p-px ring-1 ring-inset ring-gray-900/5 transition-colors duration-200 ease-in-out focus:outline-none ${
              isEnabled ? 'bg-indigo-600' : 'bg-gray-200'
            }`}
            onClick={() => setIsEnabled((v) => !v)}
          >
            <span
              aria-hidden="true"
              className={`h-4 w-4 transform rounded-full bg-white shadow-sm ring-1 ring-gray-900/5 transition duration-200 ease-in-out ${
                isEnabled ? 'translate-x-3.5' : 'translate-x-0'
              }`}
            />
          </button>
        </dd>
      </div>

      <ModelPicker choices={choices} model={model} selected={selectedModel} onSelect={setSelectedModel} />

      <ServerLines servers={servers} />

      <div>
        <dt className="mb-2 font-medium text-gray-900">Languages</dt>
        <dd className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {AVAILABLE_LANGS.map(({ code, name }) => {
            const usable = canUseLang(code)
            return (
              <label
                key={code}
                className={`flex items-center gap-2 text-sm ${
                  usable ? 'cursor-pointer text-gray-700' : 'cursor-not-allowed text-gray-400'
                }`}
              >
                <input
                  type="checkbox"
                  checked={usable && selectedLangs.has(code)}
                  disabled={!usable}
                  onChange={() => toggleLang(code)}
                  className="h-4 w-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                />
                <span>
                  {name} <span className={usable ? 'text-gray-500' : undefined}>({code})</span>
                </span>
              </label>
            )
          })}
        </dd>
        {englishOnly && (
          <p className="mt-2 text-xs text-gray-500">
            The chosen model only knows English. Choose one that knows other languages to use them.
          </p>
        )}
      </div>

      <div className="flex justify-end">
        <button
          type="submit"
          disabled={pending}
          className="rounded-md bg-indigo-600 px-3 py-1 text-sm text-white transition-colors hover:bg-indigo-700 disabled:bg-indigo-300"
        >
          {pending ? 'Saving…' : 'Save'}
        </button>
      </div>
    </form>
  )
}

function ModelPicker({ choices, model, selected, onSelect }) {
  if (choices.length === 0) {
    return (
      <div>
        <dt className="font-medium text-gray-900">Model</dt>
        <dd className="mt-1 text-sm text-gray-700">
          {model}
          <p className="mt-1 text-xs text-amber-700">
            No media processor said which models it can run, so the model can&apos;t be changed now.
          </p>
        </dd>
      </div>
    )
  }

  return (
    <fieldset>
      <legend className="font-medium text-gray-900">Model</legend>
      <p className="mt-1 text-xs text-gray-500">
        New captions are made with this model. Captions already made stay as they are.
      </p>
      <div className="mt-3 space-y-2">
        {choices.map((choice) => (
          <ModelChoice
            key={choice.name}
            choice={choice}
            checked={choice.name === selected}
            // The model in use stays selectable, whatever the servers say of it now
            disabled={choice.unusable && choice.name !== model}
            onSelect={onSelect}
          />
        ))}
      </div>
    </fieldset>
  )
}

function ModelChoice({ choice, checked, disabled, onSelect }) {
  const facts = [
    choice.multilingual ? 'Many languages' : 'English only',
    choice.downloadBytes && `${formatDownload(choice.downloadBytes)} download`,
    choice.memoryBytes && `about ${formatMemory(choice.memoryBytes)} of memory`,
  ].filter(Boolean)
  const factsId = `caption-model-${choice.name}-facts`

  return (
    <label
      className={`flex items-start gap-3 rounded-md border p-3 ${
        checked ? 'border-indigo-600 bg-indigo-50' : 'border-gray-200'
      } ${disabled ? 'cursor-not-allowed bg-gray-50' : 'cursor-pointer'}`}
    >
      <input
        type="radio"
        name="caption-model"
        value={choice.name}
        checked={checked}
        disabled={disabled}
        onChange={() => onSelect(choice.name)}
        aria-label={choice.label}
        aria-describedby={factsId}
        className="mt-1 h-4 w-4 border-gray-300 text-indigo-600 focus:ring-indigo-500"
      />
      <span id={factsId} className="min-w-0 text-xs leading-5 text-gray-500">
        <span className={`block text-sm font-medium ${disabled ? 'text-gray-500' : 'text-gray-900'}`}>
          {choice.label}
          {choice.label !== choice.name && (
            <span className="ml-2 font-normal text-gray-500">{choice.name}</span>
          )}
        </span>
        {choice.note && <span className="block text-gray-700">{choice.note}</span>}
        <span className="block">{facts.join(' · ')}</span>
        {choice.remarks.map(({ server, text }) => (
          <span key={server ?? 'all'} className="block text-amber-700">
            {server ? `${server}: ${text}` : text}
          </span>
        ))}
      </span>
    </label>
  )
}

const GPU_WORDS = { none: 'no GPU', vulkan: 'GPU (Vulkan)', cuda: 'GPU (CUDA)' }

/** What a server's caption engine is doing, in words that name the model it is doing it with. */
function describeEngine({ error, status, statusReason, gpuBackend, model }) {
  if (error) return error
  const gpu = GPU_WORDS[gpuBackend] ?? gpuBackend
  const because = statusReason ? `. ${statusReason}` : ''
  const name = model?.label ?? 'the chosen model'

  switch (status) {
    case 'ready':
      return `ready to make captions with ${name}, ${gpu}`
    case 'preparing': {
      const size = model?.downloadBytes ? ` (${formatDownload(model.downloadBytes)})` : ''
      const doing = model?.downloading ? `downloading ${name}${size} now` : `will start downloading ${name}${size} within a minute`
      return `${doing}. A caption asked for before it is here waits for it. This line updates by itself.`
    }
    case 'disabled':
      return `captions are off, ${gpu}${because}`
    case 'unavailable':
      return `can't make captions, ${gpu}${because}`
    case 'degraded':
      return `the last caption failed, ${gpu}${because}`
    default:
      return `${status}, ${gpu}${because}`
  }
}

/** One line per server: whether its caption engine is ready, on what, and what is in the way. */
function ServerLines({ servers }) {
  if (servers.length === 0) return null
  return (
    <ul className="space-y-1 text-xs text-gray-500" aria-label="Caption engine on each server">
      {servers.map((server) => {
        const wrong = server.error || server.status === 'unavailable' || server.status === 'degraded'
        return (
          <li key={server.id} className={wrong ? 'text-amber-700' : undefined}>
            <span className="font-medium">{server.label}</span>: {describeEngine(server)}
          </li>
        )
      })}
    </ul>
  )
}
