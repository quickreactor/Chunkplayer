// ====================
// MAIN APPLICATION
// ====================

/**
 * Refactored ChunkPlayerApp
 * Orchestrates all services and use cases for the movie chunk player application
 */
class ChunkPlayerApp {
    constructor() {
        // Services
        this.apiService = new ApiService(CONFIG.api.baseUrl);
        this.domService = new DOMService();
        this.audioService = new AudioService();
        this.videoService = new VideoService(this.domService, this.audioService);
        this.effectService = new EffectService();
        this.posterService = new PosterService();
        this.jokerPhysicsService = new JokerPhysicsService(
            document.getElementById('poster-container-2'),
            this.domService.elements.poster2,
            this.audioService,
            this.domService.elements.jokerTiltControl
        );
        this.dateService = null; // Will be initialized after loading URLs
        this.soundBoardService = null;
        this.adminService = null; // Will be initialized after DOM service is ready
        this.graffitiService = null; // Will be initialized after services are ready

        // Runtime state
        this.urls = {};
        this.chunkArray = [];
        this.titleArray = [];
        this.selectedPunishmentPosterFile = null;
        this.finishActiveNormalMoviePreview = null;

        // Use cases (initialized later)
        this.videoPlaybackUseCase = null;
        this.lockdownUseCase = null;
        this.diceRollUseCase = null;
        this.dailyFlowUseCase = null;
        this.coinFlipUseCase = null;
        this.logoBgPickr = null;

        this.init();
    }

    /**
     * Initialize application
     */
    async init() {
        try {
            await this.loadUrls();
            this.setupServices();
            void this.graffitiService.preload();
            this.setupUseCases();
            this.setupEventListeners();
            this.setupDebugMode();
            this.setupMorbUnlocks();
            await this.runMainLogic();
            this.initFlipCounter(
                CONFIG.movieData.jokerlessDaysOld || 0,
                CONFIG.movieData.jokerlessDays || 0
            );

            // Check for Thingee Thursday and trigger effect
            if (this.dateService.isThursday()) {
                console.log('🎉 Thingee Thursday! Triggering Thingee animation...');
                this.effectService.triggerThingeeThursday();
            }
        } catch (error) {
            ErrorHandler.handle(error, 'ChunkPlayerApp.init');
        }
    }

    /**
     * Load URLs and movie data from API
     */
    async loadUrls() {
        try {
            // Load static URLs and live soundboard overrides in parallel. Overrides
            // are uncached and layered over the static defaults before any service
            // reads the shared URLs object.
            const overridesPromise = this.apiService.fetchSoundboardOverrides().catch(error => {
                console.warn('Could not load soundboard overrides:', error);
                return {};
            });
            const response = await fetch("urls.json");
            this.urls = await response.json();
            const overrides = await overridesPromise;
            if (typeof applySoundboardOverrides === 'function') applySoundboardOverrides(this.urls, overrides);

            // Load daily movie data with retry logic
            let response2;
            let retries = 3;
            let lastError;

            // Detect browser for debugging
            const isFirefox = navigator.userAgent.includes('Firefox');
            const isAndroid = navigator.userAgent.includes('Android');
            const isFirefoxAndroid = isFirefox && isAndroid;
            const connectionType = navigator.connection?.effectiveType || 'unknown';

            console.log(`📱 Device/Browser: Firefox=${isFirefox}, Android=${isAndroid}, Connection=${connectionType}`);

            for (let i = 0; i < retries; i++) {
                let controller = null;
                let timeoutId = null;
                let fetchStart = 0;

                try {
                    controller = new AbortController();
                    // Longer timeout for first attempt (cold start), shorter for retries
                    const timeoutMs = (i === 0) ? 15000 : 10000;
                    timeoutId = setTimeout(() => controller.abort(), timeoutMs);

                    const fetchUrl = `${CONFIG.api.baseUrl}/get-daily-data`;
                    // Keep diagnostics independent of the Performance API so a
                    // browser quirk cannot prevent the daily-data request.
                    fetchStart = new Date().getTime();

                    console.log(`🌐 [Attempt ${i + 1}/${retries}] Fetching from: ${fetchUrl}`);
                    console.log(`⏱️ Timeout set to ${timeoutMs}ms for this attempt`);

                    response2 = await fetch(fetchUrl, {
                        signal: controller.signal,
                        mode: 'cors',
                        credentials: 'omit'
                    });

                    const fetchDuration = Math.round(new Date().getTime() - fetchStart);
                    clearTimeout(timeoutId);
                    timeoutId = null;

                    console.log(`✅ Response received in ${fetchDuration}ms | Status: ${response2.status}`);

                    if (!response2.ok) {
                        throw new Error(`API returned ${response2.status}: ${response2.statusText}`);
                    }

                    break; // Success, exit retry loop
                } catch (fetchError) {
                    if (timeoutId) clearTimeout(timeoutId);

                    const attemptDuration = fetchStart ? Math.round(new Date().getTime() - fetchStart) + 'ms' : 'unknown';

                    lastError = fetchError;

                    // Detailed error logging for debugging first-load issues
                    console.group(`❌ Fetch attempt ${i + 1}/${retries} FAILED (${attemptDuration})`);
                    console.log('Error type:', fetchError.name);
                    console.log('Message:', fetchError.message);
                    console.log('Is timeout abort?', fetchError.name === 'AbortError');
                    console.log('Is network error?', fetchError.name === 'TypeError');
                    console.log('Full error:', fetchError);
                    console.groupEnd();

                    if (fetchError.name === 'AbortError' && i === 0) {
                        console.warn('⚠️ First attempt timed out - likely cold start or radio wake-up');
                        console.warn('🔄 Retrying with shorter timeout...');

                        // Mobile debug: show alert with diagnostic info
                        if (isFirefoxAndroid || isAndroid) {
                            alert(
                                `⏱️ Fetch timed out after ${attemptDuration}\n` +
                                `Error: ${fetchError.name}\n` +
                                `Connection: ${connectionType}\n` +
                                `Likely cause: cold start or slow network\n` +
                                `Retrying...`
                            );
                        }
                    }

                    if (i < retries - 1) {
                        const backoffTime = Math.pow(2, i) * 1000;
                        console.log(`⏳ Waiting ${backoffTime}ms before retry...`);
                        await new Promise(resolve => setTimeout(resolve, backoffTime));
                    }
                }
            }

            if (!response2 || !response2.ok) {
                throw new Error(`Failed to fetch daily data after ${retries} attempts. Last error: ${lastError?.message || 'Unknown error'}`);
            }

            CONFIG.movieData = await response2.json();

            // Start fetching and decoding every poster today's flow may need.
            this.posterService.prepareDailyPosters(CONFIG.movieData, this.domService.elements);

            // Initialize DateService after movie data is loaded
            this.dateService = new DateService();

            // Determine target movie based on morb status
            const targetMovie = CONFIG.movieData.morbed
                ? CONFIG.movieData.punishmentMovie
                : CONFIG.movieData.normalMovie;

            this.chunkArray = targetMovie.chunks;
            this.titleArray = targetMovie.titles;

            // Configure services with URLs
            this.audioService.setUrls(this.urls);
            this.videoService.setUrls(this.urls);

            // Setup special day sounds (Robert's birthday)
            if (this.dateService.isRobertBday()) {
                this.audioService.setSounds(this.urls.randomSounds_bday);
                this.effectService.letItSnowRouge();
            }
            if (this.dateService.isXmas()) {
                this.audioService.setSounds(this.urls.randomSounds_Xmas);
                this.effectService.letItSnowSonic();
            }

            // Update theme
            this.domService.updateTheme(targetMovie.bgColor);

        } catch (error) {
            ErrorHandler.handle(error, 'ChunkPlayerApp.loadUrls', { showToUser: true });
            throw error;
        }
    }

    /**
     * Setup services that depend on loaded data
     */
    setupServices() {
        // Initialize admin service after DOM service is ready
        this.adminService = new AdminService(this.apiService, this.domService);
        // Soundboard needs API/admin dependencies for edit mode and replacement uploads.
        this.soundBoardService = new SoundBoardService(this.urls, {
            apiService: this.apiService,
            adminService: this.adminService,
            domService: this.domService
        });
        // Initialize drawing service
        this.drawingService = new DrawingService(this.apiService, this.domService);
        // Initialize graffiti service
        this.graffitiService = new GraffitiService(this.apiService, this.domService, this.drawingService);
    }

    /**
     * Setup use cases with their dependencies
     */
    setupUseCases() {
        // Video playback use case
        this.videoPlaybackUseCase = new VideoPlaybackUseCase(
            this.domService,
            this.videoService,
            this.audioService,
            this.soundBoardService,
            this.posterService,
            () => {
                this.showAdminSection();
                // Initialize graffiti when entering video playback
                if (this.graffitiService) {
                    this.graffitiService.init();
                }
            }
        );

        // Lockdown use case
        this.lockdownUseCase = new LockdownUseCase(
            this.domService,
            this.dateService,
            () => this.updateVideo(false), // onUnlock callback
            () => this.showAdminSection() // Show admin during lockdown
        );

        // Dice roll use case
        this.diceRollUseCase = new DiceRollUseCase(
            this.domService,
            this.videoService,
            this.audioService,
            this.effectService,
            this.videoPlaybackUseCase,
            VisitRepository,
            this
        );

        // Coin flip use case
        this.coinFlipUseCase = new CoinFlipUseCase(
            this.domService,
            this.videoService,
            this.audioService,
            this.effectService,
            VisitRepository
        );

        // Daily flow use case
        this.dailyFlowUseCase = new DailyFlowUseCase(
            this.dateService,
            this.domService,
            () => this.showSundayScreen(),        // onShowSunday
            () => this.lockdownUseCase.lockdown(), // onLockdown
            () => this.handleMainFlow()            // onDailyContent
        );
    }

    /**
     * Setup event listeners
     */
    setupEventListeners() {
        // Feedback UI must remain visible across the pre-roll and player views.
        // The controls move between in-page slots for the roll and player views.
        [
            this.domService.elements.toast,
            this.domService.elements.confirmDialog
        ].forEach(element => {
            if (element && element.parentElement !== document.body) document.body.appendChild(element);
        });
        this.initializeAdminLogoColorPicker();

        this.domService.elements.rollButton.addEventListener("click", () => {
            // Unlock thingee audio while we have user gesture context
            if (this.dateService.isThursday()) {
                const audio = document.getElementById('thingee-audio');
                if (audio) {
                    audio.play().then(() => audio.pause()).catch(() => { });
                }
            }
            this.diceRollUseCase.execute(
                CONFIG.movieData,
                this.dateService.now,
                CONFIG.debug.forceRoll
            );
        });

        // FLIP button click handler
        this.domService.elements.flipButton.addEventListener("click", async () => {
            await this.executeCoinFlip();
        });

        this.domService.elements.archiveButton.addEventListener("click", () => {
            this.updateVideo();
        });

        this.domService.elements.epTitle.addEventListener("click", () => {
            this.videoService.playDiceVideo(Math.floor(Math.random() * 20 + 1));
        });

        const rollButton = document.getElementById("roll-button");
        const deyeIdle = document.getElementById("deye-idle");
        const deyeHover = document.getElementById("deye-hover");
        const deyeHoverReverse = document.getElementById("deye-hover-reverse");
        if (rollButton) {
            const setDeyeLayer = (video, visible, zIndex) => {
                video.style.visibility = visible ? "visible" : "hidden";
                video.style.zIndex = String(zIndex);
            };

            rollButton.addEventListener("mouseenter", () => {
                deyeIdle.pause();
                setDeyeLayer(deyeIdle, false, 0);

                deyeHoverReverse.pause();
                deyeHoverReverse.currentTime = 0;
                deyeHoverReverse.style.opacity = 0;
                setDeyeLayer(deyeHoverReverse, false, 0);

                deyeHover.currentTime = 0;
                deyeHover.style.opacity = 1;
                setDeyeLayer(deyeHover, true, 2);
                deyeHover.play();
            });

            deyeHover.addEventListener("ended", () => {
                deyeHover.pause(); // freezes on last frame
            });

            rollButton.addEventListener("mouseleave", () => {
                const hoverDuration = deyeHover.duration;
                const hoverTime = deyeHover.currentTime;

                deyeHover.pause();
                deyeHover.style.opacity = 0;
                setDeyeLayer(deyeHover, false, 0);

                deyeHoverReverse.currentTime = hoverDuration - hoverTime;
                deyeHoverReverse.style.opacity = 1;
                setDeyeLayer(deyeHoverReverse, true, 2);
                deyeHoverReverse.play();
            });

            deyeHoverReverse.addEventListener("ended", () => {
                deyeHoverReverse.pause();
                deyeHoverReverse.currentTime = 0;
                deyeHoverReverse.style.opacity = 0;
                setDeyeLayer(deyeHoverReverse, false, 0);

                setDeyeLayer(deyeIdle, true, 1);
                deyeIdle.play();
            });
        }

        // Admin toggle button
        this.domService.elements.adminToggleBtn?.addEventListener("click", () => {
            const panelIsOpen = this.domService.elements.adminPanel.classList.contains('hidden');
            this.setAdminPanelOpen(panelIsOpen);
            if (panelIsOpen) {
                this.positionAdminPanel();
                this.domService.elements.adminPassword?.focus({ preventScroll: true });
            }

            // If panel opened and user already has stored clearance, show panels directly
            if (panelIsOpen) {
                const level = this.adminService.getClearance();
                if (level > 0) {
                    this.domService.elements.adminLogin.classList.add('display-none');
                    if (level >= 1) {
                        this.domService.elements.adminLevel1.classList.remove('display-none');
                    }
                    if (level >= 2) {
                        const alreadyVisible = !this.domService.elements.adminLevel2.classList.contains('display-none');
                        this.domService.elements.adminLevel2.classList.remove('display-none');
                        if (!alreadyVisible) {
                            this.initializePointerInputs();
                        }
                    }
                }
            }
        });

        // The Level 2 panel can fill most of a phone screen, so do not require
        // the user to find and reach the cog again just to dismiss it.
        document.addEventListener('pointerdown', (event) => {
            const panel = this.domService.elements.adminPanel;
            const toggle = this.domService.elements.adminToggleBtn;
            if (!panel || panel.classList.contains('hidden')) return;

            const eventPath = event.composedPath?.() || [];
            const target = event.target instanceof Element ? event.target : null;
            const isInsideAdmin = eventPath.includes(panel) || panel.contains(target);
            const isAdminToggle = eventPath.includes(toggle) || toggle?.contains(target);
            const isColourPicker = Boolean(target?.closest('.pcr-app'));
            if (isInsideAdmin || isAdminToggle || isColourPicker) return;

            this.setAdminPanelOpen(false);
        }, { capture: true });

        // Admin login
        this.domService.elements.adminLoginBtn?.addEventListener("click", async () => {
            await this.handleAdminLogin();
        });

        // Allow Enter key to submit password
        this.domService.elements.adminPassword?.addEventListener("keypress", (e) => {
            if (e.key === 'Enter') {
                this.handleAdminLogin();
            }
        });

        // Punishment report button
        this.domService.elements.punishmentReportBtn?.addEventListener("click", () => {
            this.adminService.handlePunishmentReport(
                () => this.executePunishmentReport()
            );
        });

        // Clear graffiti button (Level 1)
        this.domService.elements.clearGraffitiBtn?.addEventListener("click", () => {
            this.adminService.showConfirmation(
                "Are you sure you want to permanently clear all graffiti?",
                async () => {
                    const cleared = await Debug.clearGraffiti();
                    this.adminService.showToast(
                        cleared ? "Graffiti cleared" : "Failed to clear graffiti",
                        cleared ? "success" : "error"
                    );
                },
                "Clear Graffiti"
            );
        });

        // Bypass lockdown button (Level 2)
        this.domService.elements.bypassLockdownBtn?.addEventListener("click", () => {
            this.lockdownUseCase.stop();
            this.updateVideo(false);
            this.adminService.showToast("Lockdown bypassed", "success");
        });

        // Bypass Sunday button (Level 2)
        this.domService.elements.bypassSundayBtn?.addEventListener("click", () => {
            Debug.bypassSunday();
            this.adminService.showToast("Sunday bypassed", "success");
        });

        // Set Test Date button (Level 2)
        this.domService.elements.setTestDateBtn?.addEventListener("click", () => {
            const day = this.domService.elements.testDateDay.value;
            const month = this.domService.elements.testDateMonth.value;
            const hour = this.domService.elements.testDateHour.value;
            Debug.setTestDate(`${day}/${month}`, parseInt(hour));
            this.adminService.showToast(`Test date set to ${day}/${month} at ${hour}:00`, "success");
        });

        // Stepper minus buttons (only update UI, no API call)
        this.domService.elements.stepperMinusBtns.forEach(btn => {
            btn.addEventListener("click", (e) => {
                const type = e.target.dataset.type;
                let inputId;
                if (type === 'fakeroll') {
                    inputId = 'fake-roll-input';
                } else if (type === 'jokerlessdays') {
                    inputId = 'jokerless-days-input';
                } else if (type === 'jokerlessdaysold') {
                    inputId = 'jokerless-days-old-input';
                } else if (type === 'testflip') {
                    inputId = 'test-flip-input';
                } else {
                    inputId = `${type}-pointer-input`;
                }
                const input = document.getElementById(inputId);
                const min = type.startsWith('jokerless') || type === 'testflip' ? 0 : 1;
                const currentValue = parseInt(input.value) || 0;
                const step = type === 'reward' ? 2 : 1;
                input.value = Math.max(currentValue - step, min);
                // No API call - only update input value
            });
        });

        // Stepper plus buttons (only update UI, no API call)
        this.domService.elements.stepperPlusBtns.forEach(btn => {
            btn.addEventListener("click", (e) => {
                const type = e.target.dataset.type;
                let inputId;
                if (type === 'fakeroll') {
                    inputId = 'fake-roll-input';
                } else if (type === 'jokerlessdays') {
                    inputId = 'jokerless-days-input';
                } else if (type === 'jokerlessdaysold') {
                    inputId = 'jokerless-days-old-input';
                } else if (type === 'testflip') {
                    inputId = 'test-flip-input';
                } else {
                    inputId = `${type}-pointer-input`;
                }
                const input = document.getElementById(inputId);
                const max = type === 'fakeroll' ? 20 : Infinity;
                const currentValue = parseInt(input.value) || 0;
                const step = type === 'reward' ? 2 : 1;
                input.value = Math.min(currentValue + step, max);
                // No API call - only update input value
            });
        });

        // Set buttons for pointers (triggers API call)
        this.domService.elements.stepperSetBtns.forEach(btn => {
            btn.addEventListener("click", (e) => {
                const type = e.target.dataset.type;
                let input;
                if (type === 'jokerlessdays') {
                    input = document.getElementById('jokerless-days-input');
                } else if (type === 'jokerlessdaysold') {
                    input = document.getElementById('jokerless-days-old-input');
                } else {
                    input = document.getElementById(`${type}-pointer-input`);
                }
                const value = parseInt(input.value);
                this.handlePointerChange(type, value);
            });
        });

        // Execute Fake Roll button
        this.domService.elements.adminExecuteFakeRollBtn?.addEventListener("click", () => {
            const rollValue = parseInt(this.domService.elements.adminFakeRollInput.value);
            if (rollValue >= 1 && rollValue <= 20) {
                this.adminService.executeFakeRoll(rollValue);
            } else {
                this.adminService.showToast('Roll must be between 1 and 20', 'error');
            }
        });

        // Clear Last Visit button (renamed from Reset Daily State)
        this.domService.elements.adminClearLastVisitBtn?.addEventListener("click", () => {
            this.adminService.clearLastVisitAndReload();
        });

        // Refresh Daily Data button
        this.domService.elements.adminRefreshDailyDataBtn?.addEventListener("click", async () => {
            const button = this.domService.elements.adminRefreshDailyDataBtn;
            button.disabled = true;
            try {
                await Debug.refreshDailyData();
                this.adminService.showToast('Daily data refreshed from state', 'success');
            } catch (error) {
                console.error('Failed to refresh daily data:', error);
                this.adminService.showToast(error.message || 'Failed to refresh daily data', 'error');
            } finally {
                button.disabled = false;
            }
        });

        this.domService.elements.finishActiveNormalMovieBtn?.addEventListener("click", () => {
            void this.openFinishActiveNormalMovieDialog();
        });

        this.domService.elements.finishMovieConfirmInput?.addEventListener("input", () => {
            const preview = this.finishActiveNormalMoviePreview;
            const input = this.domService.elements.finishMovieConfirmInput;
            const confirmButton = this.domService.elements.finishMovieConfirmBtn;
            confirmButton.disabled = !preview || input.value !== preview.activeMovie.name;
            this.domService.elements.finishMovieConfirmError.textContent = '';
        });

        this.domService.elements.finishMovieCancelBtn?.addEventListener("click", () => {
            this.closeFinishActiveNormalMovieDialog();
        });

        this.domService.elements.finishMovieConfirmBtn?.addEventListener("click", () => {
            void this.confirmFinishActiveNormalMovie();
        });

        // Test Flip Counter button
        this.domService.elements.adminTestFlipBtn?.addEventListener("click", () => {
            const targetValue = parseInt(this.domService.elements.adminTestFlipInput.value);
            if (!isNaN(targetValue) && targetValue >= 0) {
                this.flipCounterTo(targetValue);
            }
        });

        // Normal poster upload controls
        this.domService.elements.selectPosterBtn?.addEventListener("click", () => {
            this.domService.elements.posterFileInput?.click();
        });

        this.domService.elements.posterFileInput?.addEventListener("change", (e) => {
            const file = e.target.files[0];
            if (file) {
                // Show the upload button and filename
                this.domService.elements.uploadPosterBtn.style.display = 'block';
                this.domService.elements.posterUploadStatus.textContent = `Selected: ${file.name}`;
                this.domService.elements.posterUploadStatus.className = 'upload-status';
                this.selectedPosterFile = file;
            }
        });

        this.domService.elements.uploadPosterBtn?.addEventListener("click", async () => {
            if (this.selectedPosterFile) {
                await this.adminService.handlePosterUpload(
                    this.selectedPosterFile,
                    this.domService.elements.posterUploadStatus,
                    CONFIG.movieData?.normalMovie?.name
                );
            }
        });

        // Punishment poster upload controls
        this.domService.elements.selectPunishmentPosterBtn?.addEventListener("click", () => {
            this.domService.elements.punishmentPosterFileInput?.click();
        });

        this.domService.elements.punishmentPosterFileInput?.addEventListener("change", (e) => {
            const file = e.target.files[0];
            if (file) {
                // Show the upload button and filename
                this.domService.elements.uploadPunishmentPosterBtn.style.display = 'block';
                this.domService.elements.punishmentPosterUploadStatus.textContent = `Selected: ${file.name}`;
                this.domService.elements.punishmentPosterUploadStatus.className = 'upload-status';
                this.selectedPunishmentPosterFile = file;
            }
        });

        this.domService.elements.uploadPunishmentPosterBtn?.addEventListener("click", async () => {
            if (this.selectedPunishmentPosterFile) {
                await this.adminService.handlePosterUpload(
                    this.selectedPunishmentPosterFile,
                    this.domService.elements.punishmentPosterUploadStatus,
                    CONFIG.movieData?.punishmentMovie?.name
                );
            }
        });
    }

    /**
     * Initialize the Level 1 picker for the active movie's logo background.
     */
    initializeAdminLogoColorPicker() {
        const button = this.domService.elements.logoBgColorBtn;
        const swatch = this.domService.elements.logoBgColorSwatch;
        if (!button || !swatch || typeof Pickr === 'undefined') return;

        const activeMovie = CONFIG.movieData.morbed
            ? CONFIG.movieData.punishmentMovie
            : CONFIG.movieData.normalMovie;
        let savedColor = activeMovie.bgColor || '#DF0001';
        const swatches = [
            '#FFFFFF', '#000000', '#FF0000', '#FF4500',
            '#FFA500', '#FFFF00', '#00FF00', '#00FFFF',
            '#0000FF', '#8A2BE2', '#FF1493', '#FF69B4',
            '#FFD700', '#C0C0C0', '#808080', '#8B4513'
        ];

        const setSwatch = (color) => {
            swatch.style.backgroundColor = color;
        };
        setSwatch(savedColor);

        this.logoBgPickr = Pickr.create({
            el: button,
            container: 'body',
            theme: 'classic',
            useAsButton: true,
            default: savedColor,
            comparison: false,
            closeOnScroll: false,
            position: 'bottom-middle',
            swatches,
            components: {
                palette: true,
                preview: true,
                opacity: false,
                hue: true,
                interaction: {
                    hex: true,
                    input: true,
                    cancel: true,
                    clear: false,
                    save: true
                }
            }
        });

        const repositionOpenAdminPanel = () => {
            if (!this.domService.elements.adminPanel.classList.contains('hidden')) {
                this.positionAdminPanel();
            }
        };
        window.addEventListener('resize', repositionOpenAdminPanel);
        window.addEventListener('scroll', repositionOpenAdminPanel, { passive: true });
        window.visualViewport?.addEventListener('resize', repositionOpenAdminPanel);

        this.domService.elements.scheduleForcedRollBtn?.addEventListener("click", async () => {
            const date = this.domService.elements.forcedRollDateInput.value;
            const roll = Number.parseInt(this.domService.elements.forcedRollInput.value, 10);
            if (!date || !Number.isInteger(roll) || roll < 1 || roll > 20) {
                this.adminService.showToast('Choose an Auckland date and a roll from 1 to 20.', 'error');
                return;
            }

            try {
                const result = await this.apiService.setForcedRoll(date, roll);
                if (!result.success) throw new Error(result.error || 'Could not schedule the roll');
                this.showForcedRollStatus(result.forcedRoll);
                this.adminService.showToast(`Roll ${roll} scheduled for ${date}`, 'success');
            } catch (error) {
                this.adminService.showToast(error.message || 'Could not schedule the roll', 'error');
            }
        });

        this.domService.elements.clearForcedRollBtn?.addEventListener("click", async () => {
            try {
                await this.apiService.clearForcedRoll();
                this.showForcedRollStatus(null);
                this.adminService.showToast('Scheduled roll cancelled', 'success');
            } catch (error) {
                this.adminService.showToast(error.message || 'Could not cancel the scheduled roll', 'error');
            }
        });

        this.logoBgPickr
            .on('change', (color) => {
                if (color) setSwatch(color.toHEXA().toString().slice(0, 7));
            })
            .on('cancel', () => {
                setSwatch(savedColor);
            })
            .on('hide', () => {
                setSwatch(savedColor);
            })
            .on('save', async (color, instance) => {
                if (!color) return;

                const selectedColor = color.toHEXA().toString().slice(0, 7);
                try {
                    const result = await this.apiService.setLogoBackgroundColor(selectedColor);
                    if (!result.success) {
                        throw new Error(result.error || 'Failed to update logo background');
                    }

                    savedColor = selectedColor;
                    activeMovie.bgColor = selectedColor;
                    this.domService.updateTheme(selectedColor);
                    setSwatch(selectedColor);
                    this.adminService.showToast(
                        `Logo background updated for ${result.movieType} movie`,
                        'success'
                    );
                    instance.hide();
                } catch (error) {
                    console.error('Logo background update failed:', error);
                    instance.setColor(savedColor, true);
                    setSwatch(savedColor);
                    this.adminService.showToast('Failed to update logo background', 'error');
                }
            });
    }

    /**
     * Setup morb unlock easter eggs
     */
    setupMorbUnlocks() {
        // Keyboard typing "morbius"
        let buffer = "";
        document.addEventListener("keydown", (event) => {
            buffer += event.key;
            if (buffer.length > 7) {
                buffer = buffer.slice(-7);
            }
            const lowerBuffer = buffer.toLowerCase();
            if ("morbius".startsWith(lowerBuffer)) {
                // Warm the Morb sound only once the player starts typing the code,
                // so normal page loads do not fetch it.
                this.audioService.prepareMorbiusSound();
            }
            if (lowerBuffer === "morbius") {
                this.morb();
            }
        });

        // Tap body 10 times in 3 seconds
        let tapCount = 0;
        let firstTapTime = 0;
        document.body.addEventListener("click", () => {
            const currentTime = new Date().getTime();
            if (document.body.classList.contains('clip-editor-active')) {
                // Trimming uses repeated clicks and taps; never carry those
                // gestures into the hidden Morb easter-egg counter.
                tapCount = 0;
                firstTapTime = 0;
                return;
            }
            if (this.graffitiService?.isEditing) return;

            if (tapCount === 0) {
                firstTapTime = currentTime;
                // First tap is a user gesture; start loading the sound during the
                // 10-tap sequence instead of on every page load.
                this.audioService.prepareMorbiusSound();
            }

            tapCount++;

            if (tapCount === 10 && currentTime - firstTapTime <= 3000) {
                this.morb();
                tapCount = 0;
            } else if (currentTime - firstTapTime > 3000) {
                tapCount = 1;
                firstTapTime = currentTime;
            }
        });
    }

    /**
     * Setup debug mode
     */
    setupDebugMode() {
        if (CONFIG.debug.shouldClearLastVisit) {
            VisitRepository.clearLastVisit();
        }
    }

    /**
     * Run main application logic
     */
    async runMainLogic() {
        await this.dailyFlowUseCase.execute();
    }

    /**
     * Initialize flip counter and joker images
     * @param {number} jokerlessDaysOld - Starting value for first visit
     * @param {number} jokerlessDays - Target value if already rolled
     */
    initFlipCounter(jokerlessDaysOld = 0, jokerlessDays = 0) {
        const hasRolledToday = !VisitRepository.isFirstVisitToday();
        const startValue = hasRolledToday ? jokerlessDays : jokerlessDaysOld;

        this.currentJokerCount = startValue;
        if (hasRolledToday) {
            this.showJokerRow(startValue);
        } else {
            document.getElementById('joker-image-row')?.replaceChildren();
            document.getElementById('flip-counter-wrapper')?.classList.add('poster-pile-active');
            if (!CONFIG.movieData.isCoinFlip) this.showPosterJokers(startValue);
        }

        const counter = document.getElementById('flip-counter');
        if (!counter) return;
        if (typeof Tick !== 'undefined') {
            counter.setAttribute('data-value', startValue);
            Tick.DOM.parse(counter);
        }

        console.log(`%c[Flip] Counter initialized to "${String(startValue).padStart(3, '0')}" (hasRolledToday: ${hasRolledToday})`, 'color: #00ff00; font-weight: bold');
    }

    /**
     * Flip the counter to a target value and update joker images
     * @param {number} targetValue - Value to animate to
     */
    flipCounterTo(targetValue, outcome = null) {
        this.currentJokerCount = targetValue;
        let jokerWasAdded = false;
        if (this.jokerPhysicsService.active) {
            if (outcome === RollOutcome.CRITICAL_FAIL) {
                this.jokerPhysicsService.release();
            } else {
                jokerWasAdded = this.jokerPhysicsService.setCount(targetValue);
            }
            setTimeout(() => this.showJokerRow(targetValue), 4000);
        } else {
            this.renderJokerImages(targetValue);
        }

        const counter = document.getElementById('flip-counter');
        if (!counter) return jokerWasAdded;

        const tick = Tick.DOM.find(counter);
        if (!tick) {
            console.warn('Flip tick instance not found');
            return jokerWasAdded;
        }

        tick.value = targetValue;
        console.log(`%c[Flip] Counter animating to "${String(targetValue).padStart(3, '0')}"`, 'color: #00ff00; font-weight: bold');
        return jokerWasAdded;
    }

    showPosterJokers(count = this.currentJokerCount || 0) {
        document.getElementById('flip-counter-wrapper')?.classList.add('poster-pile-active');
        document.getElementById('joker-image-row')?.replaceChildren();
        this.jokerPhysicsService.mount(count);
    }

    showJokerRow(count = this.currentJokerCount || 0) {
        this.jokerPhysicsService.unmount();
        document.getElementById('flip-counter-wrapper')?.classList.remove('poster-pile-active');
        this.renderJokerImages(count);
    }

    /**
     * Render joker images in the image row
     * @param {number} count - Number of images to display
     */
    renderJokerImages(count) {
        const container = document.getElementById('joker-image-row');
        if (!container) return;
        container.innerHTML = '';

        const kevinImages = this.jokerPhysicsService.imageSources;

        let intensity = 0;
        if (count >= 30) {
            intensity = 0.8 + Math.min((count - 30) / 20, 1) * 0.2;
        } else if (count >= 20) {
            intensity = 0.3 + (count - 20) / 10 * 0.5;
        } else if (count >= 10) {
            intensity = (count - 10) / 10 * 0.3;
        }

        const VARIANTS = 8;
        const STEPS = 10;
        const jitterMax = intensity * 4;
        const animNames = [];

        if (jitterMax > 0.1) {
            let css = '';
            for (let v = 0; v < VARIANTS; v++) {
                const name = `jitter-${v}`;
                animNames.push(name);
                let keyframes = `@keyframes ${name} {\n`;
                for (let s = 0; s <= STEPS; s++) {
                    const pct = ((s / STEPS) * 100).toFixed(1);
                    const dx = (Math.random() * 2 - 1) * jitterMax;
                    const dy = (Math.random() * 2 - 1) * jitterMax;
                    keyframes += `  ${pct}% { transform: rotate(var(--rotation, 0deg)) translate(${dx.toFixed(2)}px, ${dy.toFixed(2)}px); }\n`;
                }
                keyframes += '}\n';
                css += keyframes;
            }
            let styleEl = document.getElementById('jitter-keyframes');
            if (!styleEl) {
                styleEl = document.createElement('style');
                styleEl.id = 'jitter-keyframes';
                document.head.appendChild(styleEl);
            }
            styleEl.textContent = css;
        }

        const duration = Math.max(0.04, 0.18 - intensity * 0.12);

        for (let i = 0; i < count; i++) {
            const card = document.createElement('div');
            card.className = 'joker-card';

            const visual = document.createElement('div');
            visual.className = 'joker-card-visual';

            const img = document.createElement('img');
            img.src = kevinImages[Math.floor(Math.random() * kevinImages.length)];
            img.alt = 'Kevin Spacey';
            const rotation = Math.random() * 360;
            visual.style.setProperty('--rotation', `${rotation}deg`);
            visual.style.animationDelay = `${i * 0.05}s`;

            const rand = 0.6 + Math.random() * 0.4;
            const jitterScale = intensity * rand;
            visual.style.setProperty('--red-opacity', (jitterScale * 0.6).toFixed(3));

            if (animNames.length > 0) {
                const name = animNames[Math.floor(Math.random() * animNames.length)];
                visual.style.animation = `jokerFadeIn 0.5s ease forwards, ${name} ${duration.toFixed(3)}s steps(${STEPS}) infinite`;
                visual.style.animationDelay = `${i * 0.05}s`;
            }

            visual.appendChild(img);
            card.appendChild(visual);
            container.appendChild(card);
        }
    }

    /**
     * Handle main flow (after Sunday/Lockdown checks)
     */
    async handleMainFlow() {
        if (VisitRepository.isFirstVisitToday()) {
            await this.handleFirstVisit();
        } else {
            await this.handleReturnVisit();
        }
    }

    /**
     * Handle first visit of the day - route based on coin-flip mode
     */
    async handleFirstVisit() {
        this.showAdminSection(true);
        if (CONFIG.movieData.isCoinFlip) {
            await this.handleCoinFlipFirstVisit();
        } else {
            await this.handleNormalFirstVisit();
        }
    }

    /**
     * Handle coin-flip first visit - show two candidate posters with FLIP button
     */
    async handleCoinFlipFirstVisit() {
        const coinFlip = CONFIG.movieData.coinFlip;

        // Show candidate posters with FLIP button
        this.domService.show('posterSection');
        this.posterService.setSource(this.domService.elements.poster1, coinFlip.movie1.posterUrl, 'high');
        this.posterService.setSource(this.domService.elements.poster2, coinFlip.movie2.posterUrl, 'high');
        this.domService.elements.rollButton.style.display = 'none';
        this.domService.elements.flipButton.style.display = 'flex';

        // Theme: use movie1's colors
        this.domService.updateTheme(coinFlip.movie1.bgColor);

        // Show graffiti on pre-roll poster
        await this.graffitiService.renderPrerollOverlay();
    }

    /**
     * Handle normal first visit - show poster selection
     */
    async handleNormalFirstVisit() {
        const targetMovie = CONFIG.movieData.morbed
            ? CONFIG.movieData.punishmentMovie
            : CONFIG.movieData.normalMovie;
        const punishmentMovie = CONFIG.movieData.punishmentMovie;
        const normalMovie = CONFIG.movieData.normalMovie;
        const videoNumberText = targetMovie.pointer;

        this.domService.show('posterSection');
        this.posterService.setSource(
            this.domService.elements.poster1,
            videoNumberText == 1 ? "images/question.jpg" : normalMovie.posterUrl,
            'high'
        );
        this.posterService.setSource(this.domService.elements.poster2, punishmentMovie.posterUrl, 'high');

        // Show graffiti on pre-roll poster
        await this.graffitiService.renderPrerollOverlay();
    }

    /**
     * Execute coin flip flow
     */
    async executeCoinFlip() {
        const coinFlip = CONFIG.movieData.coinFlip;

        // Execute flip and get winner
        const winnerMovie = await this.coinFlipUseCase.execute(coinFlip);

        // Update CONFIG with winner as normalMovie
        CONFIG.movieData.normalMovie = winnerMovie;
        CONFIG.movieData.isCoinFlip = false;

        // Update runtime state
        this.chunkArray = winnerMovie.chunks;
        this.titleArray = winnerMovie.titles;

        // Update theme to winner
        this.domService.updateTheme(winnerMovie.bgColor);
        this.domService.changeFavicon(winnerMovie.faviconUrl);

        // Transition to roll flow
        await this.transitionToRollFlow(coinFlip);
    }

    /**
     * Transition from flip to roll flow
     */
    async transitionToRollFlow(coinFlip) {
        // Wait for animation to complete
        await new Promise(resolve => setTimeout(resolve, 4500));

        // Update poster2 to punishment movie (for roll animation)
        const punishmentMovie = CONFIG.movieData.punishmentMovie;
        this.posterService.setSource(this.domService.elements.poster2, punishmentMovie.posterUrl, 'high');

        // Update poster1 to winner
        const winnerIndex = coinFlip.candidateIndex;
        const winner = winnerIndex === 0 ? coinFlip.movie1 : coinFlip.movie2;
        this.posterService.setSource(this.domService.elements.poster1, winner.posterUrl, 'high');

        // Show ROLL button, hide FLIP button
        this.domService.elements.rollButton.style.display = 'flex';
        this.domService.elements.diceAndTextContainer.classList.remove('rolled');
        this.domService.elements.flipButton.style.display = 'none';
        this.showPosterJokers();

        // Reset roll button click handler
        this.domService.elements.rollButton.onclick = () => {
            // Unlock thingee audio while we have user gesture context
            if (this.dateService.isThursday()) {
                const audio = document.getElementById('thingee-audio');
                if (audio) {
                    audio.play().then(() => audio.pause()).catch(() => { });
                }
            }
            this.diceRollUseCase.execute(
                CONFIG.movieData,
                this.dateService.now,
                CONFIG.debug.forceRoll
            );
        };
    }

    /**
     * Handle return visit - skip poster selection
     */
    async handleReturnVisit() {
        // Check if debug roll is forced
        let effectiveRoll = CONFIG.movieData.roll;
        if (CONFIG.debug.forceRoll) {
            effectiveRoll = CONFIG.debug.forceRoll;
        }

        // Check for special day auto-crit
        if (DiceRollLogic.isAutoCritDay(this.dateService.now)) {
            effectiveRoll = 20;
        }

        // Route based on roll
        if (effectiveRoll === 1) {
            await this.morb();
        } else {
            await this.updateVideo();
        }
    }

    /**
     * Show Sunday rest day screen
     */
    showSundayScreen() {
        // Clean up graffiti elements
        if (this.graffitiService) {
            this.graffitiService.destroy();
        }
        this.domService.removeClass('container', 'hidden');
        this.domService.show('container');
        this.domService.elements.sundayDiv.style.justifyContent = "center";
        this.domService.show('sundayDiv');
        this.domService.hide('videoContainer');
        this.domService.hide('timerContainer');
        this.showAdminSection();
    }

    /**
     * Update and show video player
     * @param {boolean} isFirst - Is this the first video after roll
     */
    async updateVideo(isFirst = false) {
        const targetMovie = CONFIG.movieData.morbed
            ? CONFIG.movieData.punishmentMovie
            : CONFIG.movieData.normalMovie;

        await this.videoPlaybackUseCase.playNormalChunk(
            targetMovie,
            this.chunkArray,
            this.titleArray,
            isFirst
        );
    }

    /**
     * Trigger punishment (morb) mode
     * @param {boolean} isFirst - Is this the first video after trigger
     */
    async morb(isFirst = false) {
        const punishmentMovie = CONFIG.movieData.punishmentMovie;
        await this.videoPlaybackUseCase.playPunishmentChunk(punishmentMovie, isFirst);
    }

    async openFinishActiveNormalMovieDialog() {
        const button = this.domService.elements.finishActiveNormalMovieBtn;
        const status = this.domService.elements.finishActiveNormalMovieStatus;
        button.disabled = true;
        status.textContent = 'Checking the normal movie queue...';
        status.className = 'upload-status';

        try {
            const preview = await this.apiService.getFinishActiveNormalMoviePreview();
            if (!preview.canFinish) {
                status.textContent = preview.reason;
                status.className = 'upload-status error';
                this.adminService.showToast(preview.reason, 'error');
                return;
            }

            this.finishActiveNormalMoviePreview = preview;
            this.domService.elements.finishMovieSummary.textContent =
                `Today remains ${preview.todayMovie.name}, chunk ${preview.todayMovie.pointer}.`;
            this.domService.elements.finishMovieNextSummary.textContent =
                `${preview.activeMovie.name} will leave the queue. ${preview.nextMovie.name} will begin at chunk 1 on the next normal day.`;
            this.domService.elements.finishMovieConfirmLabel.textContent =
                `Type “${preview.activeMovie.name}” to confirm:`;
            this.domService.elements.finishMovieConfirmInput.value = '';
            this.domService.elements.finishMovieConfirmError.textContent = '';
            this.domService.elements.finishMovieConfirmBtn.disabled = true;
            this.domService.elements.finishMovieDialog.classList.remove('hidden');
            this.domService.elements.finishMovieConfirmInput.focus({ preventScroll: true });
            status.textContent = '';
            status.className = 'upload-status';
        } catch (error) {
            console.error('Failed to inspect the normal movie queue:', error);
            status.textContent = error.message || 'Failed to inspect the normal movie queue';
            status.className = 'upload-status error';
            this.adminService.showToast(status.textContent, 'error');
        } finally {
            button.disabled = false;
        }
    }

    closeFinishActiveNormalMovieDialog() {
        this.domService.elements.finishMovieDialog.classList.add('hidden');
        this.domService.elements.finishMovieConfirmInput.value = '';
        this.domService.elements.finishMovieConfirmError.textContent = '';
        this.domService.elements.finishMovieConfirmBtn.disabled = true;
        this.domService.elements.finishMovieCancelBtn.disabled = false;
        this.finishActiveNormalMoviePreview = null;
    }

    async confirmFinishActiveNormalMovie() {
        const preview = this.finishActiveNormalMoviePreview;
        const confirmationName = this.domService.elements.finishMovieConfirmInput.value;
        if (!preview || confirmationName !== preview.activeMovie.name) return;

        const actionButton = this.domService.elements.finishActiveNormalMovieBtn;
        const confirmButton = this.domService.elements.finishMovieConfirmBtn;
        const cancelButton = this.domService.elements.finishMovieCancelBtn;
        const errorElement = this.domService.elements.finishMovieConfirmError;
        const status = this.domService.elements.finishActiveNormalMovieStatus;
        actionButton.disabled = true;
        confirmButton.disabled = true;
        cancelButton.disabled = true;
        errorElement.textContent = '';

        let succeeded = false;
        try {
            const result = await this.apiService.finishActiveNormalMovie(preview, confirmationName);
            succeeded = true;
            this.closeFinishActiveNormalMovieDialog();
            actionButton.disabled = true;
            status.textContent = `${result.removedMovie.name} finished. ${result.nextMovie.name} will begin at chunk 1 on the next normal day.`;
            status.className = 'upload-status success';
            this.adminService.showToast(
                `Movie finished — ${result.nextMovie.name} starts at chunk 1 next normal day`,
                'success'
            );
        } catch (error) {
            console.error('Failed to finish the active normal movie:', error);
            errorElement.textContent = error.message || 'Failed to finish the active normal movie';
            status.textContent = errorElement.textContent;
            status.className = 'upload-status error';
            this.adminService.showToast(errorElement.textContent, 'error');
        } finally {
            cancelButton.disabled = false;
            if (!succeeded) {
                actionButton.disabled = false;
                confirmButton.disabled = confirmationName !== preview.activeMovie.name;
            }
        }
    }

    /**
     * Handle admin login
     */
    async handleAdminLogin() {
        const password = this.domService.elements.adminPassword.value;
        const level = await this.adminService.login(password);

        if (level === 0) {
            this.domService.elements.adminError.textContent = "Invalid clearance code";
            return;
        }

        // Clear error and show appropriate admin level
        this.domService.elements.adminError.textContent = "";
        this.domService.elements.adminLogin.classList.add('display-none');

        if (level >= 1) {
            this.domService.elements.adminLevel1.classList.remove('display-none');
        }
        if (level >= 2) {
            this.domService.elements.adminLevel2.classList.remove('display-none');
            await this.initializePointerInputs();
        }

        this.adminService.showToast(`Level ${level} access granted`, "success");
    }

    /**
     * Execute the punishment report (after confirmation)
     */
    async executePunishmentReport() {
        try {
            // 1. Call API to increment pointer
            await this.apiService.reportPunishment();

            // 2. Show toast
            this.adminService.showToast("Punishment Recorded");

            // 3. Refresh daily data
            const response = await fetch(`${CONFIG.api.baseUrl}/get-daily-data`);
            CONFIG.movieData = await response.json();
            this.posterService.prepareDailyPosters(CONFIG.movieData, this.domService.elements);

            // 4. Update local state
            const targetMovie = CONFIG.movieData.punishmentMovie;
            this.chunkArray = targetMovie.chunks;
            this.titleArray = targetMovie.titles;

            // 5. Auto-play punishment chunk
            await this.morb(true); // isFirst=true

        } catch (error) {
            this.adminService.showToast("Failed to record punishment", "error");
            ErrorHandler.handle(error, 'executePunishmentReport');
        }
    }

    /**
     * Show the shared controls beneath the posters or in the player container.
     */
    showAdminSection(isPreroll = false) {
        if (!isPreroll) {
            this.domService.elements.jokerTiltControl.hidden = true;
            this.domService.elements.jokerTiltControl.disabled = true;
        }
        const parent = isPreroll
            ? document.getElementById('preroll-controls')
            : this.domService.elements.container;
        if (this.domService.elements.adminSection.parentElement !== parent) {
            parent.appendChild(this.domService.elements.adminSection);
        }
        this.domService.elements.adminSection.classList.remove('hidden');

        // If user has stored clearance, skip login
        const level = this.adminService.getClearance();
        if (level > 0 && this.domService.elements.adminLogin.classList.contains('display-none') === false) {
            this.domService.elements.adminLogin.classList.add('display-none');
            if (level >= 1) {
                this.domService.elements.adminLevel1.classList.remove('display-none');
            }
            if (level >= 2) {
                this.domService.elements.adminLevel2.classList.remove('display-none');
                this.initializePointerInputs();
            }
        }
    }

    /**
     * Initialize pointer input fields with current values
     */
    async initializePointerInputs() {
        try {
            const data = await this.apiService.getDailyData();
            console.log('Daily data:', data);

            this.domService.elements.adminNormalPointerInput.value = data.normalMovie.pointer || 1;
            this.domService.elements.adminPunishmentPointerInput.value = data.punishmentMovie.pointer || 1;
            this.domService.elements.adminRewardPointerInput.value = data.rewardMovie.pointer || 1;
            this.domService.elements.adminFakeRollInput.value = data.roll || 10;
            this.domService.elements.adminJokerlessDaysInput.value = data.jokerlessDays ?? 0;
            this.domService.elements.adminJokerlessDaysOldInput.value = data.jokerlessDaysOld ?? 0;
            this.domService.elements.adminTestFlipInput.value = data.jokerlessDays ?? 0;
            this.domService.elements.forcedRollDateInput.value = this.getAucklandDateInput();
            const forcedRoll = await this.apiService.getForcedRoll();
            this.showForcedRollStatus(forcedRoll.forcedRoll);
        } catch (error) {
            console.error('Failed to load pointer values:', error);
            // Set defaults
            this.domService.elements.adminNormalPointerInput.value = 1;
            this.domService.elements.adminPunishmentPointerInput.value = 1;
            this.domService.elements.adminRewardPointerInput.value = 1;
            this.domService.elements.adminFakeRollInput.value = 10;
            this.domService.elements.adminJokerlessDaysInput.value = 0;
            this.domService.elements.adminJokerlessDaysOldInput.value = 0;
            this.domService.elements.adminTestFlipInput.value = 0;
            this.domService.elements.forcedRollDateInput.value = this.getAucklandDateInput();
            this.showForcedRollStatus(null);
        }
    }

    /**
     * Keep the admin panel's visible and accessible states in sync.
     * @param {boolean} isOpen
     */
    setAdminPanelOpen(isOpen) {
        const panel = this.domService.elements.adminPanel;
        const toggle = this.domService.elements.adminToggleBtn;
        if (!panel || !toggle) return;

        panel.classList.toggle('hidden', !isOpen);
        toggle.setAttribute('aria-expanded', String(isOpen));
        toggle.setAttribute('aria-label', isOpen ? 'Close admin controls' : 'Open admin controls');
        if (!isOpen) this.logoBgPickr?.hide?.();
    }

    /**
     * Fit the admin panel into whichever side of the cog has more viewport room.
     * The cog remains in normal document flow; only the overlay is repositioned.
     */
    positionAdminPanel() {
        const panel = this.domService.elements.adminPanel;
        const toggle = this.domService.elements.adminToggleBtn;
        if (!panel || !toggle) return;

        const toggleRect = toggle.getBoundingClientRect();
        const viewportHeight = window.visualViewport?.height || window.innerHeight;
        const viewportTop = window.visualViewport?.offsetTop || 0;
        const viewportBottom = viewportTop + viewportHeight;
        const gutter = 12;
        const gap = 10;
        const spaceAbove = Math.max(0, toggleRect.top - viewportTop - gutter - gap);
        const spaceBelow = Math.max(0, viewportBottom - toggleRect.bottom - gutter - gap);
        const placeAbove = spaceAbove >= spaceBelow;

        panel.dataset.placement = placeAbove ? 'above' : 'below';
        panel.style.maxHeight = `${placeAbove ? spaceAbove : spaceBelow}px`;

        if (placeAbove) {
            panel.style.top = 'auto';
            panel.style.bottom = `${window.innerHeight - toggleRect.top + gap}px`;
        } else {
            panel.style.top = `${toggleRect.bottom + gap}px`;
            panel.style.bottom = 'auto';
        }
    }

    getAucklandDateInput() {
        const parts = new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Pacific/Auckland', year: 'numeric', month: '2-digit', day: '2-digit'
        }).formatToParts(new Date());
        const getPart = (type) => parts.find(part => part.type === type)?.value;
        return `${getPart('year')}-${getPart('month')}-${getPart('day')}`;
    }

    showForcedRollStatus(forcedRoll) {
        const status = this.domService.elements.forcedRollStatus;
        if (!status) return;
        status.textContent = forcedRoll
            ? `Scheduled: roll ${forcedRoll.roll} on ${forcedRoll.date} (Auckland)`
            : 'No roll scheduled.';
        status.className = forcedRoll ? 'upload-status success' : 'upload-status';
    }

    /**
     * Handle pointer value change from stepper
     * @param {string} type - Pointer type
     * @param {number} value - New value
     */
    async handlePointerChange(type, value) {
        if (isNaN(value)) {
            this.adminService.showToast('Invalid value', 'error');
            return;
        }
        if (type === 'jokerlessdays') {
            await this.adminService.updateJokerlessDays(value);
        } else if (type === 'jokerlessdaysold') {
            await this.adminService.updateJokerlessDaysOld(value);
        } else if (value < 1) {
            this.adminService.showToast('Invalid pointer value', 'error');
        } else {
            await this.adminService.updatePointer(type, value);
        }
    }
}

// ====================
// INITIALIZE APPLICATION
// ====================
// Use defer on the script tag, so DOM and Plyr are ready when this runs
window.chunkPlayerApp = new ChunkPlayerApp();

// ====================
// DEBUG UTILITIES
// ====================

window.Debug = {
    /**
     * Set a test date and hour to bypass lockdown or test specific dates
     * Changes apply immediately for date-based logic
     * @param {string} ddmm - Date in DD/MM format (e.g., "23/02")
     * @param {number} hour - Hour in 24h format (0-23, default: 9)
     * @example Debug.setTestDate("23/02", 9)  // Feb 23 at 9 AM
     */
    setTestDate(ddmm, hour = 9) {
        CONFIG.debug.setTestDate(ddmm, hour);
    },

    /**
     * Clear the test date and return to real time
     */
    clearTestDate() {
        CONFIG.debug.clearTestDate();
    },

    /**
     * Force a specific dice roll outcome (1-20)
     * @param {number} roll - The roll value to force
     */
    forceRoll(roll) {
        CONFIG.debug.setForceRoll(roll);
    },

    /**
     * Clear the forced roll (return to random)
     */
    clearForceRoll() {
        CONFIG.debug.clearForceRoll();
    },

    /**
     * Bypass lockdown and directly load the video
     * This is the easiest way to test during lockdown hours
     */
    bypassLockdown() {
        if (!window.chunkPlayerApp) {
            console.error('%c[Debug] App not initialized yet', 'color: #ff0000; font-weight: bold');
            return;
        }
        console.log('%c[Debug] Bypassing lockdown and loading video...', 'color: #00ff00; font-weight: bold');
        window.chunkPlayerApp.lockdownUseCase.stop();
        window.chunkPlayerApp.updateVideo(false);
    },

    /**
     * Bypass Sunday rest day and show the roll screen
     * Sets test date to next day (Monday) at 9 AM and re-runs the daily flow
     */
    bypassSunday() {
        if (!window.chunkPlayerApp) {
            console.error('%c[Debug] App not initialized yet', 'color: #ff0000; font-weight: bold');
            return;
        }
        const monday = new Date();
        monday.setDate(monday.getDate() + 1);
        const dd = String(monday.getDate()).padStart(2, '0');
        const mm = String(monday.getMonth() + 1).padStart(2, '0');
        CONFIG.debug.setTestDate(`${dd}/${mm}`, 9);
        console.log('%c[Debug] Bypassing Sunday - re-running daily flow...', 'color: #00ff00; font-weight: bold');
        window.chunkPlayerApp.dailyFlowUseCase.execute();
    },

    /**
     * Clear last visit from localStorage (triggers poster selection)
     */
    clearLastVisit() {
        CONFIG.debug.clearLastVisit();
    },

    /**
     * Simulate tomorrow (sets date to next day at 9 AM)
     */
    fakeTomorrow() {
        CONFIG.debug.fakeTomorrow();
    },

    /**
     * Show current debug configuration
     */
    showConfig() {
        CONFIG.debug.showConfig();
    },

    /**
     * Show all localStorage data
     */
    showStorageData() {
        CONFIG.debug.showStorageData();
    },

    /**
     * Rebuild today's KV digest from app_state without rolling or modifying state.
     * Requires an active Level 2 admin session.
     * @returns {Promise<Object|null>} Refreshed daily data
     * @example await Debug.refreshDailyData()
     */
    async refreshDailyData() {
        const apiService = window.chunkPlayerApp?.apiService;
        if (!apiService) {
            console.error('%c[Debug] App not initialized yet', 'color: #ff0000; font-weight: bold');
            return null;
        }

        const result = await apiService.refreshDailyData();
        CONFIG.movieData = result.dailyData;
        console.log('%c[Debug] Daily data refreshed from app_state', 'color: #00ff00; font-weight: bold', result.dailyData);
        return result.dailyData;
    },

    /**
     * Trigger punishment report via admin button
     */
    reportPunishment() {
        const btn = document.getElementById('punishment-report-btn');
        if (btn) btn.click();
    },

    /**
     * Trigger the roll-20 Riker fly-by without running the dice or reward flow.
     * @example Debug.testRiker()
     */
    testRiker() {
        const audioService = window.chunkPlayerApp?.audioService;
        if (!audioService) {
            console.error('%c[Debug] App not initialized', 'color: #ff0000; font-weight: bold');
            return false;
        }

        console.log('%c[Debug] Triggering Riker fly-by...', 'color: #00ff00; font-weight: bold');
        audioService.showSonic();
        return true;
    },

    /**
     * Drop the currently mounted Joker pile through the bottom of the poster.
     * This only tests the visual physics and does not change game or API state.
     * @example Debug.dropJokers()
     */
    dropJokers() {
        const jokerPhysics = window.chunkPlayerApp?.jokerPhysicsService;
        if (!jokerPhysics?.active) {
            console.warn(
                '%c[Debug] No active poster Joker pile. Open the poster choice screen first.',
                'color: #ffaa00; font-weight: bold'
            );
            return false;
        }

        console.log(
            '%c[Debug] Dropping Jokers through the bottom of the poster...',
            'color: #00ff00; font-weight: bold'
        );
        jokerPhysics.release();
        return true;
    },

    /**
     * Force coin-flip mode for testing
     * @param {number} winnerIndex - 0 for movie1, 1 for movie2 (default: 0)
     */
    forceCoinFlip(winnerIndex = 0) {
        // Simulate coin-flip mode for testing
        CONFIG.movieData.isCoinFlip = true;
        CONFIG.movieData.coinFlip = {
            candidateIndex: winnerIndex,
            movie1: {
                chunks: CONFIG.movieData.normalMovie.chunks,
                titles: CONFIG.movieData.normalMovie.titles,
                posterUrl: CONFIG.movieData.normalMovie.posterUrl,
                bgColor: CONFIG.movieData.normalMovie.bgColor,
                faviconUrl: CONFIG.movieData.normalMovie.faviconUrl,
                name: "Test Movie A",
                pointer: 1
            },
            movie2: {
                chunks: CONFIG.movieData.punishmentMovie.chunks,
                titles: CONFIG.movieData.punishmentMovie.titles,
                posterUrl: CONFIG.movieData.punishmentMovie.posterUrl,
                bgColor: CONFIG.movieData.punishmentMovie.bgColor,
                faviconUrl: CONFIG.movieData.punishmentMovie.faviconUrl,
                name: "Test Movie B",
                pointer: 1
            },
            losingMoviePosterUrl: CONFIG.movieData.punishmentMovie.posterUrl,
            losingMovieBgColor: CONFIG.movieData.punishmentMovie.bgColor,
            losingMovieName: "Test Movie B"
        };
        console.log(`%c[Debug] Coin-flip mode forced (winner: movie${winnerIndex + 1})`, 'color: #00ff00; font-weight: bold');
        window.chunkPlayerApp = new ChunkPlayerApp();
    },

    /**
     * Trigger Thingee Thursday effect (Thingee walking + confetti + text)
     * @param {number} duration - Duration in milliseconds (default: 8000)
     */
    thingeeThursday(duration = 8000) {
        if (!window.chunkPlayerApp || !window.chunkPlayerApp.effectService) {
            console.error('%c[Debug] App not initialized', 'color: #ff0000; font-weight: bold');
            return;
        }
        console.log('%c[Debug] 🎉 Triggering Thingee Thursday!', 'color: #ff6b6b; font-weight: bold');
        window.chunkPlayerApp.effectService.triggerThingeeThursday(duration);
    },

    /**
     * Clear graffiti (for testing purposes)
     * Clears both server-side graffiti and re-initializes the UI
     */
    async clearGraffiti() {
        if (!window.chunkPlayerApp || !window.chunkPlayerApp.graffitiService) {
            console.error('%c[Debug] GraffitiService not initialized', 'color: #ff0000; font-weight: bold');
            return false;
        }

        try {
            console.log('%c[Debug] 🎨 Clearing graffiti...', 'color: #00ff00; font-weight: bold');
            const result = await window.chunkPlayerApp.apiService.clearGraffiti();

            if (result.success) {
                console.log('%c[Debug] Graffiti cleared successfully!', 'color: #00ff00; font-weight: bold');
                // Re-initialize graffiti to update UI
                window.chunkPlayerApp.graffitiService.destroy();
                window.chunkPlayerApp.graffitiService.initialized = false;
                await window.chunkPlayerApp.graffitiService.init();
                return true;
            } else {
                console.error('%c[Debug] Failed to clear graffiti:', 'color: #ff0000; font-weight: bold', result);
                return false;
            }
        } catch (error) {
            console.error('%c[Debug] Error clearing graffiti:', 'color: #ff0000; font-weight: bold', error);
            return false;
        }
    },

    /**
     * List all graffiti entries with their array indices
     */
    listDrawings() {
        const entries = window.chunkPlayerApp?.graffitiService?.graffitiEntries || [];
        if (!entries.length) {
            console.log('%c[Debug] No graffiti entries found', 'color: #ff9900; font-weight: bold');
            return;
        }
        console.log('%c[Debug] Graffiti entries:', 'color: #00ff00; font-weight: bold');
        entries.forEach((e, i) => {
            if (e.type === 'drawing') {
                const objCount = e.data?.objects?.length || 0;
                console.log(`  [${i}] Drawing (${e.width}x${e.height}, ${objCount} objects) — id: ${e.id}`);
            } else {
                console.log(`  [${i}] "${e.text}" — id: ${e.id}`);
            }
        });
    },

    /**
     * Shift all coordinates in a drawing entry by pixel offsets
     * @param {number} index - Array index of the drawing (use Debug.listDrawings() to find)
     * @param {number} offsetX - Pixels to shift horizontally (positive = right)
     * @param {number} offsetY - Pixels to shift vertically (positive = down)
     * @example Debug.shiftDrawing(2, 50, -30)  // shift 3rd entry right 50px, up 30px
     */
    async shiftDrawing(index, offsetX, offsetY) {
        const gs = window.chunkPlayerApp?.graffitiService;
        if (!gs?.graffitiEntries?.length) {
            console.error('%c[Debug] No graffiti entries loaded', 'color: #ff0000; font-weight: bold');
            return;
        }

        const entry = gs.graffitiEntries[index];
        if (!entry) {
            console.error(`%c[Debug] Invalid index ${index} (have ${gs.graffitiEntries.length} entries)`, 'color: #ff0000; font-weight: bold');
            return;
        }
        if (entry.type !== 'drawing' || !entry.data?.objects?.length) {
            console.error(`%c[Debug] Entry ${index} is not a drawing`, 'color: #ff0000; font-weight: bold');
            return;
        }

        console.log(`%c[Debug] Shifting drawing ${index} by (${offsetX}, ${offsetY})...`, 'color: #ffaa00; font-weight: bold');

        entry.data.objects.forEach(obj => {
            obj.left = (obj.left || 0) + offsetX;
            obj.top = (obj.top || 0) + offsetY;

            if (obj.path) {
                obj.path.forEach(cmd => {
                    for (let i = 1; i < cmd.length; i += 2) {
                        if (typeof cmd[i] === 'number') cmd[i] += offsetX;
                        if (typeof cmd[i + 1] === 'number') cmd[i + 1] += offsetY;
                    }
                });
            }
        });

        try {
            const result = await window.chunkPlayerApp.apiService.updateGraffiti(index, entry);
            if (result.success) {
                gs.renderOverlay();
                console.log(`%c[Debug] Drawing ${index} shifted and saved!`, 'color: #00ff00; font-weight: bold');
            } else {
                console.error(`%c[Debug] Failed to save:`, 'color: #ff0000; font-weight: bold', result);
            }
        } catch (error) {
            console.error(`%c[Debug] Error saving:`, 'color: #ff0000; font-weight: bold', error);
        }
    }
};
