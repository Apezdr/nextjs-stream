# Notification Framework — Design Writeup

## New-content notices: what ships

This section describes what the app does today. The rest of the document is a design for a later framework. The code is `src/utils/sync/run/newContent.js` (its module header says the same thing), with `src/utils/notifications/MediaNotificationOrchestrator.js` composing and delivering the notices.

### When it runs
Once per full sync run, not on a skipped tick. It runs after every file server's pass and after post-sync cleanup has deleted what it deletes.

### What counts as new
The app keeps a permanent set of the titles it has announced (`Media.AnnouncedTitles`), one document per key. A title has one or two keys:
- **its folder key**, built from folder names and never from a database id:
  - a movie: its folder name (`originalTitle`);
  - an episode: its show's folder name, its season number and its episode number.
- **its media key**, when the file server's processor gave the title a durable identity (`mediaId`, a `mid:…` id kept in the folder's identity sidecar). It survives a folder rename.

A title counts as announced when either of its keys is in the set.

On every full run, after cleanup, the candidates are worked out from the library itself, not from what the run wrote. A movie or an episode is announced when:
1. it is in the library (a title cleanup deleted in this run is not);
2. a list would show it (it has a video a browser can play, or a transcoder link a list accepts);
3. neither of its keys is in the set or waiting in the queue (below).

One more case announces a title that is already in the set: a movie that **arrives** (see "Titles removed and added back, and arrivals").

What follows from that:
- **Nothing written is lost.** A title missed because of a database error, a crash or a restart between its pass and the notices is found on the next full run, whether or not that run writes it.
- **A title is announced when it becomes visible, however it does:** a movie whose folder arrives before its video (a placeholder, a scan in the middle of an import), a transcoder that starts serving it, an admin override.
- **How long ago a file server first saw the title plays no part.** A title added during an outage is announced on the first full run after it.
- **A title two servers have is one title**, announced once.
- **The cost:** a projected scan of the library on every full run (every visible movie and visible episode, every show's folder name, and the set's keys). Full runs are rare once ticks skip.

### Renamed titles
- A renamed movie folder (a year fixed, a change of case) keeps its media key and is not announced again. Its new folder key is added to the set.
- A renamed show folder keeps every episode's media key, so none of its episodes is announced again.
- A season that is listed with another show (a season link with a `folder`, on the file server) keeps every episode's media key too, whatever its number there: the id comes from the folder the files are in. None of its episodes is announced again.
- Two cases still look new:
  - a renamed title with no durable identity (an older processor, or a sidecar it could not write);
  - an episode whose numbers change, since an episode's identity is its season and episode numbers.
- Two cases can keep a genuinely new title quiet, both rare:
  - a new episode that lands on season and episode numbers a renumbered episode used before, whose key is already in the set;
  - a title on another server that carries a copied `.mediaid.json` from a different title, so it shares that title's media key.

### The baseline
Until the set has been started on a database, nothing is announced. The set is started by the first **complete** run: every enabled file server answered, pre-tag covered every collection, the run had no orchestration errors, and every server's pass ran with nothing failed. That run announces nothing. It puts every movie and episode the library holds after it into the set, hidden ones included, with both keys of each, and then leaves a flag (`new-content-baseline` in `app_config.migrations`).

- **Incomplete runs never start the set.** A run that is not complete leaves the set alone, so a server that is down cannot keep its titles out of the set and have them announced as new when it comes back.
- **Upgrade:** the existing library is never announced.
- **Fresh install:** if the first complete run finds titles, it announces nothing and they go into the set. If it finds an empty library (no file server published anything yet), the set starts empty, and **everything added after it is announced**, which the digest keeps to one notice per run.
- If seeding fails, nothing is announced and no flag is written, and the next complete run seeds again. Seeding can be repeated safely.

### Delivery and retries
The notices for a run's new titles are queued as one entry in `Media.NewContentOutbox`, with every key of every title in it. Every full run delivers every live entry, oldest first, whether or not it wrote anything. A skipped tick delivers nothing.
- **Delivered:** the entry is removed, and only then do its keys go into the set, each dated the delivery (`announcedAt`). A key that was already in the set is dated again.
- **Failed:** the entry stays queued and the next full run tries again.
- **After 10 failed attempts** the entry is marked dead. It is logged once and never tried again. A TTL index on `deadAt` removes it 30 days later; if its titles are still not in the set, the next full run finds them again and queues a new entry.

**What is guaranteed** (with one app process running the sync; two instances can each queue the same title):
- A title is announced at most once, and a movie once more for each time it arrives. The one exception is a dead entry (below): when it expires, its titles are queued again.
- A title is in at most one entry, live or dead. A full run adds at most one entry. So during a persistent failure the queue holds at most one entry per title still waiting, and dead entries leave after 30 days.
- No user gets a notice twice from one entry. Each notification's id is derived from the entry, the notice and the user, so delivering an entry again adds only what the last attempt did not.

**What is not guaranteed:**
- **A dismissed notification can come back.** If an attempt reached some users and then failed, and a user dismissed (deleted) the notification in the meantime, the next attempt inserts it for them again.
- **A queued entry is delivered as it was queued.** A title deleted while its notice waits is still named in it.
- **A dead entry's titles wait.** They are not announced until the entry expires (30 days) and a later full run picks them up. If one of the entry's failed attempts had reached some users, those users get the titles a second time from the new entry.

### Titles removed and added back, and arrivals
A title's keys stay in the set after it leaves the library. If it comes back later, it is not announced again. That includes a folder restored, a document re-created after cleanup, and a show re-created under a new id with every episode inserted again.

**A movie that arrives is announced again** (owner decision, 2026-12-06). An arrival is not a return. It is a movie that was in the library without a video and then gets one that the file server's processor says arrived: a file that landed after the processor's grace period (24 hours by default) and is not the file that went. Two kinds of movie meet that:
- a placeholder folder that was already in the library, hidden, when the set was started, so its keys are in the set although nobody was ever told about it;
- a movie that was announced, lost its file, and gets a different one later.

How it works:
- The sync pass that writes the arriving video stamps the arrival on the movie's document (`arrivedAt`; `src/utils/sync/core/discovery.ts`, `arrivalOf`). The stamp is the file server's own date for the arrival. It is written whether or not the movie's Recently Added date moves with it.
- The stamp is written only when the arrival is at least an hour later than the time the movie's document is known to have been without a video. (The hour is there because the two times are read from two clocks: the arrival from the file server, the other from the sync.) The sync records that time on the document (`withoutVideoSince`) in the pass that leaves it without a video, and removes it in the pass that gives it one. A document that does not carry it gets no stamp.
- A movie in the set is a candidate again while its `arrivedAt` is later than the latest date among its keys in the set (`announcedAt`). Delivering its notice dates those keys again, so one arrival is announced once.
- It is found from the library on every full run, like every other candidate, so an arrival whose notice was lost to a failure is found again on the next run. (One whose queued entry died waits for that entry to expire, like any other title: see "A dead entry's titles wait" above.)

What is not announced:
- **A return.** The same file coming back (a disk that was offline, a restore) moves no date and sends nothing, however long it was gone. One exception, in a library older than the processor's rule: a title that was already without a video when that rule's one-time step first ran has no record of the file that went, so the same file copied back to it later is taken as an arrival.
- **A video that comes back from another server.** With several file servers, a server's "arrived" describes its own folder, and it keeps saying it for as long as the file is there. If that file arrived while another server was still supplying the movie's video, and the movie later loses that video and gets this one instead, it only came back: the arrival is older than the time the document was without a video, so it is not stamped.
- **An upgrade.** A replaced file is not an arrival when the swap is over within the processor's grace period, even when a scan catches the folder empty in between. A replacement that takes longer than the grace period is an arrival, and is announced.
- **A date an admin edits**, or one the sync heals: only the stamp counts, and only an arrival writes it.
- **An episode.** The sync is told of no episode arrival (an episode without a video has no document), so an episode that comes back is still not announced again.
- **An arrival from before this shipped**, and one whose movie document is created by the pass that brings the video (a renamed folder, a document that was deleted while the folder was empty): nothing is known about how long such a document was without a video.
- **An arrival a file server dates ahead of the sync's own clock.** A file server whose clock runs fast by more than the time between its scan and the sync loses these notices. The Recently Added date still moves.
- **An arrival dated less than an hour after the sync recorded the movie as being without a video.** The hour is counted from the sync's own record (`withoutVideoSince`), not from the processor's. The two are normally minutes apart, and an arrival is a whole grace period later, so this costs nothing. It costs a notice when the sync's record is much later than the processor's and the file lands within the hour after it: the first run after this ships (it dates every movie that is already without a video), a sync that was down for most of the gap, and a movie whose video another server supplied until shortly before. Also a processor whose grace period is set under an hour. The Recently Added date still moves.
- **A movie whose placeholder is on one server and whose file arrives on another** that never had the folder: the second server has no gap to report an arrival after.

One known way a return is still announced: with several file servers, when one of them has a clock more than an hour fast. Its file can then be dated after the document lost its video although it landed before, and the video coming back from that server is taken for an arrival.

If a key of the movie in the set has no readable date, the movie stays quiet: a missed notice is preferred to a repeated one.

If the owner ever wants every returning title announced, the set is the one place to change: remove a title's keys when it leaves the library.

### Grouping and the digest
- Movies are grouped five to a notice. One movie gets its own notice, which links to its page.
- Episodes get one notice per show, linking to the episode when there is one and to the show otherwise.
- When a run's titles would come to more than five notices, one digest is sent instead. A first sync of a new library, or a newly added server, sends one digest, not hundreds of notices. The digest lists its titles (below).

### The digest's payload
A digest carries the titles it covers, so a client can list them without another request. The list is limited to 24 titles and counts the rest. Written by `NewContentNotificationGenerator.createNewContentDigest`:

```js
{
  type: 'new_content',
  subtype: 'new_content_digest',
  title: 'New in Your Library',
  message: '12 new movies and 87 new episodes of 9 shows have been added to your library.',
  actionUrl: '/list',
  data: {
    contentType: 'digest',
    movieCount: 12,        // every movie the run added
    episodeCount: 87,      // every episode the run added
    showCount: 9,          // the shows those episodes belong to
    items: [               // at most 24: movies first, then shows, each sorted by title
      { kind: 'movie', title: 'Display Title', originalTitle: 'Folder Name (2020)',
        href: '/list/movie/Folder%20Name%20(2020)', posterURL: 'https://…' /* or null */ },
      { kind: 'show', title: 'Display Title', originalTitle: 'Folder Name (2019)',
        href: '/list/tv/Folder%20Name%20(2019)', posterURL: 'https://…' /* or null */,
        newEpisodes: 3 },  // a show stands for its new episodes
    ],
    moreCount: 0,          // titles left out of `items`
  },
}
```

- `href` is the media page, keyed on the folder name (`originalTitle`) like every media route. A client that builds its own links should use `originalTitle`; `title` is for display only.
- `posterURL` is the poster stored on the title when the digest was written. It is not refreshed later.
- In the web app, clicking a digest (or its "Show N titles" button) opens the list in place: posters, titles and links, with "+N more" when the list was cut. It does not navigate to `actionUrl` (`src/components/notifications/NewContentDigest.jsx`). A client that cannot show the list can still use `actionUrl`.

### Recipients
Accounts with `approved: true` and without `limitedAccess` (which may not be able to open the content). This is decided in one place, `src/utils/notifications/recipients.js`.

## Retention

MongoDB TTL indexes on `Media.Notifications` delete notifications on their own. The code is `src/utils/notifications/notificationDatabase.js`, which builds the indexes once per process.

| Notification | Kept until |
|---|---|
| Read, any type | 30 days after it was read (`readAt`) |
| Unread new-content notice (type `new_content`, the digest included) | 90 days after it was sent (`createdAt`) |
| Any other unread notification | Kept |

- **At deploy**, as the owner decided, MongoDB's TTL monitor deletes every read notification read more than 30 days ago, and every unread new-content notice sent more than 90 days ago, within a minute or so of the indexes being built.
- **Read notifications** expire 30 days after `readAt`. A read notification with no `readAt` is given its `createdAt` once (a self-applying migration, flag `notifications-readAt-from-createdAt`), so it expires too. Every path that marks a notification read (one, several, all; the web app and the TV app use the same route) sets `readAt`. Nothing marks a notification unread.
- **Unread new-content notices** expire 90 days after they were sent. The TTL index on `createdAt` is partial on `{ read: false, type: 'new_content' }`, so other types are never matched.
- **Partial filters** accept equality, `$exists: true`, `$gt`/`$gte`/`$lt`/`$lte`, `$type` and `$and`; MongoDB 6.0 and later also accept `$or` and `$in`. Negations (`$ne`, `$nin`, `$not`) are not allowed. Both indexes use equality only.

### Where critical types fit (planned, not built)
The owner expects critical notification types that never expire, of which a user holds at most one. One fits without changing either index:
- It is not `new_content`, so the unread index never matches it.
- It never carries `readAt`, so the read index never matches it. When it is marked read, only `read` and `updatedAt` are set. The mark-read functions in `notificationDatabase.js` are the only writers of `readAt`, so that is where its type gets its own branch.
- At most one per user: it is created with `replaceNotificationByGroup` under one `groupKey` per critical type, replacing the user's existing one whether it was read or not.

---

## 1. Why we're building this

The new domain-driven sync architecture (`src/utils/sync/`) reaches users only through the legacy `MediaNotificationOrchestrator`, which the run calls once, after every server's pass and after post-sync cleanup (`run/newContent`, from `run/postSync` `runAfterSyncJobs`) — the domain services themselves produce no user-facing notifications. The legacy orchestrator works but is procedural, tightly coupled to the flat-sync result shape, and operates on a "load all users, fan out per entity" model that doesn't scale.

Rather than port the legacy approach, we're designing a notification subsystem that's **event-driven, content-keyed, preference-aware, and decoupled from sync wall-clock time** — and structured so the relevance layer can extract cleanly into an ML microservice when that becomes useful.

### Constraints
- Sync must never block on notification work.
- No `getAllUsers()` paths anywhere.
- Bounded heap and event-loop pressure under bulk imports (e.g., 500 episodes in a single run).
- Reuse existing `NotificationManager` / `NotificationTypes` for delivery; replace only orchestration.
- In-app delivery only at MVP; web push / email / Discord pluggable later.

---

## 2. User-facing notification tiers

Three tiers, distinguished by *why* the user is being told and how interruptive delivery should be:

| Tier | Trigger | Delivery |
|---|---|---|
| **1 — Asked-for** | Explicit interest: watchlist match, next episode of show being actively watched | Push (when channels exist), in-app immediately |
| **2 — Curated** | Inferred interest: new arrivals matching taste, re-engagement on stale shows | Daily/weekly digest |
| **3 — Silent** | Everything else (random library additions, metadata refreshes, quality upgrades) | In-app feed only |

Tier 3 is the default. Users opt *into* Tiers 1 and 2 per category.

---

## 3. Architecture

```
┌────────────────┐
│ run/newContent │  emits { kind, tmdbId, originalTitle } only,
└───────┬────────┘  once per run, after cleanup
        │  one in-memory push, non-blocking
        ▼
┌────────────────┐
│ SyncEventBus   │  existing observability bus
│ + 'entity:     │  one new event type
│   created'     │
└───────┬────────┘
        │  subscriber registered at boot
        ▼
┌────────────────┐
│ NotificationBus│  bounded queue (10k), 5s drain window
│                │  overflow → coalesce by (kind, tmdbId)
└───────┬────────┘
        │  per drain: one batch
        ▼
┌────────────────┐
│ Targeting      │  rules run concurrently, failures isolated
│ Service        │  3 indexed queries per batch regardless of size
└───────┬────────┘
        │
        ▼
┌────────────────┐
│ Aggregation    │  dedup by groupKey, apply prefs, enforce
│ Service        │  per-user cooldowns
└───────┬────────┘
        │  bulkWrite
        ▼
┌────────────────┐
│ Notifications  │  reuses existing collection + types
│ collection     │
└───────┬────────┘
        │  (later)
        ▼
┌────────────────┐
│ Channel        │  web push / email / Discord — pluggable
│ Dispatcher     │
└────────────────┘
```

**Key property:** the sync's passes have zero notification imports (`run/serverPass` has none; the run's `run/newContent` calls `MediaNotificationOrchestrator`, and this design replaces that call). Subscribe-at-boot pattern makes the integration deletable without sync changes.

---

## 4. Core interfaces

```ts
// src/utils/notifications/types.ts

export type EntityKind = 'movie' | 'show' | 'season' | 'episode'

export interface NotificationEvent {
  kind: EntityKind
  tmdbId: string
  originalTitle: string
  showTmdbId?: string
  seasonN?: number
  episodeN?: number
  entityCreatedAt: Date
}

export interface PartitionedBatch {
  movies:   NotificationEvent[]
  shows:    NotificationEvent[]
  seasons:  NotificationEvent[]
  episodes: NotificationEvent[]
  windowStartedAt: Date
}

export interface TargetMatch {
  userId: string
  reason: string                       // 'next_episode' | 'watchlist' | ...
  contentRef: { kind: EntityKind; id: string; parentId?: string }
  groupKey: string                     // e.g. "show:tt0944947:s2"
  priority: number                     // higher wins on dedup
  data?: Record<string, unknown>
  // ML-extension fields, populated by scoring layer when present:
  score?: number                       // 0-1 predicted relevance
  optimalDeliveryAt?: Date             // send-time optimization
}

export interface TargetingRule {
  name: string
  reason: string
  priority: number
  appliesTo(batch: PartitionedBatch): boolean
  query(batch: PartitionedBatch, ctx: TargetingContext): Promise<TargetMatch[]>
}
```

The `score` and `optimalDeliveryAt` fields are placeholders for ML output. Deterministic rules leave them undefined; ML scoring populates them later.

---

## 5. Targeting rules

Three sync-driven rules + one scheduled rule.

### Rule 1: Watchlist match
- **Trigger:** new movie, new show, or new episode/season of a watchlisted show
- **Query:** one `find` against `Watchlist` keyed by `tmdbId`
- **Edge case:** filter `Watchlist.dateAdded > entity.createdAt` to avoid notifying on adoption-after-the-fact

### Rule 2: Next episode
- **Trigger:** new episode for a show the user has watched recently
- **Query:** one aggregation against `WatchHistory`, keyed by `metadata.id`, sorted by `(season DESC, episode DESC)`, grouped to find latest watched per user per show
- **Recency window:** **90 days** (decided)
- **Threshold:** `playbackTime > 300s` to filter abandoned plays
- **Cooldown:** **1 notification per show per 24h** (enforced in aggregation layer, decided)

### Rule 3: New season for followed show
- **"Followed" definition is an open design problem.** Fixed time windows are wrong because release cadences vary wildly (sitcom yearly, *Stranger Things* unpredictable). Better signals to combine in the rule's internal logic:
  - User watched the prior season's finale → high confidence
  - User completed >70% of prior season → medium confidence
  - Show's typical inter-season gap from TMDB metadata → cadence-aware threshold
  - Explicit follow toggle (Tier B feature, when added)
- The framework just calls `rule.query(batch)`; the rule's internals can evolve. **This is a strong candidate for an ML model** (see §10).

### Rule 4 (scheduled, NOT sync-driven): Re-engagement
- **Trigger:** nightly job, not the bus
- **Query:** find users with `lastWatched` in [14, 90] days, `$lookup` against catalog for newer content
- **Cooldown:** strict — once per user per show per week, enforced via `Notifications.groupKey + createdAt`

---

## 6. Aggregation layer (sketch)

Takes the flat `TargetMatch[]` from targeting and:

1. **Groups** by `(userId, groupKey)` keeping the highest-priority `reason` on tie.
2. **Filters** by user preferences (`User.preferences.notifications.*`):
   - Per-category enable/disable
   - Quiet hours (defer until window opens)
   - Per-show mute list
   - Backfill gating (`event.entityCreatedAt > user.notificationsEnabledAt`)
3. **Enforces cooldowns** by checking existing `Notifications` documents:
   - Same `(userId, groupKey)` already pending → merge into existing (`$inc episodeCount`, update `data`)
   - Same `(userId, groupKey)` sent within cooldown window → drop
4. **Persists** via single `bulkWrite` per drain (mix of inserts and updates).

The cooldown ("1 notification per show per 24h") is a query like:
```js
db.Notifications.findOne({
  userId, groupKey, createdAt: { $gte: new Date(Date.now() - 86400e3) }
})
```
keyed by the existing `{ groupKey: 1, userId: 1 }` index.

---

## 7. Sync integration (`run/newContent`)

Three minimal changes in `src/utils/sync/`, plus one boot file:

### 7.1 `BaseRepository.upsert` returns `wasCreated`
```ts
async upsert(doc): Promise<{ document; wasCreated: boolean }> {
  const result = await this.collection.updateOne(
    { originalTitle: doc.originalTitle }, { $set: doc }, { upsert: true }
  )
  return { document: doc, wasCreated: result.matchedCount === 0 }
}
```

### 7.2 Strategies bubble `created` into `SyncResult`
```ts
interface SyncResult {
  // existing fields…
  created?: boolean
  tmdbId?: string
}
```

### 7.3 `run/newContent` emits one event per title new to the library
Not where a title's results come back: a created document is not necessarily new content (cleanup can delete a document whose title comes back, a show re-created under a new `_id` inserts its episodes again, a first sync creates everything). Once per full run, after every pass and after post-sync cleanup has decided deletions, `run/newContent` derives the candidates from the library: every movie and episode a list would show, neither of whose keys (folder names; the durable `mediaId`) is in the announced-titles set or the outbox (see "New-content notices: what ships" above). It would emit for those:
```ts
for (const title of newToTheLibrary) {        // run/newContent announceNewContent
  syncEventBus.emitEntityCreated({
    kind: title.kind,                          // 'movie' | 'episode'
    tmdbId: title.tmdbId,
    // The folder name: a movie's originalTitle; for an episode, its show's
    // originalTitle (FlatTVShows, by showId). A sync result's entityId is
    // never a key: an episode's or a season's is "<show> S<n>E<m>" / "<show> S<n>".
    originalTitle: title.kind === 'movie' ? title.originalTitle : title.showOriginalTitle,
    showTmdbId: title.showTmdbId,
    seasonN: title.seasonNumber,
    episodeN: title.episodeNumber,
    createdAt: title.initialDiscoveryDate,
  })
}
```
The announced-titles set keeps the "at most once per title" promise whichever delivery sits behind the event.

### 7.4 Subscribe at boot (instrumentation.ts)
```ts
export async function register() {
  registerNotificationRules()
  notificationBus.start()
  syncEventBus.on('entity:created', evt => notificationBus.emit({...evt, entityCreatedAt: evt.createdAt}))
}
```

That's the entire integration surface.

---

## 8. Indexes

Verify or add:
```js
db.Watchlist.createIndex({ tmdbId: 1 })
db.WatchHistory.createIndex(
  { 'metadata.id': 1, 'metadata.season': -1, 'metadata.episode': -1 }
)
db.WatchHistory.createIndex({ userId: 1, lastUpdated: -1 })
db.Notifications.createIndex({ userId: 1, createdAt: -1 })
db.Notifications.createIndex({ groupKey: 1, userId: 1 })
```

`Media.Notifications` also carries the two retention TTL indexes (see Retention). Two indexes older builds left on prod, `userId_category_index` and `userId_priority_index`, are unused: no query reads them and no code creates them. `notificationDatabase.js` drops them once per database, under the flag `notifications-drop-unused-category-priority-indexes` in `app_config.migrations`. A database that never had them (a fresh install, or a re-run) is a no-op: the drop treats IndexNotFound (code 27) and NamespaceNotFound (code 26) as done. `userId_read_index`, `userId_createdAt_index` and both TTL indexes are never touched.

The compound WatchHistory index is load-bearing — without it, Rule 2 degrades to a full scan.

---

## 9. Performance properties

| Concern | Mitigation |
|---|---|
| N×M fan-out | Content-keyed targeting; lookup inverted to "for this content, which users?" |
| Sync blocking | Bus emit is sync, drain is decoupled timer; no pass `await`s notification work (the run's `run/newContent` emits once, after cleanup) |
| Per-event DB queries | 3 queries per batch regardless of batch size |
| Heap pressure | Tiny event payloads (~200B), bounded queue (10k events = ~2MB ceiling), overflow coalescing |
| Write storms | `bulkWrite` per drain, group merging |
| Long sync loops | `for await` over Mongo cursors; no `.toArray()` over user collections |
| Listener retention | `setInterval.unref()` on bus drain timer |

**Memory profile under sustained load:** bus + small LRU pref cache + per-batch transient ≈ <10MB resident.

---

## 10. Where ML fits

The framework is structured so **deterministic targeting can stay in-process while ML augments or replaces specific layers**. ML candidates, ranked by value:

### High-value, low-risk ML fits

1. **Engagement scoring on top of deterministic matches.** After rules produce `TargetMatch[]`, an ML model scores each match for predicted user engagement (open rate, click-through). Aggregation filters by score threshold or probabilistically. *Fallback: send all matches if scorer is unavailable.*

2. **Send-time optimization.** Per-user model predicts when this user is most likely to engage with a notification (morning vs evening, weekday vs weekend). Populates `TargetMatch.optimalDeliveryAt`. *Fallback: send immediately.*

3. **Frequency capping.** Per-user model predicts "noise tolerance" — how many notifications before this user disengages. Adjusts cooldowns dynamically. *Fallback: hard 24h cooldown.*

### Strong-fit ML candidates

4. **The "followed show" signal (Rule 3).** This is the single rule where deterministic logic struggles most. A model trained on `(user, show, watch_pattern, ts)` → "would this user want a new-season notification?" is a clean classification problem with rich training data from your `WatchHistory` collection.

5. **Re-engagement targeting (Rule 4).** Which stale shows are worth nudging about, for which users? Deterministic logic ("watched 14–90 days ago") over-targets aggressively. Churn-prediction-style models do this well.

6. **Tier-2 discovery notifications.** "You might like *X*" requires recommendation-system thinking — collaborative filtering, content embeddings, or hybrid. This is the most standard ML problem in the design.

### Don't ML these
- **Watchlist match (Rule 1).** Explicit user signal; no ambiguity. Rule-based forever.
- **Next-episode (Rule 2).** Deterministic by definition — they watched E5, E6 just landed. No model improves on this.
- **Aggregation, persistence, channel dispatch.** Plumbing, not relevance.

---

## 11. ML microservice extraction boundary

The cleanest boundary is at the `TargetMatch[]` interface — between targeting and aggregation. Two viable extraction strategies:

### Option A: ML as scoring layer (recommended)

```
[Main app: TargetingService runs deterministic rules]
      ↓ TargetMatch[] (unscored)
[ML microservice: /score endpoint]
      ↓ TargetMatch[] (with score, optimalDeliveryAt populated)
[Main app: AggregationService filters/persists]
```

**Pros:**
- Deterministic rules stay close to MongoDB (low latency, transactional consistency)
- ML service has a narrow, stable contract: `score(matches, userContext) → matches`
- Service can be entirely stateless (pure model inference)
- Graceful degradation: if service is down, main app uses raw matches with default score
- Service can be in any language (Python/PyTorch makes sense)

**Cons:**
- Per-batch HTTP round-trip latency (~5–50ms)
- User-feature data has to be denormalized to send (or fetched independently by the service from a read replica)

### Option B: ML as full targeting layer

```
[Main app: NotificationBus]
      ↓ PartitionedBatch
[ML microservice: /target endpoint]
      ↓ TargetMatch[]
[Main app: AggregationService persists]
```

**Pros:**
- Consolidates ML rules + deterministic rules behind one service
- Service owns all relevance logic — no split-brain

**Cons:**
- Service needs full read access to `Watchlist` and `WatchHistory` (network coupling, schema coupling)
- Harder to fall back when service is down (no notifications at all vs degraded)
- Higher implementation complexity

**Recommendation: Option A.** Keeps deterministic targeting fast and local, isolates ML risk, and the boundary at `TargetMatch[]` is naturally async-tolerant — you can already imagine batching scoring requests across multiple drains.

### The service contract (Option A)

```http
POST /score
Content-Type: application/json

{
  "matches": [
    { "userId": "u1", "reason": "next_episode", "contentRef": {...}, "groupKey": "show:tt123:s2", "priority": 100 },
    ...
  ],
  "context": { "now": "2026-05-10T..." }
}

→ 200 OK
{
  "matches": [
    { ...input, "score": 0.87, "optimalDeliveryAt": "2026-05-10T19:00:00Z" },
    ...
  ]
}
```

Stateless, idempotent, batch-friendly. The service fetches user features (watch history features, engagement history) from its own read replica or feature store.

### Operational considerations
- **Latency budget:** ~50ms p95 — well within the 5s drain window.
- **Fallback:** if request times out or fails, treat all matches as `score=1.0` (send everything). Better than silent dropping.
- **Versioning:** include a `model_version` in responses so main app can log/A-B which model produced which decisions.
- **Data freshness:** the service's view of user features can lag by minutes — notification scoring isn't latency-critical.

---

## 12. Phased rollout

1. **Phase 1 — Plumbing only.** `BaseRepository.wasCreated`, `run/newContent` emits, `NotificationBus` drains, `TargetingService` runs Rule 1 (watchlist match) only. Aggregation writes to existing `Notifications` collection. Validates the wiring end-to-end with the safest deterministic rule.

2. **Phase 2 — Rule 2 (next-episode) + cooldowns.** Adds the highest-value rule. Aggregation gains group-merge and 24h cooldown.

3. **Phase 3 — Preferences UI.** User-facing settings for category enable/disable, quiet hours, per-show mute. No new rules needed.

4. **Phase 4 — Scheduled re-engagement (Rule 4).** Nightly job, separate from sync path.

5. **Phase 5 — Web push channel.** Service worker + subscription storage + ChannelDispatcher. First non-in-app channel.

6. **Phase 6 — ML scoring service.** Stand up the microservice with Option A boundary. Start with a simple engagement classifier; expand to send-time optimization, then "followed show" detection (Rule 3).

7. **Phase 7 — Tier 2 discovery rule.** Recommendations as notifications, gated behind Tier 2 opt-in.

The framework supports each phase additively — no phase forces refactoring of earlier phases.

---

## 13. Open questions

1. **Worker process split.** If notification work ever moves to a separate process, the boot subscriber needs to live there too. Should we use a Mongo `NotificationEvents` collection as a write-ahead log to fully decouple, or accept that single-process is fine?

2. **"Followed show" signal definition** before any model exists. Need an interim heuristic (e.g., "watched ≥3 episodes of prior season AND last watched <180 days ago") that's good enough for Phase 2 and provides training labels for Phase 6.

3. **Cross-rule cache.** Should `TargetingContext` carry a per-batch `Map` for rules to share intermediate results (e.g., "users with notifications enabled" set)? Small addition, opens optimization later.

4. **Notification preference defaults.** Tier 1 enabled by default? Quiet hours default range? These are product decisions that affect the perception of the system more than its design.

5. **Feature store for ML service.** Standalone Mongo read replica vs purpose-built feature store (e.g., Feast). Probably Phase 6 decision.

---

This design is incremental, testable, performance-bounded, and structured so the relevance layer extracts cleanly into an ML service when the data and use case justify it. The deterministic core ships first; ML augments later without touching plumbing.
