'use client'

import { useOptimistic, useTransition } from 'react'
import { toast } from 'react-toastify'
import { updateCaptionCheck } from '@src/utils/actions/admin_settings'

/** Turns the check of new captions on and off. Saves at once. */
export default function CaptionCheckToggle({ enabled }) {
  const [isEnabled, setIsEnabled] = useOptimistic(enabled)
  const [pending, startTransition] = useTransition()

  function toggle() {
    const formData = new FormData()
    formData.set('enabled', String(!isEnabled))
    startTransition(async () => {
      setIsEnabled(!isEnabled)
      try {
        await updateCaptionCheck(formData)
      } catch (error) {
        toast.error(error?.message || 'Failed to save the check of new captions')
      }
    })
  }

  return (
    <div className="flex w-full items-center">
      <span id="caption-check-label" className="flex-none pr-6 font-medium text-gray-900 sm:w-64">
        Check New Captions
      </span>
      <span className="flex flex-auto items-center justify-end">
        <button
          type="button"
          role="switch"
          aria-checked={isEnabled}
          aria-labelledby="caption-check-label"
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
