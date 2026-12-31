/**
 * Syncs aria-invalid and polite error announcements with CSS :user-invalid
 * so screen readers never announce errors prematurely before user interaction.
 */
export function initAccessibleValidationSync(): () => void {
  if (typeof document === 'undefined') return () => undefined;

  const flagged = new WeakSet<Element>();
  const announced = new WeakSet<Element>();
  const announcer = document.createElement('div');
  announcer.setAttribute('aria-live', 'polite');
  announcer.className = 'visually-hidden';
  document.body.appendChild(announcer);
  let timer: ReturnType<typeof setTimeout> | undefined;

  const linkError = (el: HTMLElement, shown: boolean) => {
    const errorId = el.dataset.error;
    if (!errorId) return;
    const ids = (el.getAttribute('aria-describedby') || '')
      .split(/\s+/)
      .filter((id) => id && id !== errorId);
    if (shown) ids.push(errorId);
    if (ids.length > 0) el.setAttribute('aria-describedby', ids.join(' '));
    else el.removeAttribute('aria-describedby');
  };

  const sync = (target: EventTarget | null, announce = false) => {
    if (!(target instanceof HTMLElement)) return;
    if (!target.matches('input, select, textarea')) return;

    let isInvalid = false;
    try {
      isInvalid = target.matches(':user-invalid');
    } catch {
      return;
    }

    if (isInvalid) {
      if (announce && !announced.has(target)) {
        const errorId = target.dataset.error;
        const msg = errorId ? document.getElementById(errorId)?.textContent?.trim() : '';
        if (msg) {
          clearTimeout(timer);
          announcer.textContent = '';
          timer = setTimeout(() => {
            announcer.textContent = msg;
          }, 450);
          announced.add(target);
        }
      }
      target.setAttribute('aria-invalid', 'true');
      linkError(target, true);
      flagged.add(target);
    } else if (flagged.has(target) || target.getAttribute('aria-invalid') !== 'true') {
      target.setAttribute('aria-invalid', 'false');
      linkError(target, false);
      flagged.delete(target);
      announced.delete(target);
    }
  };

  const onBlur = (e: Event) => sync(e.target, true);
  const onChange = (e: Event) => sync(e.target, true);
  const onInput = (e: Event) => {
    if (e.target instanceof HTMLElement && e.target.hasAttribute('aria-invalid')) {
      sync(e.target, false);
    }
  };
  const onInvalid = (e: Event) => {
    if (e.target instanceof Element) announced.add(e.target);
    sync(e.target, false);
  };

  document.addEventListener('blur', onBlur, true);
  document.addEventListener('change', onChange, true);
  document.addEventListener('input', onInput);
  document.addEventListener('invalid', onInvalid, true);

  return () => {
    clearTimeout(timer);
    announcer.remove();
    document.removeEventListener('blur', onBlur, true);
    document.removeEventListener('change', onChange, true);
    document.removeEventListener('input', onInput);
    document.removeEventListener('invalid', onInvalid, true);
  };
}
