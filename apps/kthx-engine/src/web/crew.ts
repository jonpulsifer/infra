export function isCrewHost(): boolean {
  return (
    typeof location !== 'undefined' &&
    location.origin === 'https://crew.kthx.dev'
  );
}

export function installCrew() {
  if (!isCrewHost()) return;
  document.title = 'Crew';
  document.querySelector('link[rel="icon"]')?.remove();
  for (const [rel, file] of [
    ['manifest', 'manifest.webmanifest'],
    ['icon', 'icon-192.png'],
    ['apple-touch-icon', 'icon-180.png'],
  ] as const) {
    const link = document.createElement('link');
    link.rel = rel;
    link.href = `/__crew/${file}`;
    document.head.append(link);
  }
  for (const [name, content] of Object.entries({
    'application-name': 'Crew',
    'mobile-web-app-capable': 'yes',
    'apple-mobile-web-app-capable': 'yes',
    'apple-mobile-web-app-title': 'Crew',
    'apple-mobile-web-app-status-bar-style': 'default',
    'theme-color': '#150b22',
  })) {
    const meta = document.createElement('meta');
    meta.name = name;
    meta.content = content;
    document.head.append(meta);
  }
  if ('serviceWorker' in navigator) {
    void navigator.serviceWorker
      .register('/crew-sw.js', { updateViaCache: 'none' })
      .catch(() => {
        console.warn('Crew offline page unavailable');
      });
  }
}

export function setCrewTheme(dark: boolean) {
  if (!isCrewHost()) return;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', dark ? '#150b22' : '#fbf8fe');
  document
    .querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')
    ?.setAttribute('content', dark ? 'black' : 'default');
}

export function onCrewResume(resume: () => void) {
  if (!isCrewHost()) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    clearTimeout(timer);
    if (document.visibilityState === 'visible') timer = setTimeout(resume, 100);
  };
  const restore = (event: PageTransitionEvent) => {
    if (event.persisted) schedule();
  };
  document.addEventListener('visibilitychange', schedule);
  window.addEventListener('pageshow', restore);
  window.addEventListener('online', schedule);
  return () => {
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', schedule);
    window.removeEventListener('pageshow', restore);
    window.removeEventListener('online', schedule);
  };
}
