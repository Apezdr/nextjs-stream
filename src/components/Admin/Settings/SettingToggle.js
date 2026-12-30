'use client'

import { useId, useOptimistic, useTransition } from 'react'
import { toast } from 'react-toastify'

/**
 * Turns one setting on and off. Saves at once.
 *
 * @param {(formData: FormData) => Promise<void>} props.save - A Server Action that reads `enabled`
 * @param {string} props.failure - What to say when saving fails without a message
 */
export default function SettingToggle({ label, enabled, save, failure }) {
  const [isEnabled, setIsEnabled] = useOptimistic(enabled)
  const [pending, startTransition] = useTransition()
  const labelId = useId()

  function toggle() {
    const formData = new FormData()
    formData.set('enabled', String(!isEnabled))
    startTransition(async () => {
      setIsEnabled(!isEnabled)
      try {
        await save(formData)
      } catch (error) {
        toast.error(error?.message || failure)
      }
    })
  }

  return (
    <div className="flex w-full items-center">
      <span id={labelId} className="flex-none pr-6 font-medium text-gray-900 sm:w-64">
        {label}
      </span>
      <span className="flex flex-auto items-center justify-end">
        <button
          type="button"
          role="switch"
          aria-checked={isEnabled}
          aria-labelledby={labelId}
          disabled={pending}
          onClick={toggle}
          className={`group flex w-8 cursor-pointer rounded-full p-px ring-1 ring-inset ring-gray-900/5 transition-colors duration-200 ease-in-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 ${
            isEnabled ? 'bg-indigo-600' : 'bg-gray-200'
          }`}
        >
          <span
            aria-hidden="true"
            className={`h-4 w-4 transform rounded-full bg-white shadow-sm ring-1 ring-gray-900/5 transition duration-200 ease-in-out ${
              isEnabled ? 'translate-x-3.5' : 'translate-x-0'
            }`}
          />
        </button>
      </span>
    </div>
  )
}
