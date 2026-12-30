/**
 * Season-specific repository implementation
 * Handles all database operations for season entities
 */

import { MongoClient, AnyBulkWriteOperation } from 'mongodb'
import { SeasonEntity, DatabaseError } from '../../core/types'
import { BaseRepository } from './BaseRepository'
import { ResourceManager } from '../../core/ResourceManager'
 
// @ts-ignore — sibling JS module with no .d.ts; it exports plain functions
import { getCurrentSyncRunId } from '../../run/runState'

export class SeasonRepository extends BaseRepository<SeasonEntity> {
  constructor(client: MongoClient) {
    super(client, 'FlatSeasons')
  }

  /**
   * Create optimal indexes for season queries
   */
  async createIndexes(): Promise<boolean> {
    try {
      await Promise.all([
        // Primary lookup indexes.
        // NOTE: {showTitle, seasonNumber} is NON-unique. showTitle is the TMDB
        // display title, which is NOT unique across shows (e.g. "Kingdom" 2019 vs
        // 2025). A unique constraint here throws E11000 when the second same-title
        // show's seasons sync, leaving it with zero seasons. Uniqueness lives on
        // {showId, seasonNumber} below (the real natural key).
        this.createIndexSafely({ showTitle: 1, seasonNumber: 1 }),
        this.createIndexSafely({ showTitle: 1 }),
        this.createIndexSafely({ title: 1 }),

        // showId-based indexes — bulkUpsertShow filters on { showId, seasonNumber }
        // when showId is present. Without this index every season upsert scans the
        // collection, causing write lock contention (Slow query in production).
        //
        // UNIQUE on the showId write-filter tuple (one season doc per show+number)
        // so a collision throws instead of silently duplicating. partialFilterExpression
        // on showId existence — see EpisodeRepository for the null-showId rationale.
        this.createIndexSafely(
          { showId: 1, seasonNumber: 1 },
          { unique: true, partialFilterExpression: { showId: { $exists: true } } }
        ),
        this.createIndexSafely({ showId: 1 }),

        // Performance indexes
        this.createIndexSafely({ serverId: 1 }),
        this.createIndexSafely({ lastSynced: 1 }),
        this.createIndexSafely({ showTitle: 1, lastSynced: 1 }),

        // Asset indexes
        this.createIndexSafely({ posterURL: 1 }),

        // Metadata indexes
        this.createIndexSafely({ episodeCount: 1 }, { sparse: true }),

        // Sync-run marker — post-sync cleanup deletes by { syncRunId: { $ne } }.
        // Name must match prod's existing index to avoid IndexOptionsConflict.
        this.createIndexSafely({ syncRunId: 1 }, { name: 'sync_run_id_index' })
      ])
      return true
    } catch (error) {
      console.error('Failed to create season indexes:', error)
      return false
    }
  }

  /**
   * Find seasons for a show. Prefer the unique `showId`: `showTitle` is the shared
   * TMDB display title, so keying on it returns a MIX of every same-title show's
   * seasons (e.g. both "Kingdom"s). `showTitle` is a fallback only for legacy docs
   * written before their parent show resolved (no showId).
   */
  async findByShow(showTitle: string, showId?: any): Promise<SeasonEntity[]> {
    try {
      const filter = showId ? { showId } : { showTitle }
      return await this.collection.find(filter)
        .sort({ seasonNumber: 1 })
        .toArray()
    } catch (error) {
      throw new DatabaseError(`Failed to find seasons for ${showTitle}: ${error}`)
    }
  }

  /**
   * Find a specific season. Prefer the unique `showId` over the shared display
   * `showTitle` (see findByShow); showTitle is a legacy no-showId fallback.
   */
  async findSeason(showTitle: string, seasonNumber: number, showId?: any): Promise<SeasonEntity | null> {
    try {
      return await this.collection.findOne(
        showId ? { showId, seasonNumber } : { showTitle, seasonNumber }
      )
    } catch (error) {
      throw new DatabaseError(`Failed to find season ${showTitle} S${seasonNumber}: ${error}`)
    }
  }

  /** Take an admin's locks off a season, and the record of what they wrote by hand. */
  async dropLocks(season: SeasonEntity): Promise<void> {
    const syncRunId = getCurrentSyncRunId()
    try {
      await this.collection.updateOne(
        { _id: (season as any)._id } as any,
        {
          $unset: { lockedFields: '', manualFields: '' },
          $set: { updatedAt: new Date(), ...(syncRunId ? { syncRunId } : {}) },
        } as any
      )
    } catch (error) {
      throw new DatabaseError(`Failed to drop the locks of a season: ${error}`)
    }
  }

  /**
   * Bulk upsert seasons for a show
   */
  async bulkUpsertShow(seasons: SeasonEntity[]): Promise<void> {
    if (seasons.length === 0) return

    try {
      const now = new Date()
      // Stamp every write with the active syncRunId so post-sync cleanup
      // (deleteMany({ syncRunId: { $ne: currentRunId } })) doesn't treat
      // freshly-replaced docs as orphans. replaceOne nukes the whole doc,
      // so a pre-tagged marker is lost unless we re-apply it here.
      const syncRunId = getCurrentSyncRunId()
      const operations = seasons.map(season => {
        // Strip _id so MongoDB preserves existing _id on matched docs
        // and auto-generates for new upserted docs
        const { _id, ...seasonWithoutId } = season as any

        // Use showId + seasonNumber as filter when showId is available.
        // This matches the legacy show_season_index {showId, seasonNumber}
        // and avoids E11000 when showTitle changed between syncs.
        const filter = (season as any).showId
          ? { showId: (season as any).showId, seasonNumber: season.seasonNumber }
          : { showTitle: season.showTitle, seasonNumber: season.seasonNumber }

        return {
          replaceOne: {
            filter,
            replacement: {
              ...seasonWithoutId,
              lastSynced: now,
              updatedAt: now,
              ...(syncRunId ? { syncRunId } : {})
            },
            upsert: true
          }
        }
      })

      const limit = ResourceManager.getInstance().dbWriteLimitFor(this.collectionName)
      await limit(() => this.collection.bulkWrite(operations, { ordered: false }))
    } catch (error) {
      throw new DatabaseError(`Failed to bulk upsert seasons: ${error}`)
    }
  }

  /**
   * Write-optimal bulk upsert for a show's seasons.
   *
   * Each op is classified as:
   *   - New (existing=null)      → $setOnInsert upsert (race-safe)
   *   - Unchanged (diff empty)   → skipped entirely (zero write-ticket cost)
   *   - Changed (diff non-empty) → $set of changed fields only
   */
  async smartBulkUpsert(ops: Array<{
    filter: Record<string, any>
    existing: SeasonEntity | null
    merged: SeasonEntity
    /** Field names to $unset on an existing doc (field-absence cleanup, enforce
     *  mode). Ignored for new docs. Fires the write even when the $set diff is
     *  empty, and still stamps syncRunId so post-sync cleanup keeps the doc. */
    unset?: string[]
  }>): Promise<void> {
    if (ops.length === 0) return
    const now = new Date()
    // Required for post-sync cleanup: every write must carry the active marker
    // or `deleteMany({ syncRunId: { $ne: currentRunId } })` will delete the doc.
    // New-doc $setOnInsert is the critical case — pre-tag couldn't stamp a doc
    // that didn't exist yet, so the marker has to come in on the insert itself.
    const syncRunId = getCurrentSyncRunId()
    const operations: AnyBulkWriteOperation<SeasonEntity>[] = []

    for (const { filter, existing, merged, unset } of ops) {
      const { _id, ...mergedNoId } = merged as any

      if (!existing) {
        operations.push({
          updateOne: {
            filter,
            update: {
              $setOnInsert: {
                ...mergedNoId,
                lastSynced: now,
                updatedAt: now,
                ...(syncRunId ? { syncRunId } : {})
              }
            },
            upsert: true,
          },
        })
        continue
      }

      const diff = BaseRepository.computeDiff(existing, merged)
      const unsetFields = (unset || []).filter(f => (existing as any)[f] !== undefined)
      const allUnsetFields = [...unsetFields, ...BaseRepository.manualFieldsToClear(existing, diff)]
      if (Object.keys(diff).length === 0 && allUnsetFields.length === 0) continue  // unchanged — skip write

      const update: Record<string, any> = {
        $set: {
          ...diff,
          lastSynced: now,
          updatedAt: now,
          ...(syncRunId ? { syncRunId } : {})
        }
      }
      if (allUnsetFields.length > 0) {
        update.$unset = Object.fromEntries(allUnsetFields.map(f => [f, '']))
      }

      operations.push({
        updateOne: { filter, update, upsert: false },
      })
    }

    if (operations.length === 0) return  // all seasons unchanged
    try {
      const limit = ResourceManager.getInstance().dbWriteLimitFor(this.collectionName)
      await limit(() => this.collection.bulkWrite(operations, { ordered: false }))
    } catch (error) {
      throw new DatabaseError(`Failed to smart bulk upsert seasons: ${error}`)
    }
  }

  /**
   * Get season count for a show
   */
  async getSeasonCount(showTitle: string, showId?: any): Promise<number> {
    try {
      // Prefer the unique showId; showTitle is shared across same-title shows and
      // would sum both shows' seasons (inflating drift-repair counts).
      return await this.collection.countDocuments(showId ? { showId } : { showTitle })
    } catch (error) {
      throw new DatabaseError(`Failed to get season count for ${showTitle}: ${error}`)
    }
  }

  /**
   * Find seasons missing posters
   */
  async findMissingPosters(showTitle?: string): Promise<SeasonEntity[]> {
    try {
      const filter: any = {
        $or: [
          { posterURL: { $exists: false } },
          { posterURL: null },
          { posterURL: '' }
        ]
      }

      if (showTitle) {
        filter.showTitle = showTitle
      }

      return await this.collection.find(filter).toArray()
    } catch (error) {
      throw new DatabaseError(`Failed to find seasons missing posters: ${error}`)
    }
  }

  /**
   * Update season blurhash fields.
   * Uses the composite key {showTitle, seasonNumber} — the only unique identifier for a season.
   */
  async updateBlurhash(
    showTitle: string,
    seasonNumber: number,
    data: { posterBlurhash?: string; posterBlurhashSource?: string }
  ): Promise<void> {
    try {
      const syncRunId = getCurrentSyncRunId()
      const updates: Record<string, unknown> = { lastSynced: new Date(), updatedAt: new Date() }
      if (data.posterBlurhash !== undefined) updates.posterBlurhash = data.posterBlurhash
      if (data.posterBlurhashSource !== undefined) updates.posterBlurhashSource = data.posterBlurhashSource
      if (syncRunId) updates.syncRunId = syncRunId

      await this.collection.updateOne(
        { showTitle, seasonNumber },
        { $set: updates }
      )
    } catch (error) {
      throw new DatabaseError(
        `Failed to update blurhash for ${showTitle} S${seasonNumber}: ${error}`,
        showTitle
      )
    }
  }

  /**
   * Update season episode count
   */
  async updateEpisodeCount(showTitle: string, seasonNumber: number, episodeCount: number): Promise<void> {
    try {
      await this.collection.updateOne(
        { showTitle, seasonNumber },
        { 
          $set: { 
            episodeCount,
            lastSynced: new Date(),
            updatedAt: new Date()
          }
        }
      )
    } catch (error) {
      throw new DatabaseError(`Failed to update episode count for ${showTitle} S${seasonNumber}: ${error}`)
    }
  }

  /**
   * Delete seasons for a show.
   * ⚠️ Currently UNUSED. If you wire this up, DO NOT delete by the shared display
   * `showTitle` — it would delete a same-titled show's seasons too (e.g. both
   * "Kingdom"s). Delete by the unique `showId` (live cleanup already does).
   */
  async deleteByShow(showTitle: string): Promise<number> {
    try {
      const result = await this.collection.deleteMany({ showTitle })
      return result.deletedCount || 0
    } catch (error) {
      throw new DatabaseError(`Failed to delete seasons for ${showTitle}: ${error}`)
    }
  }

  /**
   * Get season statistics
   */
  async getSeasonStats(): Promise<{
    total: number
    withPosters: number
    averageEpisodeCount: number
    byShow: Array<{ showTitle: string; seasonCount: number }>
  }> {
    try {
      const [
        total,
        withPosters,
        episodeCountStats,
        byShowStats
      ] = await Promise.all([
        this.collection.countDocuments(),
        this.collection.countDocuments({ posterURL: { $exists: true, $ne: undefined } }),
        this.collection.aggregate([
          { $match: { episodeCount: { $exists: true, $gt: 0 } } },
          { $group: { _id: null, average: { $avg: '$episodeCount' } } }
        ]).toArray(),
        this.collection.aggregate([
          { $group: { _id: '$showTitle', seasonCount: { $sum: 1 } } },
          { $sort: { seasonCount: -1 } },
          { $limit: 20 }
        ]).toArray()
      ])

      const averageEpisodeCount = episodeCountStats.length > 0 ? episodeCountStats[0].average : 0

      const byShow = byShowStats.map(({ _id, seasonCount }) => ({
        showTitle: _id,
        seasonCount
      }))

      return {
        total,
        withPosters,
        averageEpisodeCount,
        byShow
      }
    } catch (error) {
      throw new DatabaseError(`Failed to get season statistics: ${error}`)
    }
  }

  /**
   * Validate season before save
   */
  protected validateEntity(entity: SeasonEntity): void {
    super.validateEntity(entity)

    if (typeof entity.seasonNumber !== 'number' || entity.seasonNumber < 0) {
      throw new DatabaseError('Season number must be non-negative', entity.title)
    }

    if (!entity.showTitle || entity.showTitle.trim().length === 0) {
      throw new DatabaseError('Show title is required for seasons', entity.title)
    }
  }
}