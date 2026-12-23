'use client'

import { useEffect, useRef, useState } from 'react'
import { Description, Dialog, DialogBackdrop, DialogPanel, DialogTitle } from '@headlessui/react'
import { formatSize, formatTitles } from '@src/lib/adminLibrary/format'
import { checkRemovalsAction, deleteTitleAction, watchTitleAction } from '@src/lib/adminLibrary/removalActions'
import { BUTTON, DANGER_BUTTON } from './styles'

/** Then the delete has most likely failed. Radarr and Sonarr don't say so. */
const GIVE_UP_AFTER_MS = 20 * 60 * 1000
const LET_GO = ['deleted', 'deleting']

const sum = (rows) => rows.reduce((total, row) => total + row.bytes, 0)

/**
 * Watches a title Radarr or Sonarr has let go of, until its files are gone.
 * They finish with or without this page, so it may stop at any time.
 */
async function seeItGo(key, stop) {
  const giveUpAt = Date.now() + GIVE_UP_AFTER_MS
  while (!stop.current && Date.now() < giveUpAt) {
    try {
      const result = await watchTitleAction(key)
      if (result.status !== 'deleting') return result
    } catch {
      stop.current = true
    }
  }
  return {
    status: 'deleting',
    problem: stop.current
      ? 'Its files are still being deleted. That goes on without this page.'
      : 'Its folder is still there after 20 minutes. If it stays, delete it on the server by hand.',
  }
}

/** What became of a title: null while it waits its turn. */
function Outcome({ result, isCurrent }) {
  if (isCurrent) return <span className="text-gray-500">Deleting…</span>
  if (!result) return null
  if (result.status === 'deleted') return <span className="font-semibold text-green-800">Deleted</span>
  if (result.status === 'deleting') return <span className="font-semibold text-amber-700">Still deleting</span>
  return <span className="font-semibold text-red-700">{result.status === 'refused' ? 'Not deleted' : 'Not sure'}</span>
}

function TitleRows({ label, rows, children }) {
  return (
    <ul aria-label={label} className="mt-3 max-h-64 divide-y divide-gray-100 overflow-y-auto rounded-lg border border-gray-200 text-sm">
      {rows.map((row) => (
        <li key={row.key} className="px-3 py-2">
          {children(row)}
        </li>
      ))}
    </ul>
  )
}

/** What the delete does, in one line. The titles can be in two services, with a recycling bin in one of them. */
function consequence(ready) {
  const binned = ready.filter((row) => row.recycles)
  if (binned.length === 0) return `This frees ${formatSize(sum(ready))}. Their files are deleted from the server for good: it can’t be undone.`
  if (binned.length === ready.length) {
    return `Their files move to the recycling bin set up in Radarr or Sonarr. The space, ${formatSize(sum(ready))}, comes back when that is emptied.`
  }
  return `${formatTitles(binned.length)} (${formatSize(sum(binned))}) move to a recycling bin and free nothing until it is emptied. The files of the rest (${formatSize(sum(ready) - sum(binned))}) are deleted for good: it can’t be undone.`
}

/**
 * Deletes titles' files, after showing which can be deleted and what that
 * does. They go one at a time, so the dialog can say how far it is and stop
 * between two; it can't be closed while one is on its way.
 *
 * @param {Object} props
 * @param {string[]} props.keys - libraryKey of each ticked title
 * @param {(deletedKeys: string[]) => void} props.onClose - with the titles deleted, or still being deleted
 */
export default function DeleteDialog({ keys, onClose }) {
  // checking | failed | ready | deleting | done
  const [phase, setPhase] = useState('checking')
  const [checks, setChecks] = useState([])
  const [results, setResults] = useState({})
  const [current, setCurrent] = useState(null)
  const [isStopping, setIsStopping] = useState(false)
  const stop = useRef(false)
  // The titles ticked when it opened: the list behind it may change
  const [asked] = useState(keys)

  useEffect(() => {
    let gone = false
    checkRemovalsAction(asked).then(
      (found) => {
        if (gone) return
        setChecks(found)
        setPhase('ready')
      },
      () => {
        if (!gone) setPhase('failed')
      }
    )
    return () => {
      gone = true
    }
  }, [asked])

  const ready = checks.filter((row) => !row.problem)
  const blocked = checks.filter((row) => row.problem)
  const deleted = ready.filter((row) => results[row.key]?.status === 'deleted')

  const has = (status) => ready.some((row) => results[row.key]?.status === status)
  const untouched = ready.filter((row) => !results[row.key])

  const deleteAll = async () => {
    setPhase('deleting')
    for (const row of ready) {
      if (stop.current) break
      setCurrent(row.key)
      let result
      try {
        result = await deleteTitleAction(row.key)
        if (result.status === 'deleting') result = await seeItGo(row.key, stop)
      } catch {
        // The request may have been carried out all the same. The next would fare no better
        result = { status: 'unconfirmed', problem: 'No answer came back, so it isn’t known whether it was deleted.' }
        stop.current = true
      }
      setResults((all) => ({ ...all, [row.key]: result }))
    }
    setCurrent(null)
    setPhase('done')
  }

  const close = () => {
    if (phase !== 'deleting') onClose(ready.filter((row) => LET_GO.includes(results[row.key]?.status)).map((row) => row.key))
  }

  const heading = {
    checking: 'Checking with Radarr and Sonarr…',
    failed: 'That could not be checked',
    ready: ready.length === 0 ? 'None of these can be deleted' : `Delete ${ready.length === 1 ? ready[0].title : formatTitles(ready.length)}?`,
    deleting: `Deleting ${formatTitles(ready.length)}…`,
    done: deleted.length === 0 ? (has('deleting') ? 'Still deleting' : has('unconfirmed') ? 'It isn’t known what was deleted' : 'Nothing was deleted') : `Deleted ${formatTitles(deleted.length)}, ${formatSize(sum(deleted))}`,
  }[phase]

  const words = {
    checking: 'Nothing is deleted yet.',
    failed: 'Nothing was deleted. Close this and try again.',
    ready: ready.length === 0 ? 'Nothing was deleted.' : consequence(ready),
    deleting: 'A large title can take several minutes. Keep this page open; what is already deleted stays deleted if you stop.',
    done: [
      deleted.length > 0 ? 'The library stops listing them at its next sync.' : 'Each title below says more.',
      untouched.length > 0 ? `${formatTitles(untouched.length)} not started.` : '',
    ].join(' '),
  }[phase]

  return (
    <Dialog open onClose={close} className="relative z-50">
      <DialogBackdrop className="fixed inset-0 bg-gray-900/60" />
      <div className="fixed inset-0 overflow-y-auto">
        <div className="flex min-h-full items-center justify-center p-4">
          <DialogPanel className="w-full max-w-lg rounded-lg bg-white p-6 text-gray-700 shadow-xl">
            <DialogTitle className="text-xl font-semibold text-gray-900">{heading}</DialogTitle>
            <Description className="mt-1 text-sm text-gray-600">{words}</Description>

            {ready.length > 0 ? (
              <TitleRows label="To delete" rows={ready}>
                {(row) => (
                  <>
                    <span className="flex justify-between gap-4">
                      <span className="min-w-0 font-medium text-gray-900">{row.title}</span>
                      <span className="flex shrink-0 gap-3 tabular-nums">
                        <Outcome result={results[row.key]} isCurrent={current === row.key} />
                        {formatSize(row.bytes)}
                      </span>
                    </span>
                    {results[row.key]?.problem ? <span className="block text-red-700">{results[row.key].problem}</span> : null}
                  </>
                )}
              </TitleRows>
            ) : null}

            {blocked.length > 0 ? (
              <>
                <h3 className="mt-5 text-sm font-semibold text-gray-900">
                  {ready.length > 0 ? `${formatTitles(blocked.length)} can’t be deleted` : 'Why'}
                </h3>
                <TitleRows label="Can’t be deleted" rows={blocked}>
                  {(row) => (
                    <>
                      <span className="block font-medium text-gray-900">{row.title}</span>
                      <span className="block text-gray-600">{row.problem}</span>
                    </>
                  )}
                </TitleRows>
              </>
            ) : null}

            <div className="mt-6 flex flex-wrap justify-end gap-3">
              {phase === 'deleting' ? (
                <button
                  type="button"
                  disabled={isStopping}
                  onClick={() => {
                    stop.current = true
                    setIsStopping(true)
                  }}
                  className={BUTTON}
                >
                  {isStopping ? 'Stopping…' : 'Stop after this one'}
                </button>
              ) : (
                <button type="button" autoFocus onClick={close} className={BUTTON}>
                  {phase === 'ready' && ready.length > 0 ? 'Cancel' : 'Close'}
                </button>
              )}
              {phase === 'ready' && ready.length > 0 ? (
                <button type="button" onClick={deleteAll} className={DANGER_BUTTON}>
                  Delete {formatTitles(ready.length)}
                </button>
              ) : null}
            </div>
          </DialogPanel>
        </div>
      </div>
    </Dialog>
  )
}
