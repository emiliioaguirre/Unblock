// sw.js may still show the previous page once on a slow network, this opens the new one
try {
  if (!sessionStorage.getItem('tu_upgraded')) {
    sessionStorage.setItem('tu_upgraded', '1')
    fetch('/').then(
      () => location.reload(),
      () => {},
    )
  }
} catch {}
