# Notes for users that log into the app

When a new user logs into the app their account will be rejected by default, unless they are an admin user or automatic approval is enabled. Admin users **exclusively** control who is permitted to log in, changing a users `Approved` flag will stop them from navigating around if they're active otherwise if they're not allowed it will prevent them from logging in and they will get a "Waiting for Approval" messaging.

**New:** You can now configure automatic user approval using the `AUTO_APPROVE_USERS` environment variable. See the [User Approval System documentation](USER_APPROVAL_SYSTEM.md) for details.

# Issues with Video Playback

Unfortunately not all browsers support HEVC properly with HDR, so if you're playing a 4k designated video it will require you to cast it or use a browser that supports HEVC proper. There's a list on the web for HEVC with HDR supported browsers but I usually go to Microsoft Edge for my 4k video playback or any videos really. Seems to preload faster overall for videos in Edge.

# NextJS-Stream App Implementation

**Note:** It is recommended to self-host the app and all related services on the same machine to simplify setup.

To implement the NextJS-Stream app, follow these steps:

1. Visit the following GitHub repository:
   https://github.com/Apezdr/nextjs-stream

2. Clone the repository to your local machine:

   `git clone https://github.com/Apezdr/nextjs-stream.git`

3. Navigate to the cloned directory:

   `cd nextjs-stream`

4. Install the required dependencies:

   `npm install`

5. Configure the environment variables:
   Create a `.env.local` file in the root directory and add the following variables:

   ```env
   # Database Configuration
   MONGODB_URI=mongodb://dbUser:your_password@your_ip:your_port/?authMechanism=DEFAULT
   # Optional: override the users/auth database name (defaults to "Users")
   MONGODB_AUTH_DB=Users

   # Better Auth Configuration
   BETTER_AUTH_URL=https://your-domain.com
   BETTER_AUTH_SECRET=your_better_auth_secret
   GOOGLE_CLIENT_ID=your_google_client_id
   GOOGLE_CLIENT_SECRET=your_google_client_secret
   DISCORD_CLIENT_ID=your_discord_client_id
   DISCORD_CLIENT_SECRET=your_discord_client_secret

   # TMDB Server Configuration (Optional)
   # Dedicated TMDB server URL for external media integration
   # Falls back to NODE_SERVER_URL if not set
   TMDB_NODE_SERVER_URL=https://subdomain.your-domain.com/node/tmdb # Optional

   # Chromecast Configuration (Optional)
   CHROMECAST_RECEIVER_ID=your_chromecast_receiver_id # Optional

   # Base URL Configuration
   NEXT_PUBLIC_BASE_URL=https://cinema.your-domain.com

   # Webhook Configuration
   WEBHOOK_ID=your_webhook_id
   WEBHOOK_ID_2=your_second_webhook_id

   # Radarr Configuration (Optional)
   # Only needed if you are using Radarr integration
   RADARR_ICAL_LINK=https://your-radarr-server.com/radarr/feed/v3/calendar/Radarr.ics?unmonitored=true&apikey=your_api_key&PastDays=1880&FutureDays=380 # Optional
   RADARR_URL=your_radarr_url # Optional
   RADARR_API_KEY=your_radarr_api_key # Optional

   # Sonarr Configuration (Optional)
   # Only needed if you are using Sonarr integration
   SONARR_URL=your_sonarr_url # Optional
   SONARR_API_KEY=your_sonarr_api_key # Optional

   # Tdarr Configuration (Optional)
   # Only needed if you are using Tdarr integration
   TDARR_URL=your_tdarr_url # Optional
   TDARR_API_KEY=your_tdarr_api_key # Optional

   # SABnzbd Configuration (Optional)
   # Only needed if you are using SABnzbd integration
   SABNZBD_URL=http://192.168.1.2:8080/sabnzbd # Example URL, replace with your actual URL # Optional
   SABNZBD_API_KEY=your_sabnzbd_api_key # Optional

   # Public URLs and Paths
   ORGANIZR_URL=http://localhost:3000
   FILE_SERVER_URL=https://subdomain.your-domain.com
   FILE_SERVER_PREFIX_PATH= # Optional prefix path for file server
   ADMIN_USER_EMAILS=email1@xxxx.com,email2@zzzz.com

   # Site Information (Optional)
   # Use these variables to customize the site title and description
   NEXT_PUBLIC_SITE_TITLE=Cinema Sanctuary # Optional
   NEXT_PUBLIC_SITE_DESCRIPTION=Sharing media content with friends and family. # Optional

   # Sync URL, uses the node server
   NODE_SERVER_URL=http://localhost:3000

   # User Approval Settings (Optional)
   # Set to 'true' to automatically approve new users, 'false' to require manual admin approval (default)
   AUTO_APPROVE_USERS=false # Optional

   ```

   Replace the placeholder values with your actual credentials and API keys. Anywhere you see `cinema.your-domain.com` or `subdomain.your-domain.com` you don't have to use a subdomain but it would generally be the approach on the same host.

   ## Internal server endpoint (optional)

   The `NODE_SERVER_INTERNAL_URL` environment variable provides an optional optimization for server-to-server communication on local area networks (LANs). When set, internal backend operations (sync, blurhash generation, subtitle processing, TMDB proxy) use this internal endpoint instead of the public `NODE_SERVER_URL`, reducing DNS lookups and routing overhead.

   **Key points:**
   - **Optional**: If `NODE_SERVER_INTERNAL_URL` is not set, the system falls back to the public `NODE_SERVER_URL`.
   - **Server-to-server only**: This endpoint is used exclusively for backend-to-backend communication. Client-facing URLs (such as clip URLs produced in [`src/utils/auth_utils.js`](src/utils/auth_utils.js:773)) continue using the public `NODE_SERVER_URL` / `syncEndpoint` to ensure external reachability and HTTPS security.
   - **Implementation**: See [`src/utils/config.js`](src/utils/config.js:1) for the configuration logic. The `internalEndpoint` property defaults to `syncEndpoint` when not explicitly set.

   **Environment variables:**

   For multiple servers, use numbered variants corresponding to `NODE_SERVER_URL`, `NODE_SERVER_URL_2`, etc.:
   - `NODE_SERVER_INTERNAL_URL` - Internal endpoint for the default server
   - `NODE_SERVER_INTERNAL_URL_2` - Internal endpoint for server 2
   - `NODE_SERVER_INTERNAL_URL_3` - Internal endpoint for server 3
   - And so on...

   **Example configurations:**

   **Docker Compose:**

   ```yaml
   environment:
     NODE_SERVER_URL: 'https://files.example.com/nodejs'
     NODE_SERVER_INTERNAL_URL: 'http://192.168.1.20:3000'
   ```

   **[`.env.local`](.env.local:1) (Development):**

   ```env
   NODE_SERVER_URL=https://cinema.your-domain.com
   NODE_SERVER_INTERNAL_URL=http://localhost:3000
   ```

   **Fallback behavior:**

   If `NODE_SERVER_INTERNAL_URL` is not set, `server.internalEndpoint` will default to `syncEndpoint` (the value of `NODE_SERVER_URL`). This ensures seamless operation whether you use internal endpoints or not. Reference the implementation in [`src/utils/config.js`](src/utils/config.js:1) where `internalEndpoint` falls back to `syncEndpoint`.

   **Verification checklist:**

   To test that your internal endpoint is working:
   1. Set both `NODE_SERVER_URL` (public) and `NODE_SERVER_INTERNAL_URL` (internal) in your environment
   2. Restart your container:
      ```bash
      docker-compose restart nextjs-stream
      ```
   3. Check server logs for debug entries showing both endpoints:
      ```bash
      docker logs -f nextjs-stream
      ```
      Look for log entries like `[CONFIG] Loaded server config for default: syncEndpoint=... internalEndpoint=...`
   4. Trigger a sync operation or API call to a TMDB proxy route to observe internal network traffic
   5. Verify that server-to-server calls use the internal endpoint while client-facing URLs use the public endpoint

   ## Transcoder admin API (optional)

   The admin dashboard's **Transcoder** card shows what each file server's [jit-transcoder](https://github.com/Apezdr/jit-transcoder) is doing: encoder load, every live session joined to its title and viewer, its speed and buffer, which sessions are low-priority work, and the GPU's busy, clock, power and temperature. The app reads it from the transcoder's `GET /admin/sessions`, which needs a key. The transcoder can run on any host the app can reach; nothing here assumes the two share a machine or a network.

   Per file server, with that server's usual suffix (none for the default server, `_2`, `_3`, …):

   | Variable | Default | Purpose |
   |----------|---------|---------|
   | `JIT_TRANSCODER_WEBHOOK_ID[_N]` | the server's `WEBHOOK_ID[_N]` | The key sent to that server's transcoder as `Authorization: Bearer`. Leave it unset to share one key across the stack, or set it to give the transcoder its own. Put the same value in the transcoder's `WEBHOOK_ID_1` (or any `WEBHOOK_ID_n` there). |
   | `JIT_TRANSCODER_INTERNAL_URL[_N]` | the base players use | A private address for the transcoder, e.g. `http://jit-transcoder:3232` on the same Docker network. Unset, the app calls the base every title's `jitUrl` was minted from. |

   A key only ever goes to the transcoder of the server it belongs to. When something is wrong the card says which variable to fix and stops polling until you press Retry. `JIT_SERVE_MAX_QUEUED` (the serve-time queue ceiling) also reads the queue through this API, so a ceiling needs the key configured; without it that transcoder is not served.

   ## Clips on the TV app's banner

   The TV app's home banner plays about 50 seconds of each movie. The media processor makes those clips on every host. Where a movie has a transcoder link, the transcoder makes them instead, as low-priority work that gives way to anyone watching. There is nothing to set: it does so when the transcoder is healthy and its `GET /health` lists `master-clip-window-v1`, `low-priority-v1`, `master-video-range-filter-v1` and `master-min-height-v1`, unless transcoder delivery is off for the app or for that movie. The banner answers each clip's maker as `clipSource`. The TV app keeps the links it was given until it starts again or comes back to the foreground, so when a transcoder goes down in between, its slides stay still pictures until then.

   The app has the clips made before anyone sees them (`src/lib/clipWarmUp`): every four hours, a minute after a sync changed movies, and again after 15 minutes when the transcoder was too busy. Asking for a clip is also what keeps the transcoder and the media processor from deleting it. A clip the transcoder fails to make is made by the media processor in the same run, and the TV app is sent there until a later run has seen the transcoder make it. It does nothing unless something was played in the TV app, on a TV, in the last 14 days: the phone app and the website show the same banner without these clips.

   The TV app's season list carries the same thing for episodes, for the app to choose the moment: `clipBaseURL` on each entry of `episodes` is the address of the transcoder's clip file (`clip.mp4`) with everything set but `start` and `end`, and is answered with one MP4 that plays while it is being made. It follows the rules above, with delivery also read from the episode's season and show, and needs a transcoder that lists `clip-file-v1` and `low-priority-v1`. Where there is none, the media processor can make these clips too: turn on **Episode Previews** in the admin settings. `clipBaseURL` is then the address of its `clip.mp4`, which is used in the same way; the only difference is that a clip may begin up to 5 seconds early. It is off by default, because converting HDR takes much of a small server's CPU, and that page says when a media processor is too old for it. With neither, `clipBaseURL` is left out and the app keeps the still picture. Nothing makes these clips ahead of time.

   ## Set up Admin users

   To set up an admin user (until roles are implemented proper) you can set up admin users through the environment variable `ADMIN_USER_EMAILS` there can be one or multiple, seperate multiple with a comma.

   **Single:**
   `email1@xxxx.com`

   **Multiple:**
   `email1@xxxx.com,email2@zzzz.com`

   ## Cross-Domain Authentication

   If your Next.js app and Node server are running on different subdomains of the same parent domain, you can enable cross-domain authentication to allow session cookies to work across both domains.

   ### When to Use Cross-Domain Authentication

   **Enable this feature when:**
   - Next.js app: `cinema.example.com`
   - Node server: `node.example.com`
   - Both are subdomains of the same parent domain (`.example.com`)

   **Don't use this feature when:**
   - Both services are on the same domain (`cinema.example.com/node`)
   - Services are on completely different domains (`cinema.com` and `nodeserver.net`)

   ### Configuration

   Add the following environment variable to enable cross-domain authentication:

   ```env
   # Cross-Domain Authentication (Optional)
   # Set this to your parent domain with a leading dot
   AUTH_COOKIE_DOMAIN=.example.com
   ```

   **Examples:**
   - For `app.mysite.com` and `api.mysite.com`: `AUTH_COOKIE_DOMAIN=.mysite.com`

   ### Security Considerations

   - **Only use if you control all subdomains** of the parent domain
   - Cookies will be accessible to **ALL subdomains** of the parent domain
   - For completely different domains, use webhook authentication instead
   - Requires HTTPS for secure cookie transmission

   ### Troubleshooting Cross-Domain Authentication

   **Authentication not working across domains:**

   1. **Check domain configuration:**
      - Verify `AUTH_COOKIE_DOMAIN` starts with a dot (`.example.com`)
      - Ensure both domains are subdomains of the specified parent domain

   2. **Verify HTTPS:**
      - Cross-domain secure cookies require HTTPS on both domains
      - Check browser console for cookie security errors

   3. **Test configuration:**
      - Check server logs for authentication configuration messages
      - Look for `[AUTH CONFIG]` log entries showing your domain setup

   **Browser console errors:**
   - If you see cookie errors in browser console, verify the cookie domain matches your actual domain structure
   - Ensure `sameSite: 'lax'` is compatible with your domain setup

   **Alternative for different domains:**
   - If domains are completely different, use the existing webhook authentication system instead
   - Webhook auth works across any domain configuration

   ## Webhook

   If you're using the auto sync feature you must set up the `WEBHOOK_ID` or if using multiple servers `WEBHOOK_ID_2` etc.; with a randomized string to act as the key. This also is used for node server health checks.

   **Endpoint:**

   `POST` -> `/api/admin/sync`

   **Params**:

   `X-Webhook-ID`: Use one of your ID's set up under `WEBHOOK_ID`,

   `Content-Type`: `application/json`

6. Image sources (no `next.config.js` change needed):
   The image optimizer (`/_next/image`) only fetches known sources: each `FILE_SERVER_URL` / `FILE_SERVER_URL_N` origin, each processor's `/frame/` endpoint, TMDB, Google and Discord avatars, YouTube trailer thumbnails and TheTVDB art. The check runs at request time, so the servers you configure in `.env.local` are picked up without a rebuild, with or without imgproxy.

   If your images come from anywhere else (for example custom artwork URLs entered in `/admin/media`), add those origins to `REMOTE_PATTERNS` in `.env.local`; see `.env.example`. A refused host is logged once as `[image-sources] refused a /_next/image source on <host>`.

   Without imgproxy, Next's built-in optimizer also refuses http sources, non-default ports and private (LAN) addresses, so a file server like that needs imgproxy (`IMGPROXY_URL`).

7. Run the development server:

   `npm run dev`

8. Open your browser and visit `http://localhost:3000` to see the app running.

9. Explore the code in the repository to understand the implementation details and customize as needed for your project.

Remember to keep your `.env.local` file secure and never commit it to version control.

## Watchlist and TMDB Integration

This application includes a comprehensive watchlist system with support for both internal library media and external TMDB-only content. Users can create custom playlists, share them with others, and manage their viewing preferences.

### Watchlist Features

- **Personal Watchlists**: Add movies and TV shows from your library or external TMDB content
- **Custom Playlists**: Create and organize multiple themed playlists
- **Playlist Sharing**: Share playlists with other users with configurable permissions
- **External Media Support**: Add movies/shows not in your library via TMDB integration
- **Dual Search System**: Comprehensive search across both internal database and TMDB
- **Bulk Operations**: Manage multiple items at once
- **Smart Filtering**: Advanced search and filter capabilities

### TMDB Server Configuration

The application supports a dedicated TMDB server configuration for enhanced external media integration:

#### Environment Variables

- `TMDB_NODE_SERVER_URL`: Optional dedicated TMDB server URL
  - Falls back to `NODE_SERVER_URL` if not specified
  - Useful for load balancing or dedicated TMDB processing

> **Note:** External media metadata is fetched through your Node server's TMDB proxy, not directly from the Next.js app. The TMDB API key is configured on the Node server — there is **no** `TMDB_API_KEY` variable in the Next.js app's environment.

#### Configuration Examples

**Basic Setup (using main server):**

```env
NODE_SERVER_URL=https://your-server.com/node
```

**Dedicated TMDB Server:**

```env
NODE_SERVER_URL=https://your-server.com/node
TMDB_NODE_SERVER_URL=https://tmdb-server.your-domain.com/node
```

### Watchlist API Endpoints

The watchlist system provides comprehensive REST API endpoints:

#### Core Operations

- `GET /api/authenticated/watchlist?action=list` - Get user's watchlist
- `POST /api/authenticated/watchlist?action=add` - Add item to watchlist
- `POST /api/authenticated/watchlist?action=toggle` - Toggle item in watchlist
- `DELETE /api/authenticated/watchlist?action=remove` - Remove item from watchlist
- `GET /api/authenticated/watchlist?action=status` - Check if item is in watchlist

#### Playlist Operations

- `GET /api/authenticated/watchlist?action=playlists` - Get user's playlists
- `POST /api/authenticated/watchlist?action=create-playlist` - Create new playlist
- `PUT /api/authenticated/watchlist?action=update-playlist` - Update playlist
- `DELETE /api/authenticated/watchlist?action=delete-playlist` - Delete playlist
- `POST /api/authenticated/watchlist?action=share-playlist` - Share playlist with users

#### Bulk Operations

- `POST /api/authenticated/watchlist?action=bulk-update` - Bulk update items
- `DELETE /api/authenticated/watchlist?action=bulk-remove` - Bulk remove items
- `POST /api/authenticated/watchlist?action=move-items` - Move items between playlists

### Admin Features

Administrators can monitor TMDB server status through the admin dashboard:

- **Connection Status**: Real-time TMDB server connectivity monitoring
- **Configuration Validation**: Verify API keys and server URLs
- **Health Metrics**: Response times and service availability
- **Error Diagnostics**: Detailed error reporting and troubleshooting

### Troubleshooting TMDB Integration

#### Common Issues

**TMDB Server Not Configured:**

- Verify `TMDB_NODE_SERVER_URL` or `NODE_SERVER_URL` is configured
- Ensure the Node server has a valid TMDB API key configured
- Check the admin dashboard for configuration status

**Connection Failures:**

- Verify server URLs are accessible
- Check firewall and network settings
- Review server logs for detailed error messages

**API Key Issues:**

- Ensure your Node server's TMDB API key is valid and active
- Check API key permissions and rate limits
- Verify the key is correctly set in the Node server's environment

#### Testing Configuration

Use the admin dashboard to test your TMDB configuration:

1. Navigate to the admin panel
2. Check the "TMDB Server Status" section
3. Use the refresh button to test connectivity
4. Review any error messages for troubleshooting guidance

### External Media Integration

When adding external media (not in your library):

1. **Search**: Use the TMDB search functionality to find content
2. **Add to Watchlist**: External items are marked with TMDB metadata
3. **Playlist Organization**: External and internal media can be mixed in playlists
4. **Sharing**: Shared playlists include both internal and external content

External media items include rich metadata from TMDB:

- High-quality posters and backdrops
- Detailed descriptions and cast information
- Release dates and ratings
- Genre classifications

### Dual Search System

The watchlist system features a comprehensive dual search approach that provides the best of both worlds:

#### Search Strategy

1. **Database Search**: Fast partial matching against your internal media library
2. **TMDB Search**: Comprehensive search against The Movie Database
3. **Smart Deduplication**: Automatically filters out TMDB results already in your library
4. **Visual Grouping**: Clear categorization of search results by source

#### Search Categories

- **In Your Watchlist**: Items already added to your current playlist
- **Available in Media Server**: Content from your library that can be added immediately
- **Add from TMDB**: External content not in your library but available via TMDB

#### Benefits

- **Comprehensive Coverage**: Find content whether it's in your library or not
- **Performance Optimized**: Database searches are lightning fast
- **No Duplicates**: Smart filtering prevents showing the same content twice
- **Rich Metadata**: All results include posters, descriptions, and release information

### Deterministic Hydration Strategy

The watchlist system uses an intelligent, deterministic approach to display content that ensures maximum performance and reliability:

#### Hydration Strategy

1. **Database-First**: Primary lookup using internal `mediaId` in flat collections (fastest)
2. **TMDB Fallback**: If `mediaId` fails, lookup using `tmdbId` via `metadata.id` in flat collections
3. **API Fallback**: If both database lookups fail, fetch display data from TMDB API

#### Benefits

- **Performance**: Database lookups are extremely fast compared to API calls
- **Resilience**: Multiple fallback mechanisms ensure content is always displayed
- **Automatic Detection**: Content automatically appears as "available" when added to your library
- **Backward Compatibility**: Works with existing watchlist items regardless of how they were added

#### How It Works

1. **Playlist Loading**: When you view a playlist, each item goes through the hydration process
2. **Smart Detection**: The system automatically determines if content is in your library or external
3. **Seamless Experience**: Internal content shows with "Available now!" and direct links
4. **External Display**: TMDB-only content shows with rich metadata but no direct links

#### Visual Indicators

- **Available Content**: Green checkmark with "Available now!" and clickable links
- **External Content**: Yellow "EXTERNAL" badge with TMDB metadata for browsing
- **Rich Metadata**: All content shows posters, descriptions, ratings, and genre information

This approach ensures your watchlist always reflects the current state of your media library without requiring manual updates or complex synchronization processes.

## Deployment Note

### Docker image

`build.ps1` builds the image from a clean checkout of `origin/main` and pushes it to Docker Hub.
- **Tag:** the date, plus `-2`, `-3` for later builds that day.
- **Inside the image:** the tag and the commit, as `APP_VERSION` and `GIT_COMMIT`. The app reports them to OpenTelemetry as `service.version` and `vcs.ref.head.revision`.
- **Refused:** a push from a commit not on `origin/main`, or while local `main` has unpushed commits. Also a push of the commit `:latest` already carries, so a new version always means a change; `-Force` rebuilds it anyway, e.g. for a patched base image.
- **Trying a build first:** `.\build.ps1 -DryRun` prints the plan, and `-NoPush` builds without pushing.

A plain `docker build .` still works; that image just reports no version.

### Vercel

While it is possible to host this app on Vercel, please be aware that the image optimization costs may prevent practical usage at scale. If you choose to deploy on Vercel, it's recommended to use the `unoptimized` flag for `next/image` to avoid these costs at the expense of placeholder images being unavailable.

**Ref:**
https://nextjs.org/docs/app/api-reference/components/image#unoptimized

To do this, add the following to your `next.config.js`:

```javascript
module.exports = {
  images: {
    unoptimized: true,
  },
}
```
