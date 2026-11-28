(async () => {
  const ticket = new URLSearchParams(location.hash.slice(1)).get('ticket');
  history.replaceState(null, '', '/auth/cloud/complete');
  try {
    if (!ticket) throw new Error();
    const response = await fetch('/auth/cloud/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket }),
    });
    if (!response.ok) throw new Error();
    let destination = '/';
    try {
      const saved = sessionStorage.getItem('sentori_return_to');
      sessionStorage.removeItem('sentori_return_to');
      if (saved?.startsWith('/issues/')) {
        const target = new URL(saved, location.origin);
        if (target.origin === location.origin && /^\/issues\/[a-f0-9-]+$/i.test(target.pathname)) {
          destination = target.href;
        }
      }
    } catch { /* Storage can be unavailable in a private browsing session. */ }
    location.replace(destination);
  } catch {
    const status = document.getElementById('status');
    status.textContent = 'Sign-in expired. ';
    const retry = document.createElement('a');
    retry.href = '/auth/cloud/start';
    retry.textContent = 'Try again';
    status.append(retry);
  }
})();
