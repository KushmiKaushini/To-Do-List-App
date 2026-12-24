export function createToastController(toastEl) {
    let toastTimer = null;

    function hide() {
        if (toastTimer) {
            clearTimeout(toastTimer);
            toastTimer = null;
        }
        if (toastEl) {
            toastEl.classList.add('hidden');
        }
    }

    function show(msg, type = 'success', options = {}) {
        if (!toastEl) return;
        const { duration = 3000, actionLabel = null, onAction = null, onDismiss = null } = options;

        toastEl.textContent = '';
        const msgSpan = document.createElement('span');
        msgSpan.textContent = msg;
        toastEl.appendChild(msgSpan);

        if (actionLabel && typeof onAction === 'function') {
            const actionBtn = document.createElement('button');
            actionBtn.type = 'button';
            actionBtn.className = 'toast-action-btn';
            actionBtn.textContent = actionLabel;
            actionBtn.addEventListener('click', () => {
                if (toastTimer) {
                    clearTimeout(toastTimer);
                    toastTimer = null;
                }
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

        if (toastTimer) clearTimeout(toastTimer);
        toastTimer = setTimeout(() => {
            toastEl.classList.add('hidden');
            toastTimer = null;
            if (typeof onDismiss === 'function') onDismiss();
        }, duration);
    }

    return { show, hide };
}
