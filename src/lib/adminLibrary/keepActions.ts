'use server'

// src/lib/adminLibrary/keepActions.ts
// "Keep" and its undo on the Library page.
import { revalidatePath } from 'next/cache'
import { adminGate } from '@src/lib/roles/gates'
import { keepTitles, stopKeepingTitles } from './keeps'

/** More than the page can tick at once, so only a hand-made request is refused. */
const MAX_KEYS = 500

const isLibraryKey = (key: unknown): key is string =>
  typeof key === 'string' && key.length <= 1000 && /^(movie|tv):./.test(key)

/**
 * Keep titles, or stop keeping them.
 *
 * @param keys - libraryKey of each title
 */
export async function setKeptAction(keys: string[], kept: boolean): Promise<void> {
  await adminGate.action()
  if (!Array.isArray(keys) || keys.length > MAX_KEYS || !keys.every(isLibraryKey)) {
    throw new Error('Not a list of library titles.')
  }
  if (kept === true) await keepTitles(keys)
  else await stopKeepingTitles(keys)
  revalidatePath('/admin/media')
}
