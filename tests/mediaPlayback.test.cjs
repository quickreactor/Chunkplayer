const test = require('node:test');
const assert = require('node:assert/strict');

const { VideoService } = require('../services/videoService.js');

test('coin flip flow continues on a short fallback when no coin-flip video is configured', async () => {
    const originalSetTimeout = global.setTimeout;
    const scheduled = [];
    global.setTimeout = (fn, ms) => {
        scheduled.push(ms);
        fn();
        return 0;
    };

    try {
        const classes = new Set();
        const video = {
            style: {},
            classList: {
                add(name) { classes.add(name); },
                remove(name) { classes.delete(name); }
            },
            querySelectorAll() { return []; },
            appendChild() {},
            canPlayType() { return ''; },
            load() {},
            play() { return Promise.resolve(); }
        };
        const service = new VideoService({ elements: { d20RollerVideo: video } }, {});
        service.setUrls({});
        service.coinFlipFallbackDuration = 7;

        await service.playCoinFlipVideo(0);

        assert.ok(scheduled.includes(7));
        assert.ok(scheduled.includes(2000));
        assert.ok(scheduled.includes(4000));
        assert.equal(video.style.display, 'none');
        assert.equal(classes.has('hidden'), false);
    } finally {
        global.setTimeout = originalSetTimeout;
    }
});
