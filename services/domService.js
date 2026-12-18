// ====================
// DOM SERVICE
// ====================

/**
 * Handles DOM manipulation and UI state management
 */
class DOMService {
    constructor() {
        this.elements = this.getElements();
        this.player = null;
        this.toastTimer = null;
        this.boundToastRequest = event => this.showToast(
            event.detail?.message || '',
            event.detail?.type || 'info',
            { persistent: event.detail?.persistent === true }
        );
        document.addEventListener('chunkplayer:toast', this.boundToastRequest);
        this.elements.toastClose?.addEventListener('click', () => this.hideToast());
        this.currentSourceUrl = '';
        this.setupSourceLink();
        this.setupPlayer();
    }

    /**
     * Cache all DOM element references
     * @returns {Object} Object containing all DOM elements
     */
    getElements() {
        return {
            videoPlayer: document.getElementById("videoPlayer"),
            d20RollerVideo: document.getElementById("d20RollerVideo"),
            container: document.querySelector(".container"),
            videoContainer: document.querySelector(".videoContainer"),
            timerContainer: document.querySelector(".timer-container"),
            posterSection: document.querySelector(".poster-section"),
            sundayDiv: document.querySelector(".sunday-div"),
            poster1: document.getElementById("poster-image-1"),
            poster2: document.getElementById("poster-image-2"),
            jokerTiltControl: document.getElementById("joker-tilt-control"),
            todaysPoster: document.querySelector("#todays-poster"),
            todaysPosterContainer: document.getElementById("todays-poster-container"),
            rollButton: document.getElementById("roll-button"),
            deyeIdleVideo: document.getElementById("deye-idle"),
            deyeHoverVideo: document.getElementById("deye-hover"),
            diceAndTextContainer: document.getElementById("dice-and-text-container"),
            flipButton: document.getElementById("flip-button"),
            chunkSelector: document.getElementById("chunkSelector"),
            archiveButton: document.querySelector(".archive-button"),
            dayCountDisplay: document.getElementById("dayCount"),
            numberDisplay: document.querySelector(".numberDisplay"),
            epTitle: document.querySelector(".ep-title"),
            countdownTimer: document.getElementById("countdown-timer"),
            randomAudio: document.getElementById("randomAudio"),
            diceAudio: document.getElementById("diceAudio"),
            morbiusSound: document.getElementById("morbius-sound"),
            sonic: document.querySelector("#sonic"),

            // Admin section
            adminSection: document.getElementById("admin-section"),
            adminToggleBtn: document.getElementById("admin-toggle-btn"),
            sourceLinkBtn: document.getElementById("source-link-btn"),
            adminPanel: document.getElementById("admin-panel"),
            adminLogin: document.getElementById("admin-login"),
            adminPassword: document.getElementById("admin-password"),
            adminLoginBtn: document.getElementById("admin-login-btn"),
            adminError: document.getElementById("admin-error"),
            adminLevel1: document.getElementById("admin-level-1"),
            adminLevel2: document.getElementById("admin-level-2"),
            punishmentReportBtn: document.getElementById("punishment-report-btn"),
            clearGraffitiBtn: document.getElementById("clear-graffiti-btn"),
            logoBgColorBtn: document.getElementById("logo-bg-color-btn"),
            logoBgColorSwatch: document.getElementById("logo-bg-color-swatch"),
            bypassLockdownBtn: document.getElementById("bypass-lockdown-btn"),
            bypassSundayBtn: document.getElementById("bypass-sunday-btn"),
            adminResetBtn: document.getElementById("admin-reset-btn"),
            adminForceRollBtn: document.getElementById("admin-force-roll-btn"),

            // Pointer controls
            adminNormalPointerInput: document.getElementById("normal-pointer-input"),
            adminPunishmentPointerInput: document.getElementById("punishment-pointer-input"),
            adminRewardPointerInput: document.getElementById("reward-pointer-input"),
            adminFakeRollInput: document.getElementById("fake-roll-input"),
            adminJokerlessDaysInput: document.getElementById("jokerless-days-input"),
            adminJokerlessDaysOldInput: document.getElementById("jokerless-days-old-input"),
            adminExecuteFakeRollBtn: document.getElementById("execute-fake-roll-btn"),
            forcedRollDateInput: document.getElementById("forced-roll-date"),
            forcedRollInput: document.getElementById("forced-roll-input"),
            scheduleForcedRollBtn: document.getElementById("schedule-forced-roll-btn"),
            clearForcedRollBtn: document.getElementById("clear-forced-roll-btn"),
            forcedRollStatus: document.getElementById("forced-roll-status"),
            adminTestFlipBtn: document.getElementById("test-flip-btn"),
            adminTestFlipInput: document.getElementById("test-flip-input"),
            adminClearLastVisitBtn: document.getElementById("clear-last-visit-btn"),
            adminRefreshDailyDataBtn: document.getElementById("refresh-daily-data-btn"),
            finishActiveNormalMovieBtn: document.getElementById("finish-active-normal-movie-btn"),
            finishActiveNormalMovieStatus: document.getElementById("finish-active-normal-movie-status"),

            // Finish active normal movie confirmation
            finishMovieDialog: document.getElementById("finish-movie-dialog"),
            finishMovieSummary: document.getElementById("finish-movie-summary"),
            finishMovieNextSummary: document.getElementById("finish-movie-next-summary"),
            finishMovieConfirmLabel: document.getElementById("finish-movie-confirm-label"),
            finishMovieConfirmInput: document.getElementById("finish-movie-confirm-input"),
            finishMovieConfirmError: document.getElementById("finish-movie-confirm-error"),
            finishMovieConfirmBtn: document.getElementById("finish-movie-confirm-btn"),
            finishMovieCancelBtn: document.getElementById("finish-movie-cancel-btn"),

            // Test date controls
            testDateDay: document.getElementById("test-date-day"),
            testDateMonth: document.getElementById("test-date-month"),
            testDateHour: document.getElementById("test-date-hour"),
            setTestDateBtn: document.getElementById("set-test-date-btn"),

            // Poster upload controls
            posterFileInput: document.getElementById("poster-file-input"),
            selectPosterBtn: document.getElementById("select-poster-btn"),
            uploadPosterBtn: document.getElementById("upload-poster-btn"),
            posterUploadStatus: document.getElementById("poster-upload-status"),

            // Punishment poster upload controls
            punishmentPosterFileInput: document.getElementById("punishment-poster-file-input"),
            selectPunishmentPosterBtn: document.getElementById("select-punishment-poster-btn"),
            uploadPunishmentPosterBtn: document.getElementById("upload-punishment-poster-btn"),
            punishmentPosterUploadStatus: document.getElementById("punishment-poster-upload-status"),

            stepperMinusBtns: document.querySelectorAll(".stepper-minus"),
            stepperPlusBtns: document.querySelectorAll(".stepper-plus"),
            stepperSetBtns: document.querySelectorAll('.stepper-set-btn'),

            // Dialog and toast
            confirmDialog: document.getElementById("confirm-dialog"),
            confirmMessage: document.getElementById("confirm-message"),
            confirmYes: document.getElementById("confirm-yes"),
            confirmNo: document.getElementById("confirm-no"),
            toast: document.getElementById("toast"),
            toastMessage: document.getElementById("toast-message"),
            toastClose: document.getElementById("toast-close")
        };
    }

    showToast(message, type = 'success', { persistent = false } = {}) {
        const { toast, toastMessage, toastClose } = this.elements;
        if (!toast || !toastMessage) return;

        clearTimeout(this.toastTimer);
        this.toastTimer = null;
        toastMessage.textContent = message;
        toast.className = `toast ${type}${persistent ? ' toast--persistent' : ''}`;
        toast.dataset.persistent = String(persistent);
        toastClose?.toggleAttribute('hidden', !persistent);

        if (!persistent) {
            this.toastTimer = setTimeout(() => this.hideToast(), 3000);
        }
    }

    hideToast() {
        clearTimeout(this.toastTimer);
        this.toastTimer = null;
        this.elements.toast?.classList.add('hidden');
        this.elements.toast?.removeAttribute('data-persistent');
        this.elements.toastClose?.setAttribute('hidden', '');
    }

    setupSourceLink() {
        const button = this.elements.sourceLinkBtn;
        const video = this.elements.videoPlayer;
        if (!button || !video) return;

        button.addEventListener('click', () => { void this.copyVideoSourceLink(); });
        const sync = () => this.syncSourceLink();
        ['loadstart', 'loadedmetadata', 'emptied', 'canplay'].forEach(eventName => {
            video.addEventListener(eventName, sync);
        });
        if (typeof MutationObserver !== 'undefined') {
            this.sourceLinkObserver = new MutationObserver(sync);
            this.sourceLinkObserver.observe(video, {
                attributes: true,
                attributeFilter: ['src'],
                childList: true
            });
        }
        this.syncSourceLink();
    }

    syncSourceLink() {
        const video = this.elements.videoPlayer;
        this.currentSourceUrl = video?.currentSrc || video?.src || '';
    }

    getCurrentSourceUrl() {
        const video = this.elements.videoPlayer;
        return video?.currentSrc || video?.src || this.currentSourceUrl || '';
    }

    async copyVideoSourceLink() {
        const url = this.getCurrentSourceUrl();
        if (!url) {
            this.showToast('No video source to copy yet.', 'error');
            return false;
        }
        if (await this.copyTextToClipboard(url)) {
            this.showToast('Video source link copied.', 'success');
            return true;
        }
        this.showToast('Could not copy the video source link.', 'error');
        return false;
    }

    copyTextToClipboard(text) {
        const clipboard = globalThis.navigator?.clipboard;
        if (clipboard?.writeText) {
            return clipboard.writeText(text)
                .then(() => true)
                .catch(() => this.copyTextFallback(text));
        }
        return Promise.resolve(this.copyTextFallback(text));
    }

    copyTextFallback(text) {
        try {
            const textarea = document.createElement('textarea');
            textarea.value = text;
            textarea.setAttribute('readonly', '');
            textarea.style.position = 'fixed';
            textarea.style.opacity = '0';
            document.body.appendChild(textarea);
            textarea.select();
            textarea.setSelectionRange(0, text.length);
            const copied = document.execCommand('copy');
            textarea.remove();
            return copied;
        } catch {
            return false;
        }
    }

    /**
     * Setup Plyr video player
     */
    setupPlayer() {
        // Wait for Plyr to be loaded (it's loaded at the end of body)
        if (typeof Plyr === 'undefined') {
            console.warn('Plyr not loaded yet, will retry...');
            // Retry after a short delay
            setTimeout(() => this.setupPlayer(), 50);
            return;
        }

        const controls = [
            "play", "progress", "current-time",
            "duration", "pip", "capture", "fullscreen",
        ];
        if (CONFIG.features?.clipExport) {
            controls.splice(5, 0, "clip-export");
        }

        // A non-looping GIF can remain on its final frame when the browser
        // reuses the decoded image after a reload. Give the poster a unique
        // URL for this page load so its animation reliably starts again.
        const posterUrl = new URL(this.elements.videoPlayer.dataset.poster, window.location.href);
        posterUrl.searchParams.set('play', String(Date.now()));
        this.elements.videoPlayer.dataset.poster = posterUrl.href;

        this.player = new Plyr("#videoPlayer", {
            // The whole video surface is handled below so mouse and touch input
            // behave consistently instead of requiring the small play control.
            clickToPlay: false,
            fullscreen: {
                enabled: true,
                fallback: true,
                iosNative: true,
            },
            controls,
        });

        // Keep the player frame aligned with the actual source rather than
        // forcing every chunk into a 16:9 box.  The height cap retains a
        // sensible mobile layout for portrait reward clips.
        const videoFrame = document.getElementById('video-frame');
        const resetVideoSurface = () => videoFrame?.classList.remove('video-has-played');
        const markVideoSurfacePlayed = () => videoFrame?.classList.add('video-has-played');
        const updateVideoFrameAspect = () => {
            const media = this.elements.videoPlayer;
            if (!videoFrame || !media.videoWidth || !media.videoHeight) return;

            const ratio = media.videoWidth / media.videoHeight;
            const maxHeight = window.innerHeight * 0.75;
            videoFrame.style.setProperty('--video-aspect-ratio', `${media.videoWidth} / ${media.videoHeight}`);
            videoFrame.style.setProperty('--video-frame-max-width', `${Math.round(maxHeight * ratio)}px`);
        };

        this.elements.videoPlayer.addEventListener('loadedmetadata', updateVideoFrameAspect);
        this.elements.videoPlayer.addEventListener('loadstart', resetVideoSurface);
        this.elements.videoPlayer.addEventListener('emptied', resetVideoSurface);
        this.elements.videoPlayer.addEventListener('playing', markVideoSurfacePlayed, { once: false });
        window.addEventListener('resize', updateVideoFrameAspect);
        updateVideoFrameAspect();

        this.player.on('ready', () => {
            const videoSurface = document.querySelector('#video-frame .plyr__video-wrapper');
            if (!videoSurface || videoSurface.dataset.tapToPlayBound === 'true') return;

            videoSurface.dataset.tapToPlayBound = 'true';
            videoSurface.addEventListener('click', (event) => {
                if (event.target.closest('.plyr__controls, button, input')) return;
                this.player.play();
            }, { once: true });
        });
    }

    /**
     * Show element by setting display to flex
     * @param {string|HTMLElement} element - Element or element key
     */
    show(element) {
        if (typeof element === 'string') {
            element = this.elements[element];
        }
        element.style.display = "flex";
    }

    /**
     * Hide element by setting display to none
     * @param {string|HTMLElement} element - Element or element key
     */
    hide(element) {
        if (typeof element === 'string') {
            element = this.elements[element];
        }
        element.style.display = "none";
    }

    /**
     * Restart the delayed poster reveal whenever the playback screen opens.
     */
    prepareTodaysPosterReveal() {
        const posterContainer = this.elements.todaysPosterContainer;
        if (!posterContainer) return;

        posterContainer.classList.remove('poster-materialize');
        void posterContainer.offsetWidth;
        posterContainer.classList.add('poster-materialize');
    }

    /**
     * Add CSS class to element
     * @param {string|HTMLElement} element - Element or element key
     * @param {string} className - Class name to add
     */
    addClass(element, className) {
        if (typeof element === 'string') {
            element = this.elements[element];
        }
        element.classList.add(className);
    }

    /**
     * Remove CSS class from element
     * @param {string|HTMLElement} element - Element or element key
     * @param {string} className - Class name to remove
     */
    removeClass(element, className) {
        if (typeof element === 'string') {
            element = this.elements[element];
        }
        element.classList.remove(className);
    }

    /**
     * Set text content of element
     * @param {string|HTMLElement} element - Element or element key
     * @param {string} text - Text content
     */
    setText(element, text) {
        if (typeof element === 'string') {
            element = this.elements[element];
        }
        element.textContent = text;
    }

    /**
     * Set inner HTML of element
     * @param {string|HTMLElement} element - Element or element key
     * @param {string} html - HTML content
     */
    setHTML(element, html) {
        if (typeof element === 'string') {
            element = this.elements[element];
        }
        element.innerHTML = html;
    }

    /**
     * Update favicon
     * @param {string} src - Favicon URL
     */
    changeFavicon(src) {
        const link = document.getElementById("dynamic-favicon");
        link.href = src;
    }

    /**
     * Update theme colors
     * @param {string} bgColor - Background color
     */
    updateTheme(bgColor) {
        document.documentElement.style.setProperty('--plyr-video-background', bgColor);
        document.documentElement.style.setProperty('--poster-color', bgColor);
    }

    /**
     * Show error message to user
     * @param {string} errorMessage - Error message to display
     */
    showError(errorMessage) {
        // Remove existing error if present
        const existingError = document.getElementById('app-error-display');
        if (existingError) {
            existingError.remove();
        }

        // Create error display element
        const errorDiv = document.createElement('div');
        errorDiv.id = 'app-error-display';
        errorDiv.style.cssText = `
            position: fixed;
            top: 20px;
            left: 50%;
            transform: translateX(-50%);
            background-color: #dc3545;
            color: white;
            padding: 20px 30px;
            border-radius: 8px;
            box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
            max-width: 600px;
            z-index: 9999;
            font-family: monospace;
            font-size: 14px;
            line-height: 1.5;
            word-break: break-word;
        `;
        errorDiv.innerHTML = `
            <strong style="font-size: 16px;">❌ Error</strong><br>
            ${errorMessage}
        `;
        document.body.appendChild(errorDiv);

        // Auto-remove after 10 seconds
        setTimeout(() => {
            if (errorDiv.parentNode) {
                errorDiv.remove();
            }
        }, 10000);
    }
}

// Export for use in other modules
if (typeof module !== 'undefined' && module.exports) {
    module.exports = { DOMService };
}
