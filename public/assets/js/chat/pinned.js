import { gql } from '../api.js'
import { readableColor, tokenizeSegment } from './message.js'
import { twitchEmote } from './emotes.js'

const QUERY = `query($l: String!) {
  channel(name: $l) {
    pinnedChatMessages(first: 1) {
      edges { node {
        id startsAt endsAt
        pinnedBy { login displayName }
        pinnedMessage {
          id
          content { text fragments { text content { __typename ... on Emote { id } } } }
          sender {
            login displayName chatColor
            displayBadges(channelLogin: $l) { setID version imageURL(size: DOUBLE) }
          }
        }
      } }
    }
  }
}`

// throws when Twitch gives no list: an error doesn't mean nothing is pinned
export async function fetchPinned(login, channelId) {
  const data = await gql(QUERY, { l: login })
  const edges = data?.channel?.pinnedChatMessages?.edges
  if (!Array.isArray(edges)) throw new Error('pinned')
  const node = edges[0]?.node
  const msg = node?.pinnedMessage
  if (!node || !msg) return null
  if (node.endsAt && Date.parse(node.endsAt) < Date.now()) return null

  const tokens = []
  for (const f of msg.content?.fragments ?? []) {
    if (f?.content?.__typename === 'Emote' && f.content.id) {
      tokens.push({ kind: 'emote', emote: twitchEmote(f.content.id, String(f.text ?? '').trim()) })
    } else if (f?.text) {
      tokens.push(...tokenizeSegment(String(f.text), undefined, null, channelId))
    }
  }
  if (!tokens.length && msg.content?.text) tokens.push(...tokenizeSegment(msg.content.text, undefined, null, channelId))

  const login_ = msg.sender?.login ?? ''
  const time = (iso) => {
    const t = Date.parse(iso ?? '')
    return Number.isFinite(t) ? t : null
  }
  return {
    id: node.id,
    tokens,
    sender: msg.sender?.displayName || login_,
    login: login_,
    color: readableColor(msg.sender?.chatColor) ?? '#bf94ff',
    badges: (msg.sender?.displayBadges ?? [])
      .filter((b) => b?.imageURL && /^https:\/\//.test(b.imageURL))
      .map((b) => ({ set: String(b.setID ?? ''), version: String(b.version ?? ''), url: b.imageURL })),
    pinnedBy: node.pinnedBy?.login && node.pinnedBy.login !== login_ ? (node.pinnedBy.displayName ?? '') : '',
    startsAt: time(node.startsAt),
    endsAt: time(node.endsAt),
  }
}
