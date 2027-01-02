# Server and deployment

One Cloudflare Worker serves the site (`public/`, as static assets) and its server (`worker.js`, under `/api`). Ours runs at https://unblock.emilioaguirre.dev. To run it on your own machine, see [Self-hosting](self-hosting.md).

## What the Worker does

| Routes under `/api` | What for |
|---|---|
| `get-live`, `get-m3u8`, `vod-master`, `get-channel-videos` | Playback links and a channel's videos |
| `recover-list`, `recover-resolve` | Finding the links of deleted VODs |
| `proxy`, `token` | Passing Twitch's video on, and the [token](#proxy-session-token) for it |
| `sources` | The list of live sources |
| `sync/*` | Backup of the history and settings |
| `ping`, `stats` | The [usage count](#usage-count) |
| `push/*` | Live notifications |
| `announcement`, `poll`, `notices` | Announcements and polls |
| `feedback/*` | Bug reports, ideas and their replies |
| `kick` | Kick sign-in |
| `youtube` | YouTube's channels and lives |
| `pair` | Handing a Twitch session to an LG TV, encrypted |
| `spade` | Sending channel points minutes to Twitch |
| `bot-commands/moobot` | A channel's Moobot commands |
| `admin/*` | The owner's tools on `/stats` and `/dashboard`, and [reports](reports.md) |

A cron runs every minute. It sends live notifications and reads the relays' counters.

## Deploy to Cloudflare

1. If you changed the interface, build it: `cd client && bun install && bun run build`.
2. From the root, run `npx wrangler deploy`.
3. The first time, add the [variables](#settings) in the dashboard.

`wrangler.toml` holds the name, the assets, the D1 database and the cron. Wrangler creates the database on the first deploy, and the Worker creates its tables on first use. `keep_vars = true` keeps the dashboard's variables when you deploy again.

**For your own copy:** change `name` and `routes` in `wrangler.toml`, then the site's values in `public/config.js`:

| Key | What it is |
|---|---|
| `apiUrl` | `same-origin`, because the site and the server share an address |
| `twitchClientId` | Your app in the [Twitch console](https://dev.twitch.tv/console). Its redirect URL is your address with a final `/` |
| `kickClientId` | Your Kick app's client ID, never its secret |
| `youtube` | `true` once the Worker has `YOUTUBE_API_KEY` |
| `youtubeClientId` | Your Google app's client ID, never its secret. It shows **Connect YouTube** |
| `relayUrl` | Your [video relay](relay.md), if you have one |
| `fallbackApiUrls` | Your second Workers, if you have any |
| `backupApiUrls` | Workers run by others, asked for public video only when yours don't answer |

**A second Worker (optional).** The free plan allows 100,000 requests a day per account. On another account, run `npx wrangler deploy --env fallback`, which leaves out the database, and list its address in `fallbackApiUrls`.
The site then asks it first for playback and keeps the main one as a last resort. A Worker that fails is skipped for 30 minutes.

The iPhone app can use your Worker too: **Settings → Expert settings → Personal Worker**.

## Settings

In Cloudflare: *Workers & Pages → your Worker → Settings → Variables and Secrets*, not the *Build* section. All are optional. Use the **Secret** type for keys and webhooks.

| Variable | What it does | Needed for |
|---|---|---|
| `SITE_ORIGINS` | The site's addresses, separated by commas. Others aren't counted | Usage count |
| `ADMIN_TWITCH_IDS` | The owner's Twitch user IDs, separated by commas | Owner's tools |
| `TWITCH_CLIENT_ID` | The same ID as `twitchClientId`. Lets the owner's login open the tools | Owner's tools |
| `KICK_CLIENT_ID`, `KICK_CLIENT_SECRET` | The app from [Kick's developer settings](https://kick.com/settings/developer), with `user:read` and `chat:write`. Its redirect URL has a final `/` | Kick sign-in |
| `YOUTUBE_API_KEY` | A key for the YouTube Data API v3 from [Google Cloud](https://console.cloud.google.com/apis/credentials), as a **Secret** | YouTube |
| `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET` | A **Web application** client from [Google Auth Platform](https://console.cloud.google.com/auth/clients), in the key's project. Its redirect URI is your address with a final `/` | Connect YouTube |
| `FEEDBACK_WEBHOOK` | A Discord webhook that gets each report and reply. In a forum channel, each report has its own post | Reports on Discord |
| `REPORTS_KEY` | A key of 32 characters or more | [Reports from your computer](reports.md) |
| `ALERT_WEBHOOK` | A private Discord webhook. It says when your relay goes down or [outside programs](#outside-use-of-the-proxy) use the proxy | Alerts |
| `LIVE_SOURCES` | The live sources, as JSON, for [your own relays](relay.md#lives-from-several-countries-on-modal) | Live sources |
| `STATS_RELAYS` | Your relays, as `name=https://address`, separated by commas | Minutes on `/dashboard` |
| `NTFY_RELAY` | Your relay's address, to send ntfy messages and watch it. `NTFY_TOKEN`, from a paid ntfy account, sends without it | ntfy, relay alerts |
| `PROXY_TOKEN_KEY` | The key of the [proxy token](#proxy-session-token), 32 characters or more. Give the same one to a second Worker | Sharing tokens |
| `PROXY_TOKEN_MODE` | `off`, `count` or `enforce`, for a Worker without a database | Second Worker |
| `PING_KEY` | Counts only the apps that send this key | Usage count |

To create a key, run `openssl rand -hex 32`.

## Privacy and terms

`public/privacy.html` and `public/terms.html` describe our site. On your own, rewrite them: what you store and who runs it is different. Update both when a change here affects what they say.

## Usage count

Each browser or app sends a signal at most once an hour. `/stats` shows the totals to everyone and updates every 10 minutes.

| Sent | Never sent |
|---|---|
| A random ID or, when logged in, the Twitch token, to count each account once | Channels, titles, searches, history |
| Version, language, kind of device | The extension's settings or Twitch session |
| How many lives and VODs started or failed, and which source played | |
| Ad breaks seen: hour, source and type | |
| Whether Unblock Connect is installed, its version and browser | |

- The Worker keeps an account's Twitch ID and username, which only the owner sees. It doesn't store IP addresses.
- It ignores bots, other sites and visits under 5 minutes.
- Entries expire after 35 days. Turning off **Share my usage** deletes yours.

**The owner's dashboard** (`/dashboard`, in French) shows activity by minute, hour and day, and the live sources. The relays send it only numbers, kept for 30 days: no channel, address or account.

## Proxy session token

A token tells our players from other programs that use `/api/proxy`. It lasts 24 hours and says nothing about the viewer.

- **Getting one:** answers with playback links include it, and `/api/token` gives one.
- **Key:** `PROXY_TOKEN_KEY` or, without it, one made from the database. Changing it makes current tokens wrong.
- **Relays:** they get the key and the mode from the Worker, if they're in `STATS_RELAYS`. Without a key, they check nothing.

The owner picks the mode on `/dashboard#outside`:

| Mode | What it does |
|---|---|
| **Off** | Gives and checks nothing |
| **Count** (default) | Checks and counts, but serves everything |
| **Block** | Answers `403` without a valid token. This also stops old apps and links copied to VLC |

## Outside use of the proxy

Each relay looks for programs that aren't ours. In one hour, a client is **outside** when:

- it sends 3 wrong tokens, or 60 requests with an expired one;
- its token comes from more than 4 networks;
- or it's an unknown program, not on our sites, with 120 requests.

`/dashboard#outside` lists them. With `ALERT_WEBHOOK`, we get a message for those with 300 requests or 20 wrong tokens in an hour, once a day each.

Relays know a client by a fingerprint that changes daily, and never store its address.

## Security

- **Backups** need the owner's Twitch token, which the Worker checks with Twitch.
- **The proxy isn't open.** It only reaches the hosts in `PROXY_HOSTS` and Twitch's own CloudFront addresses, over HTTPS, and checks every redirect.
- **Channel points** only go to Twitch's own addresses, and only as `minute-watched` events.
- **Kick's secret** stays in the Worker. It doesn't store or log Kick tokens.
- **Connect YouTube** uses read-only access once, in the Worker, and then revokes it. The site never gets it.
- **YouTube's key** stays in the Worker too. Each visitor and each day have a limit, so nobody can spend it all.
- **The TV's session** arrives encrypted, and the Worker never has the key. It's deleted once read, or after 5 minutes.
- **Reports** are linked to an account only when Twitch confirms its token.
- **The owner's tools** need a Twitch account in `ADMIN_TWITCH_IDS`. Actions stay in the admin log for 90 days.
- **Limits:** reports, votes, new devices and notification changes have daily caps, per network and in total.

## Backup of the database

`.github/workflows/d1-backup.yml` exports the database every night, encrypts it and keeps it for 14 days. It needs GitHub Actions turned on, `DATABASE` set to the `database_name` in `wrangler.toml`, and these repository secrets:

| Secret | What it is |
|---|---|
| `CLOUDFLARE_API_TOKEN` | A token with **Account → D1 → Edit** |
| `CLOUDFLARE_ACCOUNT_ID` | The account's ID |
| `BACKUP_PASSPHRASE` | A long random text. Keep a copy: without it, backups can't be read |

To restore one, download it from the workflow's run and import it into a new database:

```bash
gpg --output backup.sql --decrypt <file>.sql.gpg
npx wrangler d1 create unblock-restored
npx wrangler d1 execute unblock-restored --remote --file backup.sql
```

Then put the new name and `database_id` in `wrangler.toml` and deploy.

Cloudflare can also take the database back to any minute of the last 7 days (30 on the paid plan):

```bash
npx wrangler d1 time-travel restore <database> --timestamp=2026-12-20T03:00:00Z
```

## When something fails

| You see | Do this |
|---|---|
| `error code: 1027` | The daily limit is reached. Wait until midnight UTC, or add a second Worker or a [relay](relay.md) |
| Twitch rejects the login | Check the redirect URL in the Twitch console, final `/` included |
| `/stats` stays at zero | Add your address to `SITE_ORIGINS`, without a final `/` |
| The owner's tools don't open | Check `ADMIN_TWITCH_IDS` and `TWITCH_CLIENT_ID` |
| **Connect Kick** is missing, or fails | It's missing without `kickClientId`. It fails without the two `KICK_` variables |
| **Connect YouTube** is missing, or fails | It's missing without `youtubeClientId`. It fails without the two `YOUTUBE_CLIENT_` variables. While the Google app is in testing, only its test users can connect |
| YouTube is missing, or doesn't load | It's missing without `youtube` in `public/config.js`. It fails without `YOUTUBE_API_KEY`, or once the day's units are spent |
| `/api/admin/reports` answers `404` | `REPORTS_KEY` is missing or under 32 characters |
| Another error | Run `npx wrangler tail` |
