import {
    DEFAULT_MAX_DURATION_MS,
    RECORDER_STATES,
    createVoiceRecorder
} from '../services/recorder.js';
import {
    AUDIO_DRAFT_STATUSES,
    completeAudioDraft,
    discardAudioDraft,
    isAudioDbSupported,
    listRecoverableAudioDrafts,
    recoverStaleAudioDrafts,
    saveAudioDraft
} from '../storage/audioDb.js';
import {
    DEFAULT_VOICE_ENDPOINT,
    DEFAULT_TIMEOUT_MS,
    MAX_AUDIO_UPLOAD_BYTES,
    uploadAudioDraft
} from '../services/aiClient.js';
import {
    handleModalFocusTrap,
    restoreFocusSafely
} from './focusTrap.js';

export const MAX_UPLOAD_AUDIO_BYTES = MAX_AUDIO_UPLOAD_BYTES;

const EXTENSION_MIME_MAP = Object.freeze({
    '.webm': 'audio/webm',
    '.mp4': 'audio/mp4',
    '.m4a': 'audio/mp4',
    '.mp3': 'audio/mpeg',
    '.ogg': 'audio/ogg',
    '.oga': 'audio/ogg',
    '.opus': 'audio/ogg',
    '.wav': 'audio/wav',
    '.flac': 'audio/flac',
    '.aac': 'audio/aac'
});

/**
 * Determine audio MIME type for an uploaded File, falling back to filename extension
 * when the browser/OS provides an empty file.type (common on Windows for .m4a/.opus).
 */
export function inferAudioMimeType(file) {
    if (!file || typeof file !== 'object') return '';
    if (typeof file.type === 'string' && file.type.trim()) {
        return file.type.trim().toLowerCase();
    }
    const name = typeof file.name === 'string' ? file.name.trim().toLowerCase() : '';
    const dotIndex = name.lastIndexOf('.');
    if (dotIndex === -1) return '';
    const ext = name.slice(dotIndex);
    return EXTENSION_MIME_MAP[ext] || '';
}

export function formatElapsedTime(ms) {
    const safeMs = typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : 0;
    const totalSeconds = Math.floor(safeMs / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function getConfidenceMeta(confidence) {
    const safe =
        typeof confidence === 'number' && Number.isFinite(confidence)
            ? Math.min(1, Math.max(0, confidence))
            : 0;
    const percent = Math.round(safe * 100);

    if (safe >= 0.85) {
        return { label: `${percent}%`, tier: 'high' };
    }
    if (safe >= 0.6) {
        return { label: `${percent}%`, tier: 'medium' };
    }
    return { label: `${percent}%`, tier: 'low' };
}

/**
 * Commit approved reviewed tasks atomically via store.addTasks() (rolling back on
 * storage quota failure) and complete/delete the IndexedDB draft only after success.
 */
export async function commitApprovedVoiceTasks({
    draftId,
    tasks,
    store,
    requireSession = false,
    indexedDBImpl = globalThis.indexedDB,
    completeDraftFn = completeAudioDraft
}) {
    const needsAuth = requireSession || Boolean(typeof store?.isAuthRequired === 'function' && store.isAuthRequired());
    if (needsAuth) {
        const activeAccountId = typeof store?.getState === 'function' ? store.getState().accountId : null;
        if (!activeAccountId) {
            return {
                ok: false,
                addedCount: 0,
                error: 'Sign in required before adding tasks. Your voice draft was kept.'
            };
        }
    }

    const taskList = Array.isArray(tasks) ? tasks : [];
    const selectedEntries = [];
    for (let i = 0; i < taskList.length; i += 1) {
        const item = taskList[i];
        if (item && item.selected) {
            selectedEntries.push({ item, index: i });
        }
    }

    if (selectedEntries.length === 0) {
        return { ok: false, addedCount: 0, error: 'Select at least one task to add.' };
    }

    for (const { item, index } of selectedEntries) {
        const title = typeof item.title === 'string' ? item.title.trim() : '';
        if (!title) {
            return {
                ok: false,
                addedCount: 0,
                invalidIndex: index,
                error: 'Every selected task must have a non-empty title.'
            };
        }
    }

    const batchPayload = selectedEntries.map(({ item }) => ({
        title: item.title.trim(),
        description: typeof item.description === 'string' ? item.description.trim() : '',
        dueDate: typeof item.dueDate === 'string' ? item.dueDate.trim() : ''
    }));

    let addedTasks = [];
    if (typeof store.addTasks === 'function') {
        const batchRes = store.addTasks(batchPayload);
        if (!batchRes.ok) {
            return {
                ok: false,
                addedCount: 0,
                error: 'Failed to save tasks to storage. Your voice draft was kept.'
            };
        }
        addedTasks = batchRes.tasks;
    } else {
        for (const item of batchPayload) {
            const res = store.addTask(item.title, item.description, item.dueDate);
            if (!res.ok) {
                return {
                    ok: false,
                    addedCount: addedTasks.length,
                    error: 'Failed to save tasks to storage. Your voice draft was kept.'
                };
            }
            addedTasks.push(res.task);
        }
    }

    if (draftId) {
        await completeDraftFn(draftId, { deleteAfterComplete: true }, indexedDBImpl);
    }

    return { ok: true, addedCount: addedTasks.length, tasks: addedTasks };
}

export function initVoiceModal({
    store,
    toast,
    doc = document,
    win = typeof window !== 'undefined' ? window : null,
    endpoint = DEFAULT_VOICE_ENDPOINT,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxDurationMs = DEFAULT_MAX_DURATION_MS,
    requireSession = false,
    getAccountId = () => (typeof store?.getState === 'function' ? store.getState().accountId || null : null),
    onAuthRequired = null,
    indexedDBImpl = globalThis.indexedDB,
    fetchImpl = globalThis.fetch,
    recorderFactory = createVoiceRecorder,
    uploadDraftFn = uploadAudioDraft,
    saveDraftFn = saveAudioDraft,
    listPendingDraftsFn = listRecoverableAudioDrafts,
    recoverStaleDraftsFn = recoverStaleAudioDrafts,
    completeDraftFn = completeAudioDraft,
    discardDraftFn = discardAudioDraft
} = {}) {
    const get = (id) => doc.getElementById(id);

    const triggerBtn = get('voice-trigger-btn');
    const draftBadge = get('voice-draft-badge');
    const modal = get('voice-modal');
    const closeBtn = get('close-voice-modal-btn');

    const statusText = get('voice-status-text');
    const errorBanner = get('voice-error-banner');
    const errorMessage = get('voice-error-message');
    const retryBtn = get('voice-retry-btn');
    const discardErrorBtn = get('voice-discard-error-btn');

    const pendingDraftBanner = get('voice-pending-draft-banner');
    const pendingDraftMeta = get('voice-pending-draft-meta');
    const resumeDraftBtn = get('voice-resume-draft-btn');
    const discardPendingBtn = get('voice-discard-pending-btn');

    const capturePanel = get('voice-capture-panel');
    const recDot = get('voice-rec-dot');
    const elapsedTimer = get('voice-elapsed-timer');
    const maxDurationLabel = get('voice-max-duration');
    const recordBtn = get('voice-record-btn');
    const stopBtn = get('voice-stop-btn');
    const cancelRecBtn = get('voice-cancel-rec-btn');
    const fileInput = get('voice-file-input');
    const fileBtn = get('voice-file-btn');

    const processingPanel = get('voice-processing-panel');
    const processingText = get('voice-processing-text');
    const abortUploadBtn = get('voice-abort-upload-btn');

    const reviewPanel = get('voice-review-panel');
    const transcriptInput = get('voice-transcript-input');
    const selectedCountBadge = get('voice-selected-count');
    const reviewEmpty = get('voice-review-empty');
    const tasksList = get('voice-tasks-list');
    const approveBtn = get('voice-approve-btn');
    const discardReviewBtn = get('voice-discard-review-btn');

    let mode = 'capture'; // 'capture' | 'processing' | 'review'
    let activeDraftId = null;
    let inFlightDraftId = null;
    let pendingDraft = null;
    let uploadController = null;
    let reviewedTasks = [];
    let recorder = null;
    let isCommitting = false;
    let lastFocusedElement = null;

    if (maxDurationLabel) {
        maxDurationLabel.textContent = `/ ${formatElapsedTime(maxDurationMs)}`;
    }

    function isModalOpen() {
        return Boolean(modal && !modal.classList.contains('hidden'));
    }

    function setStatus(message) {
        if (statusText) {
            statusText.textContent = message;
        }
    }

    function showError(message, { canRetry = Boolean(activeDraftId) } = {}) {
        if (!errorBanner || !errorMessage) return;
        errorMessage.textContent = message;
        errorBanner.classList.remove('hidden');
        if (retryBtn) {
            retryBtn.classList.toggle('hidden', !canRetry);
        }
        if (discardErrorBtn) {
            discardErrorBtn.classList.toggle('hidden', !activeDraftId);
        }
    }

    function clearError() {
        if (errorBanner) errorBanner.classList.add('hidden');
        if (errorMessage) errorMessage.textContent = '';
    }

    function focusActivePanelControl(nextMode) {
        if (!isModalOpen()) return;
        if (nextMode === 'processing' && abortUploadBtn) {
            abortUploadBtn.focus();
            return;
        }
        if (nextMode === 'review') {
            if (transcriptInput) {
                transcriptInput.focus();
            } else if (approveBtn && !approveBtn.disabled) {
                approveBtn.focus();
            } else if (discardReviewBtn) {
                discardReviewBtn.focus();
            }
            return;
        }
        if (nextMode === 'capture') {
            if (retryBtn && !retryBtn.classList.contains('hidden') && errorBanner && !errorBanner.classList.contains('hidden')) {
                retryBtn.focus();
            } else if (recordBtn && !recordBtn.classList.contains('hidden') && !recordBtn.disabled) {
                recordBtn.focus();
            }
        }
    }

    function setPanelMode(nextMode) {
        mode = nextMode;
        if (capturePanel) capturePanel.classList.toggle('hidden', nextMode !== 'capture');
        if (processingPanel) processingPanel.classList.toggle('hidden', nextMode !== 'processing');
        if (reviewPanel) reviewPanel.classList.toggle('hidden', nextMode !== 'review');
        updatePendingDraftBanner();
        focusActivePanelControl(nextMode);
    }

    function updateRecordingControls(recorderState) {
        const isRecording = recorderState === RECORDER_STATES.RECORDING;
        const isBusy =
            recorderState === RECORDER_STATES.REQUESTING ||
            recorderState === RECORDER_STATES.STOPPING ||
            recorderState === RECORDER_STATES.SAVING;

        if (recordBtn) {
            recordBtn.classList.toggle('hidden', isRecording);
            recordBtn.disabled = isBusy;
        }
        if (stopBtn) {
            stopBtn.classList.toggle('hidden', !isRecording);
            stopBtn.disabled = !isRecording;
        }
        if (cancelRecBtn) {
            cancelRecBtn.classList.toggle('hidden', !isRecording && !isBusy);
        }
        if (fileBtn) {
            fileBtn.disabled = isRecording || isBusy;
        }
        if (recDot) {
            recDot.classList.toggle('active', isRecording);
        }
    }

    function updatePendingDraftBanner() {
        if (!pendingDraftBanner) return;
        const isErrorBannerVisible = Boolean(errorBanner && !errorBanner.classList.contains('hidden'));
        const isSameAsVisibleError = isErrorBannerVisible && Boolean(activeDraftId) && pendingDraft?.id === activeDraftId;
        const shouldShow =
            mode === 'capture' &&
            Boolean(pendingDraft) &&
            !isSameAsVisibleError &&
            (!recorder || !recorder.isRecording());

        pendingDraftBanner.classList.toggle('hidden', !shouldShow);
        if (shouldShow && pendingDraftMeta) {
            const parts = [];
            if (pendingDraft.durationMs > 0) {
                parts.push(formatElapsedTime(pendingDraft.durationMs));
            }
            if (pendingDraft.status === AUDIO_DRAFT_STATUSES.FAILED) {
                parts.push('Previous upload failed');
            } else if (pendingDraft.status === AUDIO_DRAFT_STATUSES.PROCESSED) {
                parts.push('Unreviewed draft');
            } else {
                parts.push('Pending upload');
            }
            pendingDraftMeta.textContent = parts.join(' • ');
        }
    }

    function resolveAccountScope() {
        const id = typeof getAccountId === 'function' ? getAccountId() : null;
        return typeof id === 'string' && id.trim() ? id.trim() : null;
    }

    function ensureSessionActive() {
        if (!requireSession) return true;
        if (resolveAccountScope()) return true;
        toast?.show('Sign in required to use Voice to Tasks.', 'error');
        if (typeof onAuthRequired === 'function') {
            onAuthRequired();
        }
        return false;
    }

    async function refreshPendingDrafts() {
        if (!isAudioDbSupported(indexedDBImpl)) {
            pendingDraft = null;
            if (draftBadge) draftBadge.classList.add('hidden');
            updatePendingDraftBanner();
            return [];
        }

        const accountId = resolveAccountScope();
        if (requireSession && !accountId) {
            pendingDraft = null;
            if (draftBadge) draftBadge.classList.add('hidden');
            updatePendingDraftBanner();
            return [];
        }

        try {
            const scopeOpt = requireSession || accountId !== null ? { accountId } : undefined;
            const drafts = await listPendingDraftsFn(indexedDBImpl, scopeOpt);
            pendingDraft = drafts.length > 0 ? drafts[drafts.length - 1] : null;
            if (draftBadge) {
                draftBadge.classList.toggle('hidden', drafts.length === 0);
            }
            updatePendingDraftBanner();
            return drafts;
        } catch (err) {
            console.warn('Unable to check pending audio drafts:', err);
            return [];
        }
    }

    function updateSelectedCount() {
        const count = reviewedTasks.filter((t) => t.selected).length;
        if (selectedCountBadge) {
            selectedCountBadge.textContent = `${count} selected`;
        }
        if (approveBtn) {
            approveBtn.disabled = count === 0;
        }
    }

    function renderReviewList() {
        if (!tasksList) return;
        tasksList.textContent = '';

        const isEmpty = reviewedTasks.length === 0;
        if (reviewEmpty) {
            reviewEmpty.classList.toggle('hidden', !isEmpty);
        }

        reviewedTasks.forEach((task, index) => {
            const li = doc.createElement('li');
            li.className = `voice-task-card${task.selected ? '' : ' deselected'}`;

            const topRow = doc.createElement('div');
            topRow.className = 'voice-task-top';

            const checkLabel = doc.createElement('label');
            checkLabel.className = 'voice-task-check-label';

            const checkbox = doc.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.className = 'voice-task-checkbox';
            checkbox.checked = Boolean(task.selected);
            checkbox.setAttribute('aria-label', `Select task: ${task.title || `Task ${index + 1}`}`);
            checkbox.addEventListener('change', () => {
                task.selected = checkbox.checked;
                li.classList.toggle('deselected', !task.selected);
                updateSelectedCount();
            });

            const checkText = doc.createElement('span');
            checkText.textContent = `Task ${index + 1}`;

            checkLabel.appendChild(checkbox);
            checkLabel.appendChild(checkText);

            const conf = getConfidenceMeta(task.confidence);
            const confBadge = doc.createElement('span');
            confBadge.className = `voice-confidence-badge confidence-${conf.tier}`;
            confBadge.title = 'AI extraction confidence';
            confBadge.textContent = `${conf.label} match`;

            topRow.appendChild(checkLabel);
            topRow.appendChild(confBadge);

            const fields = doc.createElement('div');
            fields.className = 'voice-task-fields';

            const titleInput = doc.createElement('input');
            titleInput.type = 'text';
            titleInput.className = 'voice-task-input voice-task-title-input';
            titleInput.value = task.title;
            titleInput.placeholder = 'Task title (required)';
            titleInput.setAttribute('aria-label', `Task ${index + 1} title`);
            titleInput.addEventListener('input', () => {
                task.title = titleInput.value;
            });

            const descInput = doc.createElement('textarea');
            descInput.rows = 2;
            descInput.className = 'voice-task-input voice-task-desc-input';
            descInput.value = task.description;
            descInput.placeholder = 'Description (optional)';
            descInput.setAttribute('aria-label', `Task ${index + 1} description`);
            descInput.addEventListener('input', () => {
                task.description = descInput.value;
            });

            const dateRow = doc.createElement('div');
            dateRow.className = 'voice-task-date-row';

            const dateInputId = `voice-task-date-${index}`;
            const dateLabel = doc.createElement('label');
            dateLabel.className = 'voice-task-date-label';
            dateLabel.htmlFor = dateInputId;
            dateLabel.textContent = 'Due Date';

            const dateInput = doc.createElement('input');
            dateInput.id = dateInputId;
            dateInput.type = 'date';
            dateInput.className = 'voice-task-input voice-task-date-input';
            dateInput.value = task.dueDate;
            dateInput.setAttribute('aria-label', `Task ${index + 1} due date`);
            dateInput.addEventListener('input', () => {
                task.dueDate = dateInput.value;
            });

            dateRow.appendChild(dateLabel);
            dateRow.appendChild(dateInput);

            fields.appendChild(titleInput);
            fields.appendChild(descInput);
            fields.appendChild(dateRow);

            li.appendChild(topRow);
            li.appendChild(fields);
            tasksList.appendChild(li);
        });

        updateSelectedCount();
    }

    function enterReviewMode({ draftId, transcriptSnippet, tasks }) {
        activeDraftId = draftId;
        clearError();

        if (transcriptInput) {
            transcriptInput.value = typeof transcriptSnippet === 'string' ? transcriptSnippet : '';
        }

        reviewedTasks = (Array.isArray(tasks) ? tasks : []).map((t) => ({
            selected: true,
            title: typeof t.title === 'string' ? t.title : '',
            description: typeof t.description === 'string' ? t.description : '',
            dueDate: typeof t.dueDate === 'string' ? t.dueDate : '',
            confidence: typeof t.confidence === 'number' ? t.confidence : 0
        }));

        renderReviewList();
        setPanelMode('review');
        setStatus('Review and edit the extracted tasks below before adding them to your list.');
    }

    async function processDraft(draftId) {
        if (!draftId) return;
        if (!ensureSessionActive()) return;
        // Prevent duplicate concurrent uploads (e.g. manual Stop + maxDurationReached)
        if (inFlightDraftId === draftId || uploadController) {
            return;
        }

        const accountId = resolveAccountScope();
        inFlightDraftId = draftId;
        activeDraftId = draftId;
        clearError();
        setPanelMode('processing');
        setStatus('Uploading saved audio draft for task extraction...');
        if (processingText) {
            processingText.textContent = 'Extracting tasks from your voice note...';
        }

        uploadController = new AbortController();
        const currentController = uploadController;

        try {
            const result = await uploadDraftFn(draftId, {
                endpoint,
                timeoutMs,
                signal: currentController.signal,
                fetchImpl,
                indexedDBImpl,
                accountId: requireSession || accountId !== null ? accountId : undefined,
                deleteOnSuccess: false
            });

            if (uploadController === currentController) {
                uploadController = null;
            }
            if (inFlightDraftId === draftId) {
                inFlightDraftId = null;
            }

            enterReviewMode({
                draftId,
                transcriptSnippet: result.transcriptSnippet,
                tasks: result.tasks
            });
            await refreshPendingDrafts();
        } catch (err) {
            if (uploadController === currentController) {
                uploadController = null;
            }
            if (inFlightDraftId === draftId) {
                inFlightDraftId = null;
            }

            updateRecordingControls(RECORDER_STATES.IDLE);

            if (!isModalOpen()) {
                // Modal was closed while upload aborted/failed: clear activeDraftId so
                // reopening always surfaces the Saved Audio Draft banner for retry/discard.
                activeDraftId = null;
                clearError();
                setPanelMode('capture');
                await refreshPendingDrafts();
                return;
            }

            const isAborted = err && err.code === 'ABORTED';
            const friendlyMsg = isAborted
                ? 'Upload cancelled. Your audio draft is saved locally — retry whenever you are ready.'
                : err?.message || 'Failed to extract tasks. Your audio draft is saved locally for retry.';

            setStatus('Upload did not complete. Your voice draft is safely saved in IndexedDB.');
            showError(friendlyMsg, { canRetry: true });
            setPanelMode('capture');
            await refreshPendingDrafts();
        }
    }

    function ensureRecorder() {
        if (recorder) return recorder;

        recorder = recorderFactory({
            maxDurationMs,
            indexedDBImpl,
            saveDraft: saveDraftFn,
            getAccountId: resolveAccountScope,
            onStateChange: (nextState) => {
                updateRecordingControls(nextState);
                if (nextState === RECORDER_STATES.REQUESTING) {
                    setStatus('Requesting microphone permission...');
                } else if (nextState === RECORDER_STATES.RECORDING) {
                    setStatus('Recording... tap Stop & Extract when finished.');
                } else if (nextState === RECORDER_STATES.STOPPING || nextState === RECORDER_STATES.SAVING) {
                    setStatus('Saving recording draft locally...');
                }
            },
            onElapsed: (ms) => {
                if (elapsedTimer) {
                    elapsedTimer.textContent = formatElapsedTime(ms);
                }
            },
            onMaxDurationReached: ({ completionPromise }) => {
                toast?.show('Max recording length reached — extracting tasks...', 'info');
                completionPromise
                    .then((capture) => {
                        if (capture && capture.draftId) {
                            return processDraft(capture.draftId);
                        }
                    })
                    .catch(() => {
                        // Handled via onError
                    });
            },
            onError: (err) => {
                updateRecordingControls(RECORDER_STATES.IDLE);
                setStatus('Could not complete recording.');
                showError(err?.message || 'Microphone recording failed.', { canRetry: Boolean(activeDraftId) });
            }
        });

        return recorder;
    }

    async function handleStartRecording() {
        if (!ensureSessionActive()) return;
        clearError();

        if (!isAudioDbSupported(indexedDBImpl)) {
            showError('IndexedDB is unavailable in this browser, so voice drafts cannot be stored.', {
                canRetry: false
            });
            return;
        }

        try {
            if (elapsedTimer) elapsedTimer.textContent = '00:00';
            const rec = ensureRecorder();
            await rec.start();
            updatePendingDraftBanner();
            if (stopBtn && !stopBtn.classList.contains('hidden')) {
                stopBtn.focus();
            }
        } catch (err) {
            if (err && err.code === 'CANCELLED') return;
            updateRecordingControls(RECORDER_STATES.IDLE);
            const message =
                err && err.code === 'UNSUPPORTED'
                    ? 'Microphone recording is unavailable in this browser/context (requires HTTPS or localhost). You can still upload an existing audio file.'
                    : err?.message || 'Failed to start microphone recording.';
            showError(message, { canRetry: false });
        }
    }

    async function handleStopRecording() {
        if (!recorder || !recorder.isRecording()) return;
        try {
            const capture = await recorder.stop();
            if (capture && capture.draftId) {
                await processDraft(capture.draftId);
            }
        } catch (err) {
            if (err && err.code === 'CANCELLED') return;
            updateRecordingControls(RECORDER_STATES.IDLE);
            showError(err?.message || 'Failed to save voice recording.', { canRetry: false });
        }
    }

    function handleCancelRecording() {
        if (recorder) {
            recorder.cancel();
        }
        if (elapsedTimer) elapsedTimer.textContent = '00:00';
        updateRecordingControls(RECORDER_STATES.IDLE);
        setStatus('Recording cancelled. Tap Start Recording or upload an audio file.');
        updatePendingDraftBanner();
    }

    async function handleAudioFileSelected(file) {
        if (!file) return;
        if (!ensureSessionActive()) return;
        clearError();

        if (!isAudioDbSupported(indexedDBImpl)) {
            showError('IndexedDB is unavailable in this browser, so audio drafts cannot be stored.', {
                canRetry: false
            });
            return;
        }

        if (file.size === 0) {
            showError('Selected audio file is empty.', { canRetry: false });
            return;
        }

        const inferredMime = inferAudioMimeType(file);
        if (!inferredMime || !inferredMime.startsWith('audio/')) {
            showError('Please choose a valid audio file (webm, mp4/m4a, mp3, ogg, wav, flac, or aac).', {
                canRetry: false
            });
            return;
        }

        if (file.size > MAX_UPLOAD_AUDIO_BYTES) {
            showError('Audio file exceeds the 10 MB maximum limit.', { canRetry: false });
            return;
        }

        try {
            setStatus('Saving audio file as a local IndexedDB draft...');
            const blobToSave = file.type ? file : new Blob([file], { type: inferredMime });
            const saved = await saveDraftFn(
                {
                    accountId: resolveAccountScope(),
                    blob: blobToSave,
                    mimeType: inferredMime,
                    durationMs: 0,
                    status: AUDIO_DRAFT_STATUSES.PENDING
                },
                indexedDBImpl
            );
            await processDraft(saved.id);
        } catch (err) {
            showError(err?.message || 'Failed to save audio file draft.', { canRetry: false });
        }
    }

    async function handleApproveTasks() {
        if (isCommitting) return;
        isCommitting = true;
        if (approveBtn) approveBtn.disabled = true;

        try {
            const result = await commitApprovedVoiceTasks({
                draftId: activeDraftId,
                tasks: reviewedTasks,
                store,
                requireSession,
                indexedDBImpl,
                completeDraftFn
            });

            if (!result.ok) {
                toast?.show(result.error, 'error');
                if (typeof result.invalidIndex === 'number' && tasksList) {
                    const inputs = tasksList.querySelectorAll('.voice-task-title-input');
                    const target = inputs[result.invalidIndex];
                    if (target) target.focus();
                }
                return;
            }

            activeDraftId = null;
            reviewedTasks = [];
            if (transcriptInput) transcriptInput.value = '';
            if (tasksList) tasksList.textContent = '';
            setPanelMode('capture');

            await refreshPendingDrafts();
            closeModal();
            toast?.show(
                `Added ${result.addedCount} ${result.addedCount === 1 ? 'task' : 'tasks'} from voice note`,
                'success'
            );
        } finally {
            isCommitting = false;
            updateSelectedCount();
        }
    }

    async function handleDiscardDraft(targetDraftId) {
        const idToDelete = targetDraftId || activeDraftId;
        if (!idToDelete) return;

        try {
            await discardDraftFn(idToDelete, indexedDBImpl);
        } catch (err) {
            console.error('Failed to discard audio draft:', err);
            toast?.show('Failed to discard draft', 'error');
            return;
        }

        if (activeDraftId === idToDelete) {
            activeDraftId = null;
        }
        reviewedTasks = [];
        if (transcriptInput) transcriptInput.value = '';
        if (tasksList) tasksList.textContent = '';
        if (elapsedTimer) elapsedTimer.textContent = '00:00';

        clearError();
        setPanelMode('capture');
        updateRecordingControls(RECORDER_STATES.IDLE);
        setStatus('Draft discarded. Record a new voice note or upload an audio clip.');
        await refreshPendingDrafts();
        toast?.show('Voice draft discarded', 'info');
    }

    async function openModal() {
        if (!modal) return;
        if (!ensureSessionActive()) return;
        if (!isModalOpen()) {
            lastFocusedElement = doc.activeElement || triggerBtn;
        }
        modal.classList.remove('hidden');

        if (mode === 'capture') {
            clearError();
            if (elapsedTimer) elapsedTimer.textContent = '00:00';
            updateRecordingControls(RECORDER_STATES.IDLE);
            setStatus('Record a voice note or upload an audio clip to extract tasks.');
        }

        await refreshPendingDrafts();
        focusActivePanelControl(mode);
    }

    function closeModal() {
        if (!modal) return;

        if (recorder && (recorder.isRecording() || recorder.getState() === RECORDER_STATES.REQUESTING)) {
            recorder.cancel();
        }

        if (uploadController) {
            uploadController.abort();
            uploadController = null;
        }

        if (fileInput) {
            fileInput.value = '';
        }

        // Preserve saved drafts in IndexedDB, but reset capture-mode activeDraftId so
        // reopening always exposes the Saved Audio Draft banner for retry/discard.
        if (mode !== 'review') {
            activeDraftId = null;
            clearError();
            setPanelMode('capture');
            updateRecordingControls(RECORDER_STATES.IDLE);
        }

        modal.classList.add('hidden');
        restoreFocusSafely(lastFocusedElement, triggerBtn);
        lastFocusedElement = null;
        refreshPendingDrafts();
    }

    function onDocumentKeydown(e) {
        if (!isModalOpen()) return;
        if (e.key === 'Escape') {
            closeModal();
            return;
        }
        handleModalFocusTrap(modal, e, doc);
    }

    function dispose() {
        if (recorder) {
            recorder.dispose();
        }
        if (uploadController) {
            uploadController.abort();
            uploadController = null;
        }
        doc.removeEventListener('keydown', onDocumentKeydown);
        if (win && typeof win.removeEventListener === 'function') {
            win.removeEventListener('pagehide', dispose);
        }
    }

    // Wire DOM listeners
    if (triggerBtn) {
        triggerBtn.addEventListener('click', openModal);
    }
    if (closeBtn) {
        closeBtn.addEventListener('click', closeModal);
    }
    if (modal) {
        modal.addEventListener('click', (e) => {
            if (e.target === modal) {
                closeModal();
            }
        });
        doc.addEventListener('keydown', onDocumentKeydown);
    }

    if (recordBtn) {
        recordBtn.addEventListener('click', handleStartRecording);
    }
    if (stopBtn) {
        stopBtn.addEventListener('click', handleStopRecording);
    }
    if (cancelRecBtn) {
        cancelRecBtn.addEventListener('click', handleCancelRecording);
    }
    if (fileBtn && fileInput) {
        fileBtn.addEventListener('click', () => fileInput.click());
        fileInput.addEventListener('change', async (e) => {
            const file = e.target.files && e.target.files[0];
            fileInput.value = '';
            await handleAudioFileSelected(file);
        });
    }
    if (abortUploadBtn) {
        abortUploadBtn.addEventListener('click', () => {
            if (uploadController) {
                uploadController.abort();
            }
        });
    }
    if (retryBtn) {
        retryBtn.addEventListener('click', () => {
            if (activeDraftId) {
                processDraft(activeDraftId);
            }
        });
    }
    if (discardErrorBtn) {
        discardErrorBtn.addEventListener('click', () => handleDiscardDraft(activeDraftId));
    }
    if (resumeDraftBtn) {
        resumeDraftBtn.addEventListener('click', () => {
            if (pendingDraft) {
                processDraft(pendingDraft.id);
            }
        });
    }
    if (discardPendingBtn) {
        discardPendingBtn.addEventListener('click', () => {
            if (pendingDraft) {
                handleDiscardDraft(pendingDraft.id);
            }
        });
    }
    if (approveBtn) {
        approveBtn.addEventListener('click', handleApproveTasks);
    }
    if (discardReviewBtn) {
        discardReviewBtn.addEventListener('click', () => handleDiscardDraft(activeDraftId));
    }

    if (win && typeof win.addEventListener === 'function') {
        win.addEventListener('pagehide', dispose);
    }

    // Recover any stale 'uploading' drafts left behind by a reload/crash, then refresh badge
    async function initializeDraftRecovery() {
        const accountId = resolveAccountScope();
        if (requireSession && !accountId) {
            pendingDraft = null;
            if (draftBadge) draftBadge.classList.add('hidden');
            updatePendingDraftBanner();
            return [];
        }
        try {
            if (isAudioDbSupported(indexedDBImpl)) {
                const scopeOpt = requireSession || accountId !== null ? { accountId } : {};
                await recoverStaleDraftsFn(scopeOpt, indexedDBImpl);
            }
        } catch (err) {
            console.warn('Stale audio draft recovery skipped:', err);
        }
        return refreshPendingDrafts();
    }

    /**
     * Called on sign-out or account switch: cancels active recording, aborts any
     * in-flight upload, clears sensitive in-memory UI state, and refreshes drafts
     * scoped to the new account (if signed in).
     */
    async function resetForAccountChange({ recover = false } = {}) {
        if (recorder) {
            recorder.cancel();
        }
        if (uploadController) {
            uploadController.abort();
            uploadController = null;
        }

        inFlightDraftId = null;
        activeDraftId = null;
        pendingDraft = null;
        reviewedTasks = [];

        if (transcriptInput) transcriptInput.value = '';
        if (tasksList) tasksList.textContent = '';
        if (elapsedTimer) elapsedTimer.textContent = '00:00';
        if (fileInput) fileInput.value = '';

        clearError();
        setPanelMode('capture');
        updateRecordingControls(RECORDER_STATES.IDLE);

        if (modal) {
            modal.classList.add('hidden');
        }
        if (draftBadge) {
            draftBadge.classList.add('hidden');
        }

        if (recover) {
            await initializeDraftRecovery();
        } else {
            updatePendingDraftBanner();
        }
    }

    initializeDraftRecovery();

    return {
        openModal,
        closeModal,
        processDraft,
        refreshPendingDrafts,
        initializeDraftRecovery,
        resetForAccountChange,
        dispose
    };
}
