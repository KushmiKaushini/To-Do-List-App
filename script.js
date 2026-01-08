document.addEventListener('DOMContentLoaded', () => {

    // --- State ---
    let tasks = [];
    let userProfile = null; // null = NOT created

    // --- DOM Elements (Safe Selection) ---
    const get = (id) => document.getElementById(id);
    const query = (sel) => document.querySelector(sel);

    const views = {
        todo: get('todo-view'),
        history: get('history-view'),
        profile: get('profile-view')
    };

    // Header
    const userNameDisplay = get('user-name-display');
    const dateDisplay = get('date-display');
    const headerAvatar = get('header-avatar');

    // Lists
    const taskList = get('task-list');
    const historyList = get('history-list');

    // Empty States
    const emptyStateTodo = get('empty-state');
    const emptyStateHistory = get('history-empty');

    // Stats
    const pendingStats = {
        view: get('pending-count'),
        profile: get('profile-stat-pending')
    };
    const completedStats = {
        view: get('completed-count-badge'),
        profile: get('profile-stat-completed')
    };

    // Quick Add
    const quickBtn = get('quick-add-btn');
    const quickIn = get('quick-task-input');

    // Profile Sub-Views
    const profileViews = {
        create: get('create-profile-container'),
        read: get('read-profile-container'),
        edit: get('edit-profile-container'),
        pwd: get('change-password-container')
    };

    // Profile Display Elements
    const displayUsername = get('display-username');
    const displayEmail = get('display-email');
    const displayAvatarImg = get('display-avatar-img');
    const displayAvatarEmoji = get('display-avatar-emoji');

    // Profile Actions
    const btnGotoEdit = get('btn-goto-edit');
    const btnGotoPwd = get('btn-goto-pwd');
    const btnDeleteAcc = get('btn-delete-account');

    // Forms
    const createForm = get('create-profile-form');
    const editForm = get('edit-profile-form');
    const pwdForm = get('change-password-form');

    // Create Inputs
    const newUsername = get('new-username');
    const newEmail = get('new-email');
    const newPassword = get('new-password');

    // Edit Inputs
    const editUsername = get('edit-username');
    const editEmail = get('edit-email');
    const avatarUpload = get('avatar-upload');
    const editAvatarPreview = get('edit-avatar-preview');
    const btnTriggerUpload = get('btn-trigger-upload');
    const btnCancelEdit = get('btn-cancel-edit');

    // Pwd Inputs
    const currentPwd = get('current-pwd');
    const newPwd = get('new-pwd');
    const confirmPwd = get('confirm-pwd');
    const btnCancelPwd = get('btn-cancel-pwd');

    // Navigation
    const navItems = document.querySelectorAll('.nav-item');

    // FAB & Modal
    const fabBtn = get('fab-add-btn');
    const taskModal = get('add-task-modal');
    const closeModalBtn = get('close-modal-btn');
    const addTaskForm = get('add-task-form');
    const modalTitle = get('task-title');
    const modalDesc = get('task-desc');
    const modalDate = get('task-date');

    // Toast
    const toast = get('toast');
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    // --- Initialization ---
    try {
        init();
    } catch (error) {
        console.error("Init failed:", error);
        // Fallback or alert?
    }

    function init() {
        loadData();
        setupNavigation();
        updateDate();
        renderAll();
        setupEventListeners();
    }

    // --- Helpers ---
    function showToast(msg, type = 'success') {
        if (!toast) return;
        toast.textContent = msg;
        toast.classList.remove('hidden');
        toast.style.backgroundColor = type === 'error' ? '#ef4444' : '#374151';
        setTimeout(() => toast.classList.add('hidden'), 3000);
    }

    function updateDate() {
        if (!dateDisplay) return;
        const options = { weekday: 'long', day: 'numeric', month: 'short' };
        dateDisplay.textContent = new Date().toLocaleDateString('en-US', options);
    }

    // --- Data Management (Robust) ---
    function loadData() {
        try {
            const storedTasks = localStorage.getItem('tasks_v6');
            const storedProfile = localStorage.getItem('profile_v6');

            if (storedTasks) tasks = JSON.parse(storedTasks) || [];
            if (storedProfile) userProfile = JSON.parse(storedProfile);
        } catch (e) {
            console.error("Data load error (resetting):", e);
            tasks = [];
            userProfile = null;
        }
    }

    function saveData() {
        try {
            localStorage.setItem('tasks_v6', JSON.stringify(tasks));
            if (userProfile) {
                localStorage.setItem('profile_v6', JSON.stringify(userProfile));
            } else {
                localStorage.removeItem('profile_v6');
            }
        } catch (e) {
            console.error("Save failed:", e);
            showToast("Failed to save data", "error");
        }
    }

    // --- Navigation ---
    function setupNavigation() {
        navItems.forEach(btn => {
            btn.addEventListener('click', () => {
                const targetId = btn.getAttribute('data-target');
                if (!views[targetId.split('-')[0]]) return;

                navItems.forEach(n => n.classList.remove('active'));
                btn.classList.add('active');

                Object.values(views).forEach(v => v && v.classList.remove('active'));
                views[targetId.split('-')[0]].classList.add('active');

                if (targetId === 'profile-view') renderProfileView();

                // Manage FAB visibility
                if (fabBtn) {
                    if (targetId === 'todo-view') fabBtn.classList.add('show');
                    else fabBtn.classList.remove('show');
                }
            });
        });
    }

    // --- Rendering ---
    function renderAll() {
        renderTodoList();
        renderHistoryList();
        renderHeader();
        if (views.profile.classList.contains('active')) renderProfileView();
    }

    function renderHeader() {
        if (!userNameDisplay || !headerAvatar) return;

        if (userProfile) {
            userNameDisplay.textContent = userProfile.username;
            if (userProfile.avatarImage) {
                headerAvatar.innerHTML = `<img src="${userProfile.avatarImage}" style="width:100%;height:100%;border-radius:50%;object-fit:cover;">`;
            } else {
                headerAvatar.textContent = '👤';
            }
        } else {
            userNameDisplay.textContent = 'Guest';
            headerAvatar.textContent = '👤';
        }
    }

    function renderTodoList() {
        if (!taskList) return;
        const pendingTasks = tasks.filter(t => !t.completed);

        taskList.innerHTML = '';
        const count = pendingTasks.length;

        // Update Stats
        if (pendingStats.view) pendingStats.view.textContent = count;
        if (pendingStats.profile) pendingStats.profile.textContent = count;

        if (count === 0 && emptyStateTodo) {
            emptyStateTodo.style.display = 'block';
        } else {
            if (emptyStateTodo) emptyStateTodo.style.display = 'none';
            pendingTasks.forEach(task => taskList.appendChild(createTaskElement(task)));
        }
    }

    function renderHistoryList() {
        if (!historyList) return;
        const completedTasks = tasks.filter(t => t.completed);

        historyList.innerHTML = '';
        const count = completedTasks.length;

        if (completedStats.view) completedStats.view.textContent = count;
        if (completedStats.profile) completedStats.profile.textContent = count;

        if (count === 0 && emptyStateHistory) {
            emptyStateHistory.style.display = 'block';
        } else {
            if (emptyStateHistory) emptyStateHistory.style.display = 'none';
            completedTasks.forEach(task => {
                const el = createTaskElement(task);
                el.classList.add('completed');
                historyList.appendChild(el);
            });
        }
    }

    function createTaskElement(task) {
        const li = document.createElement('li');
        li.className = 'task-item';
        const checkClass = task.completed ? 'checked' : '';
        li.innerHTML = `
            <div class="task-left" style="cursor:pointer;" onclick="toggleTask(${task.id})">
                <div class="task-checkbox ${checkClass}"></div>
                <div class="task-content">
                    <span class="task-title">${task.title}</span>
                    ${task.dueDate ? `<span class="task-sub">📅 ${task.dueDate}</span>` : ''}
                </div>
            </div>
            <button class="delete-btn" onclick="deleteTask(${task.id})">🗑️</button>
        `;
        return li;
    }

    // --- Task Actions ---
    // Exposed globally for inline onclicks to work (simpler for delegation)
    window.addTask = function (title, desc = '', date = '') {
        tasks.push({ id: Date.now(), title, description: desc, dueDate: date, completed: false });
        saveData();
        renderAll();
    };

    window.toggleTask = function (id) {
        const t = tasks.find(x => x.id === id);
        if (t) {
            t.completed = !t.completed;
            saveData();
            renderAll();
            if (t.completed) showToast("🎉 Task completed!");
        }
    };

    window.deleteTask = function (id) {
        if (confirm("Delete task?")) {
            tasks = tasks.filter(x => x.id !== id);
            saveData();
            renderAll();
        }
    };

    // --- Profile Logic ---
    function renderProfileView() {
        if (!profileViews.create) return;

        // Hide all
        Object.values(profileViews).forEach(e => e && e.classList.add('hidden'));

        if (!userProfile) {
            profileViews.create.classList.remove('hidden');
        } else {
            profileViews.read.classList.remove('hidden');

            if (displayUsername) displayUsername.textContent = userProfile.username;
            if (displayEmail) displayEmail.textContent = userProfile.email || 'No email';

            if (userProfile.avatarImage && displayAvatarImg) {
                displayAvatarImg.src = userProfile.avatarImage;
                displayAvatarImg.classList.remove('hidden');
                if (displayAvatarEmoji) displayAvatarEmoji.classList.add('hidden');
            } else {
                if (displayAvatarImg) displayAvatarImg.classList.add('hidden');
                if (displayAvatarEmoji) displayAvatarEmoji.classList.remove('hidden');
            }
        }
    }

    // --- Event Listeners Setup ---
    function setupEventListeners() {

        // Quick Add
        if (quickBtn && quickIn) {
            quickBtn.onclick = () => {
                if (quickIn.value.trim()) { window.addTask(quickIn.value.trim()); quickIn.value = ''; }
            };
            quickIn.addEventListener('keypress', (e) => {
                if (e.key === 'Enter' && quickIn.value.trim()) { window.addTask(quickIn.value.trim()); quickIn.value = ''; }
            });
        }

        // FAB & Modal
        if (fabBtn && taskModal) {
            fabBtn.onclick = () => taskModal.classList.remove('hidden');
        }
        if (closeModalBtn && taskModal) {
            closeModalBtn.onclick = () => taskModal.classList.add('hidden');
        }
        if (addTaskForm) {
            addTaskForm.onsubmit = (e) => {
                e.preventDefault();
                if (modalTitle && modalTitle.value.trim()) {
                    window.addTask(modalTitle.value.trim(), modalDesc ? modalDesc.value : '', modalDate ? modalDate.value : '');
                    taskModal.classList.add('hidden');
                    addTaskForm.reset();
                    showToast("✅ Task added");
                }
            };
        }

        // Create Profile
        if (createForm) {
            createForm.onsubmit = (e) => {
                e.preventDefault();
                const u = newUsername.value.trim();
                const em = newEmail.value.trim();
                const p = newPassword.value;

                if (!u || !p) return showToast("⚠️ Fill required fields", "error");
                if (em && !emailRegex.test(em)) return showToast("⚠️ Invalid email", "error");

                userProfile = { username: u, email: em, password: p, avatarImage: null };
                saveData();
                showToast("✅ Profile created");
                renderAll();
                createForm.reset();
            };
        }

        // Edit Profile
        if (btnGotoEdit) {
            btnGotoEdit.onclick = () => {
                editUsername.value = userProfile.username;
                editEmail.value = userProfile.email;
                profileViews.read.classList.add('hidden');
                profileViews.edit.classList.remove('hidden');
            };
        }

        if (btnTriggerUpload && avatarUpload) {
            btnTriggerUpload.onclick = () => avatarUpload.click();
            let tempImg = null;
            avatarUpload.onchange = (e) => {
                const file = e.target.files[0];
                if (file) {
                    const r = new FileReader();
                    r.onload = (evt) => {
                        tempImg = evt.target.result;
                        if (editAvatarPreview) {
                            editAvatarPreview.innerHTML = '';
                            editAvatarPreview.style.backgroundImage = `url('${tempImg}')`;
                            editAvatarPreview.style.backgroundSize = 'cover';
                        }
                    };
                    r.readAsDataURL(file);
                }
            };

            if (editForm) {
                editForm.onsubmit = (e) => {
                    e.preventDefault();
                    if (!editUsername.value.trim()) return showToast("Username required", "error");

                    userProfile.username = editUsername.value.trim();
                    userProfile.email = editEmail.value.trim();
                    if (tempImg) userProfile.avatarImage = tempImg; // tempImg needs to be accessible scope-wise
                    // Actually tempImg variable above is in closure of if block? No, setupEventListeners scope.
                    // But re-reading via FileReader inside onchange updates the var.
                    // Wait, 'let tempImg' is defined in if(btnTriggerUpload) block? 
                    // Move it up.

                    saveData();
                    showToast("✅ Profile updated");
                    renderAll();
                    // renderAll triggers renderProfileView which goes to Read mode if userProfile exists
                };
            }
        }
        // Fix tempImg scope issue: defining logic differently below

        // Change Password
        if (btnGotoPwd) {
            btnGotoPwd.onclick = () => {
                profileViews.read.classList.add('hidden');
                profileViews.pwd.classList.remove('hidden');
            };
        }
        if (pwdForm) {
            pwdForm.onsubmit = (e) => {
                e.preventDefault();
                if (currentPwd.value !== userProfile.password) return showToast("❌ Wrong password", "error");
                if (newPwd.value !== confirmPwd.value) return showToast("⚠️ Mismatch", "error");

                userProfile.password = newPwd.value;
                saveData();
                showToast("✅ Password updated");
                pwdForm.reset();
                renderProfileView();
            };
        }

        // Returns
        if (btnCancelEdit) btnCancelEdit.onclick = renderProfileView;
        if (btnCancelPwd) btnCancelPwd.onclick = renderProfileView;

        // Delete
        if (btnDeleteAcc) {
            btnDeleteAcc.onclick = () => {
                if (confirm("Delete account and all data?")) {
                    userProfile = null;
                    tasks = [];
                    saveData();
                    showToast("❌ Account deleted");
                    location.reload();
                }
            };
        }
    }

    // Fix for Upload Scoping (Redefine listener cleanly)
    if (editForm && avatarUpload) {
        let currentTempImg = null;
        avatarUpload.addEventListener('change', (e) => {
            const f = e.target.files[0];
            if (f) {
                const r = new FileReader();
                r.onload = (evt) => {
                    currentTempImg = evt.target.result;
                    if (editAvatarPreview) {
                        editAvatarPreview.innerHTML = '';
                        editAvatarPreview.style.backgroundImage = `url('${currentTempImg}')`;
                        editAvatarPreview.style.backgroundSize = 'cover';
                    }
                };
                r.readAsDataURL(f);
            }
        });

        editForm.addEventListener('submit', (e) => {
            // Listener already added above? 
            // Yes, 'editForm.onsubmit' above. 
            // Overwrite it here to capture 'currentTempImg' correctly.
            e.preventDefault();
            if (!editUsername.value.trim()) return showToast("Username required", "error");

            userProfile.username = editUsername.value.trim();
            userProfile.email = editEmail.value.trim();
            if (currentTempImg) userProfile.avatarImage = currentTempImg;

            saveData();
            showToast("✅ Profile updated");
            renderAll();
        });
    }

});
