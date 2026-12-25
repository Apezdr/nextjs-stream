/** How long a preview clip runs, in seconds. */
const CLIP_SECONDS = 50

/**
 * Which part of a video its preview clip shows, in whole seconds on the
 * video's own timeline. One rule whoever makes the clip (the media processor,
 * generateClipVideoURL; the JIT transcoder, src/utils/jit/clipSource.js), so a
 * title shows the same moment from either.
 *
 * 3200-3250 when the video is long enough to have five minutes after it.
 * Otherwise a third of the way in, clear of the last five minutes when it can
 * be, and from the beginning for a video too short for that.
 *
 * @param {number} durationMs - The video's length in milliseconds.
 * @returns {{ start: number, end: number }|null} Null without a known length:
 *   a missing duration used to ask for 3200-3250 whatever the video, and a
 *   zero one for 0-0, which is refused every time.
 */
export function clipWindow(durationMs) {
  const videoLength = Math.floor(durationMs / 1000)
  if (!Number.isFinite(videoLength) || videoLength <= 0) return null

  let start = 3200
  let end = start + CLIP_SECONDS

  if (videoLength <= end || start >= videoLength - 300) {
    const oneThirdLength = Math.floor(videoLength / 3)
    start = Math.max(Math.min(oneThirdLength, videoLength - CLIP_SECONDS - 300), 0)
    end = Math.min(start + CLIP_SECONDS, videoLength)

    if (end - start < 2 || end >= videoLength) {
      start = 0
      end = Math.min(CLIP_SECONDS, videoLength)
    }
  }

  return { start, end }
}
