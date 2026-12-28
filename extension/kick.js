'use strict'

;(() => {
  const SITE = 'https://unblock.emilioaguirre.dev'
  // Kick stops at 720p outside its own site
  const MAX_HEIGHT = 720
  const METHODS = ['play', 'pause', 'setVolume', 'setMuted', 'setQuality', 'setAutoQualityMode', 'getQualities']

  if (window.parent === window) return

  let site = null
  let player = null
  let sent = ''
  const wanted = {}

  // Kick's player is not exposed, a React ref holds it
  function findPlayer() {
    const video = document.querySelector('video')
    const key = video && Object.keys(video).find((k) => k.startsWith('__reactFiber'))
    for (let node = key && video[key]; node; node = node.return) {
      for (let hook = node.memoizedState, n = 0; hook && n < 60; hook = hook.next, n++) {
        const value = hook.memoizedState && hook.memoizedState.current
        if (value && METHODS.every((m) => typeof value[m] === 'function')) return value
      }
    }
    return null
  }

  const qualities = () => player.getQualities().filter((q) => q.height <= MAX_HEIGHT)

  function apply() {
    if (typeof wanted.volume === 'number' && Math.abs(player.getVolume() - wanted.volume) > 0.01) player.setVolume(wanted.volume)
    if (typeof wanted.muted === 'boolean' && player.isMuted() !== wanted.muted) player.setMuted(wanted.muted)
    applyQuality()
  }

  // after a pause Kick goes back to Auto
  function applyQuality() {
    if (!wanted.quality) return
    const found = qualities().find((q) => q.name === wanted.quality)
    if (found && (player.isAutoQualityMode() || (player.getQuality() || {}).name !== found.name)) player.setQuality(found)
  }

  function report(force) {
    const state = {
      paused: player.isPaused(),
      buffering: player.getState() === 'Buffering',
      muted: player.isMuted(),
      volume: Math.round(player.getVolume() * 100) / 100,
      auto: player.isAutoQualityMode(),
      quality: (player.getQuality() || {}).name || '',
      qualities: qualities().map((q) => q.name),
    }
    const next = JSON.stringify(state)
    if (!force && next === sent) return
    sent = next
    window.parent.postMessage({ tuKick: 1, state }, site)
  }

  const COMMANDS = {
    paused: (value) => (value ? player.pause() : player.play()),
    muted: (value) => {
      wanted.muted = Boolean(value)
      apply()
    },
    volume: (value) => {
      wanted.volume = Math.min(1, Math.max(0, Number(value) || 0))
      apply()
    },
    quality: (value) => {
      const found = qualities().find((q) => q.name === value)
      wanted.quality = found ? found.name : null
      if (found) applyQuality()
      else player.setAutoQualityMode(true)
    },
  }

  function takeOver() {
    const style = document.createElement('style')
    style.textContent = 'div:has(> video) > :not(video) { display: none !important; }'
    document.head.append(style)
    setInterval(() => {
      player = findPlayer() || player
      if (!player.isPaused()) applyQuality()
      report(false)
    }, 250)
    window.addEventListener('resize', () => setTimeout(apply, 50))
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || event.origin !== SITE) return
    const m = event.data
    if (!m || m.tuKick !== 1) return
    player = player || findPlayer()
    if (!player) return
    if (!site) {
      site = event.origin
      takeOver()
    }
    if (Object.prototype.hasOwnProperty.call(COMMANDS, m.cmd)) COMMANDS[m.cmd](m.value)
    report(m.cmd === 'hello')
  })
})()
