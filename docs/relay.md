# Video relay

The relay sends video from your own server instead of the Worker, so it doesn't count toward the Worker's daily limit. An hour of a VOD takes about 360 requests per viewer, and an hour of a live about 1,800. Lookups, backups, notices and the usage count stay on the Worker.

## Set it up

You need a server with Docker, ports 80 and 443 open, and a domain that points to it. A free one from [duckdns.org](https://www.duckdns.org) works.

1. Put [`relay/docker-compose.yml`](../relay/docker-compose.yml) and [`relay/Caddyfile`](../relay/Caddyfile) in a folder on the server, with a `.env` file:

   ```
   RELAY_DOMAIN=myrelay.duckdns.org
   ALLOWED_ORIGINS=https://tv.example.com
   ```

2. Start it. Caddy takes care of HTTPS:

   ```bash
   docker compose --profile caddy up -d
   ```

3. Open `https://myrelay.duckdns.org/health`. It should answer `{"ok":true,"relay":"ok",…}`.
4. Set `relayUrl` in `public/config.js` to `https://myrelay.duckdns.org`.

**To update:** `docker compose --profile caddy up -d --build`.

**With your own web server:** leave out `--profile caddy` and forward the domain to `127.0.0.1:8788`, without buffering. In Caddy, copy the block from [`relay/Caddyfile`](../relay/Caddyfile).

## Settings

They go in `.env`, next to `docker-compose.yml`.

| Setting | What it does |
|---|---|
| `RELAY_DOMAIN` | The relay's domain. Required |
| `RELAY_ALIASES` | Other domains for the same relay, separated by spaces |
| `ALLOWED_ORIGINS` | The sites that can use it, separated by commas. Others get a 403, so they can't use your bandwidth. By default, ours |
| `LIVE_SOURCE=twitch` | Also [opens lives](#lives-from-the-relay). Off by default |
| `LIVE_IPV6=1` | Splits those lives between the server's IPv4 and IPv6 addresses. Off by default |
| `NTFY_WORKER` | The Worker whose ntfy messages the relay sends. By default, ours. Empty turns it off |
| `STATS_WORKER` | The Worker that can read the relay's counters. By default, ours. Empty turns it off |

## Bandwidth

- **VODs:** all the video goes through it, 1.5 to 3.5 GB per hour.
- **Lives:** only the playlists. If a browser can't reach Twitch's video servers, its video goes through the relay for a week, or until Twitch answers again.

## When the relay fails

The site moves to the next server by itself, even in the middle of a video, and ends at the Worker. It asks `/health` every 30 seconds, for up to 30 minutes, and goes back when it answers, twice per video at most.

A missing segment, a phone that loses its connection or a slow relay don't count as failures. To see failed requests, run `docker compose logs relay`.

## Lives from the relay

With `LIVE_SOURCE=twitch`, the relay answers `/api/get-live?name=<channel>` from its own address, because Twitch may show fewer ads in some countries.

Twitch limits how many lives an address opens per hour. So `docker/live-share.mjs` opens each channel once and shares it with everyone who watches it, for an hour at most. `/health` counts them under `live`.

`LIVE_IPV6=1` halves what each address counts. It needs Docker 27 or newer and this `docker-compose.override.yml`:

```yaml
services:
  relay:
    networks: [default, ipv6]
networks:
  ipv6:
    enable_ipv6: true
```

## What else it does

- **VOD links** when every Worker has failed.
- **ntfy messages** for the Worker, because ntfy.sh refuses Cloudflare's shared addresses. It only takes batches signed by `NTFY_WORKER`.
- **Counters** by minute for the [dashboard](server.md#usage-count): only numbers, kept in memory for 26 hours.

## Security

The relay only passes on what the Worker's proxy accepts (see [Security](server.md#security)). It never connects to your server's internal addresses, even when a name or a redirect points to one.
