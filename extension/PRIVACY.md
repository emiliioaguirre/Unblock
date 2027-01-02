# Unblock Connect privacy policy

_Last updated: 2027-01-01_

Unblock Connect lets the Unblock site (<https://unblock.emilioaguirre.dev>) use this browser's Twitch session for a [fixed list of actions](PROTOCOL.md).

- It sends data **only to Twitch**, or to Twitch through your own proxy, and only for the features you use.
- It sends **nothing to us**: no server, analytics, ads, tracking or sale of data.
- Your Twitch session and tokens are **never given to the site** or to anyone else.

## What goes to Twitch

| Data | When and why |
|---|---|
| **Your session** (`auth-token` cookie) and an integrity token | To act as your account. We read the session from your cookies each time and never see your password. To get the integrity token, we use a twitch.tv tab you have open, or open a muted one and close it after |
| **What you do on the site** | Chests, predictions, votes, raids, rewards, drops, follows, clips and your chat badge. Spending points, following, clipping and changing the badge need a real click |
| **The channel you watch** | About once a minute during a live, so Twitch counts your points, watch streak and drops |
| **A connection for account events** | While an Unblock tab asks for it, to receive points, chests, prediction results and drops |
| **Requests for a live's qualities** | When you use higher qualities, with your account |
| **Requests for your recap and recommended channels** | When the site shows them |

Firefox calls these *authentication information* and *website activity*, and shows them before you install. Twitch handles them under its [privacy notice](https://www.twitch.tv/p/legal/privacy-notice/).

## Your proxies

If you add a proxy, a live's anonymous playback token and playlists go through it, encrypted up to Twitch. The proxy sees which Twitch addresses we contact, not their content. Its username and password go only to that proxy, when it asks.

In Chrome, the same Twitch addresses opened in other tabs also use the proxy while a live plays through it. In Firefox, only the extension does.

## What the site gets

Only the results of those actions, inside your browser: your Twitch name and ID, points, predictions, polls, drops, rewards, follows, badges, clip links, recap, recommended channels and account events. For playback, it gets playlists without tokens or playlist addresses. It never gets your session, cookies or tokens, and only learns the numbers of your proxies, not their details.

The site has its own usage count, separate from the extension. It can include whether the extension is installed, its version and the browser. See <https://unblock.emilioaguirre.dev/stats>.

## What stays on your device

| Kept | Until |
|---|---|
| Your settings, and a random device ID if Twitch hasn't set one | You uninstall the extension |
| Your proxies, with their usernames and passwords | You remove them or uninstall the extension |
| The name of the Kick account you connect in Unblock, and whether you connected YouTube. The site says it, to show it in the window | You disconnect Kick in Unblock, or uninstall the extension |
| The integrity token, your Twitch name and ID, recent actions, playlist addresses (6 hours at most) and recommended channels | You close the browser |

## What it never does

- Send data to us, or to anyone but Twitch and the proxy you choose.
- Collect analytics, show ads, track you or sell data.
- Run remote code.
- Access sites other than Twitch, Unblock, and Kick's player inside Unblock. There it only handles play, sound, volume and quality, and collects nothing.
- Touch kick.com, unless you turn on **Open Kick links in Unblock**. Then it only reads the address of the page, to open it here.
- Touch youtube.com, unless you turn on **Open YouTube lives in Unblock**. Then it only reads the address of a channel's live page, to open it here.

## Your choices

- In the extension's window, turn off the connection to Unblock, automatic claims, or predictions, votes and rewards.
- Uninstall it at any time. That removes everything it stored.

## Contact

Choose **Bug or idea?** in the site's profile menu. We publish changes to this policy in this file.
