import { createStore } from './state/store.js';
import { getActiveSession, listAccounts, signOut } from './storage/authStore.js';
import { createToastController } from './ui/toast.js';
import { initTasksView } from './ui/tasksView.js';
import { initProfileView } from './ui/profileView.js';
import { initVoiceModal } from './ui/voiceModal.js';
import { initAuthModal } from './ui/authModal.js';

function updateDate(dateDisplay) {
    if (!dateDisplay) return;
    const options = { weekday: 'long', day: 'numeric', month: 'short' };
    dateDisplay.textContent = new Date().toLocaleDateString('en-US', options);
}

function setupNavigation({ views, navItems, fabBtn, onProfileOpen }) {
    navItems.forEach((btn) => {
        btn.addEventListener('click', () => {
            const targetId = btn.getAttribute('data-target');
            const viewKey = targetId ? targetId.split('-')[0] : '';
            if (!views[viewKey]) return;

            navItems.forEach((n) => {
                n.classList.remove('active');
                n.removeAttribute('aria-current');
            });
            btn.classList.add('active');
            btn.setAttribute('aria-current', 'page');

            Object.values(views).forEach((v) => v && v.classList.remove('active', 'hidden'));
            views[viewKey].classList.add('active');

            if (targetId === 'profile-view') {
                onProfileOpen();
            }

            if (fabBtn) {
                if (targetId === 'todo-view') fabBtn.classList.add('show');
                else fabBtn.classList.remove('show');
            }
        });
    });
}

document.addEventListener('DOMContentLoaded', () => {
    try {
        const get = (id) => document.getElementById(id);

        const views = {
            todo: get('todo-view'),
            history: get('history-view'),
            profile: get('profile-view')
        };
        const headerAuthBtn = get('header-auth-btn');

        const store = createStore({ requireAuth: true });
        const toast = createToastController(get('toast'));
        const tasksView = initTasksView({ store, toast });

        let authModal;
        let voiceModal;

        function updateHeaderAuthButton(state = store.getState()) {
            if (!headerAuthBtn) return;
            if (state.accountId) {
                headerAuthBtn.textContent = 'Sign Out';
                headerAuthBtn.setAttribute('aria-label', 'Sign out of current account');
            } else {
                headerAuthBtn.textContent = 'Sign In';
                headerAuthBtn.setAttribute('aria-label', 'Sign in to an account');
            }
        }

        async function handleAuthenticatedSession(session) {
            if (voiceModal) {
                await voiceModal.resetForAccountChange({ recover: false });
            }
            const { migration } = store.setAccount(session, {
                defaultProfile: {
                    username: session.username,
                    email: session.email
                },
                runV6Migration: true
            });
            updateHeaderAuthButton();

            if (migration && migration.migrated) {
                toast.show(
                    `📦 Migrated ${migration.taskCount} existing ${migration.taskCount === 1 ? 'task' : 'tasks'} into your account`,
                    'info',
                    { duration: 4500 }
                );
            }

            if (voiceModal) {
                await voiceModal.resetForAccountChange({ recover: true });
            }
        }

        async function handleSignOut({ silent = false } = {}) {
            if (voiceModal) {
                await voiceModal.resetForAccountChange({ recover: false });
            }
            tasksView.closeModal();
            signOut();
            store.clearSession();
            updateHeaderAuthButton();

            const hasAccounts = listAccounts().length > 0;
            authModal.openModal({
                locked: true,
                initialTab: hasAccounts ? 'signin' : 'signup'
            });

            if (!silent) {
                toast.show('👋 Signed out', 'info');
            }
        }

        const profileView = initProfileView({
            store,
            toast,
            onSignOut: () => handleSignOut(),
            onSwitchAccount: () => authModal.openModal({ locked: false, initialTab: 'signin' }),
            onAccountDeleted: () => handleSignOut({ silent: true })
        });

        authModal = initAuthModal({
            toast,
            onAuthenticated: handleAuthenticatedSession
        });

        voiceModal = initVoiceModal({
            store,
            toast,
            requireSession: true,
            onAuthRequired: () => authModal.openModal({ locked: true, initialTab: 'signin' })
        });

        if (headerAuthBtn) {
            headerAuthBtn.addEventListener('click', () => {
                if (store.isAuthenticated()) {
                    handleSignOut();
                } else {
                    authModal.openModal({
                        locked: true,
                        initialTab: listAccounts().length > 0 ? 'signin' : 'signup'
                    });
                }
            });
        }

        store.subscribe((state, changeType) => {
            if (changeType === 'init' || changeType === 'tasks' || changeType === 'all') {
                tasksView.render(state);
            }
            if (changeType === 'init' || changeType === 'profile' || changeType === 'all') {
                profileView.renderHeader(state);
                updateHeaderAuthButton(state);
                if (views.profile && views.profile.classList.contains('active')) {
                    profileView.renderProfileView(state);
                }
            }
        });

        setupNavigation({
            views,
            navItems: document.querySelectorAll('.nav-item'),
            fabBtn: get('fab-add-btn'),
            onProfileOpen: () => profileView.renderProfileView()
        });

        updateDate(get('date-display'));

        const activeSession = getActiveSession();
        if (activeSession) {
            handleAuthenticatedSession(activeSession);
        } else {
            store.init(null);
            updateHeaderAuthButton();
            authModal.openModal({
                locked: true,
                initialTab: listAccounts().length > 0 ? 'signin' : 'signup'
            });
        }
    } catch (error) {
        console.error('Init failed:', error);
    }
});
