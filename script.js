document.addEventListener('DOMContentLoaded', () => {

    // --- State ---
    let tasks = [];
    let userProfile = null; // null = NOT created
    let currentTempImg = null;
    let toastTimer = null;
    let lastDeletedTask = null;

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
    const btnExportData = get('btn-export-data');
    const btnImportData = get('btn-import-data');
    const importDataInput = get('import-data-input');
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
    function showToast(msg, type = 'success', options = {}) {
        if (!toast) return;
        const { duration = 3000, actionLabel = null, onAction = null, onDismiss = null } = options;

        toast.textContent = '';
        const msgSpan = document.createElement('span');
        msgSpan.textContent = msg;
        toast.appendChild(msgSpan);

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
            toast.appendChild(actionBtn);
        }

        toast.classList.remove('hidden', 'toast-success', 'toast-error');
        if (type === 'error') {
            toast.classList.add('toast-error');
        } else if (type === 'success') {
            toast.classList.add('toast-success');
        }

        if (toastTimer) clearTimeout(toastTimer);
        toastTimer = setTimeout(() => {
            toast.classList.add('hidden');
            toastTimer = null;
            if (typeof onDismiss === 'function') onDismiss();
        }, duration);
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
                headerAvatar.textContent = '';
                const img = document.createElement('img');
                img.src = userProfile.avatarImage;
                img.alt = userProfile.username || 'Profile avatar';
                img.style.width = '100%';
                img.style.height = '100%';
                img.style.borderRadius = '50%';
                img.style.objectFit = 'cover';
                headerAvatar.appendChild(img);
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

        const taskLeft = document.createElement('div');
        taskLeft.className = 'task-left';
        taskLeft.style.cursor = 'pointer';
        taskLeft.addEventListener('click', () => window.toggleTask(task.id));

        const checkbox = document.createElement('div');
        checkbox.className = task.completed ? 'task-checkbox checked' : 'task-checkbox';

        const content = document.createElement('div');
        content.className = 'task-content';

        const titleSpan = document.createElement('span');
        titleSpan.className = 'task-title';
        titleSpan.textContent = task.title;
        content.appendChild(titleSpan);

        if (task.description && task.description.trim()) {
            const descSpan = document.createElement('span');
            descSpan.className = 'task-sub task-desc';
            descSpan.textContent = task.description.trim();
            content.appendChild(descSpan);
        }

        if (task.dueDate) {
            const dateSpan = document.createElement('span');
            dateSpan.className = 'task-sub';
            dateSpan.textContent = `📅 ${task.dueDate}`;
            content.appendChild(dateSpan);
        }

        taskLeft.appendChild(checkbox);
        taskLeft.appendChild(content);

        const deleteBtn = document.createElement('button');
        deleteBtn.type = 'button';
        deleteBtn.className = 'delete-btn';
        deleteBtn.setAttribute('aria-label', 'Delete task');
        deleteBtn.textContent = '🗑️';
        deleteBtn.addEventListener('click', () => window.deleteTask(task.id));

        li.appendChild(taskLeft);
        li.appendChild(deleteBtn);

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
        const index = tasks.findIndex(x => x.id === id);
        if (index === -1) return;

        const [removed] = tasks.splice(index, 1);
        lastDeletedTask = { task: removed, index };
        saveData();
        renderAll();

        showToast("🗑️ Task deleted", "info", {
            duration: 5000,
            actionLabel: "Undo",
            onAction: () => {
                if (!lastDeletedTask) return;
                const { task, index: origIndex } = lastDeletedTask;
                lastDeletedTask = null;
                const restoreIndex = Math.min(origIndex, tasks.length);
                tasks.splice(restoreIndex, 0, task);
                saveData();
                renderAll();
                showToast("↩️ Task restored", "success");
            },
            onDismiss: () => {
                if (lastDeletedTask && lastDeletedTask.task.id === removed.id) {
                    lastDeletedTask = null;
                }
            }
        });
    };

    // --- Backup & Restore (JSON) ---
    function validateBackupData(data) {
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
            return { valid: false, error: 'Backup file must contain a JSON object.' };
        }

        if (!Object.prototype.hasOwnProperty.call(data, 'tasks_v6') || !Array.isArray(data.tasks_v6)) {
            return { valid: false, error: 'Missing or invalid tasks_v6 array.' };
        }

        const sanitizedTasks = [];
        for (const item of data.tasks_v6) {
            if (!item || typeof item !== 'object' || Array.isArray(item)) {
                return { valid: false, error: 'Invalid task entry in tasks_v6.' };
            }
            if (typeof item.id !== 'number' || !Number.isFinite(item.id)) {
                return { valid: false, error: 'Each task must have a numeric id.' };
            }
            if (typeof item.title !== 'string' || !item.title.trim()) {
                return { valid: false, error: 'Each task must have a non-empty title.' };
            }
            if (typeof item.completed !== 'boolean') {
                return { valid: false, error: 'Each task must have a boolean completed flag.' };
            }
            if (item.description !== undefined && typeof item.description !== 'string') {
                return { valid: false, error: 'Task description must be a string.' };
            }
            if (item.dueDate !== undefined && typeof item.dueDate !== 'string') {
                return { valid: false, error: 'Task dueDate must be a string.' };
            }

            sanitizedTasks.push({
                id: item.id,
                title: item.title.trim(),
                description: typeof item.description === 'string' ? item.description : '',
                dueDate: typeof item.dueDate === 'string' ? item.dueDate : '',
                completed: item.completed
            });
        }

        let sanitizedProfile = null;
        if (Object.prototype.hasOwnProperty.call(data, 'profile_v6') && data.profile_v6 !== null) {
            const p = data.profile_v6;
            if (typeof p !== 'object' || Array.isArray(p)) {
                return { valid: false, error: 'Invalid profile_v6 object.' };
            }
            if (typeof p.username !== 'string' || !p.username.trim()) {
                return { valid: false, error: 'Profile must include a valid username.' };
            }
            if (typeof p.password !== 'string' || !p.password.length) {
                return { valid: false, error: 'Profile must include a password.' };
            }
            if (p.email !== undefined && typeof p.email !== 'string') {
                return { valid: false, error: 'Profile email must be a string.' };
            }
            const cleanEmail = typeof p.email === 'string' ? p.email.trim() : '';
            if (cleanEmail && !emailRegex.test(cleanEmail)) {
                return { valid: false, error: 'Profile email format is invalid.' };
            }
            const hasValidAvatar =
                p.avatarImage === null ||
                p.avatarImage === undefined ||
                (typeof p.avatarImage === 'string' &&
                    (/^data:image\/[a-zA-Z0-9.+-]+;base64,/i.test(p.avatarImage) ||
                        /^https?:\/\//i.test(p.avatarImage)));
            if (!hasValidAvatar) {
                return { valid: false, error: 'Profile avatarImage must be a valid image URL or data URI.' };
            }

            sanitizedProfile = {
                username: p.username.trim(),
                email: cleanEmail,
                password: p.password,
                avatarImage: p.avatarImage || null
            };
        }

        return { valid: true, tasks: sanitizedTasks, profile: sanitizedProfile };
    }

    function exportData() {
        try {
            const payload = {
                version: 6,
                exportedAt: new Date().toISOString(),
                tasks_v6: tasks,
                profile_v6: userProfile
            };
            const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            const dateStamp = new Date().toISOString().slice(0, 10);
            a.href = url;
            a.download = `todo-backup-${dateStamp}.json`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            showToast("📤 Data exported as JSON", "success");
        } catch (e) {
            console.error("Export failed:", e);
            showToast("❌ Failed to export data", "error");
        }
    }

    function importDataFromFile(file) {
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (evt) => {
            try {
                const parsed = JSON.parse(evt.target.result);
                const result = validateBackupData(parsed);
                if (!result.valid) {
                    showToast(`❌ Import failed: ${result.error}`, "error");
                    return;
                }

                tasks = result.tasks;
                userProfile = result.profile;
                lastDeletedTask = null;
                saveData();
                renderAll();
                showToast("✅ Data imported successfully", "success");
            } catch (e) {
                console.error("Import failed:", e);
                showToast("❌ Invalid JSON file", "error");
            }
        };
        reader.onerror = () => {
            showToast("❌ Failed to read file", "error");
        };
        reader.readAsText(file);
    }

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
                currentTempImg = null;
                editUsername.value = userProfile.username;
                editEmail.value = userProfile.email || '';
                if (avatarUpload) avatarUpload.value = '';
                profileViews.read.classList.add('hidden');
                profileViews.edit.classList.remove('hidden');
            };
        }

        if (btnTriggerUpload && avatarUpload) {
            btnTriggerUpload.onclick = () => avatarUpload.click();
        }

        if (avatarUpload) {
            avatarUpload.addEventListener('change', (e) => {
                const file = e.target.files[0];
                if (file) {
                    const reader = new FileReader();
                    reader.onload = (evt) => {
                        currentTempImg = evt.target.result;
                        if (editAvatarPreview) {
                            editAvatarPreview.textContent = '';
                            editAvatarPreview.style.backgroundImage = `url('${currentTempImg}')`;
                            editAvatarPreview.style.backgroundSize = 'cover';
                        }
                    };
                    reader.readAsDataURL(file);
                }
            });
        }

        if (editForm) {
            editForm.addEventListener('submit', (e) => {
                e.preventDefault();
                const u = editUsername.value.trim();
                const em = editEmail.value.trim();

                if (!u) return showToast("Username required", "error");
                if (em && !emailRegex.test(em)) return showToast("⚠️ Invalid email", "error");

                userProfile.username = u;
                userProfile.email = em;
                if (currentTempImg) {
                    userProfile.avatarImage = currentTempImg;
                    currentTempImg = null;
                }

                saveData();
                showToast("✅ Profile updated");
                renderAll();
            });
        }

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
        if (btnCancelEdit) {
            btnCancelEdit.onclick = () => {
                currentTempImg = null;
                renderProfileView();
            };
        }
        if (btnCancelPwd) btnCancelPwd.onclick = renderProfileView;

        // Backup & Restore
        if (btnExportData) {
            btnExportData.addEventListener('click', exportData);
        }
        if (btnImportData && importDataInput) {
            btnImportData.addEventListener('click', () => importDataInput.click());
            importDataInput.addEventListener('change', (e) => {
                const file = e.target.files[0];
                importDataFromFile(file);
                importDataInput.value = '';
            });
        }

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

});
