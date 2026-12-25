import {
    listAccounts,
    signIn,
    signUp
} from '../storage/authStore.js';
import {
    getV6MigrationState,
    hasLegacyV6Data
} from '../storage/localStore.js';
import {
    handleModalFocusTrap,
    restoreFocusSafely
} from './focusTrap.js';

export function initAuthModal({
    doc = document,
    win = typeof window !== 'undefined' ? window : null,
    storage = globalThis.localStorage,
    cryptoImpl = globalThis.crypto,
    toast = null,
    onAuthenticated = null
} = {}) {
    const get = (id) => doc.getElementById(id);

    const modal = get('auth-modal');
    const titleEl = get('auth-modal-title');
    const closeBtn = get('close-auth-modal-btn');
    const subtitleEl = get('auth-modal-subtitle');
    const migrationNote = get('auth-migration-note');
    const errorEl = get('auth-error-msg');

    const tabSignIn = get('auth-tab-signin');
    const tabSignUp = get('auth-tab-signup');
    const signInForm = get('auth-signin-form');
    const signUpForm = get('auth-signup-form');

    const signInEmail = get('auth-signin-email');
    const signInPassword = get('auth-signin-password');
    const signInSubmit = get('auth-signin-submit');
    const quickAccountsSection = get('auth-quick-accounts');
    const quickAccountsList = get('auth-quick-accounts-list');

    const signUpUsername = get('auth-signup-username');
    const signUpEmail = get('auth-signup-email');
    const signUpPassword = get('auth-signup-password');
    const signUpConfirm = get('auth-signup-confirm');
    const signUpSubmit = get('auth-signup-submit');

    let activeTab = 'signin';
    let locked = false;
    let isSubmitting = false;
    let lastFocusedElement = null;

    function isModalOpen() {
        return Boolean(modal && !modal.classList.contains('hidden'));
    }

    function clearError() {
        if (errorEl) {
            errorEl.textContent = '';
            errorEl.classList.add('hidden');
        }
    }

    function showError(message) {
        if (errorEl) {
            errorEl.textContent = message;
            errorEl.classList.remove('hidden');
        }
    }

    function clearPasswordFields() {
        if (signInPassword) signInPassword.value = '';
        if (signUpPassword) signUpPassword.value = '';
        if (signUpConfirm) signUpConfirm.value = '';
    }

    function renderMigrationNotice() {
        if (!migrationNote) return;
        const showNotice = hasLegacyV6Data(storage) && !getV6MigrationState(storage);
        migrationNote.classList.toggle('hidden', !showNotice);
    }

    function renderQuickAccounts() {
        if (!quickAccountsSection || !quickAccountsList) return;
        const accounts = listAccounts(storage);
        quickAccountsList.textContent = '';

        if (accounts.length === 0) {
            quickAccountsSection.classList.add('hidden');
            return;
        }

        quickAccountsSection.classList.remove('hidden');
        accounts.forEach((account) => {
            const btn = doc.createElement('button');
            btn.type = 'button';
            btn.className = 'auth-account-chip';
            btn.setAttribute('aria-label', `Select account ${account.username} (${account.email})`);

            const avatarBadge = doc.createElement('span');
            avatarBadge.className = 'auth-chip-avatar';
            avatarBadge.setAttribute('aria-hidden', 'true');
            const initials = account.username
                .trim()
                .split(/\s+/)
                .filter(Boolean)
                .map((p) => p[0])
                .join('')
                .slice(0, 2)
                .toUpperCase();
            avatarBadge.textContent = initials || 'U';

            const metaWrap = doc.createElement('span');
            metaWrap.className = 'auth-chip-meta';

            const nameSpan = doc.createElement('span');
            nameSpan.className = 'auth-chip-name';
            nameSpan.textContent = account.username;

            const emailSpan = doc.createElement('span');
            emailSpan.className = 'auth-chip-email';
            emailSpan.textContent = account.email;

            metaWrap.appendChild(nameSpan);
            metaWrap.appendChild(emailSpan);

            btn.appendChild(avatarBadge);
            btn.appendChild(metaWrap);

            btn.addEventListener('click', () => {
                if (signInEmail) signInEmail.value = account.email;
                clearError();
                if (signInPassword) {
                    signInPassword.value = '';
                    signInPassword.focus();
                }
            });

            quickAccountsList.appendChild(btn);
        });
    }

    function setTab(nextTab) {
        activeTab = nextTab === 'signup' ? 'signup' : 'signin';
        clearError();

        const isSignIn = activeTab === 'signin';
        if (tabSignIn) {
            tabSignIn.classList.toggle('active', isSignIn);
            tabSignIn.setAttribute('aria-selected', String(isSignIn));
        }
        if (tabSignUp) {
            tabSignUp.classList.toggle('active', !isSignIn);
            tabSignUp.setAttribute('aria-selected', String(!isSignIn));
        }
        if (signInForm) signInForm.classList.toggle('hidden', !isSignIn);
        if (signUpForm) signUpForm.classList.toggle('hidden', isSignIn);

        if (titleEl) {
            titleEl.textContent = isSignIn ? 'Sign In' : 'Create Account';
        }
        if (subtitleEl) {
            subtitleEl.textContent = isSignIn
                ? 'Sign in to access your private tasks and voice drafts.'
                : 'Create a local account protected with Web Crypto PBKDF2.';
        }

        if (isModalOpen()) {
            if (isSignIn && signInEmail) signInEmail.focus();
            else if (!isSignIn && signUpUsername) signUpUsername.focus();
        }
    }

    function openModal({ locked: nextLocked = false, initialTab } = {}) {
        if (!modal) return;
        if (!isModalOpen()) {
            lastFocusedElement = doc.activeElement || null;
        }
        locked = Boolean(nextLocked);
        clearError();
        clearPasswordFields();
        renderMigrationNotice();
        renderQuickAccounts();

        if (closeBtn) {
            closeBtn.classList.toggle('hidden', locked);
        }

        modal.classList.remove('hidden');

        const accounts = listAccounts(storage);
        const targetTab = initialTab || (accounts.length > 0 ? 'signin' : 'signup');
        setTab(targetTab);
    }

    function closeModal({ force = false } = {}) {
        if (!modal) return;
        if (locked && !force) return;

        locked = false;
        clearError();
        clearPasswordFields();
        modal.classList.add('hidden');
        restoreFocusSafely(lastFocusedElement);
        lastFocusedElement = null;
    }

    async function handleSignInSubmit(e) {
        e.preventDefault();
        if (isSubmitting) return;
        clearError();

        const email = signInEmail ? signInEmail.value : '';
        const password = signInPassword ? signInPassword.value : '';

        isSubmitting = true;
        if (signInSubmit) {
            signInSubmit.disabled = true;
            signInSubmit.textContent = 'Signing In...';
        }

        try {
            const result = await signIn({ email, password }, { storage, cryptoImpl });
            clearPasswordFields();
            if (!result.ok) {
                showError(result.error || 'Sign in failed.');
                if (signInPassword) signInPassword.focus();
                return;
            }

            closeModal({ force: true });
            if (typeof onAuthenticated === 'function') {
                await onAuthenticated(result.session, { isNewSignUp: false });
            }
            toast?.show(`Welcome back, ${result.session.username}`, 'success');
        } finally {
            isSubmitting = false;
            if (signInSubmit) {
                signInSubmit.disabled = false;
                signInSubmit.textContent = 'Sign In';
            }
        }
    }

    async function handleSignUpSubmit(e) {
        e.preventDefault();
        if (isSubmitting) return;
        clearError();

        const username = signUpUsername ? signUpUsername.value : '';
        const email = signUpEmail ? signUpEmail.value : '';
        const password = signUpPassword ? signUpPassword.value : '';
        const confirm = signUpConfirm ? signUpConfirm.value : '';

        if (password !== confirm) {
            showError('Passwords do not match.');
            if (signUpConfirm) {
                signUpConfirm.value = '';
                signUpConfirm.focus();
            }
            return;
        }

        isSubmitting = true;
        if (signUpSubmit) {
            signUpSubmit.disabled = true;
            signUpSubmit.textContent = 'Creating Account...';
        }

        try {
            const result = await signUp({ username, email, password }, { storage, cryptoImpl });
            clearPasswordFields();
            if (!result.ok) {
                showError(result.error || 'Could not create account.');
                return;
            }

            if (signUpForm) signUpForm.reset();
            closeModal({ force: true });
            if (typeof onAuthenticated === 'function') {
                await onAuthenticated(result.session, { isNewSignUp: true });
            }
            toast?.show(`Account created for ${result.session.username}`, 'success');
        } finally {
            isSubmitting = false;
            if (signUpSubmit) {
                signUpSubmit.disabled = false;
                signUpSubmit.textContent = 'Create Account';
            }
        }
    }

    function onDocumentKeydown(e) {
        if (!isModalOpen()) return;
        if (e.key === 'Escape') {
            if (!locked) {
                closeModal();
            }
            return;
        }
        handleModalFocusTrap(modal, e, doc);
    }

    function dispose() {
        doc.removeEventListener('keydown', onDocumentKeydown);
        if (win && typeof win.removeEventListener === 'function') {
            win.removeEventListener('pagehide', dispose);
        }
    }

    if (closeBtn) {
        closeBtn.addEventListener('click', () => closeModal());
    }
    if (modal) {
        modal.addEventListener('click', (e) => {
            if (e.target === modal && !locked) {
                closeModal();
            }
        });
        doc.addEventListener('keydown', onDocumentKeydown);
    }
    if (tabSignIn) {
        tabSignIn.addEventListener('click', () => setTab('signin'));
    }
    if (tabSignUp) {
        tabSignUp.addEventListener('click', () => setTab('signup'));
    }
    if (signInForm) {
        signInForm.addEventListener('submit', handleSignInSubmit);
    }
    if (signUpForm) {
        signUpForm.addEventListener('submit', handleSignUpSubmit);
    }
    if (win && typeof win.addEventListener === 'function') {
        win.addEventListener('pagehide', dispose);
    }

    return {
        openModal,
        closeModal,
        setTab,
        isOpen: isModalOpen,
        dispose
    };
}
