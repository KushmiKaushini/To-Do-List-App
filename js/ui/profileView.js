import {
    EMAIL_REGEX,
    ALLOWED_AVATAR_MIME_TYPES,
    MAX_AVATAR_FILE_BYTES,
    AVATAR_OUTPUT_SIZE,
    isValidAvatarValue,
    buildExportPayload
} from '../storage/localStore.js';
import { clearAudioDrafts } from '../storage/audioDb.js';
import { deleteAuthAccount, updateAuthAccountMeta } from '../storage/authStore.js';

export function resizeAvatarFile(file, size = AVATAR_OUTPUT_SIZE) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Failed to read image file.'));
        reader.onload = (evt) => {
            const img = new Image();
            img.onerror = () => reject(new Error('Invalid or corrupted image file.'));
            img.onload = () => {
                const canvas = document.createElement('canvas');
                canvas.width = size;
                canvas.height = size;
                const ctx = canvas.getContext('2d');
                if (!ctx) return reject(new Error('Canvas context unavailable.'));

                const minSide = Math.min(img.width, img.height);
                const sx = (img.width - minSide) / 2;
                const sy = (img.height - minSide) / 2;
                ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);

                const outputMime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
                const quality = outputMime === 'image/jpeg' ? 0.85 : undefined;
                resolve(canvas.toDataURL(outputMime, quality));
            };
            img.src = evt.target.result;
        };
        reader.readAsDataURL(file);
    });
}

function getUserInitials(name) {
    const clean = typeof name === 'string' ? name.trim() : '';
    if (!clean) return 'G';
    const parts = clean.split(/\s+/).filter(Boolean);
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function initProfileView({
    store,
    toast,
    doc = document,
    storage = globalThis.localStorage,
    onSignOut = null,
    onSwitchAccount = null,
    onAccountDeleted = null
}) {
    const get = (id) => doc.getElementById(id);

    let currentTempImg = null;

    // Header
    const userNameDisplay = get('user-name-display');
    const headerAvatar = get('header-avatar');

    // Profile Sub-Views
    const profileViews = {
        create: get('create-profile-container'),
        read: get('read-profile-container'),
        edit: get('edit-profile-container')
    };

    // Profile Display Elements
    const displayUsername = get('display-username');
    const displayEmail = get('display-email');
    const displayAvatarImg = get('display-avatar-img');
    const displayAvatarEmoji = get('display-avatar-emoji');

    // Profile Actions
    const btnGotoEdit = get('btn-goto-edit');
    const btnExportData = get('btn-export-data');
    const btnImportData = get('btn-import-data');
    const btnImportDataCreate = get('btn-import-data-create');
    const importDataInput = get('import-data-input');
    const btnSwitchAccount = get('btn-switch-account');
    const btnSignOut = get('btn-sign-out');
    const btnDeleteAcc = get('btn-delete-account');

    // Forms & Inputs
    const createForm = get('create-profile-form');
    const newUsername = get('new-username');
    const newEmail = get('new-email');

    const editForm = get('edit-profile-form');
    const editUsername = get('edit-username');
    const editEmail = get('edit-email');
    const avatarUpload = get('avatar-upload');
    const editAvatarPreview = get('edit-avatar-preview');
    const btnTriggerUpload = get('btn-trigger-upload');
    const btnCancelEdit = get('btn-cancel-edit');

    function renderEditAvatarPreview(src, fallbackName = '') {
        if (!editAvatarPreview) return;
        editAvatarPreview.textContent = '';
        if (src && isValidAvatarValue(src)) {
            const img = doc.createElement('img');
            img.src = src;
            img.alt = 'Profile avatar preview';
            img.className = 'edit-avatar-preview-img';
            editAvatarPreview.appendChild(img);
        } else {
            editAvatarPreview.textContent = getUserInitials(fallbackName);
        }
    }

    function renderHeader(state = store.getState()) {
        if (!userNameDisplay || !headerAvatar) return;
        const { profile } = state;

        if (profile) {
            userNameDisplay.textContent = profile.username;
            if (profile.avatarImage) {
                headerAvatar.textContent = '';
                const img = doc.createElement('img');
                img.src = profile.avatarImage;
                img.alt = profile.username || 'Profile avatar';
                img.className = 'header-avatar-img';
                headerAvatar.appendChild(img);
            } else {
                headerAvatar.textContent = getUserInitials(profile.username);
            }
        } else {
            userNameDisplay.textContent = 'Guest';
            headerAvatar.textContent = 'G';
        }
    }

    function renderProfileView(state = store.getState()) {
        if (!profileViews.create) return;
        const { profile } = state;

        Object.values(profileViews).forEach((el) => el && el.classList.add('hidden'));

        if (!profile) {
            profileViews.create.classList.remove('hidden');
        } else {
            profileViews.read.classList.remove('hidden');

            if (displayUsername) displayUsername.textContent = profile.username;
            if (displayEmail) displayEmail.textContent = profile.email || 'No email';

            if (profile.avatarImage && displayAvatarImg) {
                displayAvatarImg.src = profile.avatarImage;
                displayAvatarImg.classList.remove('hidden');
                if (displayAvatarEmoji) displayAvatarEmoji.classList.add('hidden');
            } else {
                if (displayAvatarImg) displayAvatarImg.classList.add('hidden');
                if (displayAvatarEmoji) {
                    displayAvatarEmoji.textContent = getUserInitials(profile.username);
                    displayAvatarEmoji.classList.remove('hidden');
                }
            }
        }
    }

    function exportData() {
        try {
            const { tasks, profile } = store.getState();
            const payload = buildExportPayload(tasks, profile);
            const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = doc.createElement('a');
            const dateStamp = new Date().toISOString().slice(0, 10);
            a.href = url;
            a.download = `todo-backup-${dateStamp}.json`;
            doc.body.appendChild(a);
            a.click();
            doc.body.removeChild(a);
            URL.revokeObjectURL(url);
            toast.show('📤 Data exported as JSON', 'success');
        } catch (err) {
            console.error('Export failed:', err);
            toast.show('❌ Failed to export data', 'error');
        }
    }

    function importDataFromFile(file) {
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (evt) => {
            try {
                const parsed = JSON.parse(evt.target.result);
                const result = store.importBackup(parsed);
                if (!result.ok) {
                    toast.show(`❌ Import failed: ${result.error}`, 'error');
                    return;
                }
                toast.show('✅ Data imported successfully', 'success');
            } catch (err) {
                console.error('Import failed:', err);
                toast.show('❌ Invalid JSON file', 'error');
            }
        };
        reader.onerror = () => {
            toast.show('❌ Failed to read file', 'error');
        };
        reader.readAsText(file);
    }

    // Create Profile
    if (createForm) {
        createForm.addEventListener('submit', (e) => {
            e.preventDefault();
            const u = newUsername ? newUsername.value.trim() : '';
            const em = newEmail ? newEmail.value.trim() : '';

            if (!u) {
                toast.show('⚠️ Username required', 'error');
                return;
            }
            if (em && !EMAIL_REGEX.test(em)) {
                toast.show('⚠️ Invalid email', 'error');
                return;
            }

            const result = store.createProfile({ username: u, email: em });
            if (!result.ok) {
                toast.show('Failed to save profile', 'error');
                return;
            }
            toast.show('✅ Profile created', 'success');
            createForm.reset();
        });
    }

    // Edit Profile
    if (btnGotoEdit) {
        btnGotoEdit.addEventListener('click', () => {
            const { profile } = store.getState();
            if (!profile) return;

            currentTempImg = null;
            if (editUsername) editUsername.value = profile.username;
            if (editEmail) editEmail.value = profile.email || '';
            if (avatarUpload) avatarUpload.value = '';
            renderEditAvatarPreview(profile.avatarImage, profile.username);
            profileViews.read.classList.add('hidden');
            profileViews.edit.classList.remove('hidden');
        });
    }

    if (btnTriggerUpload && avatarUpload) {
        btnTriggerUpload.addEventListener('click', () => avatarUpload.click());
    }

    if (avatarUpload) {
        avatarUpload.addEventListener('change', async (e) => {
            const file = e.target.files[0];
            if (!file) return;

            if (!ALLOWED_AVATAR_MIME_TYPES.has(file.type)) {
                toast.show('⚠️ Only PNG, JPEG, WebP, or GIF images are allowed', 'error');
                avatarUpload.value = '';
                return;
            }
            if (file.size > MAX_AVATAR_FILE_BYTES) {
                toast.show('⚠️ Image must be under 5 MB', 'error');
                avatarUpload.value = '';
                return;
            }

            try {
                const resizedDataUrl = await resizeAvatarFile(file, AVATAR_OUTPUT_SIZE);
                currentTempImg = resizedDataUrl;
                renderEditAvatarPreview(currentTempImg);
            } catch (err) {
                console.error('Avatar processing failed:', err);
                toast.show('❌ Failed to process image', 'error');
                avatarUpload.value = '';
            }
        });
    }

    if (editForm) {
        editForm.addEventListener('submit', (e) => {
            e.preventDefault();
            const u = editUsername ? editUsername.value.trim() : '';
            const em = editEmail ? editEmail.value.trim() : '';

            if (!u) {
                toast.show('Username required', 'error');
                return;
            }
            if (em && !EMAIL_REGEX.test(em)) {
                toast.show('⚠️ Invalid email', 'error');
                return;
            }

            const { accountId } = store.getState();
            if (accountId) {
                const syncRes = updateAuthAccountMeta(
                    accountId,
                    { username: u, email: em },
                    { storage }
                );
                if (!syncRes.ok) {
                    toast.show(`⚠️ ${syncRes.error}`, 'error');
                    return;
                }
            }

            const avatarToSave = currentTempImg || undefined;
            currentTempImg = null;
            const result = store.updateProfile({ username: u, email: em, avatarImage: avatarToSave });
            if (!result.ok) {
                toast.show(result.error || 'Failed to save profile', 'error');
                return;
            }
            toast.show('✅ Profile updated', 'success');
        });
    }

    if (btnCancelEdit) {
        btnCancelEdit.addEventListener('click', () => {
            const { profile } = store.getState();
            currentTempImg = null;
            if (avatarUpload) avatarUpload.value = '';
            renderEditAvatarPreview(profile ? profile.avatarImage : null, profile ? profile.username : '');
            renderProfileView();
        });
    }

    // Backup & Restore
    if (btnExportData) {
        btnExportData.addEventListener('click', exportData);
    }
    if (importDataInput) {
        if (btnImportData) {
            btnImportData.addEventListener('click', () => importDataInput.click());
        }
        if (btnImportDataCreate) {
            btnImportDataCreate.addEventListener('click', () => importDataInput.click());
        }
        importDataInput.addEventListener('change', (e) => {
            const file = e.target.files[0];
            importDataFromFile(file);
            importDataInput.value = '';
        });
    }

    // Session actions
    if (btnSwitchAccount) {
        btnSwitchAccount.addEventListener('click', () => {
            if (typeof onSwitchAccount === 'function') onSwitchAccount();
        });
    }
    if (btnSignOut) {
        btnSignOut.addEventListener('click', () => {
            if (typeof onSignOut === 'function') onSignOut();
        });
    }

    // Delete Account (scoped strictly to the active account's tasks, profile, auth entry & drafts)
    if (btnDeleteAcc) {
        btnDeleteAcc.addEventListener('click', async () => {
            if (!confirm('Delete this account and all its local tasks and voice drafts?')) return;
            const { accountId } = store.getState();
            store.deleteAccount();
            if (accountId) {
                deleteAuthAccount(accountId, { storage });
            }
            try {
                await clearAudioDrafts(
                    globalThis.indexedDB,
                    accountId ? { accountId } : undefined
                );
            } catch (err) {
                console.warn('Audio draft cleanup skipped:', err);
            }
            toast.show('❌ Account deleted', 'success');
            if (typeof onAccountDeleted === 'function') {
                onAccountDeleted();
            } else {
                location.reload();
            }
        });
    }

    return { renderHeader, renderProfileView };
}
