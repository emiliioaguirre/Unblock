import { workerJson } from '../api.js'
import { t } from '../i18n.js'
import { esc, toast } from '../util.js'
import { linkifyHtml } from './message.js'

const ICONS = {
  Moobot: 'https://static-cdn.jtvnw.net/jtv_user_pictures/663db70b-80e7-424b-a54f-ed88f7ac9355-profile_image-50x50.png',
  Nightbot: 'https://static-cdn.jtvnw.net/jtv_user_pictures/nightbot-profile_image-2345338c09b4d468-50x50.png',
  StreamElements: 'https://static-cdn.jtvnw.net/jtv_user_pictures/streamelements-profile_image-a89b9d61499d365f-50x50.png',
  Fossabot: 'https://static-cdn.jtvnw.net/jtv_user_pictures/719a0ffa-6c86-4321-83f1-44990fd644bc-profile_image-50x50.png',
}

async function json(url, headers) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 10_000)
  try {
    const res = await fetch(url, { headers, signal: ctrl.signal })
    if (!res.ok) return res.status === 429 || res.status >= 500 ? undefined : null
    return await res.json()
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
  }
}

const bang = (n) => (String(n).trim().startsWith('!') ? String(n).trim() : `!${String(n).trim()}`)

async function nightbot(ch) {
  const chan = await json(`https://api.nightbot.tv/1/channels/t/${ch}`)
  const id = chan?.channel?._id
  if (!id) return chan === undefined ? undefined : []
  const res = await json('https://api.nightbot.tv/1/commands', { 'Nightbot-Channel': id })
  if (res === undefined) return undefined
  return (res?.commands ?? []).map((c) => ({ name: String(c.name ?? ''), response: String(c.message ?? '') })).filter((c) => c.name)
}

async function streamElements(ch) {
  const chan = await json(`https://api.streamelements.com/kappa/v2/channels/${ch}`)
  const id = chan?._id
  if (!id) return chan === undefined ? undefined : []
  const list = await json(`https://api.streamelements.com/kappa/v2/bot/commands/${id}/public`)
  if (list === undefined) return undefined
  return (Array.isArray(list) ? list : [])
    .filter((c) => c.command && c.enabled !== false && c.hidden !== true)
    .map((c) => ({ name: bang(c.command), response: String(c.reply ?? '') }))
}

async function fossabot(ch) {
  const chan = await json(`https://api.fossabot.com/v2/cached/channels/by-slug/${ch}`)
  const id = chan?.channel?.id
  if (!id) return chan === undefined ? undefined : []
  const res = await json(`https://api.fossabot.com/v2/cached/channels/${id}/commands`)
  if (res === undefined) return undefined
  return (res?.commands ?? [])
    .filter((c) => c.name && c.enabled_online !== false)
    .map((c) => ({ name: bang(c.name), response: String(c.response ?? '') }))
}

// Moobot refuses browser calls (cors), so it goes through the Worker
async function moobot(ch) {
  try {
    const res = await workerJson(`/api/bot-commands/moobot?channel=${ch}`, { timeout: 10_000 })
    return res?.unavailable ? undefined : (res?.commands ?? [])
  } catch {
    return undefined
  }
}

const cache = new Map()
const pending = new Map()

export function fetchBotCommands(channel) {
  const ch = encodeURIComponent(String(channel).toLowerCase())
  const hit = cache.get(ch)
  if (hit && Date.now() - hit.at < 10 * 60_000) return Promise.resolve(hit.result)
  let run = pending.get(ch)
  if (!run) {
    run = (async () => {
      const all = await Promise.all([nightbot(ch), streamElements(ch), fossabot(ch), moobot(ch)])
      const bots = [
        ['Nightbot', all[0]],
        ['StreamElements', all[1]],
        ['Fossabot', all[2]],
        ['Moobot', all[3]],
      ]
      const sets = bots
        .filter(([, cmds]) => cmds?.length)
        .map(([bot, cmds]) => ({ bot, icon: ICONS[bot], commands: cmds.sort((a, b) => a.name.localeCompare(b.name)) }))
      const result = { sets, failed: bots.filter(([, cmds]) => cmds === undefined).map(([bot]) => bot) }
      if (!result.failed.length) cache.set(ch, { at: Date.now(), result })
      return result
    })().finally(() => pending.delete(ch))
    pending.set(ch, run)
  }
  return run
}

export async function showBotCommands(box, channel, { onPick, alive = () => true }) {
  box.insertAdjacentHTML(
    'beforeend',
    `<input class="bot-cmds-filter" type="search" autocomplete="off" placeholder="${esc(t('bot_commands_filter'))}">
    <div class="bot-cmds-list"><p class="muted small">${esc(t('loading'))}</p></div>`,
  )
  const filter = box.querySelector('.bot-cmds-filter')
  const list = box.querySelector('.bot-cmds-list')
  let sets = [],
    failed = []
  try {
    ;({ sets, failed } = await fetchBotCommands(channel))
  } catch {
    if (list.isConnected && alive()) list.innerHTML = `<p class="muted small">${esc(t('err_loading'))}</p>`
    return
  }
  if (!list.isConnected || !alive()) return
  const missing = failed.length ? `<p class="muted small">${esc(t('bot_commands_failed', { b: failed.join(', ') }))}</p>` : ''
  const render = (q = '') => {
    q = q.trim().toLowerCase()
    const shown = sets
      .map((s) => ({
        ...s,
        commands: q
          ? s.commands.filter(
              (c) =>
                String(c?.name ?? '')
                  .toLowerCase()
                  .includes(q) ||
                String(c?.response ?? '')
                  .toLowerCase()
                  .includes(q),
            )
          : s.commands,
      }))
      .filter((s) => s.commands.length)
    list.innerHTML = !sets.length
      ? missing || `<p class="muted small">${esc(t('bot_commands_none'))}</p>`
      : !shown.length
        ? `<p class="muted small">${esc(t('no_result'))}</p>` + missing
        : shown
            .map(
              (s) => `<section><h4><img src="${esc(s.icon)}" alt="">${esc(s.bot)} <span class="muted">${s.commands.length}</span></h4>
          ${s.commands.map((c) => `<div class="bot-cmd" role="button" tabindex="0" data-cmd="${esc(c.name)}"><code>${esc(c.name)}</code>${c.response ? `<span>${linkifyHtml(c.response)}</span>` : ''}</div>`).join('')}</section>`,
            )
            .join('') + missing
  }
  render(filter.value)
  filter.oninput = () => render(filter.value)
  list.onkeydown = (e) => {
    if (e.key === 'Enter' && e.target.matches('[data-cmd]')) e.target.click()
  }
  list.onclick = (e) => {
    if (e.target.closest('a')) return
    const b = e.target.closest('[data-cmd]')
    if (b) onPick(b.dataset.cmd, b)
  }
}

export async function copyBotCommand(name, el) {
  try {
    await navigator.clipboard.writeText(name)
    el.classList.add('copied')
    clearTimeout(el.copyTimer)
    el.copyTimer = setTimeout(() => el.classList.remove('copied'), 1500)
  } catch {
    toast(t('errlog_copy_failed'), 'error')
  }
}
