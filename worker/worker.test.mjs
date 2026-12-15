import assert from 'node:assert/strict';
import test from 'node:test';
import worker from './handler.js';
import { createChunkiverseSeed, dispatchPendingChunkiverseStarts, runChunkiverseWorkflow } from './chunkiverse.js';

function getAucklandDate() {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Pacific/Auckland', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(new Date());
    const part = type => parts.find(entry => entry.type === type)?.value;
    return `${part('year')}-${part('month')}-${part('day')}`;
}

function createEnv(initial = {}) {
    const store = new Map(Object.entries(initial).map(([key, value]) => [key, JSON.stringify(value)]));
    return {
        ENVIRONMENT: 'development',
        ADMIN_LEVEL_1_PASSWORD: 'level-one-test-password',
        ADMIN_LEVEL_2_PASSWORD: 'level-two-test-password',
        ADMIN_SESSION_SECRET: 'test-session-signing-secret-that-is-long-enough',
        ADMIN_LOGIN_RATE_LIMITER: { limit: async () => ({ success: true }) },
        CLIP_UPLOAD_RATE_LIMITER: { limit: async () => ({ success: true }) },
        MOVIE_STORAGE: {
            async get(key, options) {
                const value = store.get(key);
                if (value === undefined) return null;
                return options?.type === 'json' ? JSON.parse(value) : value;
            },
            async put(key, value) { store.set(key, value); },
            async delete(key) { store.delete(key); },
            async list({ prefix = '' } = {}) {
                return { keys: [...store.keys()].filter(key => key.startsWith(prefix)).map(name => ({ name })), list_complete: true };
            }
        }
    };
}

function baseState() {
    return {
        normalMoviesArray: [{ name: 'normal', pointer: 1, chunks: ['normal-1.mp4'], titles: ['Normal'], verbs: [] }],
        punishmentMoviesArray: [{ name: 'punishment', pointer: 1, chunks: ['punishment-1.mp4'], titles: ['Punishment'], verbs: [] }],
        rewardMoviesArray: [{ name: 'reward', title: 'Reward', pointer: 1, chunks: ['intro.mp4', 'outro.mp4'] }],
        jokerlessDays: 0,
        jokerlessDaysOld: 0
    };
}

function posterFixture() {
    const state = baseState();
    state.normalMoviesArray[0].chunks = ['normal-1.mp4', 'normal-2.mp4', 'normal-3.mp4'];
    state.normalMoviesArray[0].pointer = 2;
    for (const key of ['normalMoviesArray', 'punishmentMoviesArray', 'rewardMoviesArray']) {
        state[key][0].posterUrl = `https://chunkplayer.barnaby.tv/${state[key][0].name}chunks/other/poster.jpg`;
    }
    const daily = {
        roll: 18, morbed: false, criticalRoll: false, result: 'normal',
        normalMovie: { ...structuredClone(state.normalMoviesArray[0]), pointer: 1 },
        punishmentMovie: structuredClone(state.punishmentMoviesArray[0]),
        rewardMovie: structuredClone(state.rewardMoviesArray[0]),
        coinFlip: {
            movie1: structuredClone(state.normalMoviesArray[0]),
            movie2: structuredClone(state.punishmentMoviesArray[0])
        },
        jokerlessDays: 24, jokerlessDaysOld: 23
    };
    const env = createEnv({ app_state: state, daily_data: daily });
    env.B2_KEY_ID = 'test-key';
    env.B2_APPLICATION_KEY = 'test-secret';
    env.B2_BUCKET_NAME = 'test-bucket';
    return { env, state, daily };
}

function mockPosterStorage(t, { failAt, onUpload, restricted = true } = {}) {
    const requests = [];
    const b2Files = new Map(); // fileName -> body
    t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
        requests.push({ url, options });
        if (url.includes(failAt || 'NO_FAILURE')) return new Response('Storage failed', { status: 503 });
        if (url.endsWith('/b2_authorize_account')) {
            return Response.json({ apiUrl: 'https://b2.example', downloadUrl: 'https://b2.example/download', authorizationToken: 'test-auth', accountId: 'test-account', allowed: restricted ? { bucketId: 'test-bucket-id' } : {} });
        }
        if (url.endsWith('/b2_list_buckets')) {
            return Response.json({ buckets: [{ bucketName: 'test-bucket', bucketId: 'test-bucket-id' }] });
        }
        if (url.endsWith('/b2_get_upload_url')) {
            return Response.json({ uploadUrl: 'https://b2.example/upload', authorizationToken: 'test-upload-auth' });
        }
        if (url.endsWith('/b2_list_file_names')) {
            const payload = JSON.parse(options.body);
            const files = [...b2Files.entries()]
                .map(([fileName, body]) => ({ fileName, fileId: `id-${fileName}`, contentLength: body?.byteLength ?? 0 }))
                .filter(file => file.fileName.startsWith(payload.prefix || ''));
            return Response.json({ files, nextFileName: null });
        }
        const downloadPrefix = 'https://b2.example/download/file/test-bucket/';
        if (url.startsWith(downloadPrefix)) {
            const fileName = decodeURIComponent(url.slice(downloadPrefix.length));
            const body = b2Files.get(fileName);
            if (!body) return new Response('Not found', { status: 404 });
            return new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (url === 'https://b2.example/upload') {
            const fileName = options.headers['X-Bz-File-Name'];
            b2Files.set(fileName, options.body);
            await onUpload?.(options);
            return Response.json({ fileId: 'test-file-id', fileName });
        }
        throw new Error(`Unexpected outbound request: ${url}`);
    });
    return requests;
}

async function uploadPoster(env, { movieName = 'normal', type = 'image/jpeg', size = 12, token, fileValue } = {}) {
    if (token === undefined) token = (await login(env, 'level-one-test-password')).body.token;
    const form = new FormData();
    form.append('file', fileValue ?? new File([new Uint8Array(size)], 'test-image', { type }));
    form.append('movieName', movieName);
    return worker.fetch(new Request('http://localhost/upload-poster', {
        method: 'POST', headers: token ? { Authorization: `Bearer ${token}` } : {}, body: form
    }), env);
}

async function readPosterFixture(env) {
    return {
        state: await env.MOVIE_STORAGE.get('app_state', { type: 'json' }),
        daily: await env.MOVIE_STORAGE.get('daily_data', { type: 'json' })
    };
}

function communityClipFixture() {
    const state = baseState();
    state.normalMoviesArray[0].archiveId = 'current-normal';
    state.normalMoviesArray[0].archiveTitle = 'Current Normal';
    const daily = {
        roll: 12,
        morbed: false,
        criticalRoll: false,
        result: 'normal',
        normalMovie: structuredClone(state.normalMoviesArray[0]),
        punishmentMovie: structuredClone(state.punishmentMoviesArray[0]),
        rewardMovie: structuredClone(state.rewardMoviesArray[0]),
        jokerlessDays: 4,
        jokerlessDaysOld: 3
    };
    const env = createEnv({ app_state: state, daily_data: daily });
    env.B2_KEY_ID = 'test-key';
    env.B2_APPLICATION_KEY = 'test-secret';
    env.B2_BUCKET_NAME = 'test-bucket';
    return { env, state, daily };
}

function mp4File() {
    const bytes = new Uint8Array(32);
    bytes.set([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
    return new File([bytes], 'clip.mp4', { type: 'video/mp4' });
}

async function uploadCommunityClip(env, overrides = {}) {
    const metadata = {
        archiveId: 'current-normal',
        movieName: 'normal',
        movieTitle: 'Current Normal',
        sourceUrl: 'normal-1.mp4',
        sourceChunkIndex: 0,
        startTime: 1,
        endTime: 4.5,
        includeAudio: true,
        createdAt: '2026-09-23T00:00:00.000Z',
        ...overrides
    };
    const form = new FormData();
    form.append('file', overrides.file || mp4File());
    form.append('metadata', JSON.stringify(metadata));
    return worker.fetch(new Request('http://localhost/community-clips', { method: 'POST', body: form }), env);
}

test('community clips are validated, stored as hash-named B2 objects, and deduplicated from B2', async t => {
    const { env } = communityClipFixture();
    const requests = mockPosterStorage(t);
    const firstResponse = await uploadCommunityClip(env);
    const first = await firstResponse.json();
    assert.equal(firstResponse.status, 201);
    assert.equal(first.success, true);
    assert.equal(first.duplicate, false);
    assert.match(first.objectKey, /^community-media\/clips\/current-normal\/raw\/[0-9a-f]{40}\.mp4$/);
    assert.equal('runId' in first, false);

    const uploads = requests.filter(request => request.url === 'https://b2.example/upload');
    assert.equal(uploads.length, 2);
    assert.equal(uploads[0].options.headers['X-Bz-File-Name'], first.objectKey);
    assert.equal(uploads[0].options.headers['Content-Type'], 'video/mp4');
    assert.equal(uploads[1].options.headers['X-Bz-File-Name'], first.objectKey.replace(/\.mp4$/, '.json'));

    const secondResponse = await uploadCommunityClip(env);
    const second = await secondResponse.json();
    assert.equal(secondResponse.status, 200);
    assert.equal(second.duplicate, true);
    assert.equal(second.clipId, first.clipId);
    assert.equal(second.objectKey, first.objectKey);
    assert.equal(requests.filter(request => request.url === 'https://b2.example/upload').length, 2);
});

test('community clips reject stale movie metadata and malformed MP4s before storage', async t => {
    const { env } = communityClipFixture();
    const requests = mockPosterStorage(t);
    const stale = await uploadCommunityClip(env, { archiveId: 'old-movie' });
    assert.equal(stale.status, 409);
    const malformed = await uploadCommunityClip(env, {
        file: new File([new Uint8Array(20)], 'fake.mp4', { type: 'video/mp4' })
    });
    assert.equal(malformed.status, 400);
    assert.equal(requests.length, 0);
});

test('community clips accept the legacy archive-id alias after identity migration', async t => {
    const { env } = communityClipFixture();
    const daily = await env.MOVIE_STORAGE.get('daily_data', { type: 'json' });
    daily.normalMovie.archiveId = 'nirvanna-the-band-the-show-the-movie';
    await env.MOVIE_STORAGE.put('daily_data', JSON.stringify(daily));
    mockPosterStorage(t);
    const response = await uploadCommunityClip(env, { archiveId: 'movie-1154538' });
    assert.equal(response.status, 201);
    const payload = await response.json();
    // The clip must land in the canonical renamed paths, not the legacy id.
    assert.match(payload.objectKey, /^community-media\/clips\/nirvanna-the-band-the-show-the-movie\/raw\/[0-9a-f]{40}\.mp4$/);
});

test('community clip listing reads clip metadata from B2 sidecars', async t => {
    const { env } = communityClipFixture();
    mockPosterStorage(t);
    await uploadCommunityClip(env);
    const otherBytes = new Uint8Array(40);
    otherBytes.set([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
    otherBytes[13] = 7; // differ from the first clip so the hash (and dedupe) differs
    await uploadCommunityClip(env, { file: new File([otherBytes], 'other.mp4', { type: 'video/mp4' }), startTime: 2, endTime: 6 });

    const scoped = await worker.fetch(new Request('http://localhost/community-clips/list?archiveId=current-normal'), env);
    assert.equal(scoped.status, 200);
    const scopedPayload = await scoped.json();
    assert.equal(scopedPayload.schemaVersion, 1);
    assert.equal(scopedPayload.count, 2);
    assert.equal(typeof scopedPayload.clips[0].clipId, 'string');

    const all = await worker.fetch(new Request('http://localhost/community-clips/list'), env);
    assert.equal((await all.json()).count, 2);

    const invalid = await worker.fetch(new Request('http://localhost/community-clips/list?archiveId=Bad%20Vibes'), env);
    assert.equal(invalid.status, 400);
});

test('the first normal roll of a new movie publishes one no-run-id reel job', async t => {
    const { env, state } = communityClipFixture();
    state.communityMedia = {
        lastPlayedNormalMovie: { archiveId: 'finished-movie', workerName: 'finished', title: 'Finished Movie' }
    };
    await env.MOVIE_STORAGE.put('app_state', JSON.stringify(state));
    const requests = mockPosterStorage(t);
    t.mock.method(Math, 'random', () => 0.55);

    await worker.rollTheDice(env, {
        useForcedRoll: false,
        runCommunityMaintenance: true,
        now: new Date('2026-09-23T00:00:00.000Z')
    });

    const upload = requests.find(request => request.url === 'https://b2.example/upload');
    assert.ok(upload);
    assert.equal(upload.options.headers['X-Bz-File-Name'], 'community-media/jobs/ready/reel-finished-movie.json');
    const job = JSON.parse(new TextDecoder().decode(upload.options.body));
    assert.equal(job.jobId, 'reel-finished-movie');
    assert.equal(job.inputPrefix, 'community-media/clips/finished-movie/raw/');
    assert.equal(job.ordering, 'createdAt');
    assert.equal('runId' in job, false);
    assert.equal(await env.MOVIE_STORAGE.get('community_reel_pending'), null);
    const saved = await env.MOVIE_STORAGE.get('app_state', { type: 'json' });
    assert.equal(saved.communityMedia.lastPlayedNormalMovie.archiveId, 'current-normal');
});

test('Saturday snapshots graffiti before clearing it and publishes a Monday job', async t => {
    const { env, state, daily } = communityClipFixture();
    state.communityMedia = {
        lastPlayedNormalMovie: { archiveId: 'current-normal', workerName: 'normal', title: 'Current Normal' }
    };
    daily.normalMovie.posterUrl = 'https://chunkplayer.barnaby.tv/current-normal/poster.png';
    const entries = [{ id: 'graffiti-1', text: 'hello', x: 50, y: 40, fontSize: 4, rotation: 0 }];
    await env.MOVIE_STORAGE.put('app_state', JSON.stringify(state));
    await env.MOVIE_STORAGE.put('daily_data', JSON.stringify(daily));
    await env.MOVIE_STORAGE.put('daily_graffiti', JSON.stringify(entries));
    let screenshotPayload;
    env.BROWSER = {
        quickAction: async (action, payload) => {
            assert.equal(action, 'screenshot');
            screenshotPayload = payload;
            return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'Content-Type': 'image/png' } });
        }
    };
    const requests = mockPosterStorage(t);
    t.mock.method(Math, 'random', () => 0.55);

    await worker.rollTheDice(env, {
        runCommunityMaintenance: true,
        now: new Date('2026-09-25T12:30:00.000Z')
    });

    assert.deepEqual(await env.MOVIE_STORAGE.get('daily_graffiti', { type: 'json' }), []);
    assert.equal(await env.MOVIE_STORAGE.get('community_graffiti_pending'), null);
    assert.match(screenshotPayload.html, /hello/);
    assert.deepEqual(screenshotPayload.waitForSelector, { selector: '#render-ready', visible: true, timeout: 60000 });
    const uploads = requests.filter(request => request.url === 'https://b2.example/upload');
    assert.equal(uploads[0].options.headers['X-Bz-File-Name'], 'community-media/graffiti/2026-09-26/current-normal.png');
    assert.equal(uploads[1].options.headers['X-Bz-File-Name'], 'community-media/jobs/ready/graffiti-2026-09-26-current-normal.json');
    const job = JSON.parse(new TextDecoder().decode(uploads[1].options.body));
    assert.equal(job.postAfter, '2026-09-28');
    assert.equal(job.imageKey, 'community-media/graffiti/2026-09-26/current-normal.png');
});

for (const [name, arrayKey, dailyKey, candidateKey] of [
    ['normal', 'normalMoviesArray', 'normalMovie', 'movie1'],
    ['punishment', 'punishmentMoviesArray', 'punishmentMovie', 'movie2']
]) {
    test(`${name} poster updates matching references without changing any playback state`, async t => {
        const { env, state, daily } = posterFixture();
        const requests = mockPosterStorage(t);
        const writes = [];
        const put = env.MOVIE_STORAGE.put;
        env.MOVIE_STORAGE.put = async (key, value) => { writes.push(key); await put(key, value); };
        const response = await uploadPoster(env, { movieName: name });
        const result = await response.json();
        assert.equal(response.status, 200);
        assert.deepEqual(Object.keys(result).sort(), ['posterUrl', 'success']);
        assert.equal(result.success, true);
        assert.match(result.posterUrl, new RegExp(`/${name}chunks/other/poster-[0-9a-f-]{36}\\.jpg$`));
        state[arrayKey][0].posterUrl = result.posterUrl;
        daily[dailyKey].posterUrl = result.posterUrl;
        daily.coinFlip[candidateKey].posterUrl = result.posterUrl;
        const stored = await readPosterFixture(env);
        assert.equal(stored.state.movieStartHistoryVersion, 1);
        assert.equal(stored.state.movieStartHistory.length, 40);
        delete stored.state.movieStartHistoryVersion;
        delete stored.state.movieStartHistory;
        assert.deepEqual(stored, { state, daily });
        assert.deepEqual(writes, ['app_state', 'daily_data']);
        assert.equal(requests.length, 3);
        const upload = requests[2].options;
        assert.equal(upload.headers['X-Bz-File-Name'], new URL(result.posterUrl).pathname.slice(1));
        assert.equal(upload.headers['Content-Type'], 'image/jpeg');
        assert.equal(decodeURIComponent(upload.headers['X-Bz-Info-b2-cache-control']), 'public, max-age=86400, stale-while-revalidate=604800');
    });
}

test('uploads use unique URLs with MIME extensions and encode names for B2 and public URLs', async t => {
    const { env, state, daily } = posterFixture();
    const name = 'Café & 100%';
    state.normalMoviesArray[0].name = name;
    daily.normalMovie.name = name;
    await env.MOVIE_STORAGE.put('app_state', JSON.stringify(state));
    await env.MOVIE_STORAGE.put('daily_data', JSON.stringify(daily));
    const requests = mockPosterStorage(t, { restricted: false });
    const first = await (await uploadPoster(env, { movieName: name })).json();
    const second = await (await uploadPoster(env, { movieName: name, type: 'image/png' })).json();
    assert.notEqual(first.posterUrl, second.posterUrl);
    assert.match(first.posterUrl, /\.jpg$/);
    assert.match(second.posterUrl, /\.png$/);
    for (const upload of requests.filter(r => r.url.endsWith('/upload'))) {
        assert.ok(decodeURIComponent(upload.options.headers['X-Bz-File-Name']).startsWith(`${name}chunks/other/poster-`));
    }
    assert.equal(requests.at(-1).options.headers['Content-Type'], 'image/png');
});

test('an exhausted movie only in daily data is updated without resurrecting its queue entry', async t => {
    const { env, state, daily } = posterFixture();
    state.normalMoviesArray.shift();
    await env.MOVIE_STORAGE.put('app_state', JSON.stringify(state));
    mockPosterStorage(t);
    const put = env.MOVIE_STORAGE.put;
    const writes = [];
    env.MOVIE_STORAGE.put = async (key, value) => { writes.push(key); await put(key, value); };
    const result = await (await uploadPoster(env)).json();
    daily.normalMovie.posterUrl = result.posterUrl;
    daily.coinFlip.movie1.posterUrl = result.posterUrl;
    assert.deepEqual(await readPosterFixture(env), { state, daily });
    assert.deepEqual(writes, ['daily_data']);
});

test('poster publication re-reads state after upload and the next roll retains the new URL', async t => {
    const { env } = posterFixture();
    mockPosterStorage(t, { onUpload: async () => {
        const { state, daily } = await readPosterFixture(env);
        state.normalMoviesArray[0].pointer = 3;
        state.jokerlessDays = 44;
        daily.normalMovie.pointer = 2;
        daily.roll = 17;
        await env.MOVIE_STORAGE.put('app_state', JSON.stringify(state));
        await env.MOVIE_STORAGE.put('daily_data', JSON.stringify(daily));
    } });
    const result = await (await uploadPoster(env)).json();
    const stored = await readPosterFixture(env);
    assert.equal(stored.state.normalMoviesArray[0].pointer, 3);
    assert.equal(stored.state.jokerlessDays, 44);
    assert.equal(stored.daily.normalMovie.pointer, 2);
    assert.equal(stored.daily.roll, 17);
    await env.MOVIE_STORAGE.put('forced_roll', JSON.stringify({ date: getAucklandDate(), roll: 18 }));
    const next = await worker.rollTheDice(env, { useForcedRoll: true });
    assert.equal(next.normalMovie.posterUrl, result.posterUrl);
    assert.equal(next.normalMovie.pointer, 3);
});

test('invalid and unauthorized uploads are rejected before contacting B2 or changing KV', async t => {
    const { env, state, daily } = posterFixture();
    const requests = mockPosterStorage(t);
    for (const [options, status] of [
        [{ token: null }, 401], [{ type: 'image/gif' }, 400],
        [{ size: 10 * 1024 * 1024 + 1 }, 400], [{ size: 0 }, 400],
        [{ fileValue: 'not a file' }, 400], [{ movieName: '' }, 400],
        [{ movieName: '../normal' }, 400], [{ movieName: 'unknown' }, 404]
    ]) {
        const response = await uploadPoster(env, options);
        assert.equal(response.status, status);
        assert.equal((await response.json()).success, false);
    }
    assert.equal(requests.length, 0);
    assert.deepEqual(await readPosterFixture(env), { state, daily });
});

for (const failAt of ['b2_authorize_account', 'b2_list_buckets', 'b2_get_upload_url', '/upload']) {
    test(`B2 failure at ${failAt} leaves all URLs unchanged`, async t => {
        const { env, state, daily } = posterFixture();
        mockPosterStorage(t, { failAt, restricted: false });
        const response = await uploadPoster(env);
        assert.equal(response.status, 500);
        assert.equal((await response.json()).success, false);
        assert.deepEqual(await readPosterFixture(env), { state, daily });
    });
}

for (const failedKey of ['app_state', 'daily_data']) {
    test(`publication failure on ${failedKey} reports partial save without rollback`, async t => {
        const { env, state, daily } = posterFixture();
        const requests = mockPosterStorage(t);
        const put = env.MOVIE_STORAGE.put;
        const writes = [];
        env.MOVIE_STORAGE.put = async (key, value) => {
            writes.push(key);
            if (key === failedKey) throw new Error('KV unavailable');
            await put(key, value);
        };
        const response = await uploadPoster(env);
        const result = await response.json();
        assert.equal(response.status, 500);
        assert.equal(result.success, false);
        assert.match(result.error, /Image uploaded.*could not be fully published/);
        const stored = await readPosterFixture(env);
        assert.deepEqual(stored.daily, daily);
        if (failedKey === 'app_state') {
            assert.deepEqual(stored.state, state);
            assert.deepEqual(writes, ['app_state']);
        } else {
            assert.notEqual(stored.state.normalMoviesArray[0].posterUrl, state.normalMoviesArray[0].posterUrl);
            assert.deepEqual(writes, ['app_state', 'daily_data']);
        }
        assert.equal(requests.length, 3);
    });
}

test('missing metadata prevents upload, and a removed movie during upload is not recreated', async t => {
    const { env } = posterFixture();
    const requests = mockPosterStorage(t, { onUpload: async () => {
        const { state, daily } = await readPosterFixture(env);
        state.normalMoviesArray = [];
        daily.normalMovie = null;
        daily.coinFlip.movie1 = null;
        await env.MOVIE_STORAGE.put('app_state', JSON.stringify(state));
        await env.MOVIE_STORAGE.put('daily_data', JSON.stringify(daily));
    } });
    const missing = createEnv({ app_state: baseState() });
    assert.equal((await uploadPoster(missing)).status, 500);
    assert.equal(requests.length, 0);
    const response = await uploadPoster(env);
    assert.equal(response.status, 500);
    assert.equal((await response.json()).success, false);
    const stored = await readPosterFixture(env);
    assert.deepEqual(stored.state.normalMoviesArray, []);
    assert.equal(stored.daily.normalMovie, null);
});

test('daily data is public, uncached at HTTP level, and preserves CORS', async () => {
    const { env, daily } = posterFixture();
    const response = await worker.fetch(new Request('http://localhost/get-daily-data', {
        headers: { Origin: 'http://localhost:5500' }
    }), env);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'http://localhost:5500');
    assert.deepEqual(await response.json(), daily);
});

test('Level 2 can authoritatively rebuild daily data from state while preserving the roll', async () => {
    const state = baseState();
    state.normalMoviesArray[0] = {
        name: 'normal', archiveId: 'normal-id', archiveTitle: 'Corrected Normal',
        pointer: 2, chunks: ['normal-1-fixed.mp4', 'normal-2.mp4', 'normal-3.mp4'], titles: ['Fixed', 'Two', 'Three'], bgColor: '#123456'
    };
    state.punishmentMoviesArray[0] = {
        name: 'punishment', archiveId: 'punishment-id', archiveTitle: 'Corrected Punishment',
        pointer: 2, chunks: ['punishment-1-fixed.mp4', 'punishment-2.mp4'], titles: ['Fixed', 'Two']
    };
    state.rewardMoviesArray[0] = {
        name: 'reward', title: 'Corrected Reward', pointer: 3,
        chunks: ['intro-fixed.mp4', 'outro-fixed.mp4', 'intro-2.mp4', 'outro-2.mp4']
    };
    state.jokerlessDays = 41;
    state.jokerlessDaysOld = 40;
    const daily = {
        roll: 17, morbed: false, criticalRoll: false, result: 'normal', customField: 'preserved',
        normalMovie: { name: 'normal', archiveId: 'normal-id', pointer: 1, chunks: ['stale.mp4'], titles: ['Stale'] },
        punishmentMovie: { name: 'punishment', archiveId: 'punishment-id', pointer: 1, chunks: ['stale.mp4'], titles: ['Stale'] },
        rewardMovie: { name: 'reward', pointer: 1, chunks: ['stale-intro.mp4', 'stale-outro.mp4'] },
        jokerlessDays: 2,
        jokerlessDaysOld: 1
    };
    const env = createEnv({ app_state: state, daily_data: daily });
    const level1 = await login(env, 'level-one-test-password');
    const level2 = await login(env, 'level-two-test-password');

    const forbidden = await worker.fetch(new Request('http://localhost/refresh-daily-data', {
        method: 'POST', headers: { Authorization: `Bearer ${level1.body.token}` }
    }), env);
    assert.equal(forbidden.status, 401);

    const wrongMethod = await worker.fetch(new Request('http://localhost/refresh-daily-data', {
        headers: { Authorization: `Bearer ${level2.body.token}` }
    }), env);
    assert.equal(wrongMethod.status, 405);

    const response = await worker.fetch(new Request('http://localhost/refresh-daily-data', {
        method: 'POST', headers: { Authorization: `Bearer ${level2.body.token}` }
    }), env);
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.success, true);
    assert.equal(result.dailyData.roll, 17);
    assert.equal(result.dailyData.morbed, false);
    assert.equal(result.dailyData.criticalRoll, false);
    assert.equal('customField' in result.dailyData, false);
    assert.equal(result.dailyData.normalMovie.pointer, 2);
    assert.equal(result.dailyData.normalMovie.archiveTitle, 'Corrected Normal');
    assert.deepEqual(result.dailyData.normalMovie.chunks, state.normalMoviesArray[0].chunks);
    assert.equal(result.dailyData.punishmentMovie.pointer, 2);
    assert.equal(result.dailyData.punishmentMovie.archiveTitle, 'Corrected Punishment');
    assert.equal(result.dailyData.rewardMovie.pointer, 3);
    assert.equal(result.dailyData.rewardMovie.title, 'Corrected Reward');
    assert.equal(result.dailyData.jokerlessDays, 41);
    assert.equal(result.dailyData.jokerlessDaysOld, 40);
    const storedState = await env.MOVIE_STORAGE.get('app_state', { type: 'json' });
    assert.equal(storedState.normalMoviesArray[0].pointer, 3);
    assert.equal(storedState.punishmentMoviesArray[0].pointer, 2);
    assert.equal(storedState.rewardMoviesArray[0].pointer, 3);
    assert.deepEqual(await env.MOVIE_STORAGE.get('daily_data', { type: 'json' }), result.dailyData);
});

test('refresh replaces an exhausted daily movie with the current state queue head', async () => {
    const state = baseState();
    state.normalMoviesArray = [{ name: 'next', pointer: 1, chunks: ['next.mp4'], titles: ['Next'] }];
    const exhausted = { name: 'finished', pointer: 3, chunks: ['1.mp4', '2.mp4', '3.mp4'], titles: ['1', '2', '3'] };
    const daily = {
        roll: 12, morbed: false, criticalRoll: false, result: 'finished',
        normalMovie: exhausted,
        punishmentMovie: structuredClone(state.punishmentMoviesArray[0]),
        rewardMovie: structuredClone(state.rewardMoviesArray[0]),
        jokerlessDays: 1,
        jokerlessDaysOld: 0
    };
    const env = createEnv({ app_state: state, daily_data: daily });
    const level2 = await login(env, 'level-two-test-password');

    const response = await worker.fetch(new Request('http://localhost/refresh-daily-data', {
        method: 'POST', headers: { Authorization: `Bearer ${level2.body.token}` }
    }), env);
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(result.dailyData.normalMovie, state.normalMoviesArray[0]);
    assert.equal(result.dailyData.result, 'next');
    assert.equal(result.dailyData.roll, 12);
    assert.deepEqual((await env.MOVIE_STORAGE.get('app_state', { type: 'json' })).normalMoviesArray, []);
});

async function login(env, password) {
    const response = await worker.fetch(new Request('http://localhost/admin/login', {
        method: 'POST',
        headers: { Origin: 'http://localhost:8787', 'Content-Type': 'application/json' },
        body: JSON.stringify({ password })
    }), env);
    return { response, body: await response.json() };
}

function finishMovieFixture({ morbed = false } = {}) {
    const state = baseState();
    state.normalMoviesArray = [
        {
            name: 'running', pointer: 3,
            chunks: ['running-1.mp4', 'running-2.mp4', 'running-3.mp4', 'running-credits.mp4'],
            titles: ['Running 1', 'Running 2', 'Running 3', 'Credits'], verbs: []
        },
        {
            name: 'mock', pointer: 7,
            chunks: ['mock-1.mp4', 'mock-2.mp4'], titles: ['Mock 1', 'Mock 2'], verbs: []
        }
    ];
    const daily = {
        roll: morbed ? 1 : 12,
        morbed,
        criticalRoll: false,
        result: morbed ? 'punishment' : 'running',
        normalMovie: { ...structuredClone(state.normalMoviesArray[0]), pointer: 2 },
        punishmentMovie: structuredClone(state.punishmentMoviesArray[0]),
        rewardMovie: structuredClone(state.rewardMoviesArray[0]),
        jokerlessDays: morbed ? 0 : 5,
        jokerlessDaysOld: 4
    };
    return { state, daily, env: createEnv({ app_state: state, daily_data: daily }) };
}

async function finishMovieRequest(env, token, { method = 'GET', body } = {}) {
    return worker.fetch(new Request('http://localhost/admin/finish-active-normal-movie', {
        method,
        headers: {
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
        },
        ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {})
    }), env);
}

function finishConfirmation(preview) {
    return {
        confirmationName: preview.activeMovie.name,
        expectedCurrentName: preview.activeMovie.name,
        expectedCurrentPointer: preview.activeMovie.pointer,
        expectedNextName: preview.nextMovie.name
    };
}

test('finish-active-normal-movie requires a valid Level 2 session', async () => {
    const { env } = finishMovieFixture();
    const level1 = await login(env, 'level-one-test-password');
    const level2 = await login(env, 'level-two-test-password');

    assert.equal((await finishMovieRequest(env, null)).status, 401);
    assert.equal((await finishMovieRequest(env, level1.body.token)).status, 401);
    assert.equal((await finishMovieRequest(env, `${level2.body.token}x`)).status, 401);

    const originalNow = Date.now;
    Date.now = () => originalNow() + (13 * 60 * 60 * 1000);
    try {
        assert.equal((await finishMovieRequest(env, level2.body.token)).status, 401);
    } finally {
        Date.now = originalNow;
    }
});

test('finish-active-normal-movie preview is sanitized and describes the guarded transition', async () => {
    const { env } = finishMovieFixture();
    const level2 = await login(env, 'level-two-test-password');
    const response = await finishMovieRequest(env, level2.body.token);
    const preview = await response.json();

    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(preview.canFinish, true);
    assert.deepEqual(preview.todayMovie, { name: 'running', pointer: 2, totalChunks: 4 });
    assert.deepEqual(preview.activeMovie, { name: 'running', pointer: 3, totalChunks: 4 });
    assert.deepEqual(preview.nextMovie, { name: 'mock', pointer: 7, totalChunks: 2 });
    assert.equal(JSON.stringify(preview).includes('running-1.mp4'), false);
});

test('finish-active-normal-movie writes only app_state and preserves daily_data exactly', async () => {
    const { env } = finishMovieFixture();
    const level2 = await login(env, 'level-two-test-password');
    const preview = await (await finishMovieRequest(env, level2.body.token)).json();
    const originalDaily = await env.MOVIE_STORAGE.get('daily_data');
    const writes = [];
    const put = env.MOVIE_STORAGE.put;
    env.MOVIE_STORAGE.put = async (key, value) => { writes.push(key); await put(key, value); };

    const response = await finishMovieRequest(env, level2.body.token, {
        method: 'POST', body: finishConfirmation(preview)
    });
    const result = await response.json();
    const storedState = await env.MOVIE_STORAGE.get('app_state', { type: 'json' });

    assert.equal(response.status, 200);
    assert.deepEqual(writes, ['app_state']);
    assert.equal(await env.MOVIE_STORAGE.get('daily_data'), originalDaily);
    assert.equal(storedState.normalMoviesArray.length, 1);
    assert.equal(storedState.normalMoviesArray[0].name, 'mock');
    assert.equal(storedState.normalMoviesArray[0].pointer, 1);
    assert.deepEqual(result.removedMovie, { name: 'running', pointer: 3, totalChunks: 4 });
    assert.deepEqual(result.nextMovie, { name: 'mock', pointer: 1, totalChunks: 2 });
    assert.equal(JSON.stringify(result).includes('.mp4'), false);
});

test('finish-active-normal-movie rejects malformed, mistyped, and stale confirmations', async () => {
    const { env } = finishMovieFixture();
    const level2 = await login(env, 'level-two-test-password');
    const preview = await (await finishMovieRequest(env, level2.body.token)).json();

    assert.equal((await finishMovieRequest(env, level2.body.token, { method: 'POST', body: '{' })).status, 400);
    assert.equal((await finishMovieRequest(env, level2.body.token, {
        method: 'POST', body: { ...finishConfirmation(preview), confirmationName: 'Running' }
    })).status, 400);
    assert.equal((await finishMovieRequest(env, level2.body.token, {
        method: 'POST', body: { ...finishConfirmation(preview), expectedCurrentPointer: 4 }
    })).status, 409);

    const storedState = await env.MOVIE_STORAGE.get('app_state', { type: 'json' });
    assert.equal(storedState.normalMoviesArray[0].name, 'running');
});

test('finish-active-normal-movie rejects ineligible queue and daily states', async () => {
    for (const [name, arrange, expectedReason] of [
        ['punishment day', fixture => { fixture.daily.morbed = true; }, 'punishment day'],
        ['missing next movie', fixture => { fixture.state.normalMoviesArray.splice(1); }, 'no next normal movie'],
        ['invalid next movie', fixture => { fixture.state.normalMoviesArray[1].chunks = []; }, 'valid first chunk'],
        ['daily mismatch', fixture => { fixture.daily.normalMovie.name = 'already-finished'; }, 'already moved past']
    ]) {
        const fixture = finishMovieFixture();
        arrange(fixture);
        const env = createEnv({ app_state: fixture.state, daily_data: fixture.daily });
        const level2 = await login(env, 'level-two-test-password');
        const previewResponse = await finishMovieRequest(env, level2.body.token);
        const preview = await previewResponse.json();

        assert.equal(preview.canFinish, false, name);
        assert.match(preview.reason, new RegExp(expectedReason, 'i'), name);
        const response = await finishMovieRequest(env, level2.body.token, {
            method: 'POST',
            body: {
                confirmationName: 'running', expectedCurrentName: 'running',
                expectedCurrentPointer: 3, expectedNextName: 'mock'
            }
        });
        assert.equal(response.status, 409, name);
    }
});

test('finish-active-normal-movie cannot skip a second movie on a repeated submission', async () => {
    const { env } = finishMovieFixture();
    const level2 = await login(env, 'level-two-test-password');
    const preview = await (await finishMovieRequest(env, level2.body.token)).json();
    const confirmation = finishConfirmation(preview);

    assert.equal((await finishMovieRequest(env, level2.body.token, { method: 'POST', body: confirmation })).status, 200);
    assert.equal((await finishMovieRequest(env, level2.body.token, { method: 'POST', body: confirmation })).status, 409);
    const storedState = await env.MOVIE_STORAGE.get('app_state', { type: 'json' });
    assert.deepEqual(storedState.normalMoviesArray.map(movie => movie.name), ['mock']);
});

test('the movie after a finished active movie starts at chunk 1 on the next normal roll', async () => {
    const { env } = finishMovieFixture();
    const level2 = await login(env, 'level-two-test-password');
    const preview = await (await finishMovieRequest(env, level2.body.token)).json();
    await finishMovieRequest(env, level2.body.token, { method: 'POST', body: finishConfirmation(preview) });
    const date = getAucklandDate();
    await env.MOVIE_STORAGE.put('forced_roll', JSON.stringify({ date, roll: 12 }));

    const digest = await worker.rollTheDice(env, { useForcedRoll: true });
    const storedState = await env.MOVIE_STORAGE.get('app_state', { type: 'json' });
    assert.equal(digest.normalMovie.name, 'mock');
    assert.equal(digest.normalMovie.pointer, 1);
    assert.equal(storedState.normalMoviesArray[0].pointer, 2);
});

test('refresh after finishing publishes chunk 1 and leaves chunk 2 for the next roll', async () => {
    const { env } = finishMovieFixture();
    const level2 = await login(env, 'level-two-test-password');
    const preview = await (await finishMovieRequest(env, level2.body.token)).json();
    await finishMovieRequest(env, level2.body.token, {
        method: 'POST', body: finishConfirmation(preview)
    });

    const refreshResponse = await worker.fetch(new Request('http://localhost/refresh-daily-data', {
        method: 'POST', headers: { Authorization: `Bearer ${level2.body.token}` }
    }), env);
    const refreshed = await refreshResponse.json();
    let storedState = await env.MOVIE_STORAGE.get('app_state', { type: 'json' });

    assert.equal(refreshResponse.status, 200);
    assert.equal(refreshed.dailyData.normalMovie.name, 'mock');
    assert.equal(refreshed.dailyData.normalMovie.pointer, 1);
    assert.equal(storedState.normalMoviesArray[0].name, 'mock');
    assert.equal(storedState.normalMoviesArray[0].pointer, 2);

    const date = getAucklandDate();
    await env.MOVIE_STORAGE.put('forced_roll', JSON.stringify({ date, roll: 12 }));
    const nextDigest = await worker.rollTheDice(env, { useForcedRoll: true });
    storedState = await env.MOVIE_STORAGE.get('app_state', { type: 'json' });
    assert.equal(nextDigest.normalMovie.name, 'mock');
    assert.equal(nextDigest.normalMovie.pointer, 2);
    assert.deepEqual(storedState.normalMoviesArray, []);
});

test('a punishment roll leaves the next normal movie waiting at chunk 1', async () => {
    const { env } = finishMovieFixture();
    const level2 = await login(env, 'level-two-test-password');
    const preview = await (await finishMovieRequest(env, level2.body.token)).json();
    await finishMovieRequest(env, level2.body.token, { method: 'POST', body: finishConfirmation(preview) });
    const date = getAucklandDate();
    await env.MOVIE_STORAGE.put('forced_roll', JSON.stringify({ date, roll: 1 }));

    const digest = await worker.rollTheDice(env, { useForcedRoll: true });
    const storedState = await env.MOVIE_STORAGE.get('app_state', { type: 'json' });
    assert.equal(digest.morbed, true);
    assert.equal(storedState.normalMoviesArray[0].name, 'mock');
    assert.equal(storedState.normalMoviesArray[0].pointer, 1);
});

test('legacy remove-normal-movie is gone and cannot write state', async () => {
    const { env } = finishMovieFixture();
    const level2 = await login(env, 'level-two-test-password');
    const originalState = await env.MOVIE_STORAGE.get('app_state');
    const writes = [];
    const put = env.MOVIE_STORAGE.put;
    env.MOVIE_STORAGE.put = async (key, value) => { writes.push(key); await put(key, value); };

    const response = await worker.fetch(new Request('http://localhost/remove-normal-movie', {
        method: 'DELETE', headers: { Authorization: `Bearer ${level2.body.token}` }
    }), env);
    assert.equal(response.status, 410);
    assert.deepEqual(writes, []);
    assert.equal(await env.MOVIE_STORAGE.get('app_state'), originalState);
});

test('production CORS allows only the site and explicitly trusted development origins', async () => {
    const env = createEnv();
    env.ENVIRONMENT = 'production';

    for (const origin of [
        'https://chunkplayer.com',
        'https://www.chunkplayer.com',
        'https://chunkplayer.barnaby.tv',
        'https://quickreactor.github.io',
        'http://localhost:5500',
        'http://127.0.0.1:5500',
        'http://192.168.1.99:5500',
        'http://100.100.1.99:5500',
        'https://localhost:5500',
        'https://127.0.0.1:5500',
        'https://192.168.1.99:5500',
        'https://100.100.1.99:5500',
        'https://chipmunk-mermaid.ts.net:5500'
    ]) {
        const response = await worker.fetch(new Request('https://worker.example/get-daily-data', {
            method: 'OPTIONS',
            headers: { Origin: origin, 'Access-Control-Request-Method': 'GET' }
        }), env);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
    }

    for (const blockedOrigin of [
        'http://192.168.1.98:5500',
        'http://192.168.1.99:5000',
        'http://100.100.1.98:5500'
    ]) {
        const blockedResponse = await worker.fetch(new Request('https://worker.example/get-daily-data', {
            method: 'OPTIONS',
            headers: { Origin: blockedOrigin, 'Access-Control-Request-Method': 'GET' }
        }), env);
        assert.equal(blockedResponse.status, 403);
        assert.equal(blockedResponse.headers.get('Access-Control-Allow-Origin'), null);
    }
});

test('only a Level 2 session can inspect or schedule a forced roll', async () => {
    const env = createEnv({ app_state: baseState() });
    const level1 = await login(env, 'level-one-test-password');
    const level2 = await login(env, 'level-two-test-password');

    const forbidden = await worker.fetch(new Request('http://localhost/admin/forced-roll', {
        headers: { Authorization: `Bearer ${level1.body.token}` }
    }), env);
    assert.equal(forbidden.status, 401);

    const date = getAucklandDate();
    const scheduled = await worker.fetch(new Request('http://localhost/admin/forced-roll', {
        method: 'PUT',
        headers: { Authorization: `Bearer ${level2.body.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ date, roll: 20 })
    }), env);
    assert.equal(scheduled.status, 200);
    assert.deepEqual((await scheduled.json()).forcedRoll, { date, roll: 20 });

    const tampered = await worker.fetch(new Request('http://localhost/admin/forced-roll', {
        headers: { Authorization: `Bearer ${level2.body.token}x` }
    }), env);
    assert.equal(tampered.status, 401);

    const originalNow = Date.now;
    Date.now = () => originalNow() + (13 * 60 * 60 * 1000);
    try {
        const expired = await worker.fetch(new Request('http://localhost/admin/forced-roll', {
            headers: { Authorization: `Bearer ${level2.body.token}` }
        }), env);
        assert.equal(expired.status, 401);
    } finally {
        Date.now = originalNow;
    }
});

test('a matching scheduled roll is consumed once after daily data is saved', async () => {
    const date = getAucklandDate();
    const env = createEnv({ app_state: baseState(), forced_roll: { date, roll: 20 } });

    const digest = await worker.rollTheDice(env, { useForcedRoll: true });
    assert.equal(digest.roll, 20);
    assert.equal(digest.criticalRoll, true);
    assert.equal(await env.MOVIE_STORAGE.get('forced_roll', { type: 'json' }), null);
    assert.equal((await env.MOVIE_STORAGE.get('daily_data', { type: 'json' })).roll, 20);
});

test('test rolls leave a scheduled override untouched and graffiti submission stays public', async () => {
    const date = getAucklandDate();
    const env = createEnv({ app_state: baseState(), forced_roll: { date, roll: 1 } });

    await worker.rollTheDice(env, { useForcedRoll: false });
    assert.deepEqual(await env.MOVIE_STORAGE.get('forced_roll', { type: 'json' }), { date, roll: 1 });

    const submission = await worker.fetch(new Request('http://localhost/submit-graffiti', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'hello' })
    }), env);
    assert.equal(submission.status, 200);

    const edit = await worker.fetch(new Request('http://localhost/update-graffiti', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ index: 0, data: {} })
    }), env);
    assert.equal(edit.status, 401);
});

test('forced punishment and standard rolls use their requested values', async () => {
    const date = getAucklandDate();
    const punishmentEnv = createEnv({ app_state: baseState(), forced_roll: { date, roll: 1 } });
    const punishment = await worker.rollTheDice(punishmentEnv, { useForcedRoll: true });
    assert.equal(punishment.roll, 1);
    assert.equal(punishment.morbed, true);

    const normalEnv = createEnv({ app_state: baseState(), forced_roll: { date, roll: 12 } });
    const normal = await worker.rollTheDice(normalEnv, { useForcedRoll: true });
    assert.equal(normal.roll, 12);
    assert.equal(normal.morbed, false);
    assert.equal(normal.criticalRoll, false);
});

test('admin pointer selection snapshots the chosen chunk and advances state', async () => {
    const state = baseState();
    state.normalMoviesArray[0] = {
        name: 'normal',
        archiveId: 'fresh-normal',
        archiveTitle: 'Fresh Normal',
        pointer: 1,
        chunks: ['normal-1.mp4', 'normal-2.mp4', 'normal-3.mp4'],
        titles: ['Normal 1', 'Normal 2', 'Normal 3'],
        verbs: []
    };
    state.movieStartHistoryVersion = 1;
    state.movieStartHistory = [{
        archiveId: 'fresh-normal', workerName: 'normal', title: 'Fresh Normal', category: 'normal',
        startedOn: '2020-01-02', dateConfidence: 'confirmed'
    }];
    const env = createEnv({ app_state: state });
    const level2 = await login(env, 'level-two-test-password');

    const response = await worker.fetch(new Request('http://localhost/set-normal-pointer?value=2', {
        method: 'POST',
        headers: { Authorization: `Bearer ${level2.body.token}` }
    }), env);

    assert.equal(response.status, 200);
    const storedState = await env.MOVIE_STORAGE.get('app_state', { type: 'json' });
    assert.equal(storedState.normalMoviesArray[0].pointer, 3);
    assert.equal(storedState.movieStartHistory.find(record => record.archiveId === 'fresh-normal').startedOn, '2020-01-02');
    assert.equal((await env.MOVIE_STORAGE.get('daily_data', { type: 'json' })).normalMovie.pointer, 2);
});

test('punishment pointer selection records a missing first-start date', async () => {
    const state = baseState();
    state.punishmentMoviesArray[0] = {
        name: 'fresh-punishment-pointer', archiveId: 'fresh-punishment-pointer', archiveTitle: 'Fresh Punishment Pointer',
        pointer: 1, chunks: ['one.mp4', 'two.mp4'], titles: ['One', 'Two'], verbs: []
    };
    const env = createEnv({ app_state: state });
    const level2 = await login(env, 'level-two-test-password');
    const response = await worker.fetch(new Request('http://localhost/set-punishment-pointer?value=2', {
        method: 'POST', headers: { Authorization: `Bearer ${level2.body.token}` }
    }), env);

    assert.equal(response.status, 200);
    const storedState = await env.MOVIE_STORAGE.get('app_state', { type: 'json' });
    assert.equal(storedState.punishmentMoviesArray.length, 0);
    assert.equal(storedState.movieStartHistory.find(record => record.archiveId === 'fresh-punishment-pointer').startedOn, getAucklandDate());
    assert.equal((await env.MOVIE_STORAGE.get('daily_data', { type: 'json' })).punishmentMovie.pointer, 2);
});

test('a roll of 1 logs the played snapshot and next queue pointers', async (t) => {
    const calls = [];
    t.mock.method(console, 'log', (...args) => calls.push(args));
    const state = baseState();
    state.punishmentMoviesArray[0] = {
        name: 'peter', archiveId: 'peter-five-eight', archiveTitle: 'Peter',
        pointer: 1, chunks: ['one.mp4', 'two.mp4'], titles: ['Peter', 'Peter'], verbs: []
    };
    state.jokerlessDays = 13;
    const env = createEnv({ app_state: state, forced_roll: { date: getAucklandDate(), roll: 1 } });

    const digest = await worker.rollTheDice(env, { useForcedRoll: true });
    assert.equal(digest.roll, 1);
    assert.equal(digest.morbed, true);
    assert.equal(digest.punishmentMovie.pointer, 1);
    const stored = await env.MOVIE_STORAGE.get('app_state', { type: 'json' });
    assert.equal(stored.punishmentMoviesArray[0].pointer, 2);

    const events = calls.map(args => args[0]).filter(arg => typeof arg === 'string')
        .map(arg => { try { return JSON.parse(arg); } catch { return null; } }).filter(Boolean);
    const saved = events.find(event => event.event === 'app_state_saved');
    assert.ok(saved);
    assert.equal(saved.punishment.pointer, 2);
    const daily = events.find(event => event.event === 'daily_roll');
    assert.ok(daily);
    assert.equal(daily.snapshots.punishment, 1);
    assert.equal(daily.playedChunk, 1);
    assert.equal(daily.next.punishment.pointer, 2);
    assert.equal(daily.newMovieStart.archiveId, 'peter-five-eight');
    assert.equal(daily.chunkiverseDispatched, 0);
});

test('report-punishment logs the played snapshot and next punishment pointer', async (t) => {
    const calls = [];
    t.mock.method(console, 'log', (...args) => calls.push(args));
    const state = baseState();
    state.punishmentMoviesArray[0] = {
        name: 'fresh-punishment-report', archiveId: 'fresh-punishment-report', archiveTitle: 'Fresh Punishment Report',
        pointer: 1, chunks: ['one.mp4', 'two.mp4'], titles: ['One', 'Two'], verbs: []
    };
    const env = createEnv({ app_state: state });
    const level1 = await login(env, 'level-one-test-password');

    const response = await worker.fetch(new Request('http://localhost/report-punishment', {
        method: 'POST', headers: { Authorization: `Bearer ${level1.body.token}` }
    }), env);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).pointer, 1);
    assert.equal((await env.MOVIE_STORAGE.get('app_state', { type: 'json' })).punishmentMoviesArray[0].pointer, 2);
    assert.equal((await env.MOVIE_STORAGE.get('daily_data', { type: 'json' })).punishmentMovie.pointer, 1);

    const events = calls.map(args => args[0]).filter(arg => typeof arg === 'string')
        .map(arg => { try { return JSON.parse(arg); } catch { return null; } }).filter(Boolean);
    const reported = events.find(event => event.event === 'punishment_reported');
    assert.ok(reported);
    assert.equal(reported.snapshotPointer, 1);
    assert.equal(reported.next.pointer, 2);
    assert.equal(reported.chunkiverseDispatched, 0);
});

test('chunkiverse dispatch only processes records passed as newly started', async () => {
    const seed = createChunkiverseSeed();
    const oldRecord = { archiveId: 'old-pending', workerName: 'old-pending', title: 'Old Pending', category: 'punishment', startedOn: '2026-01-01', dateConfidence: 'confirmed' };
    const newRecord = { archiveId: 'new-pending', workerName: 'new-pending', title: 'New Pending', category: 'punishment', startedOn: '2026-12-15', dateConfidence: 'confirmed' };
    const sourceFor = archiveId => ({ archiveId, archiveTitle: archiveId, category: 'punishment', tmdbId: 123, tmdbMediaType: 'movie' });
    const env = createEnv({
        chunkiverse_state: seed,
        'chunkiverse_source:old-pending': sourceFor('old-pending'),
        'chunkiverse_source:new-pending': sourceFor('new-pending')
    });
    env.CHUNKIVERSE_AUTOMATION_ENABLED = 'true';
    const created = [];
    env.CHUNKIVERSE_WORKFLOW = {
        async create(options) {
            created.push(options);
            return { id: options.id };
        }
    };
    const appState = { movieStartHistory: [oldRecord, newRecord] };

    const dispatched = await dispatchPendingChunkiverseStarts(env, appState, [newRecord]);
    assert.equal(dispatched.length, 1);
    assert.equal(created.length, 1);
    assert.deepEqual(created[0].params.starts.map(start => start.archiveId), ['new-pending']);

    created.length = 0;
    const all = await dispatchPendingChunkiverseStarts(env, appState);
    assert.equal(all.length, 2);
    assert.deepEqual(created.flatMap(options => options.params.starts.map(start => start.archiveId)).sort(), ['new-pending', 'old-pending']);
});

test('public movie history is backfilled, sanitized, uncached, and preserves corrections', async () => {
    const state = baseState();
    state.movieStartHistory = [
        { archiveId: 'unfrosted', workerName: 'legacy-name', title: 'Corrected title', category: 'normal', startedOn: '2024-05-08', dateConfidence: 'confirmed', secret: 'omit me' },
        { archiveId: 'reward', workerName: 'reward', title: 'Reward', category: 'reward', startedOn: '2026-01-08', dateConfidence: 'confirmed' }
    ];
    const env = createEnv({ app_state: state });
    const response = await worker.fetch(new Request('http://localhost/movie-start-history', {
        headers: { Origin: 'http://localhost:5500' }
    }), env);
    const payload = await response.json();

    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'http://localhost:5500');
    assert.equal(payload.schemaVersion, 1);
    assert.equal(payload.records.length, 40);
    assert.equal(payload.records.some(record => record.category === 'reward'), false);
    assert.deepEqual(payload.records.find(record => record.archiveId === 'unfrosted'), {
        archiveId: 'unfrosted', workerName: 'legacy-name', title: 'Corrected title', tmdbId: 844185,
        tmdbMediaType: 'movie', category: 'normal',
        startedOn: '2024-05-08', dateConfidence: 'confirmed'
    });
    assert.equal((await worker.fetch(new Request('http://localhost/movie-start-history', { method: 'POST' }), env)).status, 405);
});

test('movie history uses source metadata to repair an existing chunk title', async () => {
    const state = baseState();
    state.movieStartHistory = [{
        archiveId: 'war', workerName: 'war', title: 'Beginning of the Boredom', category: 'normal',
        startedOn: '2026-09-24', dateConfidence: 'confirmed'
    }];
    const env = createEnv({
        app_state: state,
        'chunkiverse_source:war': {
            archiveId: 'war', archiveTitle: 'War of the Worlds', tmdbId: 999,
            tmdbMediaType: 'movie'
        }
    });
    const payload = await (await worker.fetch(new Request('http://localhost/movie-start-history'), env)).json();
    assert.deepEqual(payload.records.find(record => record.archiveId === 'war'), {
        archiveId: 'war', workerName: 'war', title: 'War of the Worlds', tmdbId: 999,
        tmdbMediaType: 'movie', category: 'normal', startedOn: '2026-09-24', dateConfidence: 'confirmed'
    });
});

test('normal and critical rolls record only the first selected normal start', async () => {
    for (const roll of [12, 20]) {
        const state = baseState();
        state.normalMoviesArray[0] = {
            name: `fresh-normal-${roll}`, archiveId: `fresh-normal-${roll}`, archiveTitle: `Fresh Normal ${roll}`,
            tmdbId: 12345, tmdbMediaType: 'movie',
            pointer: 1, chunks: ['one.mp4', 'two.mp4'], titles: ['One', 'Two'], verbs: []
        };
        state.punishmentMoviesArray[0] = {
            name: `fresh-punishment-${roll}`, archiveId: `fresh-punishment-${roll}`, archiveTitle: `Fresh Punishment ${roll}`,
            pointer: 1, chunks: ['one.mp4', 'two.mp4'], titles: ['One', 'Two'], verbs: []
        };
        const date = getAucklandDate();
        const env = createEnv({ app_state: state, forced_roll: { date, roll } });
        await worker.rollTheDice(env, { useForcedRoll: true });
        let stored = await env.MOVIE_STORAGE.get('app_state', { type: 'json' });
        assert.equal(stored.movieStartHistory.filter(record => record.archiveId === `fresh-normal-${roll}`).length, 1);
        assert.equal(stored.movieStartHistory.find(record => record.archiveId === `fresh-normal-${roll}`).tmdbId, 12345);
        assert.equal(stored.movieStartHistory.some(record => record.archiveId === `fresh-punishment-${roll}`), false);

        await env.MOVIE_STORAGE.put('forced_roll', JSON.stringify({ date, roll }));
        await worker.rollTheDice(env, { useForcedRoll: true });
        stored = await env.MOVIE_STORAGE.get('app_state', { type: 'json' });
        assert.equal(stored.movieStartHistory.filter(record => record.archiveId === `fresh-normal-${roll}`).length, 1);
    }
});

test('punishment rolls and manual punishment reports record only punishment starts', async () => {
    const date = getAucklandDate();
    const rollState = baseState();
    rollState.normalMoviesArray[0] = {
        name: 'unselected-normal', archiveId: 'unselected-normal', archiveTitle: 'Unselected Normal',
        pointer: 1, chunks: ['normal.mp4'], titles: ['Normal'], verbs: []
    };
    rollState.punishmentMoviesArray[0] = {
        name: 'fresh-punishment-roll', archiveId: 'fresh-punishment-roll', archiveTitle: 'Fresh Punishment Roll',
        pointer: 1, chunks: ['punishment.mp4'], titles: ['Punishment'], verbs: []
    };
    const rollEnv = createEnv({ app_state: rollState, forced_roll: { date, roll: 1 } });
    await worker.rollTheDice(rollEnv, { useForcedRoll: true });
    const rolledState = await rollEnv.MOVIE_STORAGE.get('app_state', { type: 'json' });
    assert.equal(rolledState.movieStartHistory.some(record => record.archiveId === 'fresh-punishment-roll'), true);
    assert.equal(rolledState.movieStartHistory.some(record => record.archiveId === 'unselected-normal'), false);

    const reportState = baseState();
    reportState.punishmentMoviesArray[0] = {
        name: 'fresh-punishment-report', archiveId: 'fresh-punishment-report', archiveTitle: 'Fresh Punishment Report',
        pointer: 1, chunks: ['one.mp4', 'two.mp4'], titles: ['One', 'Two'], verbs: []
    };
    const reportEnv = createEnv({ app_state: reportState });
    const level1 = await login(reportEnv, 'level-one-test-password');
    for (const path of ['/self-morb', '/report-punishment']) {
        const response = await worker.fetch(new Request(`http://localhost${path}`, {
            method: 'POST', headers: { Authorization: `Bearer ${level1.body.token}` }
        }), reportEnv);
        assert.equal(response.status, 200);
    }
    const reportedState = await reportEnv.MOVIE_STORAGE.get('app_state', { type: 'json' });
    assert.equal(reportedState.movieStartHistory.filter(record => record.archiveId === 'fresh-punishment-report').length, 1);
});

test('movie queue additions require stable archive metadata while legacy queue entries still play', async () => {
    const env = createEnv({ app_state: baseState() });
    const level2 = await login(env, 'level-two-test-password');
    const headers = { Authorization: `Bearer ${level2.body.token}`, 'Content-Type': 'application/json' };
    const baseMovie = { name: 'queued', chunks: ['queued.mp4'], titles: ['Queued'] };

    const missingMetadata = await worker.fetch(new Request('http://localhost/add-normal-movie', {
        method: 'POST', headers, body: JSON.stringify(baseMovie)
    }), env);
    assert.equal(missingMetadata.status, 400);

    const tmdbStyleId = await worker.fetch(new Request('http://localhost/add-normal-movie', {
        method: 'POST', headers, body: JSON.stringify({
            ...baseMovie,
            archiveId: 'movie-1154538',
            archiveTitle: 'Nirvanna the Band the Show the Movie',
            tmdbId: 1154538,
            tmdbMediaType: 'movie'
        })
    }), env);
    assert.equal(tmdbStyleId.status, 400);
    assert.match(await tmdbStyleId.text(), /bare TMDB id/);

    const validMovie = {
        ...baseMovie,
        archiveId: 'queued-movie',
        archiveTitle: 'Queued Movie',
        tmdbId: 12345,
        tmdbMediaType: 'movie'
    };
    const added = await worker.fetch(new Request('http://localhost/add-normal-movie', {
        method: 'POST', headers, body: JSON.stringify(validMovie)
    }), env);
    assert.equal(added.status, 200);
    const state = await env.MOVIE_STORAGE.get('app_state', { type: 'json' });
    assert.deepEqual(state.normalMoviesArray.at(-1), { ...validMovie, pointer: 1 });
    assert.deepEqual(await env.MOVIE_STORAGE.get('chunkiverse_source:queued-movie', { type: 'json' }), {
        archiveId: 'queued-movie',
        archiveTitle: 'Queued Movie',
        title: 'Queued Movie',
        name: 'queued',
        category: 'normal',
        tmdbId: 12345,
        tmdbMediaType: 'movie',
        posterUrl: null,
        startedOn: null,
        dateConfidence: 'confirmed',
        chooser: null
    });
});

test('Level 2 history corrections validate and upsert without later seed replacement', async () => {
    const env = createEnv({ app_state: baseState() });
    const level1 = await login(env, 'level-one-test-password');
    const level2 = await login(env, 'level-two-test-password');
    const correction = {
        archiveId: 'mockbuster', workerName: 'mock', title: 'Mockbuster', category: 'normal',
        startedOn: '2026-08-11', dateConfidence: 'confirmed'
    };

    const forbidden = await worker.fetch(new Request('http://localhost/admin/movie-start-history', {
        method: 'PUT', headers: { Authorization: `Bearer ${level1.body.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(correction)
    }), env);
    assert.equal(forbidden.status, 401);

    const invalid = await worker.fetch(new Request('http://localhost/admin/movie-start-history', {
        method: 'PUT', headers: { Authorization: `Bearer ${level2.body.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...correction, startedOn: '2026-02-31' })
    }), env);
    assert.equal(invalid.status, 400);

    const updated = await worker.fetch(new Request('http://localhost/admin/movie-start-history', {
        method: 'PUT', headers: { Authorization: `Bearer ${level2.body.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(correction)
    }), env);
    assert.equal(updated.status, 200);
    const publicHistory = await (await worker.fetch(new Request('http://localhost/movie-start-history'), env)).json();
    assert.deepEqual(publicHistory.records.find(record => record.archiveId === 'mockbuster'), correction);
    assert.equal(publicHistory.records.length, 40);
});

test('public Chunkiverse state falls back to the generated migration seed', async () => {
    const env = createEnv();
    const response = await worker.fetch(new Request('http://localhost/chunkiverse-state'), env);
    const state = await response.json();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(state.schemaVersion, 1);
    assert.equal(Object.keys(state.moviesById).length, 44);
    assert.equal(state.moviesById['peter-five-eight'].punishmentStartDate, '2026-10-21');
    assert.equal(state.chooserRotation.next, 'tom');
});

function preparedFixture(archiveId = 'movie-999') {
    return {
        schemaVersion: 1, archiveId, archiveTitle: 'Test Film', category: 'normal',
        tmdbId: 999, tmdbMediaType: 'movie', posterUrl: null,
        tmdb: { id: 999, mediaType: 'movie', title: 'Test Film', originalTitle: 'Test Film',
            releaseDate: '2026-01-02', releaseYear: 2026, runtime: 100, genres: ['Comedy'],
            overview: 'A test synopsis.', posterPath: null, posterUrl: null,
            sourceUrl: 'https://www.themoviedb.org/movie/999', collection: null,
            productionCompanies: [], producers: [], people: [] },
        triviaSources: [{ text: 'A verified fact.', sources: [{ label: 'Source', url: 'https://example.com/fact' }] }],
        themes: [{ id: 'theme-testing-fate', label: 'Testing fate', reason: 'A meaningful shared theme.',
            sources: [{ label: 'Source', url: 'https://example.com/theme' }] }],
        connections: []
    };
}

test('authenticated preparation upload is private, idempotent, and can enrich an existing basic card', async () => {
    const state = createChunkiverseSeed();
    const source = { archiveId: 'movie-999', archiveTitle: 'Test Film', category: 'normal', tmdbId: 999, tmdbMediaType: 'movie' };
    const env = createEnv({ chunkiverse_state: state, 'chunkiverse_source:movie-999': source });
    const unauthenticated = await worker.fetch(new Request('http://localhost/admin/chunkiverse/preparation-context'), env);
    assert.equal(unauthenticated.status, 401);
    const level2 = await login(env, 'level-two-test-password');
    const headers = { Authorization: `Bearer ${level2.body.token}`, 'Content-Type': 'application/json' };
    const snapshot = await (await worker.fetch(new Request('http://localhost/admin/chunkiverse/preparation-context', { headers }), env)).json();
    assert.equal(snapshot.movies.some(movie => movie.archiveId === 'movie-999'), false);
    const contextualTheme = snapshot.movies.flatMap(movie => movie.themes || []).find(theme => theme.reason);
    assert.ok(contextualTheme, 'theme matching context should include an existing movie-specific reason');
    assert.ok(contextualTheme.archiveTitle);
    const body = JSON.stringify({ ...preparedFixture(), contextRevision: snapshot.revision, preparedDigest: snapshot.preparedDigest });
    const upload = await worker.fetch(new Request('http://localhost/admin/chunkiverse/prepared', { method: 'POST', headers, body }), env);
    assert.equal(upload.status, 200);
    const result = await upload.json();
    assert.equal(result.changed, true);
    assert.equal(await env.MOVIE_STORAGE.get('chunkiverse_state'), JSON.stringify(state));
    assert.equal((await env.MOVIE_STORAGE.get('chunkiverse_prepared:movie-999', { type: 'json' })).contentHash, result.contentHash);
    const repeated = await worker.fetch(new Request('http://localhost/admin/chunkiverse/prepared', { method: 'POST', headers, body }), env);
    assert.equal((await repeated.json()).changed, false);

    state.moviesById['movie-999'] = { id: 'movie-999', title: 'Test Film', category: 'normal',
        tmdbId: 999, tmdbMediaType: 'movie', tmdb: preparedFixture().tmdb, enrichmentStatus: 'pending' };
    await env.MOVIE_STORAGE.put('chunkiverse_state', JSON.stringify(state));
    const late = await worker.fetch(new Request('http://localhost/admin/chunkiverse/prepared', { method: 'POST', headers, body }), env);
    assert.equal((await late.json()).published, true);
    const published = await env.MOVIE_STORAGE.get('chunkiverse_state', { type: 'json' });
    assert.deepEqual(published.moviesById['movie-999'].trivia, ['A verified fact.']);
    assert.equal(published.moviesById['movie-999'].chunkiversePreparationHash, result.contentHash);
});

test('Level 2 dry run creates an isolated Workflow job without changing published state', async () => {
    const seed = createChunkiverseSeed();
    const env = createEnv({ chunkiverse_state: seed });
    const created = [];
    env.CHUNKIVERSE_WORKFLOW = {
        async create(options) {
            created.push(options);
            return { id: options.id };
        }
    };
    const level2 = await login(env, 'level-two-test-password');
    const response = await worker.fetch(new Request('http://localhost/chunkiverse/dry-run', {
        method: 'POST',
        headers: { Authorization: `Bearer ${level2.body.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
            category: 'normal',
            title: 'Test Film',
            tmdbId: 999,
            tmdbMediaType: 'movie',
            startDate: '2026-09-23'
        })
    }), env);
    const result = await response.json();
    assert.equal(response.status, 202);
    assert.equal(result.success, true);
    assert.equal(created.length, 1);
    assert.equal(created[0].params.mode, 'dry-run');
    assert.equal(created[0].params.starts[0].archiveId, 'movie-999');
    assert.equal(await env.MOVIE_STORAGE.get('chunkiverse_state'), JSON.stringify(seed));
    const job = await env.MOVIE_STORAGE.get(`chunkiverse_job:dry-run:${result.jobId}`, { type: 'json' });
    assert.equal(job.status, 'queued');
});

test('dry-run Workflow activates locally prepared data and previews it without publishing', async t => {
    const baseline = {
        schemaVersion: 1,
        revision: 3,
        updatedAt: '2026-09-22T00:00:00.000Z',
        chooserRotation: { order: ['barnaby', 'robert', 'tom'], next: 'tom', ledger: [] },
        chooserByMovie: {},
        timelineEvents: [],
        moviesById: {
            existing: {
                id: 'existing', title: 'Existing', category: 'normal', releaseYear: 2000,
                tmdbId: 1, tmdbMediaType: 'movie',
                tmdb: { people: [{ tmdbId: 77, name: 'Shared Actor', profilePath: '/actor.jpg', roles: ['Cast — Existing'] }], collection: null }
            }
        },
        confirmedConnectionsById: {},
        themeRegistry: {},
        connectionImages: {}
    };
    const jobId = 'dry-test';
    const jobKey = `chunkiverse_job:dry-run:${jobId}`;
    const start = {
        archiveId: 'movie-999', archiveTitle: 'Test Film', title: 'Test Film', name: 'test-film',
        category: 'normal', tmdbId: 999, tmdbMediaType: 'movie', posterUrl: null,
        startedOn: '2026-09-23', dateConfidence: 'confirmed', chooser: null
    };
    const bundle = {
        schemaVersion: 1, archiveId: 'movie-999', archiveTitle: 'Test Film', category: 'normal',
        tmdbId: 999, tmdbMediaType: 'movie', posterUrl: null, contentHash: 'prepared-hash',
        tmdb: {
            id: 999, mediaType: 'movie', title: 'Test Film', originalTitle: 'Test Film',
            releaseDate: '2026-01-02', releaseYear: 2026, runtime: 100, genres: ['Comedy'],
            overview: 'A test synopsis.', posterPath: '/poster.jpg', posterUrl: 'https://image.tmdb.org/t/p/w500/poster.jpg',
            sourceUrl: 'https://www.themoviedb.org/movie/999', collection: null, productionCompanies: [],
            producers: ['Metadata Producer'], people: [
                { tmdbId: 77, name: 'Shared Actor', profilePath: '/actor.jpg', roles: ['Cast — Tester'] },
                { tmdbId: 88, name: 'Test Director', profilePath: null, roles: ['Director'] }
            ]
        },
        triviaSources: [{ text: 'A verified test fact.', sources: [{ label: 'Source', url: 'https://source.example/fact' }] }],
        themes: [{ id: 'theme-testing-fate', label: 'Testing fate', reason: 'The story is driven by tests.',
            sources: [{ label: 'Source', url: 'https://source.example/theme' }] }],
        connections: [{ id: 'tmdb-person-77', label: 'Shared Actor', type: 'person', targetMovieId: 'existing',
            tmdbId: 77, source: 'https://www.themoviedb.org/person/77',
            roleByMovie: { 'movie-999': ['Cast — Tester'], existing: ['Cast — Existing'] } }]
    };
    const env = createEnv({
        chunkiverse_state: baseline,
        'chunkiverse_prepared:movie-999': bundle,
        [jobKey]: { schemaVersion: 1, jobId, jobKey, mode: 'dry-run', status: 'queued', input: { starts: [start] } }
    });
    env.CHUNKIVERSE_RETRY_SECRET = 'retry-secret-long-enough-for-tests';
    env.PUBLIC_WORKER_URL = 'https://worker.example';
    env.CHUNKIVERSE_ARCHIVE_URL = 'https://site.example/archive.html';
    env.CHUNKIVERSE_EMAIL_FROM = 'chunkiverse@example.com';
    env.CHUNKIVERSE_EMAIL_TO = 'owner@example.com';
    const sent = [];
    env.EMAIL = { async send(message) { sent.push(message); return { messageId: 'email-1' }; } };
    t.mock.method(globalThis, 'fetch', async url => { throw new Error(`Unexpected external request: ${url}`); });
    const steps = [];
    const step = {
        async do(name, config, callback) {
            steps.push(name);
            const work = typeof config === 'function' ? config : callback;
            return work();
        }
    };

    const result = await runChunkiverseWorkflow(env, { jobId, jobKey, mode: 'dry-run', starts: [start] }, step);
    assert.equal(result.status, 'completed');
    assert.equal(result.committed, false);
    assert.equal(await env.MOVIE_STORAGE.get('chunkiverse_state'), JSON.stringify(baseline));
    const job = await env.MOVIE_STORAGE.get(jobKey, { type: 'json' });
    assert.equal(job.status, 'completed');
    assert.equal(job.currentStage, 'done');
    assert.equal(job.previewReady, undefined);
    assert.equal(job.candidateState.moviesById['movie-999'].trivia[0], 'A verified test fact.');
    assert.deepEqual(job.candidateState.moviesById['movie-999'].producers, ['Metadata Producer']);
    assert.equal(job.candidateState.confirmedConnectionsById['tmdb-person-999'], undefined);
    assert.deepEqual(job.candidateState.confirmedConnectionsById['tmdb-person-77'].movies, ['existing', 'movie-999']);
    assert.equal(job.candidateState.themeRegistry['theme-testing-fate'].status, 'candidate');
    assert.match(job.result.previewUrl, /^https:\/\/site\.example\/archive\.html\?/);
    assert.equal(sent.length, 1);
    assert.match(sent[0].subject, /^\[DRY RUN\]/);
    assert.deepEqual(steps, [
        'load published Chunkiverse state',
        'hydrate legacy TMDB metadata',
        'load prepared movies or fetch basic TMDB records',
        'load published preparation records',
        'calculate candidate state and connections',
        'save isolated dry-run preview',
        'create signed report links',
        'save final job report',
        'send completion email',
        'record notification result'
    ]);
});

test('same-day normal and punishment starts share one candidate commit and connection', async t => {
    const baseline = {
        schemaVersion: 1, revision: 7, updatedAt: '2026-09-22T00:00:00.000Z',
        chooserRotation: { order: ['barnaby', 'robert', 'tom'], next: 'tom', ledger: [] },
        chooserByMovie: {}, timelineEvents: [], moviesById: {},
        confirmedConnectionsById: {}, themeRegistry: {}, connectionImages: {}
    };
    const normal = { ...preparedFixture('movie-999'), contentHash: 'normal-hash', researchPending: true,
        triviaSources: [], themes: [],
        tmdb: { ...preparedFixture().tmdb, people: [{ tmdbId: 77, name: 'Shared Actor', roles: ['Cast — Lead'] }] } };
    const punishment = { ...preparedFixture('movie-998'), category: 'punishment', tmdbId: 998,
        archiveTitle: 'Punishment Film', contentHash: 'punishment-hash', researchPending: true,
        tmdb: { ...preparedFixture().tmdb, id: 998, title: 'Punishment Film',
            people: [{ tmdbId: 77, name: 'Shared Actor', roles: ['Cast — Guest'] }] },
        triviaSources: [], themes: [],
        connections: [{ id: 'tmdb-person-77', label: 'Shared Actor', type: 'person', targetMovieId: 'movie-999',
            tmdbId: 77, roleByMovie: { 'movie-998': ['Cast — Guest'], 'movie-999': ['Cast — Lead'] } }] };
    const jobId = 'same-day-test';
    const jobKey = `chunkiverse_job:dry-run:${jobId}`;
    const starts = [normal, punishment].map(bundle => ({ archiveId: bundle.archiveId,
        archiveTitle: bundle.archiveTitle, category: bundle.category, tmdbId: bundle.tmdbId,
        tmdbMediaType: 'movie', startedOn: '2026-09-23', dateConfidence: 'confirmed' }));
    const env = createEnv({ chunkiverse_state: baseline,
        'chunkiverse_prepared:movie-999': normal, 'chunkiverse_prepared:movie-998': punishment,
        [jobKey]: { jobId, jobKey, mode: 'dry-run', status: 'queued', input: { starts } } });
    t.mock.method(globalThis, 'fetch', async url => { throw new Error(`Unexpected external request: ${url}`); });
    const step = { async do(name, config, callback) { return (typeof config === 'function' ? config : callback)(); } };
    const result = await runChunkiverseWorkflow(env, { jobId, jobKey, mode: 'dry-run', starts }, step);
    const job = await env.MOVIE_STORAGE.get(jobKey, { type: 'json' });
    assert.equal(result.status, 'partial');
    assert.equal(result.committed, false);
    assert.deepEqual(job.result.diff.addedMovies.sort(), ['movie-998', 'movie-999']);
    assert.deepEqual(job.candidateState.confirmedConnectionsById['tmdb-person-77'].movies, ['movie-998', 'movie-999']);
    assert.equal(job.candidateState.chooserRotation.next, 'barnaby');
    assert.equal(job.candidateState.moviesById['movie-998'].enrichmentStatus, 'pending');
    assert.equal(await env.MOVIE_STORAGE.get('chunkiverse_state'), JSON.stringify(baseline));
});

test('a terminal Workflow exception becomes a saved failed job instead of a silent running job', async () => {
    const jobId = 'fatal-test';
    const jobKey = `chunkiverse_job:dry-run:${jobId}`;
    const env = createEnv({
        [jobKey]: { schemaVersion: 1, jobId, jobKey, mode: 'dry-run', status: 'running', currentStage: 'load' }
    });
    env.CHUNKIVERSE_RETRY_SECRET = 'retry-secret-long-enough-for-tests';
    env.PUBLIC_WORKER_URL = 'https://worker.example';
    const result = await runChunkiverseWorkflow(env, { jobId, jobKey, mode: 'dry-run', starts: [] }, {
        async do() { throw new Error('Injected terminal failure'); }
    });
    assert.equal(result.status, 'failed');
    const job = await env.MOVIE_STORAGE.get(jobKey, { type: 'json' });
    assert.equal(job.status, 'failed');
    assert.equal(job.currentStage, 'done');
    assert.equal(job.result.issues[0].message, 'Injected terminal failure');
    assert.match(job.result.retryUrl, /^https:\/\/worker\.example\/chunkiverse\/retry\?/);
    assert.equal(job.email.skipped, true);
});

test('TMDB failure creates no dry-run candidate or preview and commits nothing', async t => {
    const seed = createChunkiverseSeed();
    const jobId = 'tmdb-failure-test';
    const jobKey = `chunkiverse_job:dry-run:${jobId}`;
    const start = {
        archiveId: 'movie-999999999', archiveTitle: 'Missing', title: 'Missing', name: 'missing',
        category: 'normal', tmdbId: 999999999, tmdbMediaType: 'movie', posterUrl: null,
        startedOn: '2026-09-23', dateConfidence: 'confirmed', chooser: 'tom'
    };
    const env = createEnv({ chunkiverse_state: seed, [jobKey]: { jobId, jobKey, mode: 'dry-run', status: 'queued' } });
    env.TMDB_READ_ACCESS_TOKEN = 'tmdb-test-token';
    env.CHUNKIVERSE_RETRY_SECRET = 'retry-secret-long-enough-for-tests';
    t.mock.method(globalThis, 'fetch', async () => new Response('Not found', { status: 404 }));
    const step = { async do(name, config, callback) { return (typeof config === 'function' ? config : callback)(); } };
    const result = await runChunkiverseWorkflow(env, { jobId, jobKey, mode: 'dry-run', starts: [start] }, step);
    const job = await env.MOVIE_STORAGE.get(jobKey, { type: 'json' });
    assert.equal(result.status, 'failed');
    assert.equal(result.committed, false);
    assert.equal(job.candidateState, undefined);
    assert.equal(job.result.previewUrl, null);
    assert.deepEqual(job.result.failedMovieIds, ['movie-999999999']);
    assert.equal(await env.MOVIE_STORAGE.get('chunkiverse_state'), JSON.stringify(seed));
});
