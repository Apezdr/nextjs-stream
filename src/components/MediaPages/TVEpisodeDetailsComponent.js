import { Suspense, ViewTransition } from 'react'
import { classNames } from '@src/utils'
import { tvEpisodePosterName } from '@src/utils/viewTransitionNames'
import { splitTitle, qualityChips, certificationOf, episodeFacts, episodeTypeLabel, formatDate } from '@src/utils/media/detailsFacts'
import { tvHrefs, seasonLabel, blurDataURL } from '@src/utils/media/tvFacts'
import { durationMsFrom, formatRuntime } from '@components/WatchProgress/progress'
import WatchProgressPanel from '@components/WatchProgress/WatchProgressPanel'
import WatchingNowLine from '@components/WatchingNow/WatchingNowLine'
import AdminEditButton from '@components/MediaPages/AdminEditButton'
import { WatchedByLine } from './ViewCount'
import { Trail, MetaLine, DetailsPanel, NoVideoNote } from './details/Primitives'
import EpisodeThumbnail from './details/EpisodeThumbnail'
import ArtworkButton from './details/ArtworkButton'
import ActionRow from './details/ActionRow'
import StickyTitleBar from './details/StickyTitleBar'
import CastTabs from './details/CastTabs'
import { usableCastTabs } from './details/usableCastTabs'
import EpisodeNav from './details/EpisodeNav'
import CreditsPanel from './details/CreditsPanel'

/** The hero's action row; the sticky bar appears once this scrolls out. */
const ACTIONS_ID = 'episode-hero-actions'
const EYEBROW = 'text-xs font-semibold uppercase tracking-[0.18em] text-white/60'

const pad2 = (n) => String(n).padStart(2, '0')

/**
 * The episode info page: the trail carries show, season and episode; the
 * eyebrow adds the genres (as the movie page does), then the episode
 * as the title with the still beside it, the previous/next cards, and the
 * cast tabs with the episode facts.
 *
 * Renders inside a `'use cache'` subtree shared by every viewer, so
 * nothing here may read per-user state: the primary button's label, the
 * resume block and the sticky bar read the viewer's position on the client,
 * the admin edit link decides its own visibility after hydration, and the
 * "watching now" line asks for the viewer's live sessions from the client.
 *
 * A limited-access viewer gets the show's trailer stand-in as `media`,
 * which carries none of the counts or neighbours; every one of those is
 * guarded so the page still renders.
 */
const TVEpisodeDetailsComponent = ({ media }) => {
  if (!media) {
    return <div className="text-center py-4">Loading...</div>
  }

  const metadata = media.metadata || {}
  const { air_date, genres, networks, overview, tagline, trailer_url, name, guest_stars, episode_type } = metadata
  const { title, showTitle, originalTitle, seasonNumber, episodeNumber, duration } = media

  const episodeTitle = name || title || `Episode ${episodeNumber}`
  const { headline, subtitle } = splitTitle(episodeTitle)
  const durationMs = durationMsFrom({ duration, metadata })
  const hrefs = tvHrefs({ originalTitle, showTitle, seasonNumber, episodeNumber })
  const seasonName = seasonLabel(seasonNumber)
  const code = `S${pad2(seasonNumber)}E${pad2(episodeNumber)}`
  const finale = episodeTypeLabel(episode_type)
  const chips = [...(finale ? [finale] : []), ...qualityChips(media)]
  // What the progress-aware pieces (primary button, resume panel, sticky bar) need to look the position up:
  // the title's two identities, as the catalog holds them (the store hashes nothing)
  const progressProps = {
    videoURL: media.videoURL || null,
    mediaId: media.mediaId || null,
    normalizedVideoId: media.normalizedVideoId || null,
    durationMs,
  }
  const stickyTitle = `${code} · ${headline}`
  // Genres first (what the movie page shows); a show without them falls back to its network
  const genreNames = (genres || []).map((g) => g?.name).filter(Boolean)
  const eyebrow = genreNames.length > 0 ? genreNames.slice(0, 3).join(' · ') : (networks || []).map((n) => n?.name).filter(Boolean)[0] || null

  const count = Number.isInteger(media.seasonEpisodeCount) && media.seasonEpisodeCount > 0 ? media.seasonEpisodeCount : null
  const neighbour = (n, extra) =>
    n != null && hrefs.season ? { href: tvHrefs({ originalTitle, showTitle, seasonNumber, episodeNumber: n }).episode, episodeNumber: n, ...extra } : null
  const prev = neighbour(media.previousEpisodeNumber, {
    title: media.previousEpisodeTitle ?? null,
    thumbnail: media.previousEpisodeThumbnail || null,
    blurDataURL: blurDataURL(media.previousEpisodeThumbnailBlurhash),
    durationMs: media.previousEpisodeDuration ?? null,
  })
  const next = media.hasNextEpisode
    ? neighbour(media.nextEpisodeNumber, {
        title: media.nextEpisodeTitle ?? null,
        thumbnail: media.nextEpisodeThumbnail || null,
        blurDataURL: blurDataURL(media.nextEpisodeThumbnailBlurhash),
        durationMs: media.nextEpisodeDuration ?? null,
      })
    : null

  const facts = [
    ...(hrefs.show && showTitle ? [{ label: 'Show', value: showTitle, links: [{ label: showTitle, href: hrefs.show, external: false }] }] : []),
    ...(hrefs.season ? [{ label: 'Season', value: seasonName, links: [{ label: seasonName, href: hrefs.season, external: false }] }] : []),
    ...(count ? [{ label: 'Episode', value: `${episodeNumber} of ${count}` }] : []),
    ...episodeFacts(media),
  ]
  const tabs = [
    { id: 'guests', label: 'Guest stars', cast: media.guestStars || guest_stars || [] },
    { id: 'series', label: 'Series cast', cast: media.cast || [] },
  ]
  // Two columns only when there is a cast to fill the first: without one the
  // details panel takes the row, rather than sitting beside an empty column.
  const hasCast = usableCastTabs(tabs).length > 0

  return (
    <div className="media-details-page relative mx-auto w-full max-w-6xl px-4 pb-16 sm:px-6 lg:px-8">
      <div className="flex min-w-0 items-center justify-between gap-4 pt-4">
        <Trail
          items={[
            { label: 'TV', href: '/list/tv' },
            { label: showTitle || 'Show', href: hrefs.show },
            { label: seasonName, href: hrefs.season },
            { label: `Episode ${episodeNumber}` },
          ]}
        />
        <AdminEditButton
          variant="subtle"
          label="Edit episode"
          href={media.showMediaId ? `/admin/media/tv/${media.showMediaId}?season=${seasonNumber}&episode=${episodeNumber}` : null}
        />
      </div>

      <header className="mt-6 grid gap-6 sm:mt-10 lg:grid-cols-[minmax(0,55fr)_minmax(0,45fr)] lg:gap-x-10">
        <div className="min-w-0 lg:col-start-1 lg:row-start-1">
          {/* The trail above already names the show, season and episode; the
              eyebrow says what the trail does not, as the movie page's does. */}
          {eyebrow ? <p className={EYEBROW}>{eyebrow}</p> : null}
          <h1 className="mt-2 text-balance text-3xl font-bold leading-[1.05] tracking-tight text-white drop-shadow-md sm:text-5xl">{headline}</h1>
          {subtitle ? <p className="mt-1.5 text-balance text-xl font-semibold leading-tight text-white/85 sm:text-3xl">{subtitle}</p> : null}
          <MetaLine className="mt-3" items={[formatDate(air_date), formatRuntime(durationMs), certificationOf(metadata)]} chips={chips} />
          {media.mediaId || media.normalizedVideoId ? (
            <WatchingNowLine mediaId={media.mediaId || null} normalizedVideoId={media.normalizedVideoId || null} className="mt-3" />
          ) : null}
          {tagline ? <p className="mt-4 text-base italic text-white/70">{tagline}</p> : null}
          {overview ? <p className="mt-3 max-w-[65ch] text-[15px] leading-relaxed text-white/85 sm:text-base">{overview}</p> : null}
        </div>

        <div className="order-first lg:order-none lg:col-start-2 lg:row-span-2 lg:row-start-1">
          <ViewTransition name={tvEpisodePosterName(showTitle, seasonNumber, episodeNumber)}>
            {/* The still opens this episode's stills; the library's own frame is pinned first */}
            <ArtworkButton
              title={showTitle ? `${showTitle} · ${episodeTitle}` : episodeTitle}
              tmdbId={media.seasonSource?.tmdb_id ?? media.showTmdbId ?? null}
              type="tv"
              episode={{ season: media.seasonSource?.season_number ?? seasonNumber, episode: episodeNumber }}
              inUse={{ still: { path: metadata.still_path || null, url: media.thumbnail || null } }}
              initialTab="stills"
              fill
            >
              <EpisodeThumbnail
                src={media.thumbnail || null}
                blurDataURL={blurDataURL(media.thumbnailBlurhash)}
                alt={`${episodeTitle} still`}
                sizes="(max-width: 1024px) 100vw, 480px"
                priority
                className="shadow-2xl shadow-black/60"
              />
            </ArtworkButton>
          </ViewTransition>
          {media.normalizedVideoId ? (
            <Suspense fallback={null}>
              <WatchedByLine
                normalizedVideoId={media.normalizedVideoId}
                mediaId={media.mediaId || null}
                durationMs={durationMs}
                title={showTitle ? `${showTitle} · ${code} · ${episodeTitle}` : episodeTitle}
                className="mt-2 justify-end"
              />
            </Suspense>
          ) : null}
        </div>

        <div id={ACTIONS_ID} className="self-start lg:col-start-1 lg:row-start-2">
          <ActionRow
            {...progressProps}
            playHref={hrefs.play}
            trailerUrl={trailer_url || null}
            watchlist={showTitle ? { mediaId: media.showMediaId, tmdbId: media.showTmdbId, mediaType: 'tv', title: showTitle } : null}
            noun="episode"
            restartNoun=""
          />
          {media.videoURL ? (
            <WatchProgressPanel {...progressProps} playHref={hrefs.play} className="mt-5 max-w-xl" />
          ) : (
            <NoVideoNote noun="episode" className="mt-3" />
          )}
        </div>
      </header>

      <EpisodeNav className="mt-8" previous={prev} all={count && hrefs.season ? { href: hrefs.season, count } : null} next={next} />

      <StickyTitleBar sentinelId={ACTIONS_ID} title={stickyTitle} subtitle={subtitle} {...progressProps} playHref={hrefs.play} />

      <div
        className={classNames(
          'mt-10 grid gap-8 rounded-2xl bg-[#070b1d]/65 px-4 py-8 ring-1 ring-white/5 sm:mt-14 sm:px-6 lg:px-8',
          hasCast ? 'lg:grid-cols-2' : ''
        )}
      >
        {hasCast ? (
          // The anchor the popup's "See all N" links to (see CastRail)
          <div id="cast" className="scroll-mt-28">
            <CastTabs tabs={tabs} defaultTab="guests" />
          </div>
        ) : null}
        <DetailsPanel id="episode-details" title="Episode details" rows={facts} />
        {media.credits ? (
          <div className={hasCast ? 'lg:col-span-2' : ''}>
            <CreditsPanel credits={media.credits} id="credits" />
          </div>
        ) : null}
      </div>

    </div>
  )
}

export default TVEpisodeDetailsComponent
