# Unblock Connect protocol

The messages between the site (`public/assets/js/connect.js`) and the extension (`content.js` and `background.js`), version 1. Change both sides and this page together.

## Security rules

**The extension**

- The Twitch session and the integrity token never go to the site, the content script, a log or an error. The background reads the session from the cookies on each use.
- Playback tokens, playlist addresses, and proxy addresses and passwords stay in the background too.
- The content script runs only on `https://unblock.emilioaguirre.dev`, in the top frame. The background checks the sender, its origin and frame again, and refuses private windows.
- Both refuse an operation, field or value that isn't on this page.
- Settings and proxies change only in the extension's window.

**Real clicks**

Operations marked *click* or *spend* need a trusted click on the page less than 5 seconds old, with `navigator.userActivation.isActive`. Each click is good for one request. A *spend* also needs **Predictions, votes and rewards** turned on, and never goes to Twitch more than 30 seconds after the request.

**The site**

- It asks for confirmation before a spend or an unfollow.
- It refuses *click* and *spend* operations, except `proxy.settings`, when the extension's account isn't the site's. The error is `account_mismatch`, and nothing is sent.
- It checks every answer and event again before using it.

## Messages

Only the request and the site on screen go from the site to the extension. The page and the content script use `window.postMessage(message, location.origin)`. Every message also carries `tuConnect: 1`, and both ignore one without it, or from another window or origin. The content script and the background use `runtime.sendMessage`.

| Message | Shape |
|---|---|
| Request | `{ dir: "req", id, op, args }`. `id` has 1 to 64 characters |
| Answer | `{ dir: "res", id, ok: true, data }` |
| Error | `{ dir: "res", id, ok: false, error: { code, message? } }` |
| Announcement | `{ dir: "hello", protocol: 1, version, enabled, proxies }` |
| Event | `{ dir: "event", event }` |
| Site on screen | `{ dir: "site", site: "twitch" \| "kick" \| "youtube", kickName, hasYoutube }`. Since 1.1.0. It changes the colors of the button and the window, and has no answer. `kickName` is the name of the Kick account connected in the site, or an empty string. `hasYoutube` says if your YouTube subscriptions were added. The window shows both |

- **Finding the extension:** the site listens for the announcement and sends `hello` at 0, 0.5, 1.5 and 3 seconds until something answers.
- **Announcement:** sent when the page loads and when a setting changes. `proxies` lists the usable proxy numbers, and is empty when the connection is off.
- **Timeouts on the site:** 15 seconds, or 45 for the operations marked *slow*.

## Operations

*Since* is the version the site checks before asking. `?` after a name or type means it can be `null`: what Twitch doesn't give is `null`, never made up. Dates are ISO strings.

### Status

| Operation | Arguments | Answer |
|---|---|---|
| `hello` | | `{ protocol, version, enabled, browser: "chrome" \| "firefox", proxies }` |
| `status` | | `{ enabled, session: { login, userId }?, settings: { autoClaim, allowSpend } }` |

These two also answer when **Connect to Unblock** is off, with `enabled: false` and no session. The rest answer `disabled`.

### Points, predictions, polls and raids

| Operation | Arguments | Answer | Needs |
|---|---|---|---|
| `points.get` | `channel` | `{ channelId, balance, claimAvailable, pointsName?, pointsIconUrl?, watchStreak? }` | |
| `points.claim` | `channel` | `{ claimed: number?, balance }` | slow |
| `watch.beat` | `channel` | `{ live, balance, claimed: number? }` | slow |
| `predictions.get` | `channel` | `{ balance, event: Prediction? }` | |
| `predictions.bet` | `channel`, `eventId`, `outcomeId`, `points` | `{ balance, self: { outcomeId, points } }` | spend, slow |
| `polls.get` | `channel` | `{ poll: Poll? }` | |
| `polls.vote` | `channel`, `pollId`, `choiceId`, `withPoints` | `{ poll: Poll }` | spend (even when free), slow |
| `raid.join` | `channel`, `raidId` | `{ joined }` | slow |
| `rewards.get` | `channel` | `{ balance, rewards: [Reward] }` | |
| `rewards.redeem` | `channel`, `rewardId`, `cost`, `title`, `prompt?`, `input?` | `{ balance }` | spend, slow |

- `watch.beat` tells Twitch the account is watching. The site sends it every 60 seconds while a live plays. It also claims a waiting chest, if that setting is on.
- `rewards.redeem` reads the reward again: `cost` and `title` must match. `input` is required when `requiresInput` is true, and must be `null` otherwise.
- The reward whose id ends with `:SEND_HIGHLIGHTED_MESSAGE` sends its `input` to the chat.

```
Prediction { id, title, status, createdAt, windowSeconds, winningOutcomeId?, self: { outcomeId, points }?,
             outcomes: [{ id, title, color: "BLUE" | "PINK", totalPoints, totalUsers }] }
  status: ACTIVE, LOCKED, RESOLVE_PENDING, RESOLVED, CANCELED
Poll       { id, title, status, startedAt, durationSeconds, totalVotes, choices: [{ id, title, votes }],
             pointsVoting: { enabled, cost }, self: { choiceIds, votes }? }
  status: ACTIVE, COMPLETED, TERMINATED, ARCHIVED
Reward     { id, title, cost, prompt?, requiresInput, enabled, paused, inStock, cooldownEndsAt?, color?, imageUrl? }
```

### Drops

| Operation | Arguments | Answer | Needs | Since |
|---|---|---|---|---|
| `drops.get` | `channel` | `{ channelHasDrops, campaigns: [Campaign] }` | | |
| `drops.claim` | `dropInstanceId` | `{ claimed }` | slow | |
| `drops.pulse` | `channel` | `{ active, claimed: [name] }` | slow | |
| `drops.inventory` | | `{ campaigns: [Campaign], available }` | | 0.3.0 |

- `drops.pulse` moves the minutes forward. The site sends it every 10 seconds while it plays a live with drops.
- `drops.inventory` gives up to 50 campaigns, started ones first, and adds `started`, `startsAt?` and `gameBoxArt?` to each. `available: false` means the ones not started couldn't be read.
- `dropInstanceId` is set only when a drop can be claimed. When the game account isn't linked, `needsLink` is true, `linkUrl` says where to link it, and nothing can be claimed.

```
Campaign { id, name, gameName?, endsAt?, needsLink, linkUrl?,
           drops: [{ id, name, imageUrl?, requiredMinutes, currentMinutes, claimed, dropInstanceId? }] }
```

`drops.get` leaves out `needsLink` and `linkUrl` when nothing needs linking.

### Playback

| Operation | Arguments | Answer | Needs | Since |
|---|---|---|---|---|
| `hq.master` | `channel`, `codecs` | `{ variants: [Variant], account: { adFree, subscriber } }` | slow | 0.2.0 |
| `hq.playlist` | `id` | `{ playlist }` | | 0.2.0 |
| `proxy.master` | `channel`, `slot` | `{ variants: [Variant] }` | slow | 0.6.0 |
| `proxy.settings` | | `{ opened: true }` | click | |

```
Variant { id, name, source, width, height, fps, bandwidth, codecs }
```

- `hq.master` lists a live's qualities with the account, 1440p and above included. `proxy.master` lists them through the proxy `slot`, without an account. Each gives up to 20.
- `hq.playlist` reads the playlist of a variant from either one, through the same proxy if it had one. `proxy.*` and those playlists don't need a Twitch session.
- `proxy.settings` opens the extension's proxies.

**What a playlist can contain.** The background rewrites it and drops every tag it doesn't know:

- The standard playback tags.
- `#EXT-X-TWITCH-PREFETCH`, and `#EXT-X-DATERANGE` only for ad breaks, without Twitch's own attributes.
- Full `https` segment addresses on `ttvnw.net`, `twitchcdn.net`, `jtvnw.net` or `twitchsvc.net`. Never a playlist, or an address with a `sig`, `token`, `nauth` or `nauthsig`.

A segment that breaks these rules becomes a gap at `https://gap.invalid/<n>.ts`. If the initialization file does, the whole playlist is refused.

### Account

| Operation | Arguments | Answer | Needs | Since |
|---|---|---|---|---|
| `follow.get` | `channel` | `{ following, followedAt? }` | | 0.3.0 |
| `follow.set` | `channel`, `follow` | `{ following }` | click, slow | 0.3.0 |
| `clips.create` | `channel`, `at` | `{ slug, url }` | click, slow | 0.3.0 |
| `events.keep` | | `{ connected }` | | 0.3.0 |
| `identity.get` | | `{ available: [Badge], selected? }` | | 0.5.0 |
| `identity.channel` | `channel` | `{ available: [Badge], selected? }` | | 0.5.0 |
| `identity.setGlobal` | `badgeSet`, `badgeVersion` | `{ selected }` | click, slow | 0.5.0 |
| `identity.setChannel` | The same and `channel` | `{ selected }` | click, slow | 0.5.0 |
| `recap.get` | `year?` | `{ year?, years, recap: { viewer?, creator?, error? }? }` | slow | 0.7.0 |
| `recs.get` | | `{ channels: [Channel] }` | | 0.7.3 |

- In `clips.create`, `at` is the date of the image on screen.
- `selected` is `"<badgeSet>/<badgeVersion>"`. Lists have up to 100 badges.
- `recap.get` without a year gives the latest one. Its lists have up to 10 items, and every number can be `null`.
- `recs.get` gives up to 12 live channels that Twitch recommends to the account.

```
Badge    { badgeSet, badgeVersion, title, imageUrl? }
Channel  { login, displayName, avatar?, title?, game?, gameId?, viewers?, startedAt?, tags }
viewer   { hoursWatched, daysWatched, chats, subsGifted, hypeTrains, clips,
           channels: [{ login, name, avatar?, hours, chats, points }], categories: [Category],
           emotes: [{ id, text, count }] }
creator  { hoursStreamed, streams, peakViewers, hoursWatchedByViewers, newFollowers, newSubs,
           chatMessages, clips, hypeTrains, newAffiliate, newPartner, categories: [Category] }
Category { id?, name, displayName, boxArt? }
```

### Argument formats

| Argument | Format |
|---|---|
| `channel` | `^[a-z0-9_]{1,25}$`, the Twitch login |
| `raidId` | `^[A-Za-z0-9-]{1,64}$` |
| `dropInstanceId` | `^[A-Za-z0-9#._:-]{1,200}$` |
| `id` of a variant | `^[A-Za-z0-9]{22}$` |
| Other ids | `^[A-Za-z0-9._:-]{1,64}$` |
| `badgeSet`, `badgeVersion` | `^[A-Za-z0-9_-]{1,64}$` |
| `points` | Whole number, 1 to 250,000 |
| `cost` | Whole number, from 1 |
| `title`, `prompt`, `input` | Up to 200, 1,000 and 200 characters |
| `codecs` | `h264`, and optionally `h265` and `av1`, without repeats |
| `slot` | 1 to 5 |
| `at` | Milliseconds since 1970, 1.5e12 to 4.1e12 |
| `year` | 2023 to 2100, or `null` |

## Events

The site sends `events.keep` every 25 seconds while its tab is visible or plays a live. Events stop 90 seconds after the last one.

| `type` | Fields | When |
|---|---|---|
| `points` | `channelId, balance, gain?, reason?` | Points earned or spent |
| `chest` | `channelId, claimed, balance?` | A chest is ready, or we claimed it |
| `prediction` | `channelId, eventId?, result, points` | `result` is `WIN`, `LOSE` or `REFUND` |
| `drop` | `dropId, channelId?, current?, required?, ready, claimed, needsLink, dropInstanceId?` | Progress, or a drop is ready |

A chest is claimed automatically only if its channel was watched on the site in the last 3 minutes.

## Error codes

| `code` | Means | `message` |
|---|---|---|
| `disabled` | The connection to the site is off | |
| `no_session` | Not logged in to twitch.tv in this browser | |
| `needs_activation` | No real click | |
| `spend_disabled` | Predictions, votes and rewards are off | |
| `bad_args` | An argument is wrong or outdated | The field, or a reason below |
| `unknown_op` | The operation doesn't exist | |
| `rate_limited` | Too many requests, or Twitch's own limit on clips | |
| `integrity` | We couldn't get an integrity token | |
| `twitch` | Twitch refused or failed | Twitch's code, or a reason below |
| `offline` | The channel isn't live | |
| `no_claim` | There is no chest to claim | |
| `proxy` | The proxy failed | A reason below |
| `timeout` | It took too long | |
| `internal` | Anything else | |

`message` has up to 80 characters and never a token.

| Error | Operation | Reasons |
|---|---|---|
| `bad_args` | `predictions.bet` | `eventId`, `not_active`, `outcomeId`, `points` (over the balance), `other_outcome` |
| | `polls.vote` | `pollId`, `not_active`, `choiceId`, `withPoints`, `points` |
| | `rewards.redeem` | `points_disabled`, `rewardId`, `not_enabled`, `paused`, `out_of_stock`, `cooldown`, `cost`, `title`, `points`, `input` |
| | `hq.playlist` | `expired`: ask for the list again |
| `twitch` | Any | `UNKNOWN`, `channel_not_found`, `network`, `bad_response`, `http_<status>`, `validate`, `validate_<status>` |
| | `hq.master` | `playback_token`, `forbidden` |
| | `proxy.master` | `forbidden`: not available from the proxy's country |
| | `clips.create` | `CLIPS_DISABLED`, `createdAt`, `schema` |
| | `identity.set*` | `BADGE_NOT_AVAILABLE` |
| | `recap.get` | `recap_fixes` |
| `proxy` | `proxy.master`, `hq.playlist` | `not_configured`, `permission`, `busy`, `conflict`, `unreachable`, `auth`, `refused_<status>` |

## Rate limits (background)

Over a limit, the answer is `rate_limited`, or the last one again where it says *same answer*.

| What | Limit |
|---|---|
| Everything except `hq.playlist` | 60 a minute |
| `hq.playlist` | 240 a minute. One read per second per variant, same answer |
| Requests at the same time | 16 per tab |
| Most reads | One every 3 seconds, same answer. Drops: 10 seconds |
| Spends, all together | 1 every 3 seconds |
| `follow.set`; `identity.set*` together; `proxy.settings` | 1 every 3 seconds |
| `points.claim`, `clips.create` | 1 every 10 seconds |
| `watch.beat` | 1 every 50 seconds per channel |
| `raid.join` | 1 every 30 seconds per channel. For one raid, same answer for an hour |
| `drops.claim` | 1 every 5 seconds |
| `drops.pulse` | 1 every 8 seconds per channel |
| `hq.master`, `proxy.master` | One list every 10 seconds per channel and codecs or proxy, same answer |
| `recap.get` | One read every 30 minutes per year, same answer |
| `recs.get` | One list a minute, same answer. After a failure, `rate_limited` |
| Variant ids | 48 at most, for 6 hours. The least recently used go first |
