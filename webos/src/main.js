// first: the site's modules need these

import './polyfills.js'
import { initLang } from '../../public/assets/js/i18n.js'
import { store } from '../../public/assets/js/store.js'
import { refreshSources } from '../../public/assets/js/api.js'
import { esc, icon } from '../../public/assets/js/util.js'
import { onAuthChange, restore, user } from './auth.js'
import { checkWebSession, onWebSessionChange, refuseIfOtherAccount } from './websession.js'
import { initNav } from './nav.js'
import { initPlatform } from './platform.js'
import { isKick, slugOf } from './kick.js'
import { kickWatchScreen } from './kickwatch.js'
import { back, current, initRouter, open, tabScreen } from './router.js'
import { actions } from './ui.js'
import { tt } from './strings.js'
import { watchScreen } from './watch.js'
import { homeScreen } from './screens/home.js'
import { searchScreen } from './screens/search.js'
import { settingsScreen } from './screens/settings.js'
import { categoryScreen } from './screens/category.js'
import { channelScreen } from './screens/channel.js'
import { kickChannelScreen } from './screens/kick-channel.js'
import { loginScreen } from './screens/login.js'
import { pairScreen } from './screens/pair.js'

initLang(store.prefs.lang)
document.documentElement.classList.add('tv-app')

const app = document.getElementById('app')
app.innerHTML = `<nav id="topbar" data-down-initial>
    <span class="brand"><img src="icon.png" alt="">Unblock</span>
    <button type="button" data-tab="home">${icon('compass', 26)}${esc(tt('tv_home'))}</button>
    <button type="button" data-tab="search">${icon('search', 26)}${esc(tt('tv_search'))}</button>
    <button type="button" data-tab="settings">${icon('settings', 26)}${esc(tt('tv_settings'))}</button>
    <span class="account"></span>
  </nav>
  <div id="screens"></div>`

function paintAccount() {
  const box = app.querySelector('#topbar .account')
  box.innerHTML = user
    ? `${user.avatar ? `<img src="${esc(user.avatar)}" alt="" onerror="this.remove()">` : ''}<span>${esc(user.name)}</span>`
    : ''
}

actions.back = () => back()
actions.playLive = (login) => open(isKick(login) ? kickWatchScreen(slugOf(login)) : watchScreen({ kind: 'live', login }))
actions.playVod = (id, preset) => open(watchScreen({ kind: 'vod', id: String(id), preset }))
actions.openCategory = (cat) => open(categoryScreen(cat))
actions.openLogin = () => open(loginScreen())
actions.openPair = () => open(pairScreen())
actions.openChannel = (login, { fromPlayer = false } = {}) => {
  if (fromPlayer && current()?.el.classList.contains('watch')) back()
  open(isKick(login) ? kickChannelScreen(slugOf(login)) : channelScreen(login))
}
actions.followsChanged = () => tabScreen('home')?.refreshFollowed?.()
actions.topChanged = () => tabScreen('home')?.markStale?.()

initNav()
initPlatform()
initRouter({ home: homeScreen, search: searchScreen, settings: settingsScreen })
paintAccount()
onAuthChange(() => {
  refuseIfOtherAccount()
  paintAccount()
  tabScreen('home')?.refreshFollowed?.()
})
restore().catch(() => {})
onWebSessionChange(() => tabScreen('home')?.refreshFollowed?.())
refuseIfOtherAccount()
checkWebSession().catch(() => {})
refreshSources()

document.getElementById('boot')?.remove()
window.__tuBooted = true
