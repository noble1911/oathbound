// What kind of device the game runs on: a phone gets the compact layout (body.compact) and plans on the 2D board by
// default. A phone is a touch screen (coarse pointer) whose short side is at most 600 CSS px; a tablet keeps the
// desktop layout (touch still works there). `?compact=1` / `?compact=0` force it either way (tests, desk checks).

/** Is this a phone-sized touch screen (or forced with ?compact=1)? */
export function isPhone(): boolean {
  const m = /[?&]compact=([01])\b/.exec(location.search);
  if (m) return m[1] === '1';
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  return coarse && Math.min(innerWidth, innerHeight) <= 600;
}

/**
 * Keep body.compact (phone layout), body.portrait and --vh (1% of the visible height, which on phones is smaller
 * than 100vh while the browser bar shows) up to date. Called once at boot.
 */
export function watchDevice(): void {
  const apply = (): void => {
    const b = document.body.classList;
    b.toggle('compact', isPhone());
    b.toggle('portrait', innerHeight > innerWidth);
    document.documentElement.style.setProperty('--vh', `${(window.visualViewport?.height ?? innerHeight) / 100}px`);
  };
  apply();
  addEventListener('resize', apply);
  addEventListener('orientationchange', apply);
  window.visualViewport?.addEventListener('resize', apply);
}
