<div align="center">

<img src=".github/images/banner.webp" width="100%" alt="The Unblock logo over soft patches of blue, violet and pink">

# Unblock

**Born from annoying ads**

[![GitHub stars](https://shieldcn.dev/github/stars/emiliioaguirre/Unblock.svg?variant=secondary)](https://github.com/emiliioaguirre/Unblock/stargazers)
[![Contributors](https://shieldcn.dev/github/contributors/emiliioaguirre/Unblock.svg?variant=secondary)](https://github.com/emiliioaguirre/Unblock/graphs/contributors)
[![Last commit](https://shieldcn.dev/github/last-commit/emiliioaguirre/Unblock.svg?variant=secondary)](https://github.com/emiliioaguirre/Unblock/commits)
[![Latest release](https://shieldcn.dev/github/release/emiliioaguirre/Unblock.svg?variant=secondary)](https://github.com/emiliioaguirre/Unblock/releases/latest)

[Open Unblock](https://unblock.emilioaguirre.dev) · [iPhone and iPad](https://github.com/TwitchUnblock/TwitchUnblock) · [Android](https://github.com/TwitchUnblock/TwitchUnblock-Android) · [TV](#tv) · [Docker](#self-hosting) · [Documentation](DOCUMENTATION.md)

</div>

## Features

<p align="center">
  <img src=".github/images/channel.webp" width="49%" alt="A channel page: the live, the channel’s description and the chat">
  <img src=".github/images/multi-live.webp" width="49%" alt="Four lives from Twitch and Kick playing side by side">
  <img src=".github/images/browse.webp" width="49%" alt="Categories from Twitch and Kick, the most watched first">
  <img src=".github/images/category.webp" width="49%" alt="The lives of a category">
  <img src=".github/images/kick-channel.webp" width="49%" alt="A Kick live with its chat">
  <img src=".github/images/following.webp" width="49%" alt="Following: live channels from both sites and followed categories">
  <img src=".github/images/search.webp" width="49%" alt="The search, with channels and categories from both sites">
  <img src=".github/images/mini-player.webp" width="49%" alt="A live playing in the corner over the Browse page">
  <img src=".github/images/clips.webp" width="49%" alt="The clips of a channel, the most watched first">
  <img src=".github/images/settings.webp" width="49%" alt="The settings menu open over the home page">
  <img src=".github/images/light.webp" width="49%" alt="The home page in the light theme">
  <img src=".github/images/green.webp" width="49%" alt="A live and its chat in a black and green theme">
</p>

<p align="center">
  <img src=".github/images/phone-home.webp" width="24%" alt="The home page on a phone">
  <img src=".github/images/phone-browse.webp" width="24%" alt="Categories on a phone">
  <img src=".github/images/phone-following.webp" width="24%" alt="Followed channels on a phone">
  <img src=".github/images/phone-channel.webp" width="24%" alt="A channel and its chat on a phone">
</p>

<p align="center">
  <a href="DOCUMENTATION.md#features"><b>See more features</b></a>
</p>

## Unblock Connect

A website can't use your twitch.tv session or control Kick's player. This small browser extension lets the site do both, and your session never leaves it.

<p align="center">
  <img src=".github/images/extension.webp" width="700" alt="The extension window, in purple on a Twitch page, in green on a Kick live and in red on a YouTube live">
</p>

<p align="center">
  <a href="https://github.com/emiliioaguirre/Unblock/releases/latest"><img src="https://shieldcn.dev/badge/Chrome-4285f4.svg?logo=googlechrome" alt="Chrome"></a>
  <a href="https://github.com/emiliioaguirre/Unblock/releases/latest"><img src="https://shieldcn.dev/badge/Edge-0078d7.svg?logo=ri:FaEdge" alt="Edge"></a>
  <a href="https://github.com/emiliioaguirre/Unblock/releases/latest"><img src="https://shieldcn.dev/badge/Brave-fb542b.svg?logo=brave" alt="Brave"></a>
</p>

<p align="center">
  <a href="extension/INSTALL.md">Install guide</a> · <a href="extension/README.md">More about it</a> · <a href="extension/PRIVACY.md">Privacy</a>
</p>

## TV

An app made for the remote: Twitch and Kick, search, categories, and a full-screen player with the chat. You sign in to Twitch with a code.

<p align="center">
  <img src=".github/images/tv-home.webp" width="49%" alt="The TV app: a large picture of the live chosen, over the followed channels of Twitch and Kick">
  <img src=".github/images/tv-player.webp" width="49%" alt="A Twitch live on the TV, with its chat">
  <img src=".github/images/tv-search.webp" width="49%" alt="The search on the TV, with its keyboard in the middle">
  <img src=".github/images/tv-channel.webp" width="49%" alt="A channel on the TV, with its past broadcasts">
</p>

| Your TV | How to get it |
|---|---|
| Any TV with a recent browser | Open `unblock.emilioaguirre.dev/tv/` in it. Nothing to install |
| LG, from 2021 | Use the browser, or [install the package](docs/tv.md#install-on-an-lg-tv) |
| Samsung, from 2022 | Use the browser, or [build and sign the app](docs/tv.md#install-on-a-samsung-tv) |
| Android TV, Google TV, Fire TV | Install the [Android app](https://github.com/TwitchUnblock/TwitchUnblock-Android/releases/latest) |

## Self-hosting

Your own Unblock, on your computer or server. You need [Docker](https://docs.docker.com/get-started/get-docker/).

### Start it

```bash
mkdir unblock && cd unblock
curl -O https://raw.githubusercontent.com/emiliioaguirre/Unblock/main/docker-compose.yml
docker compose up -d
```

The first start builds the image, which takes a few minutes. Then open `http://localhost:8787`: the site, its server and its database run together.

### Update it

```bash
docker compose up -d --build
```

### Make it yours

These are optional. Change them in `docker-compose.yml`, then run `docker compose up -d` again.

| Setting | What it does |
|---|---|
| `PUBLIC_URL` | The address people open, such as `https://tv.example.com` |
| `TWITCH_CLIENT_ID` | Lets people log in with Twitch. Create an app in the [Twitch console](https://dev.twitch.tv/console) with your address and a final `/` as its redirect URL |

<p align="center">
  <a href="docs/self-hosting.md">All settings and common problems</a>
</p>

## Documentation

| For | Guides |
|---|---|
| **Use it** | [Features](DOCUMENTATION.md#features) · [Settings](DOCUMENTATION.md#settings) · [What we count](DOCUMENTATION.md#usage-count) |
| **Host it** | [Self-hosting](docs/self-hosting.md) · [Video relay](docs/relay.md) · [Server](docs/server.md) |
| **Work on it** | [Architecture](docs/architecture.md) · [Development](docs/development.md) · [Conventions](docs/conventions.md) · [TVs](docs/tv.md) |

## Contributing

Found a bug or have an idea? Open **Report a bug or suggest an idea** in the profile menu.

To send code or a translation, follow the [contributing guide](CONTRIBUTING.md). The [code of conduct](CODE_OF_CONDUCT.md) applies to everyone.

## Credits

<div align="center">

<a href="https://github.com/emiliioaguirre/Unblock/graphs/contributors"><img src="https://contrib.rocks/image?repo=emiliioaguirre/Unblock" alt="Everyone who has contributed"></a>

**Built with** [hls.js](https://github.com/video-dev/hls.js), [React](https://react.dev), [Tailwind CSS](https://tailwindcss.com) and [Vite](https://vite.dev)<br>
**Emotes and chat history** from [BetterTTV](https://betterttv.com), [FrankerFaceZ](https://www.frankerfacez.com), [7TV](https://7tv.app) and [recent-messages](https://recent-messages.robotty.de)<br>
**Icons and fonts** from [Keyline](https://keylineicons.com), [Lucide](https://lucide.dev), [Allo](https://allo.joshpuckett.me) and [Inter](https://rsms.me/inter/) · Badges by [shieldcn](https://shieldcn.dev)

<sub>Independent project, not affiliated with Twitch, Kick or YouTube.</sub>

</div>
