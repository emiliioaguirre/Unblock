import { kickLogin } from '../kick'
import type { Site } from '../site'
import { youtubeLogin } from '../youtube'
import { Mention } from './Mention'

// not the @ of an email, nor half of a name with other letters
const MENTION = /(?<![\p{Script=Latin}\p{Script=Cyrillic}\p{N}_.])@([a-z0-9_]{3,25})(?![\p{Script=Latin}\p{N}_])/giu

const loginOn: Record<Site, (name: string) => string> = {
  twitch: (name) => name,
  kick: (name) => kickLogin(name.replaceAll('_', '-')),
  youtube: (name) => youtubeLogin(`@${name}`),
}

/** the @names of a title open their channel, on the same site */
export function TitleText({ text, site = 'twitch' }: { text: string; site?: Site }) {
  // split leaves each name at the odd places
  return text.split(MENTION).map((part, i) => {
    if (i % 2 === 0) return part
    const login = part.toLowerCase()
    return <Mention key={`${i}:${login}`} login={loginOn[site](login)} name={part} />
  })
}
