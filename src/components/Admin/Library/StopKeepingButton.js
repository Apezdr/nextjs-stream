'use client'

import { useTransition } from 'react'
import { toast } from 'react-toastify'
import { setKeptAction } from '@src/lib/adminLibrary/keepActions'
import { BUTTON } from './styles'

/** Lets a kept title be suggested for removal again. The action refreshes the list, which drops the row. */
export default function StopKeepingButton({ titleKey, title }) {
  const [isPending, startTransition] = useTransition()
  const stop = () =>
    startTransition(async () => {
      try {
        await setKeptAction([titleKey], false)
      } catch {
        toast.error(`${title} is still kept: the change could not be saved.`)
      }
    })
  return (
    <button type="button" onClick={stop} disabled={isPending} aria-label={`Stop keeping ${title}`} className={BUTTON}>
      Stop keeping
    </button>
  )
}
