// ====================
// VIDEO SERVICE
// ====================

/**
 * Handles video playback and chunk selection
 */
class VideoService {
    /**
     * @param {DOMService} domService - DOM service instance
     * @param {AudioService} audioService - Audio service instance
     */
    constructor(domService, audioService) {
        this.dom = domService;
        this.audio = audioService;
        this.urls = {};
        // Used when no coin-flip video asset is configured.
        this.coinFlipFallbackDuration = 1200;
    }

    /**
     * Set URLs configuration
     * @param {Object} urls - URLs object
     */
    setUrls(urls) {
        this.urls = urls;
        this.coinFlipVideoHEVC = urls.coinFlipHEVC || null;
        this.coinFlipVideoWebM = urls.coinFlipWebM || null;
    }

    /**
     * Populate only the source formats supported by the current browser.
     * Unsupported and placeholder sources are left unset to avoid media errors.
     */
    setCompatibleVideoSources(hevcUrl, webmUrl) {
        const video = this.dom.elements.d20RollerVideo;
        video.querySelectorAll("source").forEach(source => source.remove());

        let addedSources = 0;
        const addSource = (id, url, type) => {
            if (!url) return;
            const source = document.createElement("source");
            source.id = id;
            source.src = url;
            source.type = type;
            video.appendChild(source);
            addedSources += 1;
        };

        const supportsHevc = hevcUrl && video.canPlayType('video/mp4; codecs="hvc1"');
        if (supportsHevc) {
            addSource("diceSource1", hevcUrl, 'video/mp4; codecs="hvc1"');
        }
        addSource("diceSource2", webmUrl, "video/webm");
        return addedSources > 0;
    }

    /**
     * Play dice roll video
     * @param {number} number - Dice roll result (1-20)
     * @returns {Promise} Resolves when video ends
     */
    async playDiceVideo(number) {
        return new Promise((resolve) => {
            const video = this.dom.elements.d20RollerVideo;
            this.setCompatibleVideoSources(
                this.urls.d20HEVCArray[number - 1],
                this.urls.d20webmArray[number - 1]
            );
            video.style.display = "block";
            video.load();

            const handleEnd = () => {
                this.audio.playRandomSound(number);

                setTimeout(() => video.classList.add("hidden"), 2000);
                setTimeout(() => {
                    video.style.display = "none";
                    video.classList.remove("hidden");
                }, 4000);

                video.removeEventListener("ended", handleEnd);
                resolve();
            };

            video.addEventListener("ended", handleEnd);
        });
    }

    /**
     * Play coin flip video
     * @param {number} winnerIndex - Winning movie index (0 or 1)
     * @returns {Promise} Resolves when video ends
     */
    async playCoinFlipVideo(winnerIndex) {
        return new Promise((resolve) => {
            const video = this.dom.elements.d20RollerVideo;
            const hasSources = this.setCompatibleVideoSources(this.coinFlipVideoHEVC, this.coinFlipVideoWebM);

            video.style.display = "block";

            let finished = false;
            const finish = () => {
                if (finished) return;
                finished = true;
                setTimeout(() => video.classList.add("hidden"), 2000);
                setTimeout(() => {
                    video.style.display = "none";
                    video.classList.remove("hidden");
                }, 4000);
                resolve();
            };

            if (!hasSources) {
                // No coin-flip media configured: pause briefly and continue the flow
                // instead of waiting forever for an "ended" event.
                setTimeout(finish, this.coinFlipFallbackDuration);
                return;
            }

            video.load();

            const handleEnd = () => {
                video.removeEventListener("ended", handleEnd);
                finish();
            };

            video.addEventListener("ended", handleEnd);
            const playback = video.play();
            if (playback && typeof playback.catch === 'function') {
                playback.catch(error => {
                    console.info('Coin flip video could not play:', error?.message || error);
                    video.removeEventListener("ended", handleEnd);
                    finish();
                });
            }
        });
    }

    /**
     * Setup chunk selector dropdown
     * @param {number} calculatedChunkNumber - Current chunk number
     * @param {Array} chunkArray - Array of chunk URLs
     * @param {Array} titleArray - Array of chunk titles
     */
    setupChunkSelector(calculatedChunkNumber, chunkArray, titleArray) {
        const selector = this.dom.elements.chunkSelector;
        const maxChunk = calculatedChunkNumber;

        selector.innerHTML = '';

        for (let i = 0; i < maxChunk; i++) {
            const option = document.createElement("option");
            option.value = i + 1;
            option.dataset.display = i + 1;
            option.dataset.descr = titleArray[i];
            option.textContent = `${i + 1}: ${titleArray[i]}`;
            selector.prepend(option);
        }

        selector.value = maxChunk;
        this.dom.setText('numberDisplay', maxChunk);

        this.setupSelectorEvents(selector, chunkArray, titleArray);
    }

    /**
     * Setup chunk selector event listeners
     * @param {HTMLElement} selector - Select element
     * @param {Array} chunkArray - Array of chunk URLs
     * @param {Array} titleArray - Array of chunk titles
     */
    setupSelectorEvents(selector, chunkArray, titleArray) {
        selector.addEventListener("change", (e) => {
            const selectedValue = parseInt(e.target.value);
            const selectedIndex = selectedValue - 1;

            this.dom.elements.videoPlayer.src = chunkArray[selectedIndex];
            this.dom.setText('epTitle', (titleArray[selectedIndex] || titleArray[0]));
            this.dom.setText('numberDisplay', selectedValue);
        });
    }
}

// Export for use in other modules
if (typeof module !== 'undefined' && module.exports) {
    module.exports = { VideoService };
}
