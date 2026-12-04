/**
 * Runs `callback` once the page has loaded, painted, and the browser is idle
 * (or after `timeoutMs` without idle time), so non-essential UI stays out of
 * the first paint and the LCP window. Returns a cancel function.
 *
 * "Painted": the landing page's first frame waits for hydration, and the
 * first idle callback can run just before it. requestAnimationFrame then
 * setTimeout lands after the next frame is drawn, so the work starts after
 * the paint that Lighthouse counts as LCP.
 */
export function whenIdle(callback: () => void, timeoutMs = 4000): () => void {
  let cancelled = false;
  let frame: number | undefined;
  let idle: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = () => {
    if (!cancelled) callback();
  };
  const idleNow = () => {
    if (cancelled) return;
    if (typeof window.requestIdleCallback === "function") idle = window.requestIdleCallback(run, { timeout: timeoutMs });
    else timer = setTimeout(run, Math.min(timeoutMs, 1500));
  };
  const afterPaint = () => {
    if (typeof window.requestAnimationFrame === "function")
      frame = window.requestAnimationFrame(() => {
        timer = setTimeout(idleNow, 0);
      });
    else timer = setTimeout(idleNow, 0);
  };
  if (document.readyState === "complete") afterPaint();
  else window.addEventListener("load", afterPaint, { once: true });
  return () => {
    cancelled = true;
    window.removeEventListener("load", afterPaint);
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    if (idle !== undefined && typeof window.cancelIdleCallback === "function") window.cancelIdleCallback(idle);
    if (timer !== undefined) clearTimeout(timer);
  };
}
