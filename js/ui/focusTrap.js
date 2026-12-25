const FOCUSABLE_SELECTOR = [
    'button:not([disabled])',
    'a[href]',
    'input:not([disabled]):not([type="hidden"])',
    'textarea:not([disabled])',
    'select:not([disabled])',
    '[tabindex]:not([tabindex="-1"])'
].join(', ');

function isVisibleElement(el) {
    if (!el) return false;
    if (el.classList && el.classList.contains('hidden')) return false;
    if (typeof el.closest === 'function' && el.closest('.hidden')) return false;
    if (el.classList && el.classList.contains('hidden-input')) return false;
    return true;
}

export function getFocusableElements(container) {
    if (!container || typeof container.querySelectorAll !== 'function') return [];
    return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter(isVisibleElement);
}

/**
 * Trap Tab / Shift+Tab keyboard focus inside an open modal dialog.
 */
export function handleModalFocusTrap(modalEl, event, doc = document) {
    if (!modalEl || !event || event.key !== 'Tab') return;

    const focusable = getFocusableElements(modalEl);
    if (focusable.length === 0) {
        event.preventDefault();
        return;
    }

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = doc.activeElement;

    if (event.shiftKey) {
        if (active === first || !modalEl.contains(active)) {
            event.preventDefault();
            last.focus();
        }
    } else if (active === last || !modalEl.contains(active)) {
        event.preventDefault();
        first.focus();
    }
}

export function restoreFocusSafely(element, fallbackElement = null) {
    const target =
        element && typeof element.focus === 'function' && element.isConnected !== false
            ? element
            : fallbackElement && typeof fallbackElement.focus === 'function'
                ? fallbackElement
                : null;
    if (target) {
        target.focus();
    }
}
