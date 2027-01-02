# How Unblock Connect works

For people who work on the extension or want to know what it does inside. To install it, see [Install](INSTALL.md).

## The pieces

| File | Does |
|---|---|
| `background.js` | Talks to Twitch: session, integrity token, limits and cache |
| `content.js` | Passes messages between the site and the background |
| `kick.js` | Runs in Kick's official player: play, sound, volume and quality from the site |
| `redirect.js` | Opens twitch.tv pages, kick.com pages or YouTube channel lives in Unblock, only while each setting is on |
| `popup.html`, `popup.js` | The extension's window |
| `_locales/` | Its texts, one folder per language |
| `manifest.json` | The Chrome version. `dev/build-firefox.mjs` makes the Firefox one |
| `PROTOCOL.md` | What the site can ask for, and what it gets back |

It is plain JavaScript, with no packages and no build.

## Security

### Session and tokens

- The Twitch session (`auth-token` cookie) and the integrity token never reach the site, the content script, a log or an error message.
- The session is read from the cookies each time and never saved. The integrity token lives in `storage.session`, which the browser erases when it closes.

### What the site can ask

Only a closed list of operations, checked by the content script and again by the background. Spending points, following, clipping and changing the badge need a real click. The rules are in [Protocol](PROTOCOL.md#security-rules), and so are the [limits](PROTOCOL.md#rate-limits-background).

### Where data goes

Only to Twitch, or to Twitch through your proxy. We have no server for the extension and count nothing. See the [privacy policy](PRIVACY.md).

### Permissions

| Permission | Why |
|---|---|
| `cookies` | Read the Twitch session |
| `scripting` | Get the integrity token in a twitch.tv page |
| `storage` | Keep settings and temporary data |
| `proxy` | My proxies. Firefox asks for it when you add the first one; Chrome can't make it optional |
| `webRequest`, `webRequestAuthProvider` | Give a proxy its username and password when it asks |
| `*.twitch.tv` | Twitch's data, and its tabs |
| `static.twitchcdn.net` | The address where Twitch counts watch time |
| `usher.ttvnw.net`, `*.playlist.ttvnw.net` | A live's qualities and playlists |
| `*.hls.ttvnw.net` | Video segments, to count drops |
| `unblock.emilioaguirre.dev` | The content script |
| `kick.com` | Optional. The browser asks for it when you turn on **Open Kick links in Unblock**, and it goes away when you turn it off |
| `www.youtube.com`, `m.youtube.com` | Optional, in the same way, for **Open YouTube lives in Unblock** |
| `player.kick.com` | `kick.js`, inside Kick's player. It only listens to the site that embeds it, stays at 720p or below, reads no account and sends nothing |

## How each part works

### The window

The three tabs follow the same order: your account and what you watch, then that site's settings, then the ones for all. Proxies, language and security open on their own page (`data-view`), from a row with `data-open`.

**Connect** opens twitch.tv's login, or the site with `?connect=kick` or `?connect=youtube`, which goes straight to their permission page.

The site says which one it shows, and the accounts you connected ([message](PROTOCOL.md#messages)). The toolbar button takes that color, and the window opens on that site's tab. Over any other page, it opens on the last tab you picked.

To add a site:

1. `popup.js`: its name and hosts in `SITE_HOSTS`.
2. `popup.html`: its tab, its `data-panel`, its colors in `:root[data-site='…']`, and `--count`.
3. `content.js`: its name in `SITES`.
4. `background.js`: its icon in `SITE_ICONS`.

### Integrity token

Twitch can ask for a `Client-Integrity` token before an action. Only a real www.twitch.tv page can get one.

1. The background uses a twitch.tv tab that is already open, or opens a muted one in the background and closes it after.
2. That page asks `https://gql.twitch.tv/integrity` for the token.
3. The background sends the action itself, with the token.

If Twitch refuses the token, we get a new one and try once more. After a failure, no new tab opens for 30 seconds, or 5 minutes for an automatic chest.

### Account events

While a tab of the site asks for them (`events.keep`), the background keeps one WebSocket to `wss://hermes.twitch.tv`, the one twitch.tv uses. The site only gets [numbers and ids](PROTOCOL.md#events).

### Drops

Twitch counts drop minutes only when the account's session loads the stream. Every 10 seconds, `drops.pulse` reads the playlist of the lowest quality and asks for each new segment with `HEAD`, so nothing is downloaded or played.

- Every 5 minutes, finished drops are claimed if the setting is on. Drops whose game account isn't linked show a link instead.
- After three 404 answers in a row, the live is over.
- `drops.get` never asks for an integrity token. Without one, campaigns that haven't started may be missing.

### Higher qualities

Twitch serves 1440p and above only to an account's playback token.

1. `hq.master` gets that token, asks Twitch for the list of qualities and gives the site a random id for each.
2. `hq.playlist` reads a quality's playlist and rewrites it with only the tags and segment addresses the player needs.

The site can't read those playlists itself: Twitch answers 403 to a request with another site's `Origin`. Changing that header with `declarativeNetRequest` would need one more permission and give the site addresses that last the whole live.

### My proxies

The live's anonymous token, its list of qualities and its playlists go through the proxy, encrypted up to Twitch. Video segments stay direct.

| Browser | How |
|---|---|
| Chrome, Edge, Brave | There is one proxy setting for the whole browser. We set it only while a live plays through a proxy and remove it 10 seconds after the last playlist. Meanwhile, the same Twitch addresses opened in other tabs use it too |
| Firefox | Only the extension's own requests go through it |

One proxy works at a time. If it fails, the next one in the site's order takes over. If another extension or your organization controls Chrome's proxy, we leave it alone.

### When the browser stops the background

Chrome and Firefox stop it after about 30 seconds without work. What must survive (limits, integrity token, votes, drops) is in `storage.session`. The site's next request wakes it up, and the next `events.keep` opens the events connection again.

## Twitch requests

They use Twitch's own web queries, which can change without notice. The queries and their hashes are `Q` and `HASH` in `background.js`. When a feature stops working, compare them with what twitch.tv sends.

## Work on it

### Load your copy

| Browser | How |
|---|---|
| Chrome, Edge, Brave | In `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and pick `extension/` |
| Firefox 140 or later | Run `node extension/dev/build-firefox.mjs`. In `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on…** and pick `extension-firefox/manifest.json`. It goes away when Firefox closes, and there is no other way to install it there |

If the window says **Permissions missing**, choose **Allow permissions**.

### Test it

```bash
node extension/tests/run.mjs
```

It uses a fake browser and a fake Twitch, without network.

### Publish it

1. Raise `version` in `manifest.json`, and `CONNECT_LATEST` in `public/assets/js/connect.js` to the same number.
2. Push to `main`. `.github/workflows/extension.yml` runs when `extension/` changes: it tests the code, checks that both numbers match, and attaches `unblock-connect.zip` to the `connect-v<version>` release, with [Install](INSTALL.md) as its text.
