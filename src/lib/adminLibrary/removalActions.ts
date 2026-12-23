'use server'

// src/lib/adminLibrary/removalActions.ts
// Deleting titles' files from the Library page. The page asks what a delete
// would do, shows it, and then deletes one title per call, so it can say how
// far it is and stop between two.
import { adminGate } from '@src/lib/roles/gates'
import { checkRemovals, removeTitle, watchTitle, type RemovalCheck, type RemovalResult } from './removal'
import { isLibraryKey } from './types'

/** The page has no more suggestions than this to tick. */
const MAX_KEYS = 100

/** What deleting these titles would do. Changes nothing. */
export async function checkRemovalsAction(keys: string[]): Promise<RemovalCheck[]> {
  await adminGate.action()
  if (!Array.isArray(keys) || keys.length > MAX_KEYS || !keys.every(isLibraryKey)) {
    throw new Error('Not a list of library titles.')
  }
  return checkRemovals([...new Set(keys)])
}

/** Watches some more for a deleted title's files to go. */
export async function watchTitleAction(key: string): Promise<RemovalResult> {
  await adminGate.action()
  if (!isLibraryKey(key)) throw new Error('Not a library title.')
  return watchTitle(key)
}

/** Deletes one title's files for good. */
export async function deleteTitleAction(key: string): Promise<RemovalResult> {
  const admin = await adminGate.action()
  if (!isLibraryKey(key)) throw new Error('Not a library title.')
  return removeTitle(key, { userId: String(admin.id), userName: admin.name || admin.email || 'Unknown user' })
}
