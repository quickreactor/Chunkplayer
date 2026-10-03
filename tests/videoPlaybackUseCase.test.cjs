const test = require('node:test');
const assert = require('node:assert/strict');

const { VideoPlaybackUseCase } = require('../useCases/videoPlaybackUseCase.js');

test('Peter punishment chunks display the full Petering title', async () => {
    const originalDocument = global.document;
    global.document = { title: '' };
    const text = new Map();
    const dom = {
        elements: {
            videoPlayer: { src: '' },
            todaysPoster: {},
            chunkSelector: { style: {} }
        },
        changeFavicon() {},
        updateTheme() {},
        show() {},
        removeClass() {},
        setText(key, value) {
            text.set(key, value);
        }
    };
    const audio = { playMorbiusSound() {} };
    const posters = { setSource() {} };
    const playback = new VideoPlaybackUseCase(dom, {}, audio, {}, posters);

    try {
        await playback.playPunishmentChunk({
            name: 'Peter',
            pointer: 1,
            chunks: ['peter.mp4'],
            titles: ['Peter'],
            faviconUrl: 'peter.ico',
            posterUrl: 'peter.jpg',
            bgColor: '#000'
        });
        assert.equal(text.get('epTitle'), "It's Petering Time");
    } finally {
        global.document = originalDocument;
    }
});
