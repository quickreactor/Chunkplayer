const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..');
const plugin = fs.readFileSync(path.join(projectRoot, 'utils', 'plyr-plugin-clip-export.js'), 'utf8');
const styles = fs.readFileSync(path.join(projectRoot, 'clip-export.css'), 'utf8');
const app = fs.readFileSync(path.join(projectRoot, 'app.js'), 'utf8');
const domService = fs.readFileSync(path.join(projectRoot, 'services', 'domService.js'), 'utf8');
const adminService = fs.readFileSync(path.join(projectRoot, 'services', 'adminService.js'), 'utf8');
const mainStyles = fs.readFileSync(path.join(projectRoot, 'style.css'), 'utf8');
const index = fs.readFileSync(path.join(projectRoot, 'index.html'), 'utf8');
const apiService = fs.readFileSync(path.join(projectRoot, 'services', 'apiService.js'), 'utf8');
const { AudioService, resolveAudioUrl } = require('../services/audioService.js');
const {
    SoundBoardService,
    validateSoundName,
    validateSoundFile,
    applySoundboardOverrides,
    SOUND_NAME_MAX_LENGTH,
    SOUND_FILE_MAX_BYTES
} = require('../services/soundBoardService.js');
const { ApiService } = require('../services/apiService.js');
const { AdminService } = require('../services/adminService.js');

test('clip editor exposes a full overview plus separate In, Out, and CTI drag controls', () => {
    assert.match(plugin, /data-clip="overview"/);
    assert.match(plugin, /data-drag="start"/);
    assert.match(plugin, /data-drag="end"/);
    assert.match(plugin, /data-drag="playhead"/);
    assert.match(plugin, /data-drag="segment"/);
    assert.match(plugin, /startOverviewDrag/);
    assert.match(plugin, /overviewPointerTime/);
    assert.match(plugin, /repositionSelectionFromStart/);
    assert.match(plugin, /getTimelineDragKind/);
    assert.match(plugin, /kind === 'segment'/);
    assert.match(plugin, /resolveMovedSelection/);
    assert.match(plugin, /setPointerCapture/);
    assert.match(plugin, /releasePointerCapture/);
});

test('transport and bottom actions use the consistent local icon set', () => {
    assert.match(plugin, /data-clip="start"/);
    assert.match(plugin, /data-clip="previous"/);
    assert.match(plugin, /data-clip="play"/);
    assert.match(plugin, /data-clip="next"/);
    assert.match(plugin, /data-clip="end"/);
    assert.doesNotMatch(plugin, /data-clip="audio"/);
    assert.match(plugin, /ICONS\.markIn/);
    assert.match(plugin, /ICONS\.markOut/);
    assert.match(plugin, /ICONS\.trimStart/);
    assert.match(plugin, /ICONS\.trimEnd/);
    assert.match(plugin, /ICONS\.pause/);
    assert.match(plugin, /ICONS\.prepare/);
    assert.match(plugin, /ICONS\.share/);
    assert.match(plugin, /ICONS\.download/);
    assert.match(plugin, /ICONS\.stop/);
    assert.match(plugin, /ICONS\.back/);
    assert.doesNotMatch(plugin, /clip-editor__title/);
    assert.doesNotMatch(plugin, /clip-tool__label/);
    assert.doesNotMatch(plugin, /clip-action/);
    assert.doesNotMatch(plugin, /data-clip="cancel-edit"/);
    assert.doesNotMatch(plugin, /export-loop-atom/);
});

test('completed encoding reveals native Share and Download controls without auto-downloading', () => {
    const exportMethod = plugin.match(/async export\(\)\s*\{[\s\S]*?\n        \}/)?.[0] || '';
    assert.match(plugin, /data-clip="share"/);
    assert.match(plugin, /data-clip="download"/);
    assert.match(plugin, /data-clip="export"[\s\S]*?Prepare MP4/);
    assert.match(plugin, /this\.completedExport = \{/);
    assert.match(plugin, /navigator\.share\(\{ files: \[completed\.file\] \}\)/);
    assert.match(plugin, /Clip ready — Share or Download/);
    assert.doesNotMatch(exportMethod, /link\.click\(\)/);
    assert.match(styles, /\.clip-icon-button--ready::before/);
    assert.match(styles, /@keyframes clip-delivery-awaken/);
    assert.match(styles, /prefers-reduced-motion:[\s\S]*?\.clip-icon-button--awaken::before[\s\S]*?animation:\s*none/s);
});

test('prepared output is invalidated when the trim changes', () => {
    assert.match(plugin, /signature:\s*this\.getExportSignature\(\)/);
    assert.match(plugin, /this\.completedExport\.signature === this\.getExportSignature\(\)/);
    assert.match(plugin, /this\.getCurrentCompletedExport\(\);\s*this\.updateDeliveryActions\(\);/);
    assert.match(plugin, /this\.completedExport = null/);
});

test('clip exports always request source sound without showing a sound toggle', () => {
    assert.match(plugin, /this\.includeAudio = true/);
    assert.match(plugin, /includeAudio:\s*this\.includeAudio/);
    assert.doesNotMatch(plugin, /toggleAudio\(\)/);
    assert.doesNotMatch(plugin, /data-clip="audio"/);
    assert.doesNotMatch(plugin, /ICONS\.volume/);
});

test('Plyr clip control uses the official balanced Lucide scissors geometry', () => {
    assert.match(plugin, /<circle cx="6" cy="6" r="3"\/>/);
    assert.match(plugin, /M20 4 8\.12 15\.88/);
    assert.match(plugin, /<circle cx="6" cy="18" r="3"\/>/);
    assert.doesNotMatch(plugin, /12\.3-6\.3/);
});

test('mobile editor stays compact, bottom-mounted, and touch enabled', () => {
    assert.match(styles, /touch-action:\s*none/);
    assert.match(styles, /min-width:\s*44px/);
    assert.match(styles, /min-height:\s*44px/);
    assert.match(styles, /max-height:\s*200px/);
    assert.match(styles, /max-width:\s*760px/);
    assert.match(styles, /orientation:\s*landscape/);
    assert.match(styles, /\.clip-editor\s*\{[\s\S]*?left:\s*0;/);
});

test('panel background opacity defaults to 20 percent and has a persistent accessible slider', () => {
    assert.match(styles, /--clip-panel:\s*rgba\(15, 18, 25, var\(--clip-panel-opacity, 0\.2\)\)/);
    assert.match(styles, /background:\s*var\(--clip-panel\)/);
    assert.match(plugin, /DEFAULT_PANEL_OPACITY = 20/);
    assert.match(plugin, /data-clip="opacity"[^>]*aria-expanded="false"[^>]*aria-controls="clip-opacity-popover"/);
    assert.match(plugin, /data-clip="opacity-slider" type="range" min="0" max="100"/);
    assert.match(plugin, /localStorage\.getItem\(PANEL_OPACITY_KEY\)/);
    assert.match(plugin, /localStorage\.setItem\(PANEL_OPACITY_KEY, String\(this\.panelOpacity\)\)/);
    assert.match(plugin, /this\.elements\.opacityOutput\.textContent = `\$\{this\.panelOpacity\}%`/);
    assert.match(styles, /\.clip-opacity-popover\s*\{[\s\S]*?background:\s*rgba\(15, 18, 25, 0\.96\)/);
});

test('opacity icon sits at bottom left with a hatched transparency disc', () => {
    assert.match(plugin, /clip-bottom-actions--left[\s\S]*?data-clip="close"[\s\S]*?<div class="clip-opacity-control">/);
    assert.match(plugin, /opacity: `<svg[^`]*<clipPath id="clip-opacity-disc">[^`]*<g clip-path="url\(#clip-opacity-disc\)"/);
    assert.match(styles, /\.clip-opacity-control\s*\{\s*position:\s*relative;/);
    assert.match(styles, /\.clip-opacity-popover\s*\{\s*position:\s*absolute;\s*left:\s*0;/);
});

test('single bottom row keeps back and opacity left, transport centered, and loop and MP4 right', () => {
    assert.match(plugin, /clip-bottom-actions--left[\s\S]*?data-clip="close"[\s\S]*?data-clip="opacity"/);
    assert.match(plugin, /clip-bottom-actions--right[\s\S]*?data-clip="loop"[\s\S]*?data-clip="export"/);
    assert.match(plugin, /data-clip="close" aria-label="Back to video" title="Back"/);
    assert.match(styles, /\.clip-bottom-bar\s*\{[\s\S]*?height:\s*44px;[\s\S]*?grid-template-columns:\s*minmax\(0, 1fr\) auto minmax\(0, 1fr\)/);
    assert.match(styles, /\.clip-bottom-actions\s*\{[\s\S]*?flex-wrap:\s*nowrap;/);
    assert.match(styles, /\.clip-bottom-bar \.clip-transport\s*\{\s*justify-self:\s*center;/);
    assert.match(styles, /@media screen and \(orientation: landscape\)\s*\{[\s\S]*?\.clip-clock\s*\{\s*display:\s*none;/);
    assert.doesNotMatch(styles, /clip-secondary-actions/);
    assert.doesNotMatch(styles, /orientation: landscape\) and \(max-width:[\s\S]*?grid-row:\s*5/);
    assert.match(index, /clip-export\.css\?v=top-status-20261228/);
    assert.match(index, /plyr-plugin-clip-export\.js\?v=top-status-20261228/);
});

test('completed normal-movie clips are archived silently without changing delivery actions', () => {
    assert.match(plugin, /this\.queueCommunityClipUpload\(file, result\)/);
    assert.match(plugin, /sourceChunkIndex = chunks\.findIndex/);
    assert.match(plugin, /if \(!apiService\?\.uploadCommunityClip \|\| !normalMovie \|\| sourceChunkIndex < 0\) return/);
    assert.match(plugin, /void apiService\.uploadCommunityClip\(file, metadata\)\.catch/);
    assert.match(apiService, /async uploadCommunityClip\(file, metadata\)/);
    assert.match(apiService, /\/community-clips/);
    assert.doesNotMatch(plugin, /runId/i);
});

test('clip status messages appear at the top of the player and never block controls', () => {
    assert.match(styles, /\.clip-status\s*\{[\s\S]*?top:\s*max\(8px, env\(safe-area-inset-top\)\)[\s\S]*?pointer-events:\s*none/);
    assert.doesNotMatch(styles, /\.clip-status\s*\{[\s\S]*?bottom:\s*4px/);
    assert.match(styles, /\.clip-status\[hidden\]\s*\{\s*display:\s*none !important;/);
    assert.match(plugin, /this\.container\.appendChild\(status\)/);
    assert.match(plugin, /this\.setStatus\(''\);\s*this\.revokeDownload\(\);/);
});

test('clip editor removes the fixed utility dock from its visual and pointer area', () => {
    assert.match(styles, /body\.clip-editor-active \.admin-section\s*\{\s*display:\s*none !important;/s);
});

test('dual rails use restrained Resolve-inspired colour and non-console timecodes', () => {
    assert.match(styles, /--clip-overview:\s*#6fa6d8/);
    assert.match(styles, /--clip-selection:\s*#4f8cc9/);
    assert.match(styles, /--clip-trim:\s*#f4f7fb/);
    assert.match(styles, /--clip-cti-color:\s*#ff5a3c/);
    assert.match(styles, /font-family:\s*"Oswald"/);
    assert.doesNotMatch(styles, /Consolas/);
});

test('all clip maker readouts use source-rate MM:SS:FF timecode', () => {
    assert.match(plugin, /data-clip-output="current"[^>]*>00:00:00</);
    assert.match(plugin, /data-clip-output="total"[^>]*>00:00:00</);
    assert.match(plugin, /data-clip-output="start"[^>]*>00:00:00</);
    assert.match(plugin, /data-clip-output="duration"[^>]*>00:00:00</);
    assert.match(plugin, /data-clip-output="end"[^>]*>00:00:00</);
    assert.match(plugin, /this\.frameRate = session\.frameRate/);
    assert.match(plugin, /ClipExportService\.formatTimecode\(seconds, this\.frameRate\)/);
    assert.doesNotMatch(plugin, /data-clip-output="duration"[^>]*>0\.000s</);
});

test('Resolve-style trim surfaces use bare brackets, orange CTIs, and restrained cursors', () => {
    assert.match(styles, /\.clip-overview__playhead::before/);
    assert.match(styles, /\.clip-editor button\.clip-trim-handle\s*\{\s*cursor:\s*ew-resize/s);
    assert.match(styles, /\.clip-timeline\s*\{\s*height:\s*52px/s);
    assert.match(styles, /\.clip-timeline__selection::before[\s\S]*height:\s*18px/);
    assert.doesNotMatch(styles, /cursor:\s*crosshair/);
    assert.doesNotMatch(styles, /body\.clip-timeline-dragging\s*\{\s*cursor:/s);
    assert.match(plugin, /M20 2h-8v20h8/);
    assert.match(plugin, /M4 2h8v20H4/);
    assert.match(styles, /\.clip-trim-handle span\s*\{[\s\S]*top:\s*9px[\s\S]*height:\s*34px/);
});

test('trim brackets and CTI centre their hit targets on the same coordinates as the selection', () => {
    assert.match(styles, /\.clip-editor button\.clip-trim-handle,\s*\.clip-editor button\.clip-cti[\s\S]*width:\s*44px[\s\S]*height:\s*52px[\s\S]*margin:\s*0 0 0 -22px/);
    assert.match(styles, /\.clip-editor button\.clip-trim-handle,\s*\.clip-editor button\.clip-cti[\s\S]*overflow:\s*visible[\s\S]*pointer-events:\s*auto[\s\S]*touch-action:\s*none/);
    assert.doesNotMatch(styles, /\.clip-editor button\.clip-trim-handle,\s*\.clip-editor button\.clip-cti[\s\S]*?transform:\s*translateX\(-50%\)[\s\S]*?\.clip-editor button\.clip-trim-handle\s*\{/);
    assert.match(styles, /\.clip-trim-handle--start\s*\{\s*left:\s*var\(--clip-start\)/s);
    assert.match(styles, /\.clip-trim-handle--end\s*\{\s*left:\s*var\(--clip-end\)/s);
    assert.match(styles, /\.clip-cti\s*\{[\s\S]*left:\s*var\(--clip-playhead\)[\s\S]*z-index:\s*8/);
});

test('trim clicks remain stable and playback uses exact frame-aware loop monitoring', () => {
    assert.match(plugin, /grabOffset/);
    assert.match(plugin, /if \(!this\.activeDrag\.moved && this\.activeDrag\.kind !== 'playhead'\) return/);
    assert.match(plugin, /if \(!drag\.moved\)/);
    assert.match(plugin, /requestVideoFrameCallback/);
    assert.match(plugin, /scheduleSelectionBoundary/);
    assert.match(plugin, /this\.endSample\.timestamp/);
    assert.match(plugin, /restartLoopFromExactStart/);
    assert.match(plugin, /seekToSample\(this\.startSample/);
});

test('frame buttons queue repeated taps without waiting for Chrome seeked events', () => {
    const stepHandler = plugin.match(/stepFrame\(direction\)\s*\{[\s\S]*?\n        \}/)?.[0] || '';
    const queueHandler = plugin.match(/async processFrameSteps\(\)\s*\{[\s\S]*?\n        \}/)?.[0] || '';
    assert.match(stepHandler, /this\.frameStepQueue\.push\(direction\)/);
    assert.match(queueHandler, /while \(this\.frameStepQueue\.length/);
    assert.match(queueHandler, /this\.currentSample\.timestamp/);
    assert.match(queueHandler, /waitForSeek:\s*false/);
    assert.doesNotMatch(queueHandler, /setBusy\(true\)/);
});

test('trim bracket drags preview video without relocating the playhead', () => {
    assert.match(plugin, /this\.activeDrag\.fixedSample = this\.currentSample/);
    assert.match(plugin, /renderTimelineDraft\(this\.activeDrag\.time, endBoundary, this\.activeDrag\.fixedPlayhead\)/);
    assert.match(plugin, /renderTimelineDraft\(this\.startSample\.timestamp, this\.activeDrag\.time, this\.activeDrag\.fixedPlayhead\)/);
    assert.match(plugin, /const preservedSample = drag\.fixedSample[\s\S]*?seekToSample\(preservedSample/);
});

test('finishing an overview scrub leaves both CTIs on the resolved segment start', () => {
    const handler = plugin.match(/async endOverviewDrag\(event\)\s*\{[\s\S]*?\n        \}/)?.[0] || '';
    assert.match(handler, /await this\.seekToSample\(this\.startSample/);
    assert.match(handler, /this\.currentSample = this\.startSample/);
    assert.match(handler, /this\.updatePlayhead\(this\.startSample\.timestamp\)/);
});

test('the precision rail continuously crops and enlarges the overview colour map', () => {
    assert.match(plugin, /const TIMELINE_COLOUR_STOPS = \[[\s\S]*?#5d89a7[\s\S]*?#8077a4[\s\S]*?#b27d73/s);
    assert.match(plugin, /setTimelineColourMaps\(\)/);
    assert.match(plugin, /colourMapForRange\(this\.viewStart, this\.viewEnd\)/);
    assert.match(plugin, /this\.setTimelineWindow\(\(draft\.start \+ draft\.endBoundary\) \/ 2\);[\s\S]*?this\.renderTimelineDraft\(draft\.start, draft\.endBoundary, draft\.playhead\);/);
    assert.match(styles, /--clip-colour-map:\s*linear-gradient\(90deg, #5d89a7 0%, #8077a4 52%, #b27d73 100%\)/);
    assert.match(styles, /\.clip-overview__track\s*\{[\s\S]*?background:\s*var\(--clip-colour-map\)/);
    assert.match(styles, /\.clip-timeline__track\s*\{[\s\S]*?background:\s*var\(--clip-colour-map\)/);
});

test('clip editing taps cannot increment or carry into the Morb multiclick trigger', () => {
    assert.match(app, /classList\.contains\('clip-editor-active'\)/);
    assert.match(app, /tapCount = 0;\s*firstTapTime = 0;\s*return;/);
});

test('mobile Morb retains its ten-click threshold and defers the hardcoded Kevin sound preload', () => {
    const audioService = fs.readFileSync(path.join(projectRoot, 'services', 'audioService.js'), 'utf8');
    const setupMorbUnlocks = app.slice(app.indexOf('setupMorbUnlocks() {'), app.indexOf('setupDebugMode() {'));
    assert.match(app, /tapCount === 10/);
    assert.match(audioService, /const AUDIO_CDN_BASE_URL = 'https:\/\/chunkplayer\.barnaby\.tv\/audio\/';/);
    assert.match(audioService, /getMorbiusSoundUrl\(\)\s*\{\s*return `\$\{AUDIO_CDN_BASE_URL\}kevin\.mp3`;\s*\}/);
    assert.match(audioService, /audio\.preload = 'auto'/);
    assert.match(audioService, /audio\.currentTime = 0/);
    assert.match(setupMorbUnlocks, /this\.audioService\.prepareMorbiusSound\(\)/);
    assert.doesNotMatch(app, /this\.audioService\.setUrls\(this\.urls\);\s*this\.audioService\.prepareMorbiusSound\(\);/);
    assert.match(index, /<audio id="thingee-audio"[^>]*preload="none"/);
    assert.match(index, /<audio id="morbius-sound"[^>]*preload="none"/);
});

test('Morb plays the CDN Kevin sound without movie API configuration', async () => {
    const originalDocument = global.document;
    let loadCount = 0;
    let playCount = 0;
    const cliffUrl = 'https://chunkplayer.barnaby.tv/audio/cliff.mp3';
    const kevinUrl = 'https://chunkplayer.barnaby.tv/audio/kevin.mp3';
    const audio = {
        src: cliffUrl,
        currentTime: 4,
        getAttribute(name) {
            return name === 'src' ? this.src : null;
        },
        load() {
            loadCount += 1;
        },
        play() {
            playCount += 1;
            return Promise.resolve();
        }
    };
    global.document = {
        getElementById(id) {
            return id === 'morbius-sound' ? audio : null;
        }
    };

    try {
        const service = new AudioService();
        service.prepareMorbiusSound();
        service.playMorbiusSound();
        assert.equal(audio.src, kevinUrl);
        assert.equal(audio.currentTime, 0);
        assert.equal(loadCount, 1);
        assert.equal(playCount, 1);
    } finally {
        global.document = originalDocument;
    }
});

test('audio and d20 clips are hosted on the Backblaze CDN and legacy relative paths resolve', () => {
    const urls = JSON.parse(fs.readFileSync(path.join(projectRoot, 'urls.json'), 'utf8'));
    const audioUrls = urls.randomSoundsCollection.flat();
    assert.equal(urls.randomSoundsCollection.length, 5);
    assert.equal(audioUrls.length, 100);
    for (const url of audioUrls) {
        assert.match(url, /^https:\/\/chunkplayer\.barnaby\.tv\/audio\/dicefx\/[a-z0-9/_-]+\.[a-z0-9]+$/);
    }
    assert.ok(audioUrls.some(url => url.endsWith('/dicefx/v05/cumming.mp3')));
    assert.equal(typeof urls.randomSounds_Xmas, 'string');
    assert.equal(typeof urls.randomSounds_bday, 'string');
    assert.match(urls.randomSounds_Xmas, /^https:\/\/chunkplayer\.barnaby\.tv\/audio\/dicefx\/xmas\/chunkmas-mixdown\.mp3$/);
    assert.match(urls.randomSounds_bday, /^https:\/\/chunkplayer\.barnaby\.tv\/audio\/dicefx\/bday\/bday\.mp3$/);

    const allSoundUrls = [...audioUrls, urls.randomSounds_Xmas, urls.randomSounds_bday];
    assert.equal(Object.keys(urls.soundLabels).length, new Set(allSoundUrls).size);
    for (const url of allSoundUrls) {
        assert.equal(typeof urls.soundLabels[url], 'string', `missing preserved label for ${url}`);
        assert.ok(urls.soundLabels[url].length > 0);
    }
    assert.equal(urls.soundLabels[audioUrls.find(url => url.endsWith('/06-stu-pid.mp3'))], 'STU-PID');
    assert.equal(urls.soundLabels[audioUrls.find(url => url.endsWith('/yes-yes.mp3'))], 'YES! YES!');
    assert.equal(urls.soundLabels[audioUrls.find(url => url.endsWith('/juice.ogg'))], 'JUICE');
    assert.equal(urls.soundLabels[audioUrls.find(url => url.endsWith('/cumming.mp3'))], 'cumming');

    assert.equal(urls.d20HEVCArray.length, 20);
    assert.equal(urls.d20webmArray.length, 20);
    assert.ok(urls.d20HEVCArray.every((url, i) => url === `https://chunkplayer.barnaby.tv/d20/d20_${String(i + 1).padStart(2, '0')}-hevc-safari.mp4`));
    assert.ok(urls.d20webmArray.every((url, i) => url === `https://chunkplayer.barnaby.tv/d20/d20_${String(i + 1).padStart(2, '0')}-vp9-chrome.webm`));
    const urlsText = fs.readFileSync(path.join(projectRoot, 'urls.json'), 'utf8');
    assert.doesNotMatch(urlsText, /dropbox\.com|your-cdn\.com|coinFlipHEVC|coinFlipWebM/i);

    assert.equal(resolveAudioUrl('audio/darkrealmintro.mp3'), 'https://chunkplayer.barnaby.tv/audio/darkrealmintro.mp3');
    assert.equal(resolveAudioUrl('kevin.mp3'), 'https://chunkplayer.barnaby.tv/audio/kevin.mp3');
    assert.equal(resolveAudioUrl('https://example.com/audio/clip.mp3'), 'https://example.com/audio/clip.mp3');
    assert.equal(resolveAudioUrl(''), '');
});

test('soundboard uses preserved labels from urls.json with a slug fallback', () => {
    const urls = JSON.parse(fs.readFileSync(path.join(projectRoot, 'urls.json'), 'utf8'));
    const service = new SoundBoardService(urls);
    const v04 = urls.randomSoundsCollection[3];
    assert.equal(service.getSoundLabel(v04.find(url => url.endsWith('/06-stu-pid.mp3'))), 'STU-PID');
    assert.equal(service.getSoundLabel('https://chunkplayer.barnaby.tv/audio/dicefx/unknown/42-some-clip.ogg'), 'some clip');
});

test('soundboard overrides update the shared collection and labels, rejecting unsafe entries', () => {
    const urls = {
        randomSoundsCollection: [
            Array.from({ length: 20 }, (_, i) => `https://chunkplayer.barnaby.tv/audio/dicefx/v01/${i + 1}.mp3`),
            Array.from({ length: 20 }, (_, i) => `https://chunkplayer.barnaby.tv/audio/dicefx/v02/${i + 1}.mp3`)
        ],
        soundLabels: {}
    };
    const applied = applySoundboardOverrides(urls, {
        '1-3': { url: 'https://chunkplayer.barnaby.tv/audio/drops/set-01/03/replacement.mp3', name: 'New drop' },
        '2-21': { url: 'https://chunkplayer.barnaby.tv/audio/drops/bad.mp3', name: 'Bad slot' },
        '1-4': { url: 'http://chunkplayer.barnaby.tv/audio/drops/http.mp3', name: 'HTTP' },
        '1-5': { url: 'https://chunkplayer.barnaby.tv/audio/drops/no-name.mp3', name: '' }
    });
    assert.equal(applied, 1);
    assert.equal(urls.randomSoundsCollection[0][2], 'https://chunkplayer.barnaby.tv/audio/drops/set-01/03/replacement.mp3');
    assert.equal(urls.soundLabels['https://chunkplayer.barnaby.tv/audio/drops/set-01/03/replacement.mp3'], 'New drop');

    const service = new SoundBoardService(urls);
    assert.equal(service.applyOverride({ set: 2, track: 7, url: 'https://chunkplayer.barnaby.tv/audio/drops/set-02/07/x.mp3', name: 'Second' }), true);
    assert.equal(service.getSlotUrl(1, 6), 'https://chunkplayer.barnaby.tv/audio/drops/set-02/07/x.mp3');
    assert.equal(service.getSlotLabel(1, 6), 'Second');
});

test('sound replacement validates names and MP3 files before upload', () => {
    assert.equal(validateSoundName('  hello   world  ').name, 'hello world');
    assert.equal(validateSoundName('x'.repeat(SOUND_NAME_MAX_LENGTH)).valid, true);
    assert.equal(validateSoundName('x'.repeat(SOUND_NAME_MAX_LENGTH + 1)).valid, false);
    assert.equal(validateSoundName('').valid, false);
    assert.equal(validateSoundName('a\u0001b').name, 'a b');

    const good = new File([new Uint8Array(10)], 'clip.mp3', { type: 'audio/mpeg' });
    const emptyType = new File([new Uint8Array(10)], 'clip.mp3', { type: '' });
    const wav = new File([new Uint8Array(10)], 'clip.wav', { type: 'audio/wav' });
    const wrongMime = new File([new Uint8Array(10)], 'clip.mp3', { type: 'audio/wav' });
    const empty = new File([], 'clip.mp3', { type: 'audio/mpeg' });
    const huge = new File([new Uint8Array(SOUND_FILE_MAX_BYTES + 1)], 'clip.mp3', { type: 'audio/mpeg' });
    assert.equal(validateSoundFile(good).valid, true);
    assert.equal(validateSoundFile(emptyType).valid, true);
    assert.equal(validateSoundFile(wav).valid, false);
    assert.equal(validateSoundFile(wrongMime).valid, false);
    assert.equal(validateSoundFile(empty).valid, false);
    assert.equal(validateSoundFile(huge).valid, false);
});

test('soundboard editor has inline clearance and replacement dialogs without browser prompts', () => {
    assert.match(index, /id="soundboard-edit-btn"/);
    assert.match(index, /class="soundboard-edit-icon"[^>]*viewBox="0 0 24 24"/);
    assert.doesNotMatch(index, /soundboard-edit-label/);
    assert.match(mainStyles, /\.soundboard-header\s*{[^}]*position:\s*relative/);
    assert.match(mainStyles, /\.soundboard-header h1\s*{[^}]*text-align:\s*center/);
    assert.doesNotMatch(mainStyles, /\.soundboard-header\s*{[^}]*grid-template-columns/);
    assert.match(mainStyles, /\.soundboard-edit-btn\s*{[^}]*position:\s*absolute[^}]*right:\s*124px[^}]*width:\s*25px/);
    assert.match(mainStyles, /\.soundboard-edit-icon\s*{[^}]*width:\s*13px/);
    assert.match(mainStyles, /\.soundboard-edit-btn\s*{[^}]*border-radius:\s*50%/);
    assert.match(index, /id="sound-clip-dialog"/);
    assert.match(index, /id="clearance-dialog"/);
    assert.match(index, /id="sound-clip-file"[^>]*accept="\.mp3,audio\/mpeg"/);
    assert.match(index, /id="sound-clip-name"[^>]*maxlength="24"/);
    assert.match(mainStyles, /\.sound-dialog\[hidden\]/);
    assert.match(mainStyles, /\.sound-tile--edit/);
    const soundBoard = fs.readFileSync(path.join(projectRoot, 'services', 'soundBoardService.js'), 'utf8');
    assert.doesNotMatch(soundBoard, /prompt\(|alert\(/);
    assert.match(soundBoard, /loginWithResult/);
    assert.match(apiService, /async fetchSoundboardOverrides\(\)/);
    assert.match(apiService, /async uploadSoundReplacement\(file, \{ set, track, name \}\)/);
    assert.match(apiService, /adminFetch\('\/upload-sound'/);
    assert.match(apiService, /error\.code = 'SESSION_EXPIRED'/);
    assert.match(adminService, /async loginWithResult\(password\)/);
    assert.match(app, /applySoundboardOverrides\(this\.urls, overrides\)/);
});

test('ApiService fetches uncached soundboard overrides and uploads replacements with auth', async () => {
    const originalFetch = global.fetch;
    const originalSessionStorage = global.sessionStorage;
    global.sessionStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
    let lastFetch = null;
    global.fetch = async (url, options = {}) => {
        lastFetch = { url, options };
        if (url.endsWith('/soundboard')) {
            return new Response(JSON.stringify({ success: true, overrides: { '1-1': { url: 'https://chunkplayer.barnaby.tv/audio/drops/x.mp3', name: 'Test' } } }), { status: 200 });
        }
        return new Response(JSON.stringify({ success: true, override: { set: 2, track: 3, url: 'https://chunkplayer.barnaby.tv/audio/drops/y.mp3', name: 'Test' } }), { status: 200 });
    };
    try {
        const api = new ApiService('http://localhost:8787');
        assert.deepEqual(await api.fetchSoundboardOverrides(), { '1-1': { url: 'https://chunkplayer.barnaby.tv/audio/drops/x.mp3', name: 'Test' } });
        assert.equal(lastFetch.options.cache, 'no-store');

        api.adminSession = { token: 'test-token', level: 1 };
        const result = await api.uploadSoundReplacement(new File([new Uint8Array(1)], 'clip.mp3', { type: 'audio/mpeg' }), { set: 2, track: 3, name: 'Test' });
        assert.equal(result.success, true);
        assert.equal(lastFetch.url, 'http://localhost:8787/upload-sound');
        assert.equal(lastFetch.options.headers.get('Authorization'), 'Bearer test-token');
        const body = lastFetch.options.body;
        assert.equal(body.get('set'), '2');
        assert.equal(body.get('track'), '3');
        assert.equal(body.get('name'), 'Test');
        assert.equal(body.get('file').name, 'clip.mp3');
    } finally {
        global.fetch = originalFetch;
        global.sessionStorage = originalSessionStorage;
    }
});

test('AdminService loginWithResult preserves failure reasons for the clearance dialog', async () => {
    const apiService = {
        getClearance: () => 0,
        clearAdminSession: () => {},
        login: async password => {
            if (password === 'good') return 1;
            throw new Error('Invalid clearance code');
        }
    };
    const service = new AdminService(apiService, { elements: {} });
    assert.deepEqual(await service.loginWithResult('good'), { level: 1 });
    assert.deepEqual(await service.loginWithResult('bad'), { level: 0, error: 'Invalid clearance code' });
    assert.equal(await service.login('good'), 1);
});

test('audio playback handles rejected play() promises and supports single special-day sounds', async () => {
    const originalDocument = global.document;
    const originalConfig = global.CONFIG;
    const originalDateHelpers = global.DateHelpers;
    let caught = 0;
    let lastMessage = '';
    const audioFor = (src = '') => ({
        src,
        play() {
            return {
                catch(handler) {
                    caught += 1;
                    handler(new Error('blocked'));
                    return this;
                }
            };
        }
    });
    const diceAudio = audioFor();
    const randomAudio = audioFor();
    global.document = {
        getElementById(id) {
            if (id === 'diceAudio') return diceAudio;
            if (id === 'randomAudio') return randomAudio;
            return null;
        }
    };
    global.CONFIG = { movieData: { rewardMovie: {} } };
    global.DateHelpers = { getDateBasedRandomIndex: () => 0 };

    const originalInfo = console.info;
    console.info = (...args) => { lastMessage = args.join(' '); };
    try {
        const service = new AudioService();
        service.setUrls({
            randomSoundsCollection: [Array.from({ length: 20 }, (_, i) => `https://example.test/sound-${i + 1}.mp3`)],
            soundLabels: {}
        });
        service.setSounds('https://example.test/special.mp3');

        service.playDiceSound();
        service.playRandomSound(17);
        assert.equal(caught, 2);
        assert.equal(randomAudio.src, 'https://example.test/special.mp3');

        service.setSounds([]);
        service.playRandomSound(3);
        assert.equal(randomAudio.src, 'https://example.test/sound-3.mp3');
        assert.match(lastMessage, /could not play/);
    } finally {
        console.info = originalInfo;
        global.document = originalDocument;
        global.CONFIG = originalConfig;
        global.DateHelpers = originalDateHelpers;
    }
});

test('clip control mounts before source validation and validates lazily when opened', () => {
    const refreshSource = plugin.match(/async refreshSource\(\)\s*\{[\s\S]*?\n        \}/)?.[0] || '';
    const open = plugin.match(/async open\(\)\s*\{[\s\S]*?\n        \}/)?.[0] || '';
    assert.match(refreshSource, /this\.mountControl\(\)/);
    assert.doesNotMatch(refreshSource, /openSource\(/);
    assert.match(open, /await this\.service\.openSource\(openingUrl\)/);
    assert.match(open, /this\.setStatus\('Checking compatible MP4 export support…'\)/);
    assert.match(open, /this\.showPersistentErrorToast\(error\)/);
});

test('lazy source validation discards stale sessions after rapid source changes', () => {
    assert.match(plugin, /openingGeneration !== this\.sourceGeneration/);
    assert.match(plugin, /openingUrl !== \(this\.media\.currentSrc \|\| this\.media\.src\)/);
    assert.match(plugin, /session\.dispose\(\);\s*return;/);
});

test('clip failures dispatch a persistent reportable toast', () => {
    assert.match(plugin, /new CustomEvent\('chunkplayer:toast'/);
    assert.match(plugin, /persistent:\s*true/);
    assert.match(plugin, /Encoder checks:/);
    assert.match(plugin, /error\?\.audioFailures/);
    assert.match(plugin, /failure\.encoder/);
    assert.match(plugin, /Clip: \$\{clipRange\}/);
    assert.match(plugin, /Source audio: \$\{audioInfo\.codec/);
    assert.match(plugin, /accepts source format=/);
    assert.match(plugin, /aacEncoderRegistered/);
    assert.match(plugin, /Video encoder: \$\{label\}/);
    assert.match(plugin, /Source video:/);
    assert.match(plugin, /attempt\.codec\.toUpperCase/);
    assert.match(plugin, /codecString/);
    assert.match(domService, /event\.detail\?\.persistent === true/);
    assert.match(domService, /toastClose\?\.toggleAttribute\('hidden', !persistent\)/);
    assert.match(adminService, /this\.domService\.showToast\(message, type\)/);
    assert.match(index, /id="toast-close"/);
    assert.match(mainStyles, /\.toast\s*\{[\s\S]*z-index:\s*7000/);
});

test('video surface keeps its theme until first playback then stays black for that source', () => {
    assert.match(domService, /addEventListener\('loadstart', resetVideoSurface\)/);
    assert.match(domService, /addEventListener\('emptied', resetVideoSurface\)/);
    assert.match(domService, /addEventListener\('playing', markVideoSurfacePlayed/);
    assert.match(mainStyles, /#video-frame\s*\{[\s\S]*--video-surface-background:\s*var\(--poster-color\)/);
    assert.match(mainStyles, /#video-frame\.video-has-played\s*\{\s*--video-surface-background:\s*#000/);
    assert.match(mainStyles, /#videoPlayer\s*\{[\s\S]*background-color:\s*var\(--video-surface-background\)/);
});
