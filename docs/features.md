# Features

The rules, limits and fallbacks you can't see by opening the app, and the file that holds each one. For what Unblock does, its settings and its shortcuts, read [Using Unblock](../DOCUMENTATION.md).

In the **Code** columns, `js/` is `public/assets/js/`. The rest starts at `client/src/`, or at the root of the repository when it names another folder.

## Home and browsing

| Feature | How it works | Code |
|---|---|---|
| Lists | The next page loads 800 px before the end. After an error, nothing retries by itself: **Try again** shows. | `lib/usePages.ts`, `components/LoadMore.tsx` |
| Sites mixed | If Kick or YouTube takes more than 3 seconds, the list shows the others alone. | `lib/mixPages.ts` |
| Show Twitch, Show Kick, Show YouTube | Twitch or Kick always stays on: turning one off brings the other back. YouTube goes beside them. Links to a hidden site still open. | `site.ts` |
| Kept answers | A list you already saw opens at once for 5 minutes. | `lib/keep.ts` |
| Order of the follows | By most or fewest viewers, most watched, recently started or name. The sidebar and Following share it. | `lib/sortFollowed.ts`, `components/FollowSortMenu.tsx` |
| Follows on this device | Up to 300 Twitch channels, 100 Kick channels, 100 YouTube channels and 200 categories per site. | `engine.ts`, `lists.ts` |
| Followed lives | Checked every 30 seconds while the tab shows, and at once when you come back to it. | `App.tsx`, `lib/whileSeen.ts` |
| Pins | Up to 300 per site. Live channels still go before offline ones. | `lists.ts` |
| Hidden channels, categories and tags | They leave the lists, but not the search or their own page. What you follow always shows. The site can only unhide: hiding is done in the apps. | `lists.ts`, `components/HiddenDialog.tsx` |
| For you | About 10 lives from Twitch, asked again after 5 minutes (10 for "viewers also watch"). It uses your account with Connect 0.7.3 or newer, and no account without it. | `recs.ts`, `js/recs.js` |
| Continue watching | 12 VODs at most. It skips those stopped in the first 10 or the last 30 seconds. | `components/ContinueWatching.tsx` |
| Unlisted VODs | Past streams without a VOD are rebuilt from Twitch's servers while the files last. The list comes from a third party, `vodvod.top`. | `lib/unlisted.ts`, `worker.js` |
| Channel panels | Twitch extensions only run on twitch.tv. We draw four of them from public data; the rest show a picture and open on Twitch. | `widgets.ts` |
| Links | The site takes the same paths as twitch.tv, plus `/kick/<name>`, `/youtube/<@handle, channel ID or video ID>` and `/?multi=a,kick/b,v:<id>`. | `router.ts`, `lib/pastedPath.ts` |

## Player

### Where a live comes from

Sources are tried in your order until one answers. No source can promise a live without ads, because Twitch puts them in the video itself.

| Source | How it works | Code |
|---|---|---|
| Moldova | A relay asks Twitch from that country and answers within 8 seconds, or the next source takes over. The video still comes from Twitch. | `js/api.js`, `docker/relay.mjs` |
| Twitch | The Worker asks Twitch. It is always in the list. | `js/api.js`, `worker.js` |
| List from the server | `/api/sources` can add, move or stop a relay without a release. The Worker only accepts the relay domain it knows (`SOURCE_RELAY_RE`). | `js/sources.js` |
| My source | Up to five [luminous-ttv](https://github.com/AlyoshaVasilieva/luminous-ttv) servers. The address needs `https://` and a domain, without a port. | `sources.ts` |
| My proxy | Up to five HTTP proxies, set in [Unblock Connect](#unblock-connect). Only links and playlists go through them, never the video. | `player/account-stream.ts` |
| Your account | With Connect, it plays first when Twitch gives you no ads there or for higher qualities, and last when nothing else answers. | `player/account-stream.ts`, `js/hq.js` |

### Ads

| Case | How it works | Code |
|---|---|---|
| The live would open with an ad | The player reads the source's playlist before the first frame. If it has an ad, it opens the first of up to 3 other sources without one, within 5 seconds. | `js/adbackup.js` (`cleanStart`), `js/api.js` (`openLive`) |
| An ad break starts | The player tries up to 3 other sources in your quality, then Twitch's preview stream (360p at most). It uses one only if it has no ad at that moment. | `js/adbackup.js`, `player/ad-backup.ts` |
| Every source has an ad | A banner counts down and the sound is muted. The search goes on after 20 seconds, then 40, then every minute. | `js/adbackup.js` |
| Ads come back within 30 seconds | Each return to your source waits one minute longer, five at most. | `js/adbackup.js` |
| Ads inside a VOD | They are cut from the playlist before it plays or downloads, so times stay right. Safari's own player can't do it. | `js/vodads.js` |

**Avoid ads** doesn't act on your account's stream or on your proxies. In the multi-live it only picks the source each live opens with.

### Quality and delay

| Feature | How it works | Code |
|---|---|---|
| Preferred quality | When a video doesn't have it, the closest one below plays. | `js/player.js` |
| Lives above 1080p | Twitch only gives them to a logged-in session, so they need Connect and **Higher qualities**. The browser must decode the codec in hardware. | `js/hq.js`, `player/quality-note.ts` |
| VODs above 1080p | They need no account: the Worker finds the original on Twitch's servers. After two stalls in a minute, Auto drops to a lower quality. | `worker.js` (`cdnOriginal`), `js/player.js` |
| Low latency | About 4 seconds behind, 10 when it's off. Playlists through a relay add 2 seconds, and video through a relay adds 2 more. | `js/player.js` (`extraBehind`) |
| Save data | The lowest quality plays once the tab has been hidden for 10 seconds, except when paused or in picture in picture. | `js/player.js` |

### Playing and downloading

| Feature | How it works | Code |
|---|---|---|
| Rewind a live | It opens the VOD that Twitch is recording at that moment. It's unavailable when the channel doesn't record. | `player/rewind.ts` |
| Mini player | It moves the same video without loading it again. Drag or throw it to any corner, or use the arrow keys. Its button makes it bigger in steps, and pulling its free corner or edges gives it any size, up to almost the whole window. Place and size stay for next time. | `mini.ts`, `lib/cornerDrag.ts`, `lib/cornerResize.ts` |
| Resume | A link's `?t=` always wins over the saved position. | `components/WatchVideo.tsx` |
| Muted parts of a VOD | For a day or two, Twitch still has the original sound, and we play it. Then the part shows in orange. | `js/player.js` |
| Download | Chrome and Edge write to disk. Others keep the file in memory: 1.5 GB on a computer, 400 or 800 MB on a phone. | `js/download.js` |

### When playback fails

| Symptom | What the player does |
|---|---|
| Network error | Retries after 2, 4 and 8 seconds, then shows **Try again**. Offline, it waits for the connection. |
| Frozen live (30 s) or VOD (25 s) | Restarts the player at the same point, up to three times in five minutes. |
| The streamer's connection drops | Waits: the live goes on when new video arrives. |
| Your browser can't decode a quality | Removes it from the menu and goes on in another one. |
| Relays blocked by an ad blocker or DNS | Goes through the Worker, and the source menu lists the addresses to allow. |
| Live limited to some countries | Tries your account through Connect, then offers **Open on Twitch**. |

All of it is in `js/player.js` and `js/api.js`. To see what happened, open **Error log** in the report window. Its **Detailed log** keeps up to 3,000 lines in this browser (`js/journal.js`), and a report carries the last 400.

## Multi-live

| Feature | How it works | Code |
|---|---|---|
| Limit | Nine videos with a mouse, four on a touch screen. The picks stay for your next visit. | `js/multi.js` |
| Quality | It follows the tile's size: 1080p alone, 720p with two, 480p with three or four, 360p with more. Never above your preferred quality. | `js/multi.js` |
| Sound | One video at a time, with one volume for all. Keys 1 to 9 pick it. | `multi/engine-multi.ts` |
| Not available here | Avoid ads, higher qualities, your proxies and channel points. | |

## Chat

| Feature | How it works | Code |
|---|---|---|
| Connection | Straight to Twitch, never through our server. Earlier messages come from `recent-messages.robotty.de`. | `js/chat/irc.js`, `js/chat/live.js` |
| Messages kept | 300 on screen, 150 on iPhone and iPad, where Safari runs out of memory. | `js/chat/view.js` |
| Sync with the video | Messages wait for the video's delay minus 2 seconds, 60 at most. Your own messages and the banners don't wait. | `js/chat/view.js` |
| Images | Only from a fixed list of sites, so nobody can link a server to see who is watching. The last 20 stay, 6 on iPhone and iPad. | `chat/chat-images.ts` |
| Who's in the chat | Moderators get Twitch's full list, up to 5,000 names. Everyone else sees who wrote since the chat opened. | `js/chat/view.js` |
| Moderation | **Enable moderation tools** asks for the extra permissions. | `js/api.js` (`MOD_SCOPES`) |
| If you're banned | The chat goes on read-only, with a button to retry. | `js/chat/view.js` |
| Offline channel | Its chat still opens. We check every 30 seconds and start the live when there is one. | `components/Watch.tsx` |

## Kick

Kick's lives play in its official player, and its data comes from public addresses, straight to your browser.

| Feature | How it works | Code |
|---|---|---|
| Player | A page can't control it, so it shows its own controls. With Connect it shows ours, with the quality up to 720p. Without it, a button under the video offers Connect. | `player/kick-video.ts`, `extension/kick.js` |
| Player size | It always gets at least 800 px and is scaled down: any narrower, it loses its volume control and unmutes itself. Phones get the narrow version. | `player/kick-video.ts` |
| Chat | Read every 5 seconds and spread out over time. Very busy chats lose some messages. | `chat/kick-chat.ts` |
| Account | Gives your name, your picture and writing in the chat. Kick doesn't share who you follow. | `kick-session.ts` |
| Connect button | Only shows when the site has its own [Kick app](server.md#settings). The Worker handles the tokens, and messages go straight to Kick. | `kick-session.ts`, `worker.js` |
| Follows | Checked every 2 minutes. With a Twitch account, they and the pins sync between browsers. They're also in the backup. | `kick.ts`, `lists.ts` |
| Recommendations | Kick has none without an account, so we show its most watched lives, your language first and without 18+. | `kick.ts` |
| Not available | Live notifications, VODs, clips and rewinding. | |

## YouTube

YouTube's lives play in its official player, beside its official chat. Its data comes from the official API through the Worker, and it only shows on a site whose Worker has a [key](server.md#settings).

| Feature | How it works | Code |
|---|---|---|
| Player and chat | They belong to YouTube, ads included. Its rules allow nothing on top of the player and ask for 200 px at least. We only listen to it, to count the time watched. | `player/youtube-video.ts` |
| Connect YouTube | Adds up to 100 of the channels you subscribe to, the most relevant first. The Worker reads them once, gives the access back to Google and keeps nothing of the account. New subscriptions need it again. | `youtube-import.ts`, `worker.js` |
| Follows | Checked every 3 minutes. They stay in this browser and in the backup. The Worker gets their IDs to ask about them, and doesn't keep who asked. | `youtube.ts`, `lists.ts` |
| Who is live | The Worker reads the free feed of each channel's lives, which runs up to 15 minutes late. Every 12 hours, and when you open the channel, it reads the full list. | `worker.js` |
| Most watched lives | 2 searches every 4 hours for each language: everything and games. Their viewers are read every 3 minutes. | `worker.js` |
| Search | Finds a channel by its exact handle, and by name those someone already opened here. YouTube only allows 100 searches a day for the whole site. | `search.ts`, `worker.js` |
| Daily limit | 10,000 units for the whole site. Channels nobody asked for before get 3,000 of them. Once spent, the last answers stay until midnight Pacific time. | `worker.js` |
| Mini player | YouTube allows nothing on top of its player and asks for 200 px at least, so the buttons go in a bar above it. Drag it by the bar. On phones it takes the whole width. | `components/MiniPlayer.tsx` |
| Not available | Categories, multi-live and the TV app. | |

## Accounts and sync

| Data | Rule | Code |
|---|---|---|
| Settings | Sent about 4 seconds after a change. The newest wins; pins, hidden lists and Kick follows merge. | `settings-sync.ts`, `lib/mergeLists.ts` |
| Not synced | Language, quality, appearance, notifications, sources, volume, Kick categories and everything from YouTube. | `settings-sync.ts` |
| VOD progress | The account keeps the furthest point from any device. Removing a VOD erases it everywhere. | `progress-sync.ts` |
| Changing accounts | Each account's settings and history are put aside and come back at its next login. | `settings-sync.ts`, `progress-sync.ts` |
| Backup file | 2 MB at most. Follows and lists are added, settings are replaced, and it never holds a login. | `backup.ts` |
| Reports | Signed ones follow your Twitch account. Unsigned ones stay in the browser that sent them. If the server can't take a message, the browser keeps it and sends it later. | `feedback.ts` |

A new synced setting goes at the end of `SHARED` and `ADDED_LATER` in `settings-sync.ts`. Otherwise, every browser reads it as a change and overwrites the account's settings.

## Notifications

| Rule | Detail | Code |
|---|---|---|
| Channels | Up to 500 from Twitch: this device's first, then your account's. A new follow is on by default. | `push.ts` |
| iPhone and iPad | Need iOS 16.4 or later and the site on the Home Screen. | `push.ts` |
| Brave | Needs **Use Google services for push messaging**, in `brave://settings/privacy`. | `push.ts` |
| Self-hosting | Needs HTTPS. Browsers don't allow them on plain HTTP. | |

## Unblock Connect

The extension keeps your twitch.tv session and only runs a closed list of actions. The [protocol](../extension/PROTOCOL.md) has every action, error and limit.

- **Where it works:** only on `unblock.emilioaguirre.dev`. Any other address needs its own build, with that address in the extension's `manifest.json`, `kick.js` and `redirect.js`, and its link in `connectUrl` (`public/config.js`).
- **Security:** the session never reaches the page or our server. Bets, votes, rewards, follows, clips and badges each need a real click from the last 5 seconds.
- **Two accounts:** if twitch.tv and the site use different ones, the site refuses those actions.

| Feature | How it works | Code |
|---|---|---|
| Channel points | One "minute watched" every 60 seconds while the live plays, also in a hidden tab. | `js/chat/connect-live.js` |
| Drops | Move forward while a live with drops plays. A drop that needs a linked game account isn't claimed. | `components/ConnectDrops.tsx` |
| Ad-free with your sub | The live goes through your account only when Twitch says it has no ads. Turbo alone isn't proof. | `js/hq.js` |
| Higher qualities | During an ad on your account's stream, the usual source plays at up to 1080p. After repeated failures it stays there, and the quality menu lets you go back. | `js/hq.js` |
| Your proxies | In Chrome, Twitch's live addresses use the proxy in the whole browser while it plays. Firefox limits it to the extension. | `extension/background.js` |
| Twitch tab that flashes | Some actions need a token that only a twitch.tv page can make, so the extension may open one for a moment. | `extension/background.js` |
| Kick links | Off at first. Turning it on asks the browser for access to kick.com. Only channels, categories and the home page open here. | `extension/redirect.js` |
| YouTube links | Off at first, with its own access. Only a channel's `/live` link opens here: a video's address doesn't say if it's a live. | `extension/redirect.js` |
| Window | Wears the colors of the site on screen, which the page tells it. Its main switch turns off Kick's controls too, from the next live. | `extension/popup.js`, `connect.ts` |
| Updates | You install each version by hand, and the site announces it. | `js/connect.js` (`CONNECT_LATEST`) |

## TV app

Which TVs work, how to install it and how to change it are in [TVs](tv.md).

| Feature | How it works | Code |
|---|---|---|
| Kick | Needs Chromium 103. Older TVs only show Twitch. The chat is read-only. | `webos/src/kick.js`, `webos/src/kickwatch.js` |
| Follows | 300 Twitch and 100 Kick channels, kept on the TV. They don't follow on the site itself. | `webos/src/screens/channel.js`, `webos/src/kick.js` |
| Accounts | Up to five more are put aside with their own session. Adding another drops the oldest. | `webos/src/auth.js` |
| Home | Reloads after 2 minutes away and keeps the focus on the same card. | `webos/src/screens/home.js` |
| Player | The site's engine, with the same sources and fallbacks. It pauses when the app goes to the background. | `webos/src/watch.js` |
| Session from the iPhone | Gives lives without ads where you're subscribed, and channel points. It travels encrypted, with a code that lasts 5 minutes. | `webos/src/pairing.js`, `webos/src/websession.js` |
| Bonus chests | The TV tries each one once. If Twitch refuses, claim it on your phone. | `webos/src/points.js` |

`/tv/` is this app in a browser. The site's own TV mode is separate: it turns on by itself in LG's browser, or with `?tv=1`, and lives in `js/tv.js` and `tv/tv.css`.
