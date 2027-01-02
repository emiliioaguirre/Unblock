'use strict'

// login and settings stay on Twitch: the extension needs its session

;(() => {
  const SITE = 'https://unblock.emilioaguirre.dev'
  const CLIP_RESERVED = new Set(['embed', 'create', 'manager', 'login'])
  const CLIP_SLUG = /^[A-Za-z0-9_-]{4,100}$/
  const RESERVED = new Set([
    'activate',
    'bits',
    'broadcast',
    'checkout',
    'creatorcamp',
    'dashboard',
    'downloads',
    'drops',
    'email-verification',
    'embed',
    'event',
    'friends',
    'giftcard',
    'inventory',
    'jobs',
    'login',
    'logout',
    'manager',
    'messages',
    'moderator',
    'p',
    'partner',
    'passport',
    'payments',
    'popout',
    'prime',
    'products',
    'redeem',
    'search',
    'settings',
    'signup',
    'store',
    'subs',
    'subscriptions',
    'team',
    'turbo',
    'u',
    'user',
    'wallet',
  ])
  const KICK_RESERVED = new Set([
    'about',
    'api',
    'auth',
    'browse',
    'categories',
    'clips',
    'dashboard',
    'drops',
    'following',
    'help',
    'login',
    'logout',
    'messages',
    'moderator',
    'oauth',
    'popout',
    'register',
    'search',
    'settings',
    'signup',
    'store',
    'subscriptions',
    'transactions',
    'video',
    'videos',
    'wallet',
  ])
  const KICK_SLUG = /^[\w-]{1,60}$/
  const LOGIN = /^[a-zA-Z0-9_]{1,25}$/
  const SECTIONS = new Set(['', 'about', 'clips', 'schedule', 'videos'])

  function kickTarget(url) {
    const [a = '', b = '', ...rest] = url.pathname.split('/').filter(Boolean)
    const first = a.toLowerCase()
    // with a query it can be a step of the login
    if (!first) return url.search ? null : '/'
    if (first === 'category') return KICK_SLUG.test(b) && !rest.length ? '/directory/category/' + b + '?site=kick' : null
    // its rules and policies have names like community-guidelines
    if (b || !KICK_SLUG.test(a) || KICK_RESERVED.has(first) || /-(policy|guidelines|service)$/.test(first)) return null
    return '/kick/' + first
  }

  function youtubeTarget(url) {
    const [, slug] = /^\/(?:channel\/(?=UC))?(@[^/]{3,200}|UC[\w-]{22})\/live\/?$/.exec(url.pathname) || []
    return slug ? '/youtube/' + slug : null
  }

  function target(url) {
    if (url.hostname === 'clips.twitch.tv') {
      const parts = url.pathname.split('/').filter(Boolean)
      const slug = parts.length === 1 ? parts[0] : null
      return slug && CLIP_SLUG.test(slug) && !CLIP_RESERVED.has(slug.toLowerCase()) ? '/clip/' + encodeURIComponent(slug) : null
    }
    const [a = '', b = '', c = ''] = url.pathname.split('/').filter(Boolean)
    const first = a.toLowerCase()
    if (!first) return '/'
    if (first === 'videos') return /^\d{6,}$/.test(b) ? url.pathname : null
    if (first === 'directory') return url.pathname
    if (!LOGIN.test(a) || RESERVED.has(first)) return null
    const section = b.toLowerCase()
    if (section === 'clip' && c) return url.pathname
    return SECTIONS.has(section) ? url.pathname : null
  }

  try {
    if (window.top !== window) return
    const url = new URL(location.href)
    if (url.searchParams.get('tu') === '0') return
    if (document.referrer && new URL(document.referrer).origin === SITE) return
    if (/^(www\.)?kick\.com$/.test(url.hostname)) {
      const path = kickTarget(url)
      if (path) location.replace(SITE + path)
      return
    }
    if (/^(www|m)\.youtube\.com$/.test(url.hostname)) {
      const path = youtubeTarget(url)
      if (path) location.replace(SITE + path)
      return
    }
    const path = target(url)
    if (path) location.replace(SITE + path + url.search + url.hash)
  } catch (e) {}
})()
