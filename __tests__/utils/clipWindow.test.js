/**
 * @jest-environment node
 *
 * clipWindow: which 50 seconds of a video its preview clip shows. The media
 * processor's clips are cached by their range, so a rule that moved by a second
 * would have every clip made again. The values below are what
 * generateClipVideoURL asked for when it held the rule itself.
 */
import { clipWindow } from '@src/utils/clipWindow'

const seconds = (n) => clipWindow(n * 1000)

it.each([
  // Long enough to have five minutes after the default range
  [3501, 3200, 3250],
  [7200, 3200, 3250],
  // Not long enough: a third of the way in
  [3500, 1166, 1216],
  [3250, 1083, 1133],
  [1320, 440, 490],
  [525, 175, 225],
  // A third would run into the last five minutes: the range stays clear of them
  [524, 174, 224],
  [360, 10, 60],
  [351, 1, 51],
  // Too short for that: from the beginning
  [350, 0, 50],
  [51, 0, 50],
  [50, 0, 50],
  [49, 0, 49],
  [1, 0, 1],
])('a video of %i s is clipped at %i-%i', (length, start, end) => {
  expect(seconds(length)).toEqual({ start, end })
})

it('counts whole seconds', () => {
  expect(clipWindow(3500_999)).toEqual({ start: 1166, end: 1216 })
})

it.each([[undefined], [null], [NaN], ['abc'], [Infinity], [0], [-5], [999]])('has no range for a length of %p', (length) => {
  expect(clipWindow(length)).toBeNull()
})

it('always gives a range a clip can be made of: inside the video, two minutes at most', () => {
  for (let length = 1; length <= 12_000; length++) {
    const { start, end } = seconds(length)
    const fits = start >= 0 && start < end && end <= length && end - start <= 120
    if (!fits) throw new Error(`${length} s gave ${start}-${end}`)
  }
})
