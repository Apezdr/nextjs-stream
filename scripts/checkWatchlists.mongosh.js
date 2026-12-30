/* global db */
/**
 * Which library title every watchlist item stands for right now. Read-only.
 *
 * Run it before and after anything that changes which title something is
 * (combined folders, season links, a re-match, a renamed or merged folder), and
 * compare the two:
 *
 *   mongosh "<connection string>/Media" --quiet scripts/checkWatchlists.mongosh.js > before.txt
 *   ... make the change, let a sync finish ...
 *   mongosh "<connection string>/Media" --quiet scripts/checkWatchlists.mongosh.js > after.txt
 *   diff before.txt after.txt
 *
 * One line per item, a list's newest first: the playlist, the item, the id it
 * was saved under, and the title that id means ("not in the library" when it
 * means none). Then what to look at:
 *   ONE SHOW   items of one list that are one show now. The list shows it once
 *              (src/utils/watchlist/combinedShows.js) and keeps the others stored
 *   REPEAT     items of one list that are one title for any other reason. The
 *              list has two cards with the same id: find out why
 *   TWO TITLES a TMDB id that two library titles have for their own
 *
 * Whether viewers can play a title isn't looked at: this is about identity.
 */

// Which title an id means: the title it is the id of, else the show that has it
// for a season. The same rule as titlesByTmdbId in src/utils/media/tmdbIds.js.
const titles = new Map()
const twice = []
const load = (mediaType, collection) => {
  const docs = db
    .getCollection(collection)
    .find({}, { title: 1, originalTitle: 1, mediaId: 1, 'metadata.id': 1, 'metadata.seasons.source.tmdb_id': 1 })
    .toArray()
  for (const doc of docs) {
    for (const season of doc.metadata?.seasons ?? []) {
      if (season.source?.tmdb_id) titles.set(`${mediaType}:${season.source.tmdb_id}`, { doc, linked: true })
    }
  }
  for (const doc of docs) {
    const own = doc.metadata?.id && `${mediaType}:${doc.metadata.id}`
    const other = own && titles.get(own)
    if (other && !other.linked) twice.push(`TWO TITLES ${own}: ${other.doc.originalTitle} | ${doc.originalTitle}`)
    if (own) titles.set(own, { doc, linked: false })
    if (doc.mediaId) titles.set(`${mediaType}:${doc.mediaId}`, { doc, linked: false })
  }
}
load('movie', 'FlatMovies')
load('tv', 'FlatTVShows')

const items = db.getCollection('Watchlist').find().sort({ playlistId: 1, dateAdded: -1, _id: -1 }).toArray()
const cards = new Map()
let missing = 0
for (const item of items) {
  const key = `${item.mediaType}:${item.tmdbId ?? item.libraryMediaId}`
  const title = titles.get(key)?.doc
  if (!title) missing++
  print(`${item.playlistId} ${item._id} ${key} -> ${title ? `${title._id} ${title.title}` : `not in the library (${item.title})`}`)
  if (!title) continue
  const card = `${item.playlistId} ${title._id}`
  cards.set(card, [...(cards.get(card) ?? []), key])
}

for (const [card, keys] of cards) {
  if (keys.length < 2) continue
  const oneShow = new Set(keys).size === keys.length && keys.every((key) => /^tv:\d+$/.test(key))
  print(`${oneShow ? 'ONE SHOW' : 'REPEAT'} ${card}: ${keys.join(', ')}`)
}
for (const line of twice) print(line)
print(`${items.length} items, ${items.length - missing} in the library, ${missing} not`)
