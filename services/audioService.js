// ====================
// AUDIO SERVICE
// ====================

const AUDIO_CDN_BASE_URL = 'https://chunkplayer.barnaby.tv/audio/';

/**
 * Resolve audio paths supplied by the API to their Backblaze-backed CDN URL.
 * Legacy relative `audio/...` paths still resolve correctly.
 */
function resolveAudioUrl(url) {
    if (typeof url !== 'string' || !url) return '';
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url)) return url;
    const relativePath = url.replace(/^\.?\//, '').replace(/^audio\//, '');
    return `${AUDIO_CDN_BASE_URL}${relativePath}`;
}

/**
 * Handles audio playback and sound effects
 */
class AudioService {
    constructor() {
        this.urls = {};
        this.sounds = [];
        this.jokerImpactAudio = typeof Audio !== 'undefined'
            ? new Audio(`${AUDIO_CDN_BASE_URL}pah2.wav`)
            : null;
        this.activeJokerImpactAudio = new Set();

        if (this.jokerImpactAudio) {
            this.jokerImpactAudio.preload = 'auto';
        }
    }

    /**
     * Set URLs configuration
     * @param {Object} urls - URLs object containing sound collections
     */
    setUrls(urls) {
        this.urls = urls;
    }

    /**
     * Set sounds collection
     * @param {Array|string} sounds - Array of sound URLs, or a single URL
     */
    setSounds(sounds) {
        if (typeof sounds === 'string') {
            this.sounds = [sounds];
        } else {
            this.sounds = Array.isArray(sounds) ? sounds : [];
        }
    }

    /**
     * Play an audio element without leaking unhandled play() rejections.
     * Browsers reject play() for autoplay policy, missing files or network errors.
     */
    playSafely(audio, description) {
        if (!audio || typeof audio.play !== 'function') return;
        const playback = audio.play();
        if (playback && typeof playback.catch === 'function') {
            playback.catch(error => console.info(`${description} could not play:`, error?.message || error));
        }
    }

    getMorbiusSoundUrl() {
        return `${AUDIO_CDN_BASE_URL}kevin.mp3`;
    }

    /**
     * Load the punishment sound before the easter egg is invoked. Mobile
     * browsers are more reliable when the final tap only needs to play it.
     */
    prepareMorbiusSound() {
        const audio = document.getElementById("morbius-sound");
        const soundUrl = this.getMorbiusSoundUrl();
        if (!audio || !soundUrl) return;

        if (audio.getAttribute('src') !== soundUrl) audio.src = soundUrl;
        audio.preload = 'auto';
        audio.load();
    }

    /**
     * Play dice roll sound
     */
    playDiceSound() {
        const diceSounds = [
            `${AUDIO_CDN_BASE_URL}dice-roll01.mp3`,
            `${AUDIO_CDN_BASE_URL}dice-roll02.mp3`,
            `${AUDIO_CDN_BASE_URL}dice-roll03.mp3`
        ];
        const randomIndex = Math.floor(Math.random() * diceSounds.length);
        const audio = document.getElementById("diceAudio");
        if (!audio) return;
        audio.src = diceSounds[randomIndex];
        this.playSafely(audio, 'Dice roll sound');
        console.log(`Playing dice roll sound ${randomIndex + 1}`);
    }

    /**
     * Play random sound based on dice roll number
     * @param {number} num - Dice roll number (1-20)
     */
    playRandomSound(num) {
        const audioElement = document.getElementById("randomAudio");
        if (!audioElement) return;
        const randomArrNumber = DateHelpers.getDateBasedRandomIndex(this.urls.randomSoundsCollection.length);
        // Special days (e.g. Robert's birthday, Xmas) supply their own sound(s).
        const usingSpecialSounds = this.sounds.length > 0;
        const sounds = usingSpecialSounds
            ? this.sounds
            : this.urls.randomSoundsCollection[randomArrNumber];
        const soundUrl = sounds[(num - 1) % sounds.length];

        console.log(`Random sound - ${usingSpecialSounds ? 'Special day' : 'Group ' + randomArrNumber}, Sound ${num}, File - ${soundUrl}`);

        // Reward collections can optionally provide their own critical-success sound.
        if (num === 20 && CONFIG.movieData?.rewardMovie?.sound) {
            audioElement.src = resolveAudioUrl(CONFIG.movieData.rewardMovie.sound);
        } else {
            audioElement.src = soundUrl;
        }
        this.playSafely(audioElement, 'Random sound');

        if (num === 20) {
            this.showSonic();
        }
    }

    /**
     * Show sonic animation
     */
    showSonic() {
        const sonic = document.querySelector("#sonic");
        if (!sonic) return;

        // Restart cleanly when the effect is triggered repeatedly from Debug.
        sonic.classList.remove("animate");
        void sonic.offsetWidth;
        sonic.style.display = "block";
        sonic.classList.add("animate");

        sonic.addEventListener("animationend", () => {
            sonic.style.display = "none";
            sonic.classList.remove("animate");
        }, { once: true });
    }

    /**
     * Play morbius punishment sound
     */
    playMorbiusSound() {
        const audio = document.getElementById("morbius-sound");
        const soundUrl = this.getMorbiusSoundUrl();
        if (!audio || !soundUrl) return;

        if (audio.getAttribute('src') !== soundUrl) {
            audio.src = soundUrl;
            audio.load();
        }
        audio.currentTime = 0;
        this.playSafely(audio, 'Punishment sound');
    }

    /**
     * Play the Joker landing sound. Each impact gets its own audio element so
     * closely spaced landings can overlap without restarting an earlier sound.
     */
    playJokerImpactSound() {
        if (!this.jokerImpactAudio) return;

        const audio = this.jokerImpactAudio.cloneNode(true);
        audio.volume = 0.3;
        const cleanup = () => this.activeJokerImpactAudio.delete(audio);
        this.activeJokerImpactAudio.add(audio);
        audio.addEventListener('ended', cleanup, { once: true });
        audio.addEventListener('error', cleanup, { once: true });

        const playback = audio.play();
        if (playback && typeof playback.catch === 'function') {
            playback.catch(cleanup);
        }
    }
}

// Export for use in other modules
if (typeof module !== 'undefined' && module.exports) {
    module.exports = { AudioService, resolveAudioUrl, AUDIO_CDN_BASE_URL };
}
