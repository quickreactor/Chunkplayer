const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..');
const app = fs.readFileSync(path.join(projectRoot, 'app.js'), 'utf8');
const index = fs.readFileSync(path.join(projectRoot, 'index.html'), 'utf8');

test('admin panel closes on an outside pointer without disrupting its controls', () => {
    assert.match(app, /document\.addEventListener\('pointerdown'/);
    assert.match(app, /event\.composedPath\?\.\(\)/);
    assert.match(app, /eventPath\.includes\(panel\) \|\| panel\.contains\(target\)/);
    assert.match(app, /eventPath\.includes\(toggle\) \|\| toggle\?\.contains\(target\)/);
    assert.match(app, /target\?\.closest\('\.pcr-app'\)/);
    assert.match(app, /this\.setAdminPanelOpen\(false\)/);
    assert.match(app, /\{ capture: true \}/);
});

test('admin panel helper synchronizes visibility, accessibility, and picker cleanup', () => {
    assert.match(app, /setAdminPanelOpen\(isOpen\)/);
    assert.match(app, /panel\.classList\.toggle\('hidden', !isOpen\)/);
    assert.match(app, /toggle\.setAttribute\('aria-expanded', String\(isOpen\)\)/);
    assert.match(app, /this\.logoBgPickr\?\.hide\?\.\(\)/);
    assert.match(index, /app\.js\?v=[^"\s]+/);
});

test('admin controls use in-page slots without becoming a floating dock', () => {
    const showPosterJokersMethod = app.match(/showPosterJokers\([^)]*\)\s*\{[\s\S]*?\n    \}/)?.[0] || '';
    assert.doesNotMatch(app, /this\.domService\.elements\.adminSection,[\s\S]*?document\.body\.appendChild\(element\)/);
    assert.doesNotMatch(showPosterJokersMethod, /this\.showAdminSection\(\)/);
    assert.match(showPosterJokersMethod, /this\.jokerPhysicsService\.mount\(count\)/);
    assert.match(index, /class="container hidden"[\s\S]*?id="admin-section"[\s\S]*?id="admin-toggle-btn"[\s\S]*?archive-map-link/);
});

test('controls move from the roll screen to the player with tilt hidden and disabled', () => {
    const vm = require('node:vm');
    const method = app.match(/    showAdminSection\([^)]*\)\s*\{[\s\S]*?\n    \}/)[0];
    const makeSlot = () => ({ appendChild(element) { element.parentElement = this; } });
    const prerollSlot = makeSlot();
    const playerSlot = makeSlot();
    const hidden = new Set(['hidden']);
    const elements = {
        container: playerSlot,
        adminSection: { parentElement: playerSlot, classList: { remove(name) { hidden.delete(name); } } },
        jokerTiltControl: { hidden: false, disabled: false }
    };
    const controls = vm.runInNewContext(`({ ${method} })`, {
        document: { getElementById(id) { assert.equal(id, 'preroll-controls'); return prerollSlot; } }
    });
    controls.domService = { elements };
    controls.adminService = { getClearance: () => 0 };

    controls.showAdminSection(true);
    assert.equal(elements.adminSection.parentElement, prerollSlot);
    assert.equal(hidden.has('hidden'), false);
    assert.equal(elements.jokerTiltControl.hidden, false);

    controls.showAdminSection();
    assert.equal(elements.adminSection.parentElement, playerSlot);
    assert.equal(hidden.has('hidden'), false);
    assert.equal(elements.jokerTiltControl.hidden, true);
    assert.equal(elements.jokerTiltControl.disabled, true);
});

test('Level 2 exposes the daily-data refresh control and Debug helper', () => {
    const apiService = fs.readFileSync(path.join(projectRoot, 'services', 'apiService.js'), 'utf8');
    const domService = fs.readFileSync(path.join(projectRoot, 'services', 'domService.js'), 'utf8');
    assert.match(index, /id="refresh-daily-data-btn"[^>]*>Refresh Daily Data</);
    assert.match(domService, /adminRefreshDailyDataBtn: document\.getElementById\("refresh-daily-data-btn"\)/);
    assert.match(apiService, /adminFetch\('\/refresh-daily-data', \{ method: 'POST' \}\)/);
    assert.match(app, /async refreshDailyData\(\)/);
    assert.match(app, /await Debug\.refreshDailyData\(\)/);
});

test('source link button sits beside Settings and Chunkiverse with a chain-link icon', () => {
    const domService = fs.readFileSync(path.join(projectRoot, 'services', 'domService.js'), 'utf8');
    const styles = fs.readFileSync(path.join(projectRoot, 'style.css'), 'utf8');

    assert.match(index, /<button id="source-link-btn" class="admin-icon-button source-link-button" type="button"\s+aria-label="Copy video source link" title="Source link">/);
    assert.match(index, /class="source-link-icon"[\s\S]*?d="M10 13a5 5 0 0 0 7\.54\.54l3-3/);
    assert.match(index, /archive-map-link[\s\S]*?<\/a>\s*<button id="source-link-btn"/);
    assert.match(styles, /\.source-link-icon\s*\{[\s\S]*?width:\s*16px/);
    assert.match(domService, /sourceLinkBtn: document\.getElementById\("source-link-btn"\)/);
    assert.match(domService, /video\.addEventListener\(eventName, sync\)/);
    assert.match(domService, /attributeFilter:\s*\['src'\]/);
});

test('source link copies the player current source and tracks src updates', async () => {
    const vm = require('node:vm');
    const domService = fs.readFileSync(path.join(projectRoot, 'services', 'domService.js'), 'utf8');
    const extract = name => domService.match(
        new RegExp(`    (?:async )?${name}\\([^)]*\\) \\{[\\s\\S]*?\\n    \\}`)
    )[0];
    const methods = ['getCurrentSourceUrl', 'syncSourceLink', 'copyVideoSourceLink', 'copyTextToClipboard']
        .map(extract).join(',\n');

    let copied = null;
    const toasts = [];
    const video = { currentSrc: 'https://cdn.example.test/movie.mp4', src: 'https://cdn.example.test/movie.mp4' };
    const controls = vm.runInNewContext(`({ ${methods} })`, {
        navigator: { clipboard: { writeText: async text => { copied = text; } } }
    });
    controls.elements = { videoPlayer: video, sourceLinkBtn: {} };
    controls.currentSourceUrl = '';
    controls.showToast = (message, type) => toasts.push([message, type]);

    controls.syncSourceLink();
    assert.equal(controls.currentSourceUrl, video.currentSrc);
    assert.equal(await controls.copyVideoSourceLink(), true);
    assert.equal(copied, 'https://cdn.example.test/movie.mp4');
    assert.deepEqual(toasts.at(-1), ['Video source link copied.', 'success']);

    video.currentSrc = 'https://cdn.example.test/next.mp4';
    video.src = video.currentSrc;
    controls.syncSourceLink();
    assert.equal(await controls.copyVideoSourceLink(), true);
    assert.equal(copied, 'https://cdn.example.test/next.mp4');

    video.currentSrc = '';
    video.src = '';
    controls.syncSourceLink();
    assert.equal(await controls.copyVideoSourceLink(), false);
    assert.deepEqual(toasts.at(-1), ['No video source to copy yet.', 'error']);
});

test('daily-data startup retries do not depend on the Performance API', () => {
    const loadUrls = app.match(/    async loadUrls\(\) \{[\s\S]*?\n    \}\n\n    \/\*\*/)?.[0] || '';
    assert.match(loadUrls, /fetchStart = new Date\(\)\.getTime\(\)/);
    assert.match(loadUrls, /new Date\(\)\.getTime\(\) - fetchStart/);
    assert.doesNotMatch(loadUrls, /performance\.now\(\)/);
});
