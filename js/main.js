import { createStore } from './state/store.js';
import { createToastController } from './ui/toast.js';
import { initTasksView } from './ui/tasksView.js';
import { initProfileView } from './ui/profileView.js';
import { initVoiceModal } from './ui/voiceModal.js';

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

        const store = createStore();
        const toast = createToastController(get('toast'));
        const tasksView = initTasksView({ store, toast });
        const profileView = initProfileView({ store, toast });
        initVoiceModal({ store, toast });

        store.subscribe((state, changeType) => {
            if (changeType === 'init' || changeType === 'tasks' || changeType === 'all') {
                tasksView.render(state);
            }
            if (changeType === 'init' || changeType === 'profile' || changeType === 'all') {
                profileView.renderHeader(state);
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
        store.init();
    } catch (error) {
        console.error('Init failed:', error);
    }
});
