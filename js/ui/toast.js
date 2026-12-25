export function createToastController(toastEl, { doc = document } = {}) {
    let toastTimer = null;
    let pendingOnDismiss = null;

    function flushPendingDismiss() {
        if (typeof pendingOnDismiss === 'function') {
            const cb = pendingOnDismiss;
            pendingOnDismiss = null;
            cb();
        }
    }

    function hide() {
        if (toastTimer) {
            clearTimeout(toastTimer);
            toastTimer = null;
        }
        if (toastEl) {
            toastEl.classList.add('hidden');
        }
        flushPendingDismiss();
    }

    function show(msg, type = 'success', options = {}) {
        if (!toastEl) return;
        const { duration = 3000, actionLabel = null, onAction = null, onDismiss = null } = options;

        if (toastTimer) {
            clearTimeout(toastTimer);
            toastTimer = null;
        }
        // Invoke any previous toast's onDismiss before replacing it (e.g. Undo cleanup)
        flushPendingDismiss();

        toastEl.textContent = '';
        const msgSpan = doc.createElement('span');
        msgSpan.textContent = msg;
        toastEl.appendChild(msgSpan);

        pendingOnDismiss = typeof onDismiss === 'function' ? onDismiss : null;

        if (actionLabel && typeof onAction === 'function') {
            const actionBtn = doc.createElement('button');
            actionBtn.type = 'button';
            actionBtn.className = 'toast-action-btn';
            actionBtn.textContent = actionLabel;
            actionBtn.addEventListener('click', () => {
                if (toastTimer) {
                    clearTimeout(toastTimer);
                    toastTimer = null;
                }
                pendingOnDismiss = null;
                onAction();
            });
            toastEl.appendChild(actionBtn);
        }

        toastEl.classList.remove('hidden', 'toast-success', 'toast-error');
        if (type === 'error') {
            toastEl.classList.add('toast-error');
        } else if (type === 'success') {
            toastEl.classList.add('toast-success');
        }

        toastTimer = setTimeout(() => {
            toastEl.classList.add('hidden');
            toastTimer = null;
            flushPendingDismiss();
        }, duration);
    }

    return { show, hide };
}
