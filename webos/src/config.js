// the only client that can sign in with a code, and Helix wants the same one with its tokens
window.TU_CONFIG = Object.assign(
  {},
  window.TU_CONFIG,
  {
    twitchClientId: '1e68ku2ehgzy5cy0di3xvfy82sxpf6',
  },
  /^https?:$/.test(location.protocol) ? { tokenKey: 'tu_tv_token' } : {},
)
