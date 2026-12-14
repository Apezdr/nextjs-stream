/**
 * Whether a title has a video to play.
 *
 * A document can be in the catalog with none: a folder that holds only its
 * artwork, or a file that is being replaced. Lists and rails leave such a
 * title out (mediaVisibility.js), but its page still opens by its address, so
 * whatever offers to play a title asks here first: the primary button on an
 * info page, and the player page itself.
 *
 * @param {string|null|undefined} videoURL - the title's `videoURL`, as the catalog holds it
 * @returns {boolean}
 */
export function hasVideoToPlay(videoURL) {
  return typeof videoURL === 'string' && videoURL.length > 0
}
