import { handleModalFocusTrap, restoreFocusSafely } from './focusTrap.js';

export function initTasksView({
    store,
    toast,
    doc = document,
    win = typeof window !== 'undefined' ? window : null
}) {
    const get = (id) => doc.getElementById(id);

    const taskList = get('task-list');
    const historyList = get('history-list');
    const emptyStateTodo = get('empty-state');
    const emptyStateHistory = get('history-empty');

    const pendingStats = {
        view: get('pending-count'),
        profile: get('profile-stat-pending')
    };
    const completedStats = {
        view: get('completed-count-badge'),
        profile: get('profile-stat-completed')
    };

    const quickBtn = get('quick-add-btn');
    const quickIn = get('quick-task-input');

    const fabBtn = get('fab-add-btn');
    const taskModal = get('add-task-modal');
    const closeModalBtn = get('close-modal-btn');
    const addTaskForm = get('add-task-form');
    const modalTitle = get('task-title');
    const modalDesc = get('task-desc');
    const modalDate = get('task-date');

    function handleToggleTask(id) {
        const result = store.toggleTask(id);
        if (!result.task) return;
        if (!result.ok) {
            toast.show('Failed to save tasks', 'error');
            return;
        }
        if (result.task.completed) {
            toast.show('Task completed', 'success');
        }
    }

    function handleDeleteTask(id) {
        const result = store.deleteTask(id);
        if (!result.removed) return;
        if (!result.ok) {
            toast.show('Failed to save tasks', 'error');
            return;
        }

        const removedId = result.removed.id;
        toast.show('Task deleted', 'info', {
            duration: 5000,
            actionLabel: 'Undo',
            onAction: () => {
                const undoRes = store.undoDeleteTask();
                if (!undoRes.restored) return;
                if (!undoRes.ok) {
                    toast.show('Failed to save tasks', 'error');
                    return;
                }
                toast.show('Task restored', 'success');
            },
            onDismiss: () => {
                store.clearLastDeleted(removedId);
            }
        });
    }

    function createTaskElement(task) {
        const li = doc.createElement('li');
        li.className = 'task-item';

        const taskLeft = doc.createElement('div');
        taskLeft.className = 'task-left';
        taskLeft.setAttribute('role', 'button');
        taskLeft.tabIndex = 0;
        taskLeft.setAttribute('aria-pressed', String(Boolean(task.completed)));
        taskLeft.setAttribute(
            'aria-label',
            `${task.completed ? 'Mark incomplete' : 'Mark complete'}: ${task.title}`
        );
        taskLeft.addEventListener('click', () => handleToggleTask(task.id));
        taskLeft.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                handleToggleTask(task.id);
            }
        });

        const checkbox = doc.createElement('div');
        checkbox.className = task.completed ? 'task-checkbox checked' : 'task-checkbox';
        checkbox.setAttribute('aria-hidden', 'true');

        const content = doc.createElement('div');
        content.className = 'task-content';

        const titleSpan = doc.createElement('span');
        titleSpan.className = 'task-title';
        titleSpan.textContent = task.title;
        content.appendChild(titleSpan);

        if (task.description && task.description.trim()) {
            const descSpan = doc.createElement('span');
            descSpan.className = 'task-sub task-desc';
            descSpan.textContent = task.description.trim();
            content.appendChild(descSpan);
        }

        if (task.dueDate) {
            const dateSpan = doc.createElement('span');
            dateSpan.className = 'task-date-chip';
            dateSpan.textContent = `Due ${task.dueDate}`;
            content.appendChild(dateSpan);
        }

        taskLeft.appendChild(checkbox);
        taskLeft.appendChild(content);

        const deleteBtn = doc.createElement('button');
        deleteBtn.type = 'button';
        deleteBtn.className = 'delete-btn';
        deleteBtn.setAttribute('aria-label', `Delete task: ${task.title}`);
        deleteBtn.title = 'Delete task';
        const svgNS = 'http://www.w3.org/2000/svg';
        if (typeof doc.createElementNS === 'function') {
            const trashSvg = doc.createElementNS(svgNS, 'svg');
            trashSvg.setAttribute('viewBox', '0 0 24 24');
            trashSvg.setAttribute('aria-hidden', 'true');
            const trashPath = doc.createElementNS(svgNS, 'path');
            trashPath.setAttribute(
                'd',
                'M3 6h18m-2 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2'
            );
            trashPath.setAttribute('fill', 'none');
            trashPath.setAttribute('stroke', 'currentColor');
            trashPath.setAttribute('stroke-width', '1.8');
            trashPath.setAttribute('stroke-linecap', 'round');
            trashPath.setAttribute('stroke-linejoin', 'round');
            trashSvg.appendChild(trashPath);
            deleteBtn.appendChild(trashSvg);
        } else {
            deleteBtn.textContent = '×';
        }
        deleteBtn.addEventListener('click', () => handleDeleteTask(task.id));

        li.appendChild(taskLeft);
        li.appendChild(deleteBtn);

        return li;
    }

    function renderTodoList(tasks) {
        if (!taskList) return;
        const pendingTasks = tasks.filter((t) => !t.completed);

        taskList.textContent = '';
        const count = pendingTasks.length;

        if (pendingStats.view) pendingStats.view.textContent = String(count);
        if (pendingStats.profile) pendingStats.profile.textContent = String(count);

        if (count === 0 && emptyStateTodo) {
            emptyStateTodo.style.display = 'block';
        } else {
            if (emptyStateTodo) emptyStateTodo.style.display = 'none';
            pendingTasks.forEach((task) => taskList.appendChild(createTaskElement(task)));
        }
    }

    function renderHistoryList(tasks) {
        if (!historyList) return;
        const completedTasks = tasks.filter((t) => t.completed);

        historyList.textContent = '';
        const count = completedTasks.length;

        if (completedStats.view) completedStats.view.textContent = String(count);
        if (completedStats.profile) completedStats.profile.textContent = String(count);

        if (count === 0 && emptyStateHistory) {
            emptyStateHistory.style.display = 'block';
        } else {
            if (emptyStateHistory) emptyStateHistory.style.display = 'none';
            completedTasks.forEach((task) => {
                const el = createTaskElement(task);
                el.classList.add('completed');
                historyList.appendChild(el);
            });
        }
    }

    function render(state = store.getState()) {
        renderTodoList(state.tasks);
        renderHistoryList(state.tasks);
    }

    let lastFocusedElement = null;

    function openModal() {
        if (!taskModal) return;
        lastFocusedElement = doc.activeElement || fabBtn;
        taskModal.classList.remove('hidden');
        if (modalTitle) modalTitle.focus();
    }

    function closeModal() {
        if (!taskModal) return;
        taskModal.classList.add('hidden');
        if (addTaskForm) addTaskForm.reset();
        restoreFocusSafely(lastFocusedElement, fabBtn);
        lastFocusedElement = null;
    }

    function submitQuickTask() {
        if (!quickIn) return;
        const title = quickIn.value.trim();
        if (!title) return;
        const result = store.addTask(title);
        if (!result.ok) {
            toast.show('Failed to save tasks', 'error');
            return;
        }
        quickIn.value = '';
    }

    // Quick Add (using keydown instead of deprecated keypress)
    if (quickBtn && quickIn) {
        quickBtn.addEventListener('click', submitQuickTask);
        quickIn.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                submitQuickTask();
            }
        });
    }

    // FAB & Modal (with Escape key & backdrop click close)
    if (fabBtn && taskModal) {
        fabBtn.addEventListener('click', openModal);
    }
    if (closeModalBtn && taskModal) {
        closeModalBtn.addEventListener('click', closeModal);
    }
    function onDocumentKeydown(e) {
        if (!taskModal || taskModal.classList.contains('hidden')) return;
        if (e.key === 'Escape') {
            closeModal();
            return;
        }
        handleModalFocusTrap(taskModal, e, doc);
    }

    if (taskModal) {
        taskModal.addEventListener('click', (e) => {
            if (e.target === taskModal) {
                closeModal();
            }
        });
        doc.addEventListener('keydown', onDocumentKeydown);
    }
    if (addTaskForm) {
        addTaskForm.addEventListener('submit', (e) => {
            e.preventDefault();
            const title = modalTitle ? modalTitle.value.trim() : '';
            if (!title) return;

            const desc = modalDesc ? modalDesc.value : '';
            const date = modalDate ? modalDate.value : '';
            const result = store.addTask(title, desc, date);
            if (!result.ok) {
                toast.show('Failed to save tasks', 'error');
                return;
            }
            closeModal();
            toast.show('Task added', 'success');
        });
    }

    function dispose() {
        doc.removeEventListener('keydown', onDocumentKeydown);
        if (win && typeof win.removeEventListener === 'function') {
            win.removeEventListener('pagehide', dispose);
        }
    }

    if (win && typeof win.addEventListener === 'function') {
        win.addEventListener('pagehide', dispose);
    }

    return { render, openModal, closeModal, dispose };
}
