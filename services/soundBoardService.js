// ====================
// SOUND BOARD SERVICE
// ====================

const SOUND_NAME_MAX_LENGTH = 24;
const SOUND_FILE_MAX_BYTES = 5 * 1024 * 1024;

function normalizeSoundName(value) {
    if (typeof value !== 'string') return '';
    return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
}

function validateSoundName(value) {
    const name = normalizeSoundName(value);
    if (!name) return { valid: false, error: 'Give the clip a name.' };
    if (Array.from(name).length > SOUND_NAME_MAX_LENGTH) {
        return { valid: false, error: `Clip names are limited to ${SOUND_NAME_MAX_LENGTH} characters.` };
    }
    return { valid: true, name };
}

function validateSoundFile(file) {
    if (!file || typeof file.name !== 'string' || !/\.mp3$/i.test(file.name)) {
        return { valid: false, error: 'Choose an MP3 file (.mp3).' };
    }
    if (!Number.isFinite(file.size) || file.size <= 0) {
        return { valid: false, error: 'Choose a non-empty MP3 file.' };
    }
    if (file.size > SOUND_FILE_MAX_BYTES) {
        return { valid: false, error: 'MP3 files must be no larger than 5 MB.' };
    }
    if (typeof file.type === 'string' && file.type) {
        const mime = file.type.split(';')[0].trim().toLowerCase();
        if (!['audio/mpeg', 'audio/mp3', 'audio/x-mpeg', 'audio/mpeg3', 'audio/x-mp3'].includes(mime)) {
            return { valid: false, error: 'Choose an MP3 file (.mp3).' };
        }
    }
    return { valid: true };
}

function formatFileSize(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '';
    if (bytes < 1024) return `${bytes} bytes`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function applySoundboardOverrides(urls, overrides) {
    if (!urls || !overrides || typeof overrides !== 'object' || Array.isArray(overrides)) return 0;
    if (!Array.isArray(urls.randomSoundsCollection)) return 0;
    if (!urls.soundLabels || typeof urls.soundLabels !== 'object') urls.soundLabels = {};
    let applied = 0;
    for (const [slotKey, override] of Object.entries(overrides)) {
        const match = /^([1-5])-([1-9]|1[0-9]|20)$/.exec(slotKey);
        if (!match) continue;
        const setIndex = Number(match[1]) - 1;
        const trackIndex = Number(match[2]) - 1;
        const set = urls.randomSoundsCollection[setIndex];
        if (!Array.isArray(set) || trackIndex < 0 || trackIndex >= set.length) continue;
        if (!override || typeof override.url !== 'string' || typeof override.name !== 'string') continue;
        try {
            if (new URL(override.url).protocol !== 'https:') continue;
        } catch {
            continue;
        }
        if (!override.url || !override.name) continue;
        set[trackIndex] = override.url;
        urls.soundLabels[override.url] = override.name;
        applied += 1;
    }
    return applied;
}

/**
 * Manages the interactive soundboard with tabbed sound sets, edit mode, and
 * MP3 replacement dialogs.
 */
class SoundBoardService {
    constructor(urls, dependencies = {}) {
        this.urls = urls || {};
        this.apiService = dependencies.apiService || null;
        this.adminService = dependencies.adminService || null;
        this.domService = dependencies.domService || null;
        this.currentTab = 0;
        this.editMode = false;
        this.editorBound = false;
        this.pendingSlot = null;
        this.pendingFile = null;
        this.previewUrl = '';
        this.isUploading = false;
        this.isAuthSubmitting = false;
        this.pendingAuthAction = null;
        this.lastFocusedElement = null;
        this.auditionAudio = null;
    }

    getClearance() {
        return this.adminService?.getClearance?.() || this.apiService?.getClearance?.() || 0;
    }

    getSlotUrl(setIndex, trackIndex) {
        return this.urls.randomSoundsCollection?.[setIndex]?.[trackIndex] || '';
    }

    getSlotLabel(setIndex, trackIndex) {
        return this.getSoundLabel(this.getSlotUrl(setIndex, trackIndex));
    }

    applyOverride(override) {
        if (!override || typeof override.url !== 'string' || typeof override.name !== 'string') return false;
        return applySoundboardOverrides(this.urls, { [`${override.set}-${override.track}`]: override }) > 0;
    }

    init() {
        this.bindEditorUi();
        this.renderTabs();
        this.renderGrid();
    }

    renderTabs() {
        const tabsContainer = document.querySelector('#soundboard .tabs') || document.querySelector('.tabs');
        const soundSets = this.urls.randomSoundsCollection || [];
        if (!tabsContainer || !Array.isArray(soundSets)) return;
        if (this.currentTab >= soundSets.length) this.currentTab = 0;
        tabsContainer.innerHTML = '';
        soundSets.forEach((_, index) => {
            const tab = document.createElement('div');
            tab.className = 'tab' + (index === this.currentTab ? ' active' : '');
            tab.setAttribute('role', 'tab');
            tab.setAttribute('aria-selected', String(index === this.currentTab));
            tab.dataset.tab = index;
            tab.textContent = `Set ${index + 1}`;
            tab.addEventListener('click', () => {
                this.currentTab = index;
                this.renderTabs();
                this.renderGrid();
            });
            tabsContainer.appendChild(tab);
        });
    }

    renderGrid() {
        const grid = document.querySelector('#soundboard .grid') || document.querySelector('.grid');
        const soundSets = this.urls.randomSoundsCollection || [];
        if (!grid || !Array.isArray(soundSets)) return;
        if (this.currentTab >= soundSets.length) this.currentTab = 0;
        grid.innerHTML = '';
        const set = soundSets[this.currentTab] || [];
        set.forEach((sound, i) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'sound-tile' + (this.editMode ? ' sound-tile--edit' : '');
            const numberSpan = document.createElement('span');
            numberSpan.className = 'sound-tile-number';
            numberSpan.textContent = i + 1;
            const labelSpan = document.createElement('span');
            labelSpan.className = 'sound-tile-label';
            labelSpan.textContent = this.getSoundLabel(sound);
            btn.append(numberSpan, labelSpan);
            if (this.editMode) {
                btn.setAttribute('aria-label', `Edit Set ${this.currentTab + 1}, clip ${i + 1}: ${labelSpan.textContent}`);
                const badge = document.createElement('span');
                badge.className = 'sound-tile-edit-badge';
                badge.setAttribute('aria-hidden', 'true');
                badge.textContent = '✎';
                btn.appendChild(badge);
                btn.addEventListener('click', () => this.openClipDialog(this.currentTab, i));
            } else {
                btn.setAttribute('aria-label', `${i + 1}. ${labelSpan.textContent}`);
                btn.addEventListener('click', () => this.playSound(sound));
            }
            grid.appendChild(btn);
        });
    }

    playSound(url) {
        if (typeof Audio === 'undefined') return;
        const audio = new Audio(url);
        const playback = audio.play();
        if (playback && typeof playback.catch === 'function') {
            playback.catch(error => console.info('Soundboard clip could not play:', error?.message || error));
        }
    }

    playAudioSafely(audio, description) {
        if (!audio || typeof audio.play !== 'function') return;
        const playback = audio.play();
        if (playback && typeof playback.catch === 'function') {
            playback.catch(error => console.info(`${description} could not play:`, error?.message || error));
        }
    }

    showToast(message, type = 'success') {
        this.domService?.showToast?.(message, type);
    }

    setEditMode(enabled) {
        this.editMode = Boolean(enabled);
        const soundboard = document.querySelector('#soundboard');
        soundboard?.classList.toggle('soundboard--editing', this.editMode);
        const editButton = document.getElementById('soundboard-edit-btn');
        if (editButton) {
            editButton.setAttribute('aria-pressed', String(this.editMode));
            editButton.classList.toggle('soundboard-edit-btn--active', this.editMode);
            const label = editButton.querySelector('#soundboard-edit-label') || editButton.querySelector('.soundboard-edit-label');
            if (label) label.textContent = this.editMode ? 'Done' : 'Edit';
        }
        if (!this.editMode) this.closeClipDialog();
        this.renderGrid();
    }

    toggleEditMode() {
        if (this.editMode) {
            this.setEditMode(false);
            return;
        }
        if (this.getClearance() >= 1) {
            this.setEditMode(true);
            return;
        }
        this.openClearanceDialog({
            message: 'Enter the Level 1 clearance code to replace sound clips.',
            onSuccess: () => this.setEditMode(true)
        });
    }

    bindEditorUi() {
        if (typeof document === 'undefined' || this.editorBound) return;
        this.editorBound = true;
        const editButton = document.getElementById('soundboard-edit-btn');
        editButton?.addEventListener('click', () => this.toggleEditMode());

        const clipDialog = document.getElementById('sound-clip-dialog');
        const clipClose = document.getElementById('sound-clip-close');
        const clipCancel = document.getElementById('sound-clip-cancel');
        const clipName = document.getElementById('sound-clip-name');
        const clipFileInput = document.getElementById('sound-clip-file');
        const clipSubmit = document.getElementById('sound-clip-submit');
        const dropzone = document.getElementById('sound-clip-dropzone');
        const playCurrent = document.getElementById('sound-clip-play-current');
        const clearFile = document.getElementById('sound-clip-clear-file');
        clipClose?.addEventListener('click', () => this.closeClipDialog());
        clipCancel?.addEventListener('click', () => this.closeClipDialog());
        playCurrent?.addEventListener('click', () => this.playCurrentClip());
        clearFile?.addEventListener('click', () => this.clearPendingFile());
        clipName?.addEventListener('input', () => {
            this.updateNameCount();
            this.updateSubmitState();
        });
        clipFileInput?.addEventListener('change', () => this.handleFileSelection(clipFileInput.files?.[0]));
        clipSubmit?.addEventListener('click', () => this.submitClipReplacement());
        dropzone?.addEventListener('click', () => clipFileInput?.click());
        dropzone?.addEventListener('keydown', event => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                clipFileInput?.click();
            }
        });
        dropzone?.addEventListener('dragover', event => {
            event.preventDefault();
            dropzone.classList.add('sound-dropzone--dragging');
        });
        dropzone?.addEventListener('dragleave', () => dropzone.classList.remove('sound-dropzone--dragging'));
        dropzone?.addEventListener('drop', event => {
            event.preventDefault();
            dropzone.classList.remove('sound-dropzone--dragging');
            this.handleFileSelection(event.dataTransfer?.files?.[0]);
        });
        clipDialog?.addEventListener('click', event => {
            if (event.target === clipDialog && !this.isUploading) this.closeClipDialog();
        });
        clipDialog?.addEventListener('keydown', event => this.trapFocus(event, clipDialog));

        const clearanceDialog = document.getElementById('clearance-dialog');
        const clearanceForm = document.getElementById('clearance-form');
        const clearanceCancel = document.getElementById('clearance-cancel');
        clearanceForm?.addEventListener('submit', event => {
            event.preventDefault();
            this.submitClearanceLogin();
        });
        clearanceCancel?.addEventListener('click', () => this.cancelClearanceDialog());
        clearanceDialog?.addEventListener('click', event => {
            if (event.target === clearanceDialog && !this.isAuthSubmitting) this.cancelClearanceDialog();
        });
        clearanceDialog?.addEventListener('keydown', event => this.trapFocus(event, clearanceDialog));

        document.addEventListener('keydown', event => this.onGlobalKeyDown(event));
    }

    onGlobalKeyDown(event) {
        if (event.key !== 'Escape') return;
        const clearanceDialog = document.getElementById('clearance-dialog');
        const clipDialog = document.getElementById('sound-clip-dialog');
        if (clearanceDialog && !clearanceDialog.hidden && !this.isAuthSubmitting) {
            this.cancelClearanceDialog();
            return;
        }
        if (clipDialog && !clipDialog.hidden && !this.isUploading) {
            this.closeClipDialog();
        }
    }

    trapFocus(event, dialog) {
        if (event.key !== 'Tab') return;
        const focusable = [...dialog.querySelectorAll('button:not([disabled]), input:not([disabled]), audio[controls], [tabindex]:not([tabindex="-1"])')]
            .filter(element => !element.hidden && element.offsetParent !== null);
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    }

    isDialogOpen(id) {
        const dialog = document.getElementById(id);
        return Boolean(dialog && !dialog.hidden);
    }

    openClipDialog(setIndex, trackIndex) {
        if (!this.editMode || typeof document === 'undefined') return;
        const url = this.getSlotUrl(setIndex, trackIndex);
        if (!url) return;
        this.lastFocusedElement = document.activeElement instanceof Element ? document.activeElement : null;
        this.pendingSlot = { setIndex, trackIndex, set: setIndex + 1, track: trackIndex + 1, url };
        this.stopAudition();
        this.resetFileState();

        const dialog = document.getElementById('sound-clip-dialog');
        const target = document.getElementById('sound-clip-target');
        const currentLabel = document.getElementById('sound-clip-current-label');
        const nameInput = document.getElementById('sound-clip-name');
        const error = document.getElementById('sound-clip-error');
        if (target) target.textContent = `Set ${setIndex + 1} · Clip ${trackIndex + 1}`;
        if (currentLabel) currentLabel.textContent = this.getSlotLabel(setIndex, trackIndex);
        if (nameInput) {
            nameInput.value = this.getSlotLabel(setIndex, trackIndex);
            this.updateNameCount();
        }
        if (error) error.textContent = '';
        this.updateSubmitState();
        if (dialog) dialog.hidden = false;
        if (nameInput) {
            nameInput.focus();
            nameInput.select?.();
        }
    }

    closeClipDialog() {
        if (this.isUploading) return;
        const dialog = document.getElementById('sound-clip-dialog');
        if (!dialog || dialog.hidden) return;
        this.stopAudition();
        this.resetFileState();
        this.pendingSlot = null;
        dialog.hidden = true;
        if (this.lastFocusedElement?.focus) {
            try { this.lastFocusedElement.focus(); } catch {}
        }
    }

    resetFileState() {
        if (this.previewUrl && typeof URL !== 'undefined' && URL.revokeObjectURL) {
            try { URL.revokeObjectURL(this.previewUrl); } catch {}
        }
        this.previewUrl = '';
        this.pendingFile = null;
        const preview = document.getElementById('sound-clip-preview');
        const fileInfo = document.getElementById('sound-clip-file-info');
        const fileInput = document.getElementById('sound-clip-file');
        if (preview) {
            preview.pause?.();
            preview.removeAttribute('src');
            preview.hidden = true;
        }
        if (fileInfo) fileInfo.hidden = true;
        if (fileInput) fileInput.value = '';
    }

    clearPendingFile() {
        this.resetFileState();
        this.updateSubmitState();
    }

    handleFileSelection(file) {
        const error = document.getElementById('sound-clip-error');
        const fileInfo = document.getElementById('sound-clip-file-info');
        const fileName = document.getElementById('sound-clip-file-name');
        const fileSize = document.getElementById('sound-clip-file-size');
        const preview = document.getElementById('sound-clip-preview');
        if (!file) {
            this.resetFileState();
            this.updateSubmitState();
            return;
        }
        const result = validateSoundFile(file);
        if (!result.valid) {
            this.resetFileState();
            if (error) error.textContent = result.error;
            this.updateSubmitState();
            return;
        }
        this.pendingFile = file;
        if (error) error.textContent = '';
        if (fileName) fileName.textContent = file.name;
        if (fileSize) fileSize.textContent = formatFileSize(file.size);
        if (fileInfo) fileInfo.hidden = false;
        if (preview && typeof URL !== 'undefined' && URL.createObjectURL) {
            this.previewUrl = URL.createObjectURL(file);
            preview.src = this.previewUrl;
            preview.hidden = false;
        }
        this.updateSubmitState();
    }

    updateNameCount() {
        const nameInput = document.getElementById('sound-clip-name');
        const count = document.getElementById('sound-clip-name-count');
        if (!nameInput || !count) return;
        count.textContent = `${Array.from(nameInput.value).length}/${SOUND_NAME_MAX_LENGTH}`;
    }

    updateSubmitState() {
        const submit = document.getElementById('sound-clip-submit');
        if (!submit) return;
        if (this.isUploading) {
            submit.disabled = true;
            submit.textContent = 'Uploading…';
            return;
        }
        const nameInput = document.getElementById('sound-clip-name');
        const validName = nameInput ? validateSoundName(nameInput.value).valid : false;
        const validFile = this.pendingFile ? validateSoundFile(this.pendingFile).valid : false;
        submit.disabled = !(validName && validFile);
        submit.textContent = 'Replace clip';
    }

    setClipDialogBusy(busy) {
        this.isUploading = busy;
        const dialog = document.getElementById('sound-clip-dialog');
        if (!dialog) return;
        dialog.querySelectorAll('#sound-clip-name, #sound-clip-file, #sound-clip-submit, #sound-clip-cancel, #sound-clip-close, #sound-clip-play-current, #sound-clip-clear-file').forEach(element => {
            element.disabled = busy;
        });
        this.updateSubmitState();
    }

    stopAudition() {
        if (this.auditionAudio) {
            try { this.auditionAudio.pause(); } catch {}
            this.auditionAudio = null;
        }
    }

    playCurrentClip() {
        if (!this.pendingSlot?.url || typeof Audio === 'undefined') return;
        this.stopAudition();
        this.auditionAudio = new Audio(this.pendingSlot.url);
        this.playAudioSafely(this.auditionAudio, 'Current clip');
    }

    async submitClipReplacement() {
        if (this.isUploading || !this.pendingSlot) return;
        const error = document.getElementById('sound-clip-error');
        const nameInput = document.getElementById('sound-clip-name');
        const nameResult = validateSoundName(nameInput?.value || '');
        if (!nameResult.valid) {
            if (error) error.textContent = nameResult.error;
            nameInput?.focus();
            return;
        }
        if (!this.pendingFile) {
            if (error) error.textContent = 'Choose an MP3 file.';
            return;
        }
        const fileResult = validateSoundFile(this.pendingFile);
        if (!fileResult.valid) {
            if (error) error.textContent = fileResult.error;
            return;
        }
        if (!this.apiService) {
            if (error) error.textContent = 'Upload service is not ready. Please try again.';
            return;
        }
        this.setClipDialogBusy(true);
        if (error) error.textContent = '';
        try {
            const result = await this.apiService.uploadSoundReplacement(this.pendingFile, {
                set: this.pendingSlot.set,
                track: this.pendingSlot.track,
                name: nameResult.name
            });
            const override = result.override || result;
            if (!this.applyOverride(override)) {
                throw new Error('The replacement was saved, but the local soundboard did not update.');
            }
            this.setClipDialogBusy(false);
            this.closeClipDialog();
            this.renderGrid();
            const editButton = document.getElementById('soundboard-edit-btn');
            if (editButton) editButton.focus();
            this.showToast('Clip replaced.', 'success');
        } catch (err) {
            this.setClipDialogBusy(false);
            if (err?.code === 'SESSION_EXPIRED') {
                this.openClearanceDialog({
                    message: 'Your session expired. Enter your clearance code to finish replacing this clip.',
                    onSuccess: () => this.submitClipReplacement()
                });
                return;
            }
            if (error) error.textContent = err?.message || 'Upload failed. Please try again.';
        }
    }

    openClearanceDialog({ message, onSuccess }) {
        if (typeof document === 'undefined') return;
        this.lastFocusedElement = document.activeElement instanceof Element ? document.activeElement : null;
        this.pendingAuthAction = onSuccess;
        this.isAuthSubmitting = false;
        const dialog = document.getElementById('clearance-dialog');
        const messageEl = document.getElementById('clearance-dialog-message');
        const passwordInput = document.getElementById('clearance-password');
        const error = document.getElementById('clearance-error');
        const submit = document.getElementById('clearance-submit');
        if (messageEl) messageEl.textContent = message || 'Enter the Level 1 clearance code to replace sound clips.';
        if (passwordInput) passwordInput.value = '';
        if (error) error.textContent = '';
        if (submit) {
            submit.disabled = false;
            submit.textContent = 'Unlock';
        }
        if (dialog) dialog.hidden = false;
        if (passwordInput) passwordInput.focus();
    }

    cancelClearanceDialog() {
        if (this.isAuthSubmitting) return;
        const dialog = document.getElementById('clearance-dialog');
        if (!dialog || dialog.hidden) return;
        this.pendingAuthAction = null;
        this.isAuthSubmitting = false;
        const passwordInput = document.getElementById('clearance-password');
        const error = document.getElementById('clearance-error');
        const submit = document.getElementById('clearance-submit');
        if (passwordInput) passwordInput.value = '';
        if (error) error.textContent = '';
        if (submit) {
            submit.disabled = false;
            submit.textContent = 'Unlock';
        }
        dialog.hidden = true;
        if (this.lastFocusedElement?.focus) {
            try { this.lastFocusedElement.focus(); } catch {}
        }
    }

    async submitClearanceLogin() {
        if (this.isAuthSubmitting) return;
        const passwordInput = document.getElementById('clearance-password');
        const error = document.getElementById('clearance-error');
        const submit = document.getElementById('clearance-submit');
        const password = passwordInput?.value || '';
        if (!password) {
            if (error) error.textContent = 'Enter your clearance code.';
            passwordInput?.focus();
            return;
        }
        if (!this.adminService && !this.apiService) {
            if (error) error.textContent = 'Login service is not ready. Please try again.';
            return;
        }
        this.isAuthSubmitting = true;
        if (submit) {
            submit.disabled = true;
            submit.textContent = 'Unlocking…';
        }
        if (error) error.textContent = '';
        let result = { level: 0, error: 'Invalid clearance code' };
        try {
            if (this.adminService?.loginWithResult) {
                result = await this.adminService.loginWithResult(password);
            } else if (this.apiService?.login) {
                result = { level: await this.apiService.login(password) };
            }
        } catch (err) {
            result = { level: 0, error: err?.message || 'Invalid clearance code' };
        }
        this.isAuthSubmitting = false;
        if (result.level >= 1) {
            const action = this.pendingAuthAction;
            this.pendingAuthAction = null;
            const dialog = document.getElementById('clearance-dialog');
            if (passwordInput) passwordInput.value = '';
            if (submit) {
                submit.disabled = false;
                submit.textContent = 'Unlock';
            }
            if (dialog) dialog.hidden = true;
            this.showToast(`Level ${result.level} access granted`, 'success');
            action?.();
            return;
        }
        if (submit) {
            submit.disabled = false;
            submit.textContent = 'Unlock';
        }
        if (error) error.textContent = result.error || 'Invalid clearance code';
        if (passwordInput) {
            passwordInput.focus();
            passwordInput.select?.();
        }
    }

    /**
     * Resolve a display label for a sound button. Uses the preserved original
     * filename label from urls.json when available, otherwise derives one from
     * the slugged URL.
     */
    getSoundLabel(sound) {
        const mappedLabel = this.urls?.soundLabels?.[sound];
        if (typeof mappedLabel === 'string' && mappedLabel) {
            return mappedLabel;
        }
        const filename = String(sound).split('/').pop().split('?')[0].replace(/\.[^.]+$/, '');
        let label = filename;
        try {
            label = decodeURIComponent(filename);
        } catch (error) {
            console.warn('Could not decode sound label:', filename, error);
        }
        return label.replace(/^\d+\s*-\s*/, '').replace(/[-_]+/g, ' ');
    }
}

// Export for use in other modules
if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        SoundBoardService,
        SOUND_NAME_MAX_LENGTH,
        SOUND_FILE_MAX_BYTES,
        normalizeSoundName,
        validateSoundName,
        validateSoundFile,
        formatFileSize,
        applySoundboardOverrides
    };
}
