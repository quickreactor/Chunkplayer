(function initMediabunnyClipPlugin(document) {
    if (!document || typeof CONFIG === 'undefined' || !CONFIG.features?.clipExport || !globalThis.ClipExportService) return;
    const baseCapabilityReport = ClipExportService.getCapabilityReport();
    if (!baseCapabilityReport.supported) {
        console.info('[Clip Export] Base capabilities unavailable:', baseCapabilityReport);
        return;
    }

    const ICONS = {
        scissors: `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="3"/><path d="M8.12 8.12 12 12"/><path d="M20 4 8.12 15.88"/><circle cx="6" cy="18" r="3"/><path d="M14.8 14.8 20 20"/></svg>`,
        previous: `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 5v14M18 6l-8 6 8 6V6Z"/></svg>`,
        next: `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 5v14M6 6l8 6-8 6V6Z"/></svg>`,
        play: `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m8 5 11 7-11 7V5Z"/></svg>`,
        pause: `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 5v14M15 5v14"/></svg>`,
        loop: `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m17 2 4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/></svg>`,
        opacity: `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><defs><clipPath id="clip-opacity-disc"><circle cx="12" cy="12" r="9"/></clipPath></defs><circle cx="12" cy="12" r="9"/><g clip-path="url(#clip-opacity-disc)" stroke-width="2.6"><path d="M1 5 19 23M5 1l18 18M9-3l18 18M-3 9l18 18"/></g></svg>`,
        markIn: `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 4H6v16h4M18 12H9M12 9l-3 3 3 3"/></svg>`,
        markOut: `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h4v16h-4M6 12h9M12 9l3 3-3 3"/></svg>`,
        trimStart: `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter"><path d="M20 2h-8v20h8"/></svg>`,
        trimEnd: `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter"><path d="M4 2h8v20H4"/></svg>`,
        back: `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6M9 12h11"/></svg>`,
        prepare: `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m10 9 5 3-5 3V9Z"/></svg>`,
        share: `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 10.5 6.8-4M8.6 13.5l6.8 4"/></svg>`,
        download: `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12M8 11l4 4 4-4M5 21h14"/></svg>`,
        stop: `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><rect x="6" y="6" width="12" height="12" rx="1"/></svg>`
    };

    // The overview is a restrained source-position map, not a thumbnail strip.
    // The precision rail crops and enlarges this same map for its current window.
    const TIMELINE_COLOUR_STOPS = [
        { position: 0, colour: '#5d89a7' },
        { position: 0.52, colour: '#8077a4' },
        { position: 1, colour: '#b27d73' }
    ];
    const PANEL_OPACITY_KEY = 'chunkplayer.clipEditor.panelOpacity';
    const DEFAULT_PANEL_OPACITY = 20;

    class PlyrClipExporter {
        constructor(player) {
            this.player = player;
            this.media = player.media;
            this.container = player.elements.container;
            this.service = new ClipExportService();
            this.session = null;
            this.sourceUrl = '';
            this.sourceGeneration = 0;
            this.startSample = null;
            this.endSample = null;
            this.currentSample = null;
            this.isOpen = false;
            this.isLooping = true;
            this.includeAudio = true;
            this.isExporting = false;
            this.isBusy = false;
            this.originalState = null;
            this.abortController = null;
            this.downloadUrl = null;
            this.completedExport = null;
            this.seekGeneration = 0;
            this.frameStepQueue = [];
            this.frameStepActive = false;
            this.refreshTimer = null;
            this.activeDrag = null;
            this.activeOverviewDrag = null;
            this.dragSeekFrame = null;
            this.statusTimer = null;
            this.deliveryAnimationTimer = null;
            this.playbackMonitorId = null;
            this.playbackMonitorType = null;
            this.playbackMonitorGeneration = 0;
            this.playbackBoundaryTimer = null;
            this.loopRestartPending = false;
            this.viewStart = 0;
            this.viewEnd = 1;
            this.frameRate = 30;
            this.panelOpacity = this.loadPanelOpacity();

            this.boundSourceChange = () => this.queueSourceRefresh();
            this.boundPlaybackTick = () => this.handlePlaybackTick();
            this.boundPlaybackState = () => {
                this.updatePlaybackButton();
                if (this.media.paused) {
                    if (!this.loopRestartPending) this.stopPlaybackMonitor();
                } else {
                    this.startPlaybackMonitor();
                }
            };
            this.boundKeydown = event => {
                if (event.key !== 'Escape' || !this.isOpen) return;
                if (this.elements?.opacityPopover && !this.elements.opacityPopover.hidden) {
                    this.hideOpacityControl();
                    this.elements.opacityButton.focus();
                } else {
                    this.close();
                }
            };
            this.boundOutsidePointer = event => {
                if (this.elements?.opacityPopover && !this.elements.opacityPopover.hidden
                    && !this.elements.opacityPopover.parentElement.contains(event.target)) this.hideOpacityControl();
            };

            this.media.addEventListener('loadstart', this.boundSourceChange);
            this.media.addEventListener('loadedmetadata', this.boundSourceChange);
            this.media.addEventListener('emptied', this.boundSourceChange);
            this.media.addEventListener('timeupdate', this.boundPlaybackTick);
            this.media.addEventListener('play', this.boundPlaybackState);
            this.media.addEventListener('pause', this.boundPlaybackState);
            document.addEventListener('keydown', this.boundKeydown);
            document.addEventListener('pointerdown', this.boundOutsidePointer);
            this.queueSourceRefresh();
        }

        queueSourceRefresh() {
            clearTimeout(this.refreshTimer);
            this.refreshTimer = setTimeout(() => this.refreshSource(), 80);
        }

        async refreshSource() {
            const nextUrl = this.media.currentSrc || this.media.src || '';
            const generation = ++this.sourceGeneration;
            if (nextUrl === this.sourceUrl && this.button?.isConnected) return;

            await this.close({ restore: false });
            if (generation !== this.sourceGeneration) return;
            this.removeControl();
            this.session?.dispose();
            this.session = null;
            this.frameRate = 30;
            this.includeAudio = true;
            this.sourceUrl = nextUrl;
            if (!nextUrl || !Number.isFinite(this.media.duration) || this.media.duration < ClipExportService.MIN_SECONDS) return;
            this.mountControl();
        }

        mountControl() {
            if (this.button?.isConnected) return;
            const controls = this.container.querySelector('.plyr__controls');
            if (!controls) return;

            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'plyr__controls__item plyr__control clip-export-control';
            button.dataset.plyr = 'clip-export';
            button.setAttribute('aria-label', 'Make a clip');
            button.setAttribute('title', 'Make a clip');
            button.innerHTML = `${ICONS.scissors}<span class="plyr__tooltip">Make a clip</span>`;
            button.addEventListener('click', () => this.open());

            const anchor = controls.querySelector('[data-plyr="pip"], [data-plyr="fullscreen"]');
            controls.insertBefore(button, anchor || null);
            this.button = button;
        }

        removeControl() {
            this.button?.remove();
            this.button = null;
            this.panel?.remove();
            this.panel = null;
            this.elements?.status?.remove();
            this.elements = null;
        }

        loadPanelOpacity() {
            try {
                const saved = localStorage.getItem(PANEL_OPACITY_KEY);
                if (saved === null) return DEFAULT_PANEL_OPACITY;
                const value = Number(saved);
                return Number.isInteger(value) && value >= 0 && value <= 100
                    ? value : DEFAULT_PANEL_OPACITY;
            } catch {
                return DEFAULT_PANEL_OPACITY;
            }
        }

        setPanelOpacity(rawValue) {
            const value = Number(rawValue);
            if (!Number.isFinite(value)) return;
            this.panelOpacity = Math.max(0, Math.min(100, Math.round(value)));
            this.panel.style.setProperty('--clip-panel-opacity', (this.panelOpacity / 100).toString());
            this.elements.opacitySlider.value = String(this.panelOpacity);
            this.elements.opacityOutput.textContent = `${this.panelOpacity}%`;
            try {
                localStorage.setItem(PANEL_OPACITY_KEY, String(this.panelOpacity));
            } catch {
                // The control still works for this editor session when storage is unavailable.
            }
        }

        toggleOpacityControl() {
            const opening = this.elements.opacityPopover.hidden;
            this.elements.opacityPopover.hidden = !opening;
            this.elements.opacityButton.setAttribute('aria-expanded', String(opening));
            if (opening) this.elements.opacitySlider.focus();
        }

        hideOpacityControl() {
            if (!this.elements) return;
            this.elements.opacityPopover.hidden = true;
            this.elements.opacityButton.setAttribute('aria-expanded', 'false');
        }

        buildPanel() {
            const panel = document.createElement('section');
            panel.className = 'clip-editor';
            panel.hidden = true;
            panel.setAttribute('aria-label', 'Clip editor');
            panel.style.setProperty('--clip-panel-opacity', (this.panelOpacity / 100).toString());
            panel.innerHTML = `
                <div class="clip-topbar">
                    <div class="clip-clock" aria-label="Current time and total duration">
                        <output data-clip-output="current" aria-live="off">00:00:00</output>
                        <span aria-hidden="true">/</span>
                        <output data-clip-output="total" aria-live="off">00:00:00</output>
                    </div>
                </div>

                <div class="clip-overview" data-clip="overview" style="--overview-start: 0%; --overview-end: 0%; --overview-playhead: 0%" aria-label="Full video timeline. Tap or drag to set the clip start.">
                    <div class="clip-overview__track" aria-hidden="true"></div>
                    <div class="clip-overview__selection" aria-hidden="true"></div>
                    <span class="clip-overview__playhead" aria-hidden="true"></span>
                </div>

                <div class="clip-timeline" data-clip="timeline" style="--clip-start: 0%; --clip-end: 0%; --clip-playhead: 0%" aria-label="Zoomed 16-second precision timeline">
                    <div class="clip-timeline__track" aria-hidden="true"></div>
                    <div class="clip-timeline__selection" data-drag="segment" aria-hidden="true"></div>
                    <button type="button" class="clip-trim-handle clip-trim-handle--start" data-drag="start" aria-label="Drag clip start" title="Drag clip start"><span>${ICONS.trimStart}</span></button>
                    <button type="button" class="clip-trim-handle clip-trim-handle--end" data-drag="end" aria-label="Drag clip end" title="Drag clip end"><span>${ICONS.trimEnd}</span></button>
                    <button type="button" class="clip-cti" data-drag="playhead" aria-label="Drag playhead" title="Drag playhead"><span></span></button>
                </div>

                <div class="clip-time-row">
                    <output data-clip-output="start" aria-label="Clip start">00:00:00</output>
                    <output data-clip-output="duration" aria-label="Clip duration">00:00:00</output>
                    <output data-clip-output="end" aria-label="Final included frame">00:00:00</output>
                </div>

                <div class="clip-bottom-bar">
                    <div class="clip-bottom-actions clip-bottom-actions--left">
                        <button type="button" class="clip-icon-button" data-clip="close" aria-label="Back to video" title="Back">
                            ${ICONS.back}<span class="clip-tooltip" role="tooltip">Back</span>
                        </button>
                        <div class="clip-opacity-control">
                            <button type="button" class="clip-icon-button" data-clip="opacity" aria-label="Adjust editor background opacity" aria-expanded="false" aria-controls="clip-opacity-popover" title="Panel opacity">
                                ${ICONS.opacity}<span class="clip-tooltip" role="tooltip">Panel opacity</span>
                            </button>
                            <div class="clip-opacity-popover" id="clip-opacity-popover" data-clip="opacity-popover" hidden>
                                <label for="clip-opacity-slider">Panel opacity <output data-clip-output="opacity">${this.panelOpacity}%</output></label>
                                <input id="clip-opacity-slider" data-clip="opacity-slider" type="range" min="0" max="100" step="1" value="${this.panelOpacity}" aria-label="Panel background opacity">
                            </div>
                        </div>
                    </div>
                    <div class="clip-transport" aria-label="Clip transport controls">
                        <button type="button" class="clip-tool" data-clip="start" aria-label="Mark In at playhead" title="Mark In">
                            ${ICONS.markIn}<span class="clip-tooltip" role="tooltip">Mark In</span>
                        </button>
                        <button type="button" class="clip-tool" data-clip="previous" aria-label="Previous frame" title="Previous frame">
                            ${ICONS.previous}<span class="clip-tooltip" role="tooltip">Previous frame</span>
                        </button>
                        <button type="button" class="clip-tool clip-tool--play" data-clip="play" aria-label="Play selected range" title="Play selected range">
                            ${ICONS.play}<span class="clip-tooltip" role="tooltip">Play</span>
                        </button>
                        <button type="button" class="clip-tool" data-clip="next" aria-label="Next frame" title="Next frame">
                            ${ICONS.next}<span class="clip-tooltip" role="tooltip">Next frame</span>
                        </button>
                        <button type="button" class="clip-tool" data-clip="end" aria-label="Mark Out at playhead" title="Mark Out">
                            ${ICONS.markOut}<span class="clip-tooltip" role="tooltip">Mark Out</span>
                        </button>
                    </div>
                    <div class="clip-bottom-actions clip-bottom-actions--right">
                        <button type="button" class="clip-icon-button" data-clip="loop" aria-label="Loop selected range" aria-pressed="true" title="Loop selected range">
                            ${ICONS.loop}<span class="clip-tooltip" role="tooltip">Loop</span>
                        </button>
                        <button type="button" class="clip-icon-button" data-clip="cancel-export" aria-label="Cancel export" title="Cancel export" hidden>
                            ${ICONS.stop}<span class="clip-tooltip" role="tooltip">Cancel export</span>
                        </button>
                        <button type="button" class="clip-icon-button clip-icon-button--export" data-clip="export" aria-label="Prepare MP4" title="Prepare MP4">
                            ${ICONS.prepare}<span class="clip-tooltip" role="tooltip">Prepare MP4</span>
                        </button>
                        <button type="button" class="clip-icon-button clip-icon-button--delivery" data-clip="share" aria-label="Share prepared MP4" title="Share" hidden disabled>
                            ${ICONS.share}<span class="clip-tooltip" role="tooltip">Share</span>
                        </button>
                        <button type="button" class="clip-icon-button clip-icon-button--delivery" data-clip="download" aria-label="Download prepared MP4" title="Download" hidden disabled>
                            ${ICONS.download}<span class="clip-tooltip" role="tooltip">Download</span>
                        </button>
                    </div>
                </div>

                <div class="clip-progress" data-clip="progress" hidden aria-label="Export progress"><span></span></div>`;

            this.container.appendChild(panel);
            const status = document.createElement('p');
            status.className = 'clip-status';
            status.dataset.clipOutput = 'status';
            status.setAttribute('aria-live', 'polite');
            status.hidden = true;
            this.container.appendChild(status);
            this.panel = panel;
            this.elements = {
                overview: panel.querySelector('[data-clip="overview"]'),
                timeline: panel.querySelector('[data-clip="timeline"]'),
                startHandle: panel.querySelector('[data-drag="start"]'),
                endHandle: panel.querySelector('[data-drag="end"]'),
                playheadHandle: panel.querySelector('[data-drag="playhead"]'),
                playhead: panel.querySelector('[data-clip-output="current"]'),
                total: panel.querySelector('[data-clip-output="total"]'),
                start: panel.querySelector('[data-clip-output="start"]'),
                end: panel.querySelector('[data-clip-output="end"]'),
                duration: panel.querySelector('[data-clip-output="duration"]'),
                status,
                loop: panel.querySelector('[data-clip="loop"]'),
                opacityButton: panel.querySelector('[data-clip="opacity"]'),
                opacityPopover: panel.querySelector('[data-clip="opacity-popover"]'),
                opacitySlider: panel.querySelector('[data-clip="opacity-slider"]'),
                opacityOutput: panel.querySelector('[data-clip-output="opacity"]'),
                play: panel.querySelector('[data-clip="play"]'),
                progress: panel.querySelector('[data-clip="progress"]'),
                progressBar: panel.querySelector('[data-clip="progress"] span'),
                export: panel.querySelector('[data-clip="export"]'),
                share: panel.querySelector('[data-clip="share"]'),
                shareTooltip: panel.querySelector('[data-clip="share"] .clip-tooltip'),
                download: panel.querySelector('[data-clip="download"]'),
                cancelExport: panel.querySelector('[data-clip="cancel-export"]')
            };

            panel.querySelector('[data-clip="close"]').addEventListener('click', () => this.close());
            panel.querySelector('[data-clip="previous"]').addEventListener('click', () => this.stepFrame(-1));
            panel.querySelector('[data-clip="next"]').addEventListener('click', () => this.stepFrame(1));
            panel.querySelector('[data-clip="play"]').addEventListener('click', () => this.togglePlayback());
            panel.querySelector('[data-clip="loop"]').addEventListener('click', () => this.toggleLoop());
            this.elements.opacityButton.addEventListener('click', () => this.toggleOpacityControl());
            this.elements.opacitySlider.addEventListener('input', event => this.setPanelOpacity(event.target.value));
            panel.querySelector('[data-clip="start"]').addEventListener('click', () => this.setMarker('start'));
            panel.querySelector('[data-clip="end"]').addEventListener('click', () => this.setMarker('end'));
            panel.querySelector('[data-clip="export"]').addEventListener('click', () => this.export());
            panel.querySelector('[data-clip="share"]').addEventListener('click', () => this.shareCompletedClip());
            panel.querySelector('[data-clip="download"]').addEventListener('click', () => this.downloadCompletedClip());
            panel.querySelector('[data-clip="cancel-export"]').addEventListener('click', () => this.abortController?.abort());

            this.elements.timeline.addEventListener('pointerdown', event => {
                const dragControl = event.target.closest('[data-drag]');
                this.startTimelineDrag(event, dragControl?.dataset.drag || this.getTimelineDragKind(event));
            });
            this.elements.timeline.addEventListener('pointermove', event => this.moveTimelineDrag(event));
            this.elements.timeline.addEventListener('pointerup', event => this.endTimelineDrag(event));
            this.elements.timeline.addEventListener('pointercancel', event => this.endTimelineDrag(event));
            this.elements.timeline.addEventListener('lostpointercapture', event => this.endTimelineDrag(event));

            this.elements.overview.addEventListener('pointerdown', event => this.startOverviewDrag(event));
            this.elements.overview.addEventListener('pointermove', event => this.moveOverviewDrag(event));
            this.elements.overview.addEventListener('pointerup', event => this.endOverviewDrag(event));
            this.elements.overview.addEventListener('pointercancel', event => this.endOverviewDrag(event));
            this.elements.overview.addEventListener('lostpointercapture', event => this.endOverviewDrag(event));
        }

        async open() {
            if (this.isOpen || this.isExporting || !this.sourceUrl) return;
            if (!this.panel) this.buildPanel();
            const openingGeneration = this.sourceGeneration;
            const openingUrl = this.sourceUrl;

            this.originalState = {
                time: this.media.currentTime,
                wasPlaying: !this.media.paused,
                muted: this.media.muted
            };
            this.media.pause();
            this.isOpen = true;
            this.isLooping = true;
            this.panel.hidden = false;
            this.container.classList.add('clip-editor-open');
            document.body.classList.add('clip-editor-active');
            this.updateLoopButton();
            this.setBusy(true);
            this.setStatus('Checking compatible MP4 export support…');

            try {
                if (!this.session || this.session.disposed) {
                    const session = await this.service.openSource(openingUrl);
                    if (!this.isOpen
                        || openingGeneration !== this.sourceGeneration
                        || openingUrl !== (this.media.currentSrc || this.media.src)) {
                        session.dispose();
                        return;
                    }
                    if (session.duration < ClipExportService.MIN_SECONDS) {
                        session.dispose();
                        throw new Error('This video is too short to make a clip.');
                    }
                    this.session = session;
                    this.frameRate = session.frameRate;
                }

                this.setStatus('Reading exact frame timing…');
                const latestStart = Math.max(this.session.firstTimestamp, this.session.duration - ClipExportService.DEFAULT_SECONDS);
                const startTarget = Math.min(latestStart, Math.max(this.session.firstTimestamp, this.media.currentTime - ClipExportService.DEFAULT_SECONDS / 2));
                this.startSample = await this.session.resolveSample(startTarget);
                const endTarget = Math.min(this.session.duration, this.startSample.timestamp + ClipExportService.DEFAULT_SECONDS - 0.000001);
                this.endSample = await this.session.resolveSample(endTarget);
                this.currentSample = await this.session.resolveSample(this.media.currentTime);
                this.setTimelineWindow(this.currentSample.timestamp);
                await this.seekToSample(this.currentSample, { pause: false });
                this.elements.total.textContent = this.formatTime(this.session.duration);
                this.updateUi();
                this.setStatus('');
                this.setBusy(false);
                this.elements.play.focus({ preventScroll: true });
            } catch (error) {
                if (!this.isOpen || openingGeneration !== this.sourceGeneration) return;
                this.setStatus(error.message, true);
                this.showPersistentErrorToast(error);
                console.info('[Clip Export] Capability report:', this.service.getCapabilityReport());
            }
        }

        showPersistentErrorToast(error, stageOverride = '') {
            const report = this.service.getCapabilityReport();
            const stage = stageOverride || report.failureStage || 'editor';
            const platform = [
                report.iosVersion ? `iOS ${report.iosVersion}` : '',
                report.browser ? `${report.browser}${report.browserVersion ? ` ${report.browserVersion}` : ''}` : ''
            ].filter(Boolean).join(' · ');
            const attemptGroups = report.encoderAttempts?.reduce((groups, attempt) => {
                const label = `${attempt.codec.toUpperCase()} ${attempt.profile || ''} (${attempt.codecString || 'automatic'})`.trim();
                if (!groups[label]) groups[label] = [];
                const error = attempt.error ? `:${attempt.error.slice(0, 80)}` : '';
                groups[label].push(`${attempt.width}×${attempt.height}=${attempt.supported ? 'yes' : `no${error}`}`);
                return groups;
            }, {}) || {};
            const attempts = Object.keys(attemptGroups).length
                ? ` · Encoder checks: ${Object.entries(attemptGroups).map(([label, checks]) => (
                    `${label}: ${checks.join(', ')}`
                )).join(' · ')}`
                : '';
            const yesNo = value => (value === null || value === undefined ? 'unknown' : value ? 'yes' : 'no');
            const detailLines = [];
            const session = this.session || null;

            const clipStart = Number.isFinite(error?.clipStartSeconds)
                ? error.clipStartSeconds : this.startSample?.timestamp;
            const clipEnd = Number.isFinite(error?.clipEndSeconds)
                ? error.clipEndSeconds
                : (session && this.endSample
                    ? ClipExportService.inclusiveEnd(this.endSample, session.duration) : null);
            const clipDuration = Number.isFinite(error?.clipDurationSeconds)
                ? error.clipDurationSeconds
                : (session && this.startSample && this.endSample
                    ? ClipExportService.selectionDuration(this.startSample, this.endSample, session.duration) : null);
            if (Number.isFinite(clipDuration)) {
                const clipRange = Number.isFinite(clipStart) && Number.isFinite(clipEnd)
                    ? `${clipStart.toFixed(3)}s–${clipEnd.toFixed(3)}s `
                    : '';
                detailLines.push(`Clip: ${clipRange}(${clipDuration.toFixed(2)}s)`);
            }

            const audioInfo = error?.sourceAudio || session?.audioInfo || report.sourceAudio || null;
            if (audioInfo) {
                detailLines.push(`Source audio: ${audioInfo.codec || 'unknown codec'} · ${audioInfo.sampleRate ? `${audioInfo.sampleRate} Hz` : 'rate unknown'} · ${audioInfo.numberOfChannels ? `${audioInfo.numberOfChannels} ch` : 'channels unknown'}`);
            } else if (session && !session.hasSourceAudio) {
                detailLines.push('Source audio: none detected');
            }

            if (error?.audioFailures?.length
                || (report.audioEncodable !== null && report.audioEncodable !== undefined)) {
                const softwareRegistered = Boolean(this.service?.constructor?.aacEncoderRegistered);
                detailLines.push(`AAC: exportable=${yesNo(report.audioEncodable)} · accepts source format=${yesNo(report.sourceAudioEncodable)} · software encoder=${softwareRegistered ? 'registered' : 'not registered'}`);
            }

            const selected = report.selectedEncoder;
            if (selected?.supported) {
                const label = [selected.codec.toUpperCase(), selected.profile, selected.codecString ? `(${selected.codecString})` : null]
                    .filter(Boolean).join(' ');
                detailLines.push(`Video encoder: ${label} ${selected.width}×${selected.height} @ ${(selected.bitrate / 1_000_000).toFixed(2)} Mbps`);
            }
            if (session && Number.isFinite(session.duration)) {
                detailLines.push(`Source video: ${session.width}×${session.height} · ${session.duration.toFixed(2)}s · ${session.frameRate} fps`);
            }

            for (const failure of error?.audioFailures || []) {
                detailLines.push(`${failure.encoder}: ${failure.message}`);
            }
            const message = [
                `Clip maker error [${stage}]: ${error?.message || 'Unknown error.'}`,
                platform ? `Device: ${platform}${attempts}` : attempts.replace(/^ · /, ''),
                ...detailLines
            ].filter(Boolean).join('\n');

            document.dispatchEvent(new CustomEvent('chunkplayer:toast', {
                detail: { message, type: 'error', persistent: true }
            }));
        }

        async close({ restore = true } = {}) {
            if (!this.isOpen && !this.isExporting) return;
            this.abortController?.abort();
            this.cancelTimelineDrag();
            this.stopPlaybackMonitor();
            this.media.pause();
            this.isOpen = false;
            this.isLooping = false;
            this.isBusy = false;
            this.loopRestartPending = false;
            this.isExporting = false;
            this.frameStepQueue.length = 0;
            this.seekGeneration += 1;
            this.container.classList.remove('clip-editor-open');
            document.body.classList.remove('clip-editor-active', 'clip-timeline-dragging');
            if (this.panel) this.panel.hidden = true;
            this.hideOpacityControl();
            this.setStatus('');
            this.revokeDownload();

            const state = this.originalState;
            this.originalState = null;
            if (restore && state && this.sourceUrl === (this.media.currentSrc || this.media.src)) {
                this.media.muted = state.muted;
                try {
                    await this.seekMedia(state.time);
                    if (state.wasPlaying) await this.media.play();
                } catch (error) {
                    console.info('[Clip Export] Playback state could not be fully restored:', error.message);
                }
            }
        }

        startTimelineDrag(event, kind) {
            if (!this.isOpen || this.isBusy || this.isExporting || event.button > 0) return;
            event.preventDefault();
            this.media.pause();
            const pointerTime = this.pointerTime(event);
            const start = this.startSample.timestamp;
            const endBoundary = ClipExportService.inclusiveEnd(this.endSample, this.session.duration);
            this.activeDrag = {
                pointerId: event.pointerId,
                kind,
                downClientX: event.clientX,
                moved: false
            };
            if (kind === 'start') {
                this.activeDrag.time = start;
                this.activeDrag.grabOffset = pointerTime - start;
                this.activeDrag.fixedSample = this.currentSample;
                this.activeDrag.fixedPlayhead = this.currentSample?.timestamp ?? this.media.currentTime;
            } else if (kind === 'end') {
                this.activeDrag.time = endBoundary;
                this.activeDrag.grabOffset = pointerTime - endBoundary;
                this.activeDrag.fixedSample = this.currentSample;
                this.activeDrag.fixedPlayhead = this.currentSample?.timestamp ?? this.media.currentTime;
            } else if (kind === 'segment') {
                this.activeDrag.duration = endBoundary - start;
                this.activeDrag.grabOffset = this.clamp(pointerTime - start, 0, this.activeDrag.duration);
                this.activeDrag.fixedPlayhead = this.media.currentTime;
                this.activeDrag.start = start;
                this.activeDrag.endBoundary = endBoundary;
            }
            this.elements.timeline.setPointerCapture(event.pointerId);
            this.elements.timeline.classList.add('clip-timeline--dragging');
            document.body.classList.add('clip-timeline-dragging');
            if (kind === 'playhead') this.updateTimelineDrag(event);
        }

        moveTimelineDrag(event) {
            if (!this.activeDrag || event.pointerId !== this.activeDrag.pointerId) return;
            event.preventDefault();
            if (Math.abs(event.clientX - this.activeDrag.downClientX) > 1) {
                this.activeDrag.moved = true;
            }
            if (!this.activeDrag.moved && this.activeDrag.kind !== 'playhead') return;
            this.updateTimelineDrag(event);
        }

        updateTimelineDrag(event) {
            const kind = this.activeDrag?.kind;
            if (!kind || !this.startSample || !this.endSample) return;
            const pointerTime = this.pointerTime(event);
            const rawTime = (kind === 'start' || kind === 'end')
                ? pointerTime - this.activeDrag.grabOffset
                : pointerTime;
            const endBoundary = ClipExportService.inclusiveEnd(this.endSample, this.session.duration);
            let previewTime = rawTime;

            if (kind === 'start') {
                const { minimum, maximum } = ClipExportService.startHandleBounds(
                    endBoundary,
                    this.session.firstTimestamp
                );
                this.activeDrag.time = this.clamp(rawTime, minimum, maximum);
                previewTime = this.activeDrag.time;
                this.renderTimelineDraft(this.activeDrag.time, endBoundary, this.activeDrag.fixedPlayhead);
            } else if (kind === 'end') {
                const { minimum, maximum } = ClipExportService.endHandleBounds(
                    this.startSample.timestamp,
                    this.session.duration
                );
                this.activeDrag.time = this.clamp(rawTime, minimum, maximum);
                previewTime = Math.max(this.startSample.timestamp, this.activeDrag.time - 0.000001);
                this.renderTimelineDraft(this.startSample.timestamp, this.activeDrag.time, this.activeDrag.fixedPlayhead);
            } else if (kind === 'segment') {
                const draft = ClipExportService.repositionSelectionFromStart(
                    rawTime - this.activeDrag.grabOffset,
                    this.activeDrag.duration,
                    this.session.firstTimestamp,
                    this.session.duration
                );
                Object.assign(this.activeDrag, draft);
                previewTime = this.activeDrag.fixedPlayhead;
                this.renderTimelineDraft(draft.start, draft.endBoundary, previewTime);
            } else {
                this.activeDrag.time = this.clamp(rawTime, this.session.firstTimestamp, this.session.duration);
                previewTime = this.activeDrag.time;
                this.renderTimelineDraft(this.startSample.timestamp, endBoundary, previewTime);
            }

            if (kind !== 'segment') this.queueDragSeek(previewTime);
        }

        async endTimelineDrag(event) {
            if (!this.activeDrag || event.pointerId !== this.activeDrag.pointerId) return;
            const drag = this.activeDrag;
            this.activeDrag = null;
            if (this.dragSeekFrame !== null) cancelAnimationFrame(this.dragSeekFrame);
            this.dragSeekFrame = null;
            this.elements.timeline.classList.remove('clip-timeline--dragging');
            document.body.classList.remove('clip-timeline-dragging');
            if (this.elements.timeline.hasPointerCapture?.(event.pointerId)) {
                this.elements.timeline.releasePointerCapture(event.pointerId);
            }

            this.setBusy(true);
            try {
                if (drag.kind === 'playhead') {
                    await this.scrubExact(drag.time);
                    return;
                }

                if (!drag.moved) {
                    this.updateUi();
                    this.setStatus('');
                    return;
                }

                if (drag.kind === 'segment') {
                    const moved = await this.resolveMovedSelection(drag.start, drag.endBoundary);
                    this.startSample = moved.startSample;
                    this.endSample = moved.endSample;
                    this.currentSample = await this.session.resolveSample(this.media.currentTime);
                    const endBoundary = ClipExportService.inclusiveEnd(this.endSample, this.session.duration);
                    this.setTimelineWindow((this.startSample.timestamp + endBoundary) / 2);
                    this.updateUi();
                    this.setStatus('');
                    return;
                }

                const sampleTime = drag.kind === 'end'
                    ? Math.max(this.session.firstTimestamp, drag.time - 0.000001)
                    : drag.time;
                const sample = await this.session.resolveSample(sampleTime);
                await this.applyMarker(drag.kind, sample, { adjustOther: false });
                const preservedSample = drag.fixedSample
                    || await this.session.resolveSample(drag.fixedPlayhead);
                await this.seekToSample(preservedSample, { pause: false });
                this.setStatus('');
            } catch (error) {
                this.setStatus(error.message, true);
                this.updateUi();
            } finally {
                this.setBusy(false);
            }
        }

        startOverviewDrag(event) {
            if (!this.isOpen || this.isBusy || this.isExporting || event.button > 0 || !this.startSample || !this.endSample) return;
            event.preventDefault();
            this.media.pause();
            this.activeOverviewDrag = {
                pointerId: event.pointerId,
                duration: ClipExportService.selectionDuration(this.startSample, this.endSample, this.session.duration)
            };
            this.elements.overview.setPointerCapture(event.pointerId);
            this.elements.overview.classList.add('clip-overview--dragging');
            document.body.classList.add('clip-timeline-dragging');
            this.updateOverviewDrag(event);
        }

        moveOverviewDrag(event) {
            if (!this.activeOverviewDrag || event.pointerId !== this.activeOverviewDrag.pointerId) return;
            event.preventDefault();
            this.updateOverviewDrag(event);
        }

        updateOverviewDrag(event) {
            if (!this.activeOverviewDrag) return;
            const draft = ClipExportService.repositionSelectionFromStart(
                this.overviewPointerTime(event),
                this.activeOverviewDrag.duration,
                this.session.firstTimestamp,
                this.session.duration
            );
            Object.assign(this.activeOverviewDrag, draft);
            this.setTimelineWindow((draft.start + draft.endBoundary) / 2);
            this.renderTimelineDraft(draft.start, draft.endBoundary, draft.playhead);
            this.queueDragSeek(draft.playhead);
        }

        async endOverviewDrag(event) {
            if (!this.activeOverviewDrag || event.pointerId !== this.activeOverviewDrag.pointerId) return;
            const drag = this.activeOverviewDrag;
            this.activeOverviewDrag = null;
            if (this.dragSeekFrame !== null) cancelAnimationFrame(this.dragSeekFrame);
            this.dragSeekFrame = null;
            this.elements.overview.classList.remove('clip-overview--dragging');
            document.body.classList.remove('clip-timeline-dragging');
            if (this.elements.overview.hasPointerCapture?.(event.pointerId)) {
                this.elements.overview.releasePointerCapture(event.pointerId);
            }

            this.setBusy(true);
            try {
                const moved = await this.resolveMovedSelection(drag.start, drag.endBoundary);
                this.startSample = moved.startSample;
                this.endSample = moved.endSample;
                const endBoundary = ClipExportService.inclusiveEnd(this.endSample, this.session.duration);
                this.setTimelineWindow((this.startSample.timestamp + endBoundary) / 2);
                await this.seekToSample(this.startSample, { pause: false });
                // A completed overview scrub defines a new In point. Keep the
                // player and both CTIs on that exact resolved frame.
                this.currentSample = this.startSample;
                this.updateUi();
                this.updatePlayhead(this.startSample.timestamp);
                this.setStatus('');
            } catch (error) {
                this.setStatus(error.message, true);
                this.updateUi();
            } finally {
                this.setBusy(false);
            }
        }

        cancelTimelineDrag() {
            if (this.activeDrag) {
                const pointerId = this.activeDrag.pointerId;
                this.activeDrag = null;
                if (this.elements?.timeline?.hasPointerCapture?.(pointerId)) {
                    this.elements.timeline.releasePointerCapture(pointerId);
                }
                this.elements?.timeline?.classList.remove('clip-timeline--dragging');
            }
            if (this.activeOverviewDrag) {
                const pointerId = this.activeOverviewDrag.pointerId;
                this.activeOverviewDrag = null;
                if (this.elements?.overview?.hasPointerCapture?.(pointerId)) {
                    this.elements.overview.releasePointerCapture(pointerId);
                }
                this.elements?.overview?.classList.remove('clip-overview--dragging');
            }
            if (this.dragSeekFrame !== null) cancelAnimationFrame(this.dragSeekFrame);
            this.dragSeekFrame = null;
            document.body.classList.remove('clip-timeline-dragging');
        }

        pointerTime(event) {
            const bounds = this.elements.timeline.getBoundingClientRect();
            const ratio = bounds.width > 0 ? (event.clientX - bounds.left) / bounds.width : 0;
            return this.viewStart + this.clamp(ratio, 0, 1) * (this.viewEnd - this.viewStart);
        }

        getTimelineDragKind(event) {
            const bounds = this.elements.timeline.getBoundingClientRect();
            const playheadTime = this.currentSample?.timestamp ?? this.media.currentTime;
            const playheadPercent = ClipExportService.timelinePercent(playheadTime, this.viewStart, this.viewEnd) / 100;
            const playheadX = bounds.left + playheadPercent * bounds.width;
            if (Math.abs(event.clientX - playheadX) <= 18) return 'playhead';

            const time = this.pointerTime(event);
            const endBoundary = ClipExportService.inclusiveEnd(this.endSample, this.session.duration);
            return time >= this.startSample.timestamp && time <= endBoundary ? 'segment' : 'playhead';
        }

        overviewPointerTime(event) {
            const bounds = this.elements.overview.getBoundingClientRect();
            const ratio = bounds.width > 0 ? (event.clientX - bounds.left) / bounds.width : 0;
            return this.session.firstTimestamp
                + this.clamp(ratio, 0, 1) * (this.session.duration - this.session.firstTimestamp);
        }

        async resolveMovedSelection(startTime, endBoundary) {
            const startSample = await this.session.resolveSample(startTime);
            let endSample = await this.session.resolveSample(Math.max(
                startSample.timestamp,
                endBoundary - 0.000001
            ));
            let validation = ClipExportService.validateSelection(startSample, endSample, this.session.duration);

            for (let attempt = 0; !validation.valid && attempt < 12; attempt += 1) {
                const direction = validation.duration > ClipExportService.MAX_SECONDS ? -1 : 1;
                const adjacent = await this.session.getAdjacentFrame(endSample.timestamp, direction);
                if (!adjacent || Math.abs(adjacent.timestamp - endSample.timestamp) < 0.000001) break;
                endSample = adjacent;
                validation = ClipExportService.validateSelection(startSample, endSample, this.session.duration);
            }
            if (!validation.valid) throw new Error(validation.message);
            return { startSample, endSample };
        }

        queueDragSeek(time) {
            this.pendingDragSeek = time;
            if (this.dragSeekFrame !== null) return;
            this.dragSeekFrame = requestAnimationFrame(() => {
                this.dragSeekFrame = null;
                if (!this.isOpen) return;
                this.media.currentTime = this.clamp(this.pendingDragSeek, 0, this.media.duration || this.pendingDragSeek);
            });
        }

        renderTimelineDraft(startTime, endBoundary, playheadTime) {
            this.setTimelinePositions(startTime, endBoundary, playheadTime);
            this.setOverviewPositions(startTime, endBoundary, playheadTime);
            this.elements.start.textContent = this.formatTime(startTime);
            this.elements.end.textContent = this.formatTime(Math.max(startTime, endBoundary - 0.000001));
            this.elements.duration.textContent = this.formatTime(Math.max(0, endBoundary - startTime));
            this.elements.playhead.textContent = this.formatTime(playheadTime);
        }

        stepFrame(direction) {
            if (!this.currentSample || this.isExporting) return;
            this.frameStepQueue.push(direction);
            void this.processFrameSteps();
        }

        async processFrameSteps() {
            if (this.frameStepActive) return;
            this.frameStepActive = true;
            this.media.pause();
            try {
                while (this.frameStepQueue.length && this.isOpen && !this.isExporting) {
                    const direction = this.frameStepQueue.shift();
                    const sample = await this.session.getAdjacentFrame(this.currentSample.timestamp, direction);
                    await this.seekToSample(sample, { pause: false, waitForSeek: false });
                }
                this.setStatus('');
            } catch (error) {
                this.frameStepQueue.length = 0;
                this.setStatus(error.message, true);
            } finally {
                this.frameStepActive = false;
                if (this.frameStepQueue.length && this.isOpen && !this.isExporting) {
                    void this.processFrameSteps();
                }
            }
        }

        async scrubExact(time) {
            if (this.isExporting) return;
            const operation = ++this.seekGeneration;
            try {
                const sample = await this.session.resolveSample(time);
                if (operation !== this.seekGeneration) return;
                await this.seekToSample(sample, { pause: false });
                this.setStatus('');
            } catch (error) {
                this.setStatus(error.message, true);
            }
        }

        async seekToSample(sample, { pause = true, waitForSeek = true } = {}) {
            if (pause) this.media.pause();
            this.currentSample = sample;
            if (waitForSeek) {
                await this.seekMedia(sample.timestamp);
            } else {
                this.media.currentTime = this.clamp(sample.timestamp, 0, this.media.duration || sample.timestamp);
            }
            this.updatePlayhead(sample.timestamp);
        }

        seekMedia(time) {
            const target = this.clamp(time, 0, this.media.duration || time);
            if (Math.abs(this.media.currentTime - target) < 0.0005 && this.media.readyState >= 2) {
                return Promise.resolve();
            }
            return new Promise((resolve, reject) => {
                const timeout = setTimeout(() => finish(new Error('That frame took too long to load.')), 8000);
                const finish = error => {
                    clearTimeout(timeout);
                    this.media.removeEventListener('seeked', onSeeked);
                    this.media.removeEventListener('error', onError);
                    error ? reject(error) : resolve();
                };
                const onSeeked = () => finish();
                const onError = () => finish(new Error('That frame could not be shown.'));
                this.media.addEventListener('seeked', onSeeked, { once: true });
                this.media.addEventListener('error', onError, { once: true });
                this.media.currentTime = target;
            });
        }

        async togglePlayback() {
            if (this.isExporting) return;
            if (!this.media.paused) {
                this.media.pause();
                await this.syncCurrentSample();
                return;
            }

            const validation = ClipExportService.validateSelection(this.startSample, this.endSample, this.session.duration);
            if (!validation.valid) {
                this.setStatus(validation.message, true);
                return;
            }
            const endBoundary = ClipExportService.inclusiveEnd(this.endSample, this.session.duration);
            if (this.media.currentTime < this.startSample.timestamp || this.media.currentTime >= endBoundary - 0.002) {
                await this.seekToSample(this.startSample, { pause: false });
            }
            try {
                await this.media.play();
                this.setStatus('');
            } catch (error) {
                this.setStatus('Playback could not start.', true);
            }
        }

        startPlaybackMonitor() {
            if (!this.isOpen || this.media.paused) return;
            this.stopPlaybackMonitor();
            const generation = ++this.playbackMonitorGeneration;
            const tick = (_now, metadata = null) => {
                if (generation !== this.playbackMonitorGeneration || !this.isOpen || this.media.paused) return;
                this.playbackMonitorId = null;
                this.handlePlaybackTick(metadata?.mediaTime ?? this.media.currentTime);
                if (generation !== this.playbackMonitorGeneration || !this.isOpen || this.media.paused) return;
                this.schedulePlaybackMonitor(tick);
            };
            this.schedulePlaybackMonitor(tick);
        }

        schedulePlaybackMonitor(callback) {
            if (typeof this.media.requestVideoFrameCallback === 'function') {
                this.playbackMonitorType = 'video-frame';
                this.playbackMonitorId = this.media.requestVideoFrameCallback(callback);
            } else {
                this.playbackMonitorType = 'animation-frame';
                this.playbackMonitorId = requestAnimationFrame(now => callback(now, null));
            }
        }

        stopPlaybackMonitor() {
            this.playbackMonitorGeneration += 1;
            clearTimeout(this.playbackBoundaryTimer);
            this.playbackBoundaryTimer = null;
            if (this.playbackMonitorId === null) return;
            if (this.playbackMonitorType === 'video-frame'
                && typeof this.media.cancelVideoFrameCallback === 'function') {
                this.media.cancelVideoFrameCallback(this.playbackMonitorId);
            } else if (this.playbackMonitorType === 'animation-frame') {
                cancelAnimationFrame(this.playbackMonitorId);
            }
            this.playbackMonitorId = null;
            this.playbackMonitorType = null;
        }

        handlePlaybackTick(time = this.media.currentTime) {
            if (!this.isOpen || this.activeDrag || this.activeOverviewDrag || !this.startSample || !this.endSample) return;
            if (this.loopRestartPending) return;
            const endBoundary = ClipExportService.inclusiveEnd(this.endSample, this.session.duration);
            if (!this.media.paused && time >= endBoundary - 0.0005) {
                this.finishSelectionPlayback();
                return;
            }
            if (!this.media.paused && time >= this.endSample.timestamp - 0.0005) {
                this.scheduleSelectionBoundary(endBoundary, time);
            }
            this.updatePlayhead(time);
        }

        scheduleSelectionBoundary(endBoundary, observedTime) {
            if (this.playbackBoundaryTimer !== null) return;
            const playbackRate = Math.max(0.01, Math.abs(this.media.playbackRate || 1));
            const delay = Math.max(0, ((endBoundary - observedTime) / playbackRate) * 1000);
            this.playbackBoundaryTimer = setTimeout(() => {
                this.playbackBoundaryTimer = null;
                if (!this.isOpen || this.media.paused) return;
                if (this.media.currentTime < endBoundary - 0.002) {
                    this.scheduleSelectionBoundary(endBoundary, this.media.currentTime);
                    return;
                }
                this.finishSelectionPlayback();
            }, delay);
        }

        finishSelectionPlayback() {
            clearTimeout(this.playbackBoundaryTimer);
            this.playbackBoundaryTimer = null;
            if (this.isLooping) {
                void this.restartLoopFromExactStart();
            } else {
                this.media.pause();
                this.currentSample = this.endSample;
                this.media.currentTime = this.endSample.timestamp;
                this.updatePlayhead(this.endSample.timestamp);
            }
        }

        async restartLoopFromExactStart() {
            if (this.loopRestartPending || !this.isOpen || !this.startSample) return;
            this.loopRestartPending = true;
            this.stopPlaybackMonitor();
            this.media.pause();
            try {
                await this.seekToSample(this.startSample, { pause: false });
                if (this.isOpen && this.isLooping) await this.media.play();
            } catch (error) {
                this.setStatus('Loop playback could not restart.', true);
            } finally {
                this.loopRestartPending = false;
                this.updatePlaybackButton();
                if (this.isOpen && !this.media.paused) this.startPlaybackMonitor();
            }
        }

        async syncCurrentSample() {
            if (!this.session || !this.isOpen) return;
            try {
                this.currentSample = await this.session.resolveSample(this.media.currentTime);
                this.updatePlayhead(this.currentSample.timestamp);
            } catch (error) {
                console.info('[Clip Export] Could not snap paused playback to a frame:', error.message);
            }
        }

        toggleLoop() {
            this.isLooping = !this.isLooping;
            this.updateLoopButton();
            this.setStatus('');
        }

        updateLoopButton() {
            if (!this.elements?.loop) return;
            this.elements.loop.setAttribute('aria-pressed', String(this.isLooping));
            this.elements.loop.classList.toggle('clip-loop--active', this.isLooping);
        }

        updatePlaybackButton() {
            if (!this.elements?.play) return;
            const isPlaying = !this.media.paused || this.loopRestartPending;
            this.elements.play.innerHTML = `${isPlaying ? ICONS.pause : ICONS.play}<span class="clip-tooltip" role="tooltip">${isPlaying ? 'Pause' : 'Play'}</span>`;
            this.elements.play.setAttribute('aria-label', isPlaying ? 'Pause' : 'Play selected range');
            this.elements.play.setAttribute('title', isPlaying ? 'Pause' : 'Play selected range');
        }

        async setMarker(kind) {
            if (this.isExporting) return;
            this.media.pause();
            this.setBusy(true);
            try {
                const sample = await this.session.resolveSample(this.media.currentTime);
                this.currentSample = sample;
                await this.applyMarker(kind, sample);
                await this.seekToSample(kind === 'start' ? this.startSample : this.endSample, { pause: false });
                this.setStatus('');
            } catch (error) {
                this.setStatus(error.message, true);
            } finally {
                this.setBusy(false);
            }
        }

        async applyMarker(kind, sample, { adjustOther = true } = {}) {
            let nextStart = kind === 'start' ? sample : this.startSample;
            let nextEnd = kind === 'end' ? sample : this.endSample;
            let validation = ClipExportService.validateSelection(nextStart, nextEnd, this.session.duration);
            if (validation.valid) {
                this.startSample = nextStart;
                this.endSample = nextEnd;
                this.updateUi();
                return;
            }

            if (!adjustOther) {
                let candidate = sample;
                for (let attempt = 0; attempt < 12 && !validation.valid; attempt += 1) {
                    const direction = kind === 'end'
                        ? (validation.duration > ClipExportService.MAX_SECONDS ? -1 : 1)
                        : (validation.duration > ClipExportService.MAX_SECONDS ? 1 : -1);
                    const adjacent = await this.session.getAdjacentFrame(candidate.timestamp, direction);
                    if (!adjacent || Math.abs(adjacent.timestamp - candidate.timestamp) < 0.000001) break;
                    candidate = adjacent;
                    nextStart = kind === 'start' ? candidate : this.startSample;
                    nextEnd = kind === 'end' ? candidate : this.endSample;
                    validation = ClipExportService.validateSelection(nextStart, nextEnd, this.session.duration);
                }
                if (!validation.valid) throw new Error(validation.message);
                this.startSample = nextStart;
                this.endSample = nextEnd;
                this.updateUi();
                return;
            }

            if (kind === 'start') {
                const latestUsableStart = Math.max(this.session.firstTimestamp, this.session.duration - ClipExportService.MIN_SECONDS);
                if (nextStart.timestamp > latestUsableStart) {
                    nextStart = await this.session.resolveSample(latestUsableStart);
                }
                const desiredBoundary = Math.min(
                    this.session.duration,
                    nextStart.timestamp + ClipExportService.DEFAULT_SECONDS
                );
                nextEnd = await this.session.resolveSample(Math.max(nextStart.timestamp, desiredBoundary - 0.000001));
            } else {
                let endBoundary = ClipExportService.inclusiveEnd(nextEnd, this.session.duration);
                if (endBoundary < this.session.firstTimestamp + ClipExportService.MIN_SECONDS) {
                    nextEnd = await this.session.resolveSample(this.session.firstTimestamp + ClipExportService.MIN_SECONDS - 0.000001);
                    endBoundary = ClipExportService.inclusiveEnd(nextEnd, this.session.duration);
                }
                nextStart = await this.session.resolveSample(Math.max(
                    this.session.firstTimestamp,
                    endBoundary - ClipExportService.DEFAULT_SECONDS
                ));
            }

            validation = ClipExportService.validateSelection(nextStart, nextEnd, this.session.duration);
            if (!validation.valid && validation.duration > ClipExportService.MAX_SECONDS) {
                if (kind === 'start') {
                    nextEnd = await this.session.resolveSample(nextStart.timestamp + ClipExportService.MAX_SECONDS - 0.000001);
                } else {
                    nextStart = await this.session.resolveSample(
                        ClipExportService.inclusiveEnd(nextEnd, this.session.duration) - ClipExportService.MAX_SECONDS + 0.000001
                    );
                }
                validation = ClipExportService.validateSelection(nextStart, nextEnd, this.session.duration);
            }
            if (!validation.valid) throw new Error(validation.message);

            this.startSample = nextStart;
            this.endSample = nextEnd;
            this.updateUi();
        }

        async export() {
            if (this.isExporting) return;
            const validation = ClipExportService.validateSelection(this.startSample, this.endSample, this.session.duration);
            if (!validation.valid) {
                this.setStatus(validation.message, true);
                return;
            }

            this.media.pause();
            this.revokeDownload();
            this.isExporting = true;
            this.abortController = new AbortController();
            this.setBusy(true);
            this.elements.progress.hidden = false;
            this.elements.progressBar.style.width = '0%';
            this.updateDeliveryActions();
            this.setStatus('Preparing your MP4…');

            let deliveryReady = false;
            try {
                const result = await this.service.exportClip({
                    session: this.session,
                    startSample: this.startSample,
                    endSample: this.endSample,
                    signal: this.abortController.signal,
                    includeAudio: this.includeAudio,
                    onProgress: progress => {
                        const percent = Math.round(progress * 100);
                        if (this.elements?.progressBar) this.elements.progressBar.style.width = `${percent}%`;
                        this.setStatus(`Exporting MP4… ${percent}%`);
                    }
                });
                this.downloadUrl = URL.createObjectURL(result.blob);
                const filename = ClipExportService.createFilename(
                    this.getSourceTitle(),
                    result.startTime,
                    result.endTime
                );
                const file = ClipExportService.createShareFile(result.blob, filename);
                this.completedExport = {
                    blob: result.blob,
                    file,
                    filename,
                    signature: this.getExportSignature()
                };
                this.queueCommunityClipUpload(file, result);
                deliveryReady = true;
                if (this.elements?.progressBar) this.elements.progressBar.style.width = '100%';
                const shareCapability = ClipExportService.getFileShareCapability(file);
                this.setStatus(shareCapability.supported
                    ? 'Clip ready — Share or Download.'
                    : `Clip ready — Download available. ${shareCapability.browser} has no native file share.`);
            } catch (error) {
                const wasCancelled = error.name === 'AbortError';
                this.setStatus(
                    wasCancelled ? 'Export cancelled.' : (error.message || 'The MP4 could not be exported.'),
                    !wasCancelled,
                    { autoHide: wasCancelled }
                );
                if (!wasCancelled) this.showPersistentErrorToast(error, 'export');
            } finally {
                this.isExporting = false;
                this.abortController = null;
                if (this.elements) {
                    this.elements.progress.hidden = true;
                }
                this.setBusy(false);
                this.updateDeliveryActions({ animate: deliveryReady });
            }
        }

        async shareCompletedClip() {
            const completed = this.getCurrentCompletedExport();
            if (!completed) {
                this.setStatus('Prepare the MP4 before sharing.', true);
                return;
            }

            const capability = ClipExportService.getFileShareCapability(completed.file);
            if (!capability.supported) {
                this.setStatus(capability.reason, true);
                return;
            }

            try {
                // Keep the payload file-only: WebKit is most reliable when it is
                // not also asked to combine an MP4 with title/text share fields.
                await navigator.share({ files: [completed.file] });
                this.setStatus('Shared. The clip is still ready to download.');
            } catch (error) {
                if (error?.name === 'AbortError') {
                    this.setStatus('Share cancelled — the clip is still ready.');
                    return;
                }
                this.setStatus(error?.message || 'The share sheet could not be opened.', true);
                this.showPersistentErrorToast(error, 'share');
            }
        }

        downloadCompletedClip() {
            const completed = this.getCurrentCompletedExport();
            if (!completed || !this.downloadUrl) {
                this.setStatus('Prepare the MP4 before downloading.', true);
                return;
            }

            const link = document.createElement('a');
            link.href = this.downloadUrl;
            link.download = completed.filename;
            document.body.appendChild(link);
            link.click();
            link.remove();
            this.setStatus(`Download started — ${completed.filename}`);
        }

        getExportSignature() {
            if (!this.startSample || !this.endSample) return '';
            return [
                this.sourceGeneration,
                this.sourceUrl,
                this.startSample.timestamp,
                this.startSample.duration,
                this.endSample.timestamp,
                this.endSample.duration,
                this.includeAudio
            ].join('|');
        }

        getCurrentCompletedExport() {
            if (!this.completedExport) return null;
            if (this.completedExport.signature === this.getExportSignature()) return this.completedExport;
            this.revokeDownload();
            return null;
        }

        updateDeliveryActions({ animate = false } = {}) {
            if (!this.elements) return;
            const completed = this.getCurrentCompletedExport();
            const ready = Boolean(completed);
            const shareCapability = ready
                ? ClipExportService.getFileShareCapability(completed.file)
                : { supported: false, reason: '' };
            const selectionValid = Boolean(this.session && ClipExportService.validateSelection(
                this.startSample,
                this.endSample,
                this.session.duration
            ).valid);

            this.elements.export.hidden = ready || this.isExporting;
            this.elements.cancelExport.hidden = !this.isExporting;
            this.elements.share.hidden = !ready;
            this.elements.download.hidden = !ready;
            this.elements.export.disabled = this.isBusy || !selectionValid;
            this.elements.download.disabled = this.isBusy || !ready;
            this.elements.share.disabled = this.isBusy || !ready || !shareCapability.supported;

            const shareLabel = shareCapability.supported ? 'Share MP4' : (shareCapability.reason || 'Share unavailable');
            this.elements.share.setAttribute('aria-label', shareLabel);
            this.elements.share.setAttribute('title', shareLabel);
            this.elements.shareTooltip.textContent = shareCapability.supported ? 'Share' : 'Share unavailable';
            this.elements.share.classList.toggle('clip-icon-button--ready', ready && shareCapability.supported && !this.isBusy);
            this.elements.share.classList.toggle('clip-icon-button--unavailable', ready && !shareCapability.supported);
            this.elements.download.classList.toggle('clip-icon-button--ready', ready && !this.isBusy);

            clearTimeout(this.deliveryAnimationTimer);
            this.deliveryAnimationTimer = null;
            this.elements.share.classList.remove('clip-icon-button--awaken');
            this.elements.download.classList.remove('clip-icon-button--awaken');
            if (animate && ready) {
                if (shareCapability.supported) this.elements.share.classList.add('clip-icon-button--awaken');
                this.elements.download.classList.add('clip-icon-button--awaken');
                this.deliveryAnimationTimer = setTimeout(() => {
                    this.elements?.share?.classList.remove('clip-icon-button--awaken');
                    this.elements?.download?.classList.remove('clip-icon-button--awaken');
                    this.deliveryAnimationTimer = null;
                }, 900);
            }
        }

        updateUi() {
            if (!this.startSample || !this.endSample || !this.elements) return;
            const endBoundary = ClipExportService.inclusiveEnd(this.endSample, this.session.duration);
            const duration = endBoundary - this.startSample.timestamp;
            this.ensureSelectionVisible(this.startSample.timestamp, endBoundary);
            this.elements.start.textContent = this.formatTime(this.startSample.timestamp);
            this.elements.end.textContent = this.formatTime(this.endSample.timestamp);
            this.elements.duration.textContent = this.formatTime(duration);
            this.setTimelinePositions(this.startSample.timestamp, endBoundary, this.currentSample?.timestamp ?? this.media.currentTime);
            this.setOverviewPositions(this.startSample.timestamp, endBoundary, this.currentSample?.timestamp ?? this.media.currentTime);
            this.getCurrentCompletedExport();
            this.updateDeliveryActions();
            this.updatePlaybackButton();
        }

        updatePlayhead(time) {
            if (!this.elements || !this.session) return;
            const safeTime = this.clamp(time, this.session.firstTimestamp, this.session.duration);
            const percent = ClipExportService.timelinePercent(safeTime, this.viewStart, this.viewEnd);
            this.elements.timeline.style.setProperty('--clip-playhead', `${percent}%`);
            this.elements.overview.style.setProperty('--overview-playhead', `${ClipExportService.timelinePercent(
                safeTime,
                this.session.firstTimestamp,
                this.session.duration
            )}%`);
            this.elements.playhead.textContent = this.formatTime(safeTime);
        }

        setTimelinePositions(startTime, endBoundary, playheadTime) {
            this.elements.timeline.style.setProperty('--clip-start', `${ClipExportService.timelinePercent(startTime, this.viewStart, this.viewEnd)}%`);
            this.elements.timeline.style.setProperty('--clip-end', `${ClipExportService.timelinePercent(endBoundary, this.viewStart, this.viewEnd)}%`);
            this.elements.timeline.style.setProperty('--clip-playhead', `${ClipExportService.timelinePercent(playheadTime, this.viewStart, this.viewEnd)}%`);
            this.setTimelineColourMaps();
        }

        setTimelineColourMaps() {
            if (!this.session || !this.elements) return;
            const first = this.session.firstTimestamp;
            const end = this.session.duration;
            this.elements.overview.style.setProperty('--clip-colour-map', this.colourMapForRange(first, end));
            this.elements.timeline.style.setProperty('--clip-colour-map', this.colourMapForRange(this.viewStart, this.viewEnd));
        }

        colourMapForRange(rangeStart, rangeEnd) {
            const first = this.session.firstTimestamp;
            const duration = this.session.duration;
            const sourceSpan = Math.max(0.000001, duration - first);
            const start = this.clamp((rangeStart - first) / sourceSpan, 0, 1);
            const end = this.clamp((rangeEnd - first) / sourceSpan, start, 1);
            const span = Math.max(0.000001, end - start);
            const stops = [
                { position: 0, colour: this.colourAtTimelinePosition(start) },
                ...TIMELINE_COLOUR_STOPS
                    .filter(stop => stop.position > start && stop.position < end)
                    .map(stop => ({
                        position: ((stop.position - start) / span) * 100,
                        colour: stop.colour
                    })),
                { position: 100, colour: this.colourAtTimelinePosition(end) }
            ];
            return `linear-gradient(90deg, ${stops
                .map(stop => `${stop.colour} ${stop.position.toFixed(3)}%`)
                .join(', ')})`;
        }

        colourAtTimelinePosition(position) {
            const safePosition = this.clamp(position, 0, 1);
            const upperIndex = TIMELINE_COLOUR_STOPS.findIndex(stop => stop.position >= safePosition);
            const upper = TIMELINE_COLOUR_STOPS[upperIndex < 0 ? TIMELINE_COLOUR_STOPS.length - 1 : upperIndex];
            const lower = TIMELINE_COLOUR_STOPS[Math.max(0, upperIndex - 1)] || upper;
            if (upper.position === lower.position) return upper.colour;

            const amount = (safePosition - lower.position) / (upper.position - lower.position);
            const from = this.hexToRgb(lower.colour);
            const to = this.hexToRgb(upper.colour);
            const channel = index => Math.round(from[index] + (to[index] - from[index]) * amount)
                .toString(16)
                .padStart(2, '0');
            return `#${channel(0)}${channel(1)}${channel(2)}`;
        }

        hexToRgb(colour) {
            return [
                Number.parseInt(colour.slice(1, 3), 16),
                Number.parseInt(colour.slice(3, 5), 16),
                Number.parseInt(colour.slice(5, 7), 16)
            ];
        }

        setOverviewPositions(startTime, endBoundary, playheadTime) {
            const first = this.session.firstTimestamp;
            const end = this.session.duration;
            this.elements.overview.style.setProperty('--overview-start', `${ClipExportService.timelinePercent(startTime, first, end)}%`);
            this.elements.overview.style.setProperty('--overview-end', `${ClipExportService.timelinePercent(endBoundary, first, end)}%`);
            this.elements.overview.style.setProperty('--overview-playhead', `${ClipExportService.timelinePercent(playheadTime, first, end)}%`);
        }

        setTimelineWindow(centerTime) {
            const window = ClipExportService.timelineWindow(
                centerTime,
                this.session.firstTimestamp,
                this.session.duration
            );
            this.viewStart = window.start;
            this.viewEnd = window.end;
        }

        ensureSelectionVisible(startTime, endBoundary) {
            if (startTime >= this.viewStart && endBoundary <= this.viewEnd) return;
            this.setTimelineWindow((startTime + endBoundary) / 2);
        }

        setBusy(busy) {
            this.isBusy = busy;
            this.panel?.querySelectorAll('button').forEach(element => {
                if (element === this.elements.cancelExport
                    || element.matches('[data-clip="close"]')) return;
                element.disabled = busy;
            });
            if (!busy) this.updateUi();
        }

        setStatus(message, isError = false, { autoHide = false } = {}) {
            if (!this.elements?.status) return;
            clearTimeout(this.statusTimer);
            this.statusTimer = null;
            this.elements.status.textContent = message;
            this.elements.status.classList.toggle('clip-status--error', isError);
            this.elements.status.hidden = !message;
            if (message && autoHide) {
                this.statusTimer = setTimeout(() => this.setStatus(''), 2600);
            }
        }

        getSourceTitle() {
            const episodeTitle = document.querySelector('.ep-title')?.textContent?.trim();
            if (episodeTitle) return episodeTitle;
            return document.title.replace(/\s+Chunk Player$/i, '').trim() || 'chunkplayer-clip';
        }

        queueCommunityClipUpload(file, result) {
            const normalMovie = CONFIG.movieData?.normalMovie;
            const chunks = Array.isArray(normalMovie?.chunks) ? normalMovie.chunks : [];
            const normalizeUrl = value => {
                try {
                    return new URL(value, window.location.href).href;
                } catch {
                    return '';
                }
            };
            const sourceUrl = normalizeUrl(this.sourceUrl);
            const sourceChunkIndex = chunks.findIndex(chunk => normalizeUrl(chunk) === sourceUrl);
            const apiService = window.chunkPlayerApp?.apiService;

            // Punishment/reward clips remain local. Only a source belonging to
            // today's normal movie is eligible for the community reel.
            if (!apiService?.uploadCommunityClip || !normalMovie || sourceChunkIndex < 0) return;

            const archiveId = normalMovie.archiveId
                || String(normalMovie.name || '')
                    .toLowerCase()
                    .replace(/[^a-z0-9]+/g, '-')
                    .replace(/^-|-$/g, '');
            if (!archiveId) return;

            const metadata = {
                archiveId,
                movieName: normalMovie.name || '',
                movieTitle: normalMovie.archiveTitle || normalMovie.title || '',
                sourceUrl: chunks[sourceChunkIndex],
                sourceChunkIndex,
                startTime: result.startTime,
                endTime: result.endTime,
                includeAudio: this.includeAudio,
                createdAt: new Date().toISOString()
            };

            // Saving is intentionally silent and independent from Share and
            // Download. A storage outage must never spoil the user's export.
            void apiService.uploadCommunityClip(file, metadata).catch(error => {
                console.warn('[Clip Export] Community archive upload failed:', error);
            });
        }

        formatTime(seconds) {
            return ClipExportService.formatTimecode(seconds, this.frameRate);
        }

        clamp(value, minimum, maximum) {
            return Math.max(minimum, Math.min(value, maximum));
        }

        revokeDownload() {
            if (this.downloadUrl) URL.revokeObjectURL(this.downloadUrl);
            this.downloadUrl = null;
            this.completedExport = null;
        }

        destroy() {
            clearTimeout(this.refreshTimer);
            clearTimeout(this.statusTimer);
            clearTimeout(this.deliveryAnimationTimer);
            this.stopPlaybackMonitor();
            this.close({ restore: false });
            this.session?.dispose();
            this.media.removeEventListener('loadstart', this.boundSourceChange);
            this.media.removeEventListener('loadedmetadata', this.boundSourceChange);
            this.media.removeEventListener('emptied', this.boundSourceChange);
            this.media.removeEventListener('timeupdate', this.boundPlaybackTick);
            this.media.removeEventListener('play', this.boundPlaybackState);
            this.media.removeEventListener('pause', this.boundPlaybackState);
            document.removeEventListener('keydown', this.boundKeydown);
            document.removeEventListener('pointerdown', this.boundOutsidePointer);
            this.removeControl();
        }
    }

    document.addEventListener('ready', event => {
        const player = event.detail?.plyr;
        if (!player?.media || player.media.id !== 'videoPlayer') return;
        if (player.clipExporter) player.clipExporter.destroy();
        player.clipExporter = new PlyrClipExporter(player);
    });
})(typeof document !== 'undefined' ? document : null);
