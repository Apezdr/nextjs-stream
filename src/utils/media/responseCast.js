/**
 * The cast a /api/authenticated/media response carries.
 *
 * A show's `cast` merges its main cast with every episode's guest stars: 907
 * people and 382 KB for a long-running show on the owner's server, sent again
 * with every episode. Clients show at most a rail of 24 (the web's CastRail,
 * the popup grid, the TV app's 10), so the API sends the first
 * RESPONSE_CAST_LIMIT, main cast first, and the full count beside them for a
 * "See all N". The rest of a list is asked for a page at a time
 * (/api/authenticated/media/cast, castPage below). The server-rendered title
 * pages read the database directly (getFlatRequestedMedia) and hold it whole.
 *
 * The response also drops `metadata.cast` and `metadata.guest_stars` (copies
 * of `cast` and `guestStars`) and `metadata.recurring_cast`, which no client
 * reads. __tests__/utils/media/responseCast.test.js names the reader of each
 * field kept on a cast member.
 */
export const RESPONSE_CAST_LIMIT = 24

/** What a client reads from a cast member. `roles` (40% of the bytes) and the rest go. */
export const CAST_MEMBER_FIELDS = Object.freeze(['id', 'name', 'character', 'profile_path'])

/** The lists a title's people come in, each under the name /media sends it by. */
export const CAST_GROUPS = Object.freeze(['cast', 'guestStars'])

/** People per page of /media/cast. 48 is six rows of the TV app's full-screen grid. */
export const CAST_PAGE_LIMIT_DEFAULT = 48
export const CAST_PAGE_LIMIT_MAX = 100

const DUPLICATE_METADATA_FIELDS = ['cast', 'guest_stars', 'recurring_cast']

// Where a group's list is when the top level has none
const METADATA_COPY = { cast: 'cast', guestStars: 'guest_stars' }

const metadataOf = ({ metadata }) =>
  metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : null

// The people in a stored cast list (the processor writes arrays: tmdb.mjs
// getMediaCast and formatAggregateCast).
function people(list) {
  return Array.isArray(list) ? list.filter((member) => member && typeof member === 'object') : null
}

/**
 * One group's whole list, or null when the title has none. limitResponseCast
 * and castPage both read it here, so a page continues the list /media cut.
 */
const groupOf = (media, group) => people(media[group] ?? metadataOf(media)?.[METADATA_COPY[group]])

function members(list, offset, limit) {
  return list.slice(offset, offset + limit).map((member) => {
    const kept = {}
    for (const field of CAST_MEMBER_FIELDS) {
      if (member[field] !== undefined) kept[field] = member[field]
    }
    return kept
  })
}

/**
 * The response with `cast` and `guestStars` cut to RESPONSE_CAST_LIMIT members of
 * CAST_MEMBER_FIELDS, `castCount` and `guestStarsCount` holding how many there
 * are, and the metadata copies removed. A list missing at the top level is
 * taken from metadata (`metadata.cast`, `metadata.guest_stars`). A response with
 * neither gets no field for it. The input is not changed.
 * @param {object|null} media
 * @returns {object|null}
 */
export function limitResponseCast(media) {
  if (!media || typeof media !== 'object') return media
  const metadata = metadataOf(media)
  const result = { ...media }

  for (const group of CAST_GROUPS) {
    const list = groupOf(media, group)
    if (!list) continue
    result[group] = members(list, 0, RESPONSE_CAST_LIMIT)
    result[`${group}Count`] = list.length
  }

  if (metadata && DUPLICATE_METADATA_FIELDS.some((field) => field in metadata)) {
    const trimmed = { ...metadata }
    for (const field of DUPLICATE_METADATA_FIELDS) delete trimmed[field]
    result.metadata = trimmed
  }
  return result
}

/**
 * Where a page of a group starts and how long it is, from the query's text:
 * clamped instead of rejected (as search's pageParams does), so an odd value
 * still gets a page.
 * @param {string|null} offset
 * @param {string|null} limit
 * @returns {{ offset: number, limit: number }}
 */
export function castPageParams(offset, limit) {
  const parsedOffset = Number.parseInt(offset, 10)
  const parsedLimit = Number.parseInt(limit, 10)
  return {
    offset: Number.isNaN(parsedOffset) ? 0 : Math.max(parsedOffset, 0),
    limit: Number.isNaN(parsedLimit) ? CAST_PAGE_LIMIT_DEFAULT : Math.min(Math.max(parsedLimit, 1), CAST_PAGE_LIMIT_MAX),
  }
}

/**
 * One page of one group of a title's people, and how many the group has:
 * the list, order, fields and count of limitResponseCast, past its limit. A
 * title without the group has an empty one.
 * @param {object} media - as getFlatRequestedMedia returns it
 * @param {{ group: string, offset: number, limit: number }} page
 * @returns {{ total: number, people: object[] }}
 */
export function castPage(media, { group, offset, limit }) {
  const list = groupOf(media, group) ?? []
  return { total: list.length, people: members(list, offset, limit) }
}

/**
 * TMDB's details for a title (/api/authenticated/tmdb/comprehensive/movie|tv),
 * which the web popup and the desktop app read for a title the library doesn't
 * have, with the same cap. They carry TMDB's whole cast (587 people and 189 KB
 * for a long-running show) and `recurring_cast` (81 more, 26 KB), which no
 * client reads. The server's own reads of these details (the watchlist's
 * mediaResolver) go to the processor directly and keep everything.
 * @param {object|null} details
 * @returns {object|null}
 */
export function limitTmdbDetailsCast(details) {
  const result = limitResponseCast(details)
  if (result && typeof result === 'object' && 'recurring_cast' in result) delete result.recurring_cast
  return result
}
