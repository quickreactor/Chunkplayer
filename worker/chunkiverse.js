import CHUNKIVERSE_SEED from './chunkiverse-seed.json' with { type: 'json' };

export const CHUNKIVERSE_STATE_KEY = 'chunkiverse_state';
export const CHUNKIVERSE_SCHEMA_VERSION = 1;
const SOURCE_PREFIX = 'chunkiverse_source:';
const PREPARED_PREFIX = 'chunkiverse_prepared:';
const JOB_PREFIX = 'chunkiverse_job:';
const RETRY_USED_PREFIX = 'chunkiverse_retry_used:';
const DRY_RUN_TTL_SECONDS = 7 * 24 * 60 * 60;
const PRODUCTION_JOB_TTL_SECONDS = 90 * 24 * 60 * 60;
const TMDB_IMAGE_BASE = 'https://image.tmdb.org/t/p';
const CHOOSER_ORDER = ['barnaby', 'robert', 'tom'];
const ALLOWED_CATEGORIES = new Set(['normal', 'punishment']);
const ALLOWED_MEDIA_TYPES = new Set(['movie', 'tv']);
const textEncoder = new TextEncoder();

export function createChunkiverseSeed() {
    return structuredClone(CHUNKIVERSE_SEED);
}

export async function getChunkiversePublicState(env) {
    const state = await readChunkiverseState(env);
    return state;
}

export async function getChunkiverseSource(env, archiveId) {
    return env.MOVIE_STORAGE.get(`${SOURCE_PREFIX}${archiveId}`, { type: 'json' });
}

export async function saveChunkiverseSource(env, movie, category) {
    if (!ALLOWED_CATEGORIES.has(category)) return null;
    const source = normalizeSource({
        archiveId: movie.archiveId,
        archiveTitle: movie.archiveTitle,
        title: movie.archiveTitle,
        name: movie.name,
        category,
        tmdbId: movie.tmdbId,
        tmdbMediaType: movie.tmdbMediaType,
        posterUrl: movie.posterUrl || movie.poster || null,
        createdAt: new Date().toISOString()
    });
    await env.MOVIE_STORAGE.put(`${SOURCE_PREFIX}${source.archiveId}`, JSON.stringify(source));
    return source;
}

export async function getChunkiversePreparationContext(request, env, corsHeaders) {
    if (request.method !== 'GET') return new Response('GET required', { status: 405, headers: corsHeaders });
    const state = await readChunkiverseState(env);
    const prepared = await listPreparedBundles(env);
    const movies = Object.values(state.moviesById || {}).map(movie => ({
        archiveId: movie.id,
        title: movie.title,
        category: movie.category,
        tmdbId: movie.tmdbId || null,
        tmdbMediaType: movie.tmdbMediaType || null,
        tmdb: movie.tmdb || null,
        themes: Object.values(state.themeRegistry || {}).filter(theme => theme.movies?.includes(movie.id))
            .map(theme => ({
                id: theme.id,
                label: theme.label,
                reason: (theme.roleByMovie?.[movie.id] || []).join('; '),
                archiveTitle: movie.title
            }))
    }));
    for (const bundle of prepared) {
        if (movies.some(movie => movie.archiveId === bundle.archiveId)) continue;
        movies.push({
            archiveId: bundle.archiveId,
            title: bundle.archiveTitle,
            category: bundle.category,
            tmdbId: bundle.tmdbId,
            tmdbMediaType: bundle.tmdbMediaType,
            tmdb: bundle.tmdb,
            themes: bundle.themes.map(theme => ({ id: theme.id, label: theme.label,
                reason: theme.reason, archiveTitle: bundle.archiveTitle }))
        });
    }
    return Response.json({
        revision: state.revision || 0,
        preparedDigest: preparedDigest(prepared),
        movies,
        confirmedConnections: Object.values(state.confirmedConnectionsById || {}).map(connection => ({
            id: connection.id, label: connection.label, type: connection.type,
            tmdbId: connection.tmdbId || null, movies: connection.movies || []
        }))
    }, { headers: { ...corsHeaders, 'Cache-Control': 'no-store' } });
}

export async function uploadChunkiversePreparation(request, env, corsHeaders) {
    if (request.method !== 'POST') return new Response('POST required', { status: 405, headers: corsHeaders });
    let input;
    try { input = await request.json(); }
    catch { return jsonError('A JSON preparation record is required.', 400, corsHeaders); }
    let bundle;
    try { bundle = normalizePreparedBundle(input); }
    catch (error) { return jsonError(errorMessage(error), 400, corsHeaders); }
    const source = await env.MOVIE_STORAGE.get(`${SOURCE_PREFIX}${bundle.archiveId}`, { type: 'json' });
    const state = await readChunkiverseState(env);
    const published = state.moviesById?.[bundle.archiveId];
    if (!source && !published) return jsonError('Upload the movie to the player before preparing Chunkiverse.', 409, corsHeaders);
    const identity = source || published;
    if (Number(identity.tmdbId) !== bundle.tmdbId || identity.tmdbMediaType !== bundle.tmdbMediaType
        || identity.category !== bundle.category) {
        return jsonError('The prepared TMDB identity does not match the queued movie.', 409, corsHeaders);
    }
    bundle.contentHash = await sha256Hex(JSON.stringify(bundle));
    const prepared = await listPreparedBundles(env);
    const prior = prepared.find(item => item.archiveId === bundle.archiveId);
    if (prior?.contentHash === bundle.contentHash) {
        if (published && published.chunkiversePreparationHash !== bundle.contentHash) {
            await applyLatePreparation(env, bundle);
        }
        return Response.json({ success: true, changed: false, published: Boolean(published), contentHash: bundle.contentHash }, { headers: corsHeaders });
    }
    if (input.contextRevision !== state.revision || input.preparedDigest !== preparedDigest(prepared)) {
        return jsonError('Chunkiverse changed during preparation. Refresh connections and preview again.', 409, corsHeaders);
    }
    await env.MOVIE_STORAGE.put(`${PREPARED_PREFIX}${bundle.archiveId}`, JSON.stringify(bundle));
    if (published) await applyLatePreparation(env, bundle);
    return Response.json({ success: true, changed: true, published: Boolean(published), contentHash: bundle.contentHash }, { headers: corsHeaders });
}

async function listPreparedBundles(env) {
    const bundles = [];
    let cursor;
    do {
        const page = await env.MOVIE_STORAGE.list({ prefix: PREPARED_PREFIX, ...(cursor ? { cursor } : {}) });
        const values = await Promise.all(page.keys.map(key => env.MOVIE_STORAGE.get(key.name, { type: 'json' })));
        bundles.push(...values.filter(value => value?.schemaVersion === 1));
        cursor = page.list_complete ? null : page.cursor;
    } while (cursor);
    return bundles.sort((left, right) => left.archiveId.localeCompare(right.archiveId));
}

function preparedDigest(prepared) {
    return prepared.map(bundle => `${bundle.archiveId}:${bundle.contentHash}`).sort().join('|');
}

function normalizePreparedBundle(input) {
    if (!input || input.schemaVersion !== 1) throw new Error('Unsupported preparation schema version.');
    const source = normalizeSource(input);
    const tmdb = input.tmdb;
    if (!tmdb || Number(tmdb.id) !== source.tmdbId || tmdb.mediaType !== source.tmdbMediaType
        || !Array.isArray(tmdb.people) || !Array.isArray(tmdb.genres)) {
        throw new Error('A normalized TMDB record matching the queued identity is required.');
    }
    const sources = value => {
        if (!Array.isArray(value) || value.length < 1 || value.length > 5) throw new Error('Each verified item needs 1–5 citations.');
        return value.map(item => {
            const url = typeof item === 'string' ? item : item?.url;
            if (typeof url !== 'string' || !/^https:\/\//i.test(url)) throw new Error('Citation URLs must use HTTPS.');
            return { label: String(item?.label || new URL(url).hostname).slice(0, 100), url };
        });
    };
    const triviaSources = (input.triviaSources || []).map(item => ({
        text: String(item.text || '').trim().slice(0, 500), sources: sources(item.sources)
    })).filter(item => item.text);
    const themes = (input.themes || []).map(item => ({
        id: String(item.id || '').trim(), label: String(item.label || '').trim().slice(0, 120),
        reason: String(item.reason || '').trim().slice(0, 500), sources: sources(item.sources)
    }));
    const connections = (input.connections || []).map(item => ({
        id: String(item.id || '').trim(), label: String(item.label || '').trim().slice(0, 150),
        type: String(item.type || '').trim(), targetMovieId: String(item.targetMovieId || '').trim(),
        tmdbId: item.tmdbId == null ? null : Number(item.tmdbId),
        tmdbCollectionId: item.tmdbCollectionId == null ? null : Number(item.tmdbCollectionId),
        portrait: typeof item.portrait === 'string' ? item.portrait : null,
        source: typeof item.source === 'string' ? item.source : null,
        roleByMovie: item.roleByMovie || {}
    }));
    if (triviaSources.length > 3 || themes.length > 8 || connections.length > 150) throw new Error('Preparation record exceeds item limits.');
    for (const theme of themes) {
        if (!/^theme-[a-z0-9-]+$/.test(theme.id) || !theme.label || !theme.reason) throw new Error('Invalid verified theme.');
    }
    for (const connection of connections) {
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(connection.id)
            || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(connection.targetMovieId)
            || connection.targetMovieId === source.archiveId || !['person', 'source'].includes(connection.type)
            || !connection.label || !Array.isArray(connection.roleByMovie[source.archiveId])
            || !Array.isArray(connection.roleByMovie[connection.targetMovieId])
            || (connection.type === 'person' && (!Number.isInteger(connection.tmdbId) || connection.tmdbId < 1))
            || (connection.type === 'source' && (!Number.isInteger(connection.tmdbCollectionId) || connection.tmdbCollectionId < 1))) {
            throw new Error('Invalid proposed connection.');
        }
    }
    return {
        schemaVersion: 1,
        archiveId: source.archiveId,
        archiveTitle: source.archiveTitle,
        category: source.category,
        tmdbId: source.tmdbId,
        tmdbMediaType: source.tmdbMediaType,
        posterUrl: source.posterUrl,
        tmdb,
        researchPending: input.researchPending === true,
        triviaSources,
        themes,
        connections
    };
}

async function sha256Hex(value) {
    const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(value));
    return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function dispatchPendingChunkiverseStarts(env, appState, onlyRecords = null) {
    if (String(env.CHUNKIVERSE_AUTOMATION_ENABLED).toLowerCase() !== 'true' || !env.CHUNKIVERSE_WORKFLOW) {
        return [];
    }
    const state = await readChunkiverseState(env);
    const records = Array.isArray(appState?.movieStartHistory) ? appState.movieStartHistory : [];
    const pending = records.filter(record => ALLOWED_CATEGORIES.has(record.category)
        && !state.moviesById?.[record.archiveId]
        && (!onlyRecords || onlyRecords.some(only => only
            && only.archiveId === record.archiveId
            && only.category === record.category
            && only.startedOn === record.startedOn)));
    const grouped = new Map();
    for (const record of pending) {
        if (!grouped.has(record.startedOn)) grouped.set(record.startedOn, []);
        grouped.get(record.startedOn).push(record);
    }

    const dispatched = [];
    for (const [startedOn, sameDayRecords] of grouped) {
        const starts = [];
        for (const record of sameDayRecords) {
            const source = await env.MOVIE_STORAGE.get(`${SOURCE_PREFIX}${record.archiveId}`, { type: 'json' });
            if (!source) {
                await storeUndispatchableJob(env, record, 'No Chunkiverse source record was saved when this movie entered the queue.');
                continue;
            }
            starts.push({ ...source, startedOn: record.startedOn, dateConfidence: record.dateConfidence || 'confirmed' });
        }
        if (!starts.length) continue;
        dispatched.push(await createWorkflowJob(env, { mode: 'production', starts, requestedAt: new Date().toISOString(), startedOn }));
    }
    return dispatched;
}

export async function handleChunkiverseDryRun(request, env, corsHeaders) {
    if (request.method !== 'POST') return new Response('POST required', { status: 405, headers: corsHeaders });
    let input;
    try {
        input = await request.json();
    } catch {
        return jsonError('A JSON dry-run request is required.', 400, corsHeaders);
    }
    try {
        const source = normalizeSource({
            ...input,
            archiveId: input.archiveId || `${input.tmdbMediaType}-${Number(input.tmdbId)}`,
            archiveTitle: input.archiveTitle || input.title,
            name: input.name || input.archiveId || `${input.tmdbMediaType}-${Number(input.tmdbId)}`,
            startedOn: input.startDate || input.startedOn,
            dateConfidence: 'confirmed'
        }, { requireStartDate: true, allowChooser: true });
        const job = await createWorkflowJob(env, {
            mode: 'dry-run',
            starts: [source],
            requestedAt: new Date().toISOString()
        });
        return Response.json({ success: true, jobId: job.jobId, status: job.status }, {
            status: 202,
            headers: { ...corsHeaders, 'Cache-Control': 'no-store' }
        });
    } catch (error) {
        return jsonError(errorMessage(error), 400, corsHeaders);
    }
}

export async function handleChunkiverseJobStatus(request, env, corsHeaders, jobId) {
    if (request.method !== 'GET') return new Response('GET required', { status: 405, headers: corsHeaders });
    const located = await findJob(env, jobId);
    if (!located) return jsonError('Chunkiverse job not found.', 404, corsHeaders);
    return Response.json(sanitizeJob(located.job), {
        headers: { ...corsHeaders, 'Cache-Control': 'no-store' }
    });
}

export async function handleChunkiverseMigration(request, env, corsHeaders) {
    if (request.method !== 'POST') return new Response('POST required', { status: 405, headers: corsHeaders });
    let input = {};
    try {
        input = await request.json();
    } catch {
        // An empty body uses the safe defaults.
    }
    const existing = await env.MOVIE_STORAGE.get(CHUNKIVERSE_STATE_KEY, { type: 'json' });
    if (existing && input.force !== true) {
        return Response.json({ success: true, migrated: false, reason: 'chunkiverse_state already exists', revision: existing.revision }, { headers: corsHeaders });
    }
    const seed = createChunkiverseSeed();
    seed.updatedAt = new Date().toISOString();
    await env.MOVIE_STORAGE.put(CHUNKIVERSE_STATE_KEY, JSON.stringify(seed));
    let job = null;
    if (input.hydrate !== false && env.CHUNKIVERSE_WORKFLOW) {
        job = await createWorkflowJob(env, { mode: 'migration', starts: [], requestedAt: new Date().toISOString() });
    }
    return Response.json({ success: true, migrated: true, movieCount: Object.keys(seed.moviesById).length, jobId: job?.jobId || null }, {
        status: job ? 202 : 200,
        headers: corsHeaders
    });
}

export async function handleChunkiversePreview(request, env, corsHeaders) {
    if (request.method !== 'GET') return new Response('GET required', { status: 405, headers: corsHeaders });
    const url = new URL(request.url);
    const jobId = url.searchParams.get('jobId');
    const token = url.searchParams.get('token');
    const verified = await verifySignedToken(token, env.CHUNKIVERSE_RETRY_SECRET, 'preview');
    if (!verified || verified.jobId !== jobId) return jsonError('This preview link is invalid or expired.', 401, corsHeaders);
    const located = await findJob(env, jobId);
    if (!located?.job?.candidateState || located.job.mode !== 'dry-run') {
        return jsonError('Dry-run preview is not ready.', 404, corsHeaders);
    }
    return Response.json(located.job.candidateState, {
        headers: { ...corsHeaders, 'Cache-Control': 'private, no-store' }
    });
}

export async function handleChunkiverseRetryConfirmation(request, env, corsHeaders) {
    if (request.method !== 'GET') return new Response('GET required', { status: 405, headers: corsHeaders });
    const token = new URL(request.url).searchParams.get('token');
    const verified = await verifySignedToken(token, env.CHUNKIVERSE_RETRY_SECRET, 'retry');
    if (!verified) return new Response('This retry link is invalid or expired.', { status: 401, headers: corsHeaders });
    const safeToken = escapeHtml(token);
    return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Retry Chunkiverse job</title><style>body{font:18px system-ui;max-width:42rem;margin:4rem auto;padding:0 1rem;background:#080a18;color:#f3f5ff}button{font:inherit;padding:.7rem 1rem;border:0;border-radius:.5rem;background:#68e5ff;color:#071018;font-weight:700}</style><h1>Retry Chunkiverse job?</h1><p>This resumes the saved job from its first incomplete stage. Nothing happens until you press the button.</p><form method="post" action="/chunkiverse/retry"><input type="hidden" name="token" value="${safeToken}"><button type="submit">Resume job</button></form></html>`, {
        headers: { ...corsHeaders, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }
    });
}

export async function handleChunkiverseRetrySubmission(request, env, corsHeaders) {
    if (request.method !== 'POST') return new Response('POST required', { status: 405, headers: corsHeaders });
    let token;
    const contentType = request.headers.get('Content-Type') || '';
    try {
        if (contentType.includes('application/json')) ({ token } = await request.json());
        else token = (await request.formData()).get('token');
    } catch {
        return jsonError('A retry token is required.', 400, corsHeaders);
    }
    const verified = await verifySignedToken(token, env.CHUNKIVERSE_RETRY_SECRET, 'retry');
    if (!verified) return jsonError('This retry link is invalid or expired.', 401, corsHeaders);
    if (await env.MOVIE_STORAGE.get(`${RETRY_USED_PREFIX}${verified.nonce}`)) {
        return jsonError('This retry link has already been used.', 409, corsHeaders);
    }
    const original = await env.MOVIE_STORAGE.get(verified.jobKey, { type: 'json' });
    if (!original) return jsonError('The saved job is no longer available.', 404, corsHeaders);
    const job = await createWorkflowJob(env, {
        mode: original.mode,
        starts: original.input?.starts || [],
        requestedAt: new Date().toISOString(),
        retryOf: original.jobId
    }, `retry-${verified.nonce}`);
    await env.MOVIE_STORAGE.put(`${RETRY_USED_PREFIX}${verified.nonce}`, '1', { expirationTtl: DRY_RUN_TTL_SECONDS });
    if (contentType.includes('application/json')) {
        return Response.json({ success: true, jobId: job.jobId }, { status: 202, headers: corsHeaders });
    }
    return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Chunkiverse retry started</title><style>body{font:18px system-ui;max-width:42rem;margin:4rem auto;padding:0 1rem;background:#080a18;color:#f3f5ff}</style><h1>Retry started</h1><p>Job <code>${escapeHtml(job.jobId)}</code> is running. You will receive a summary email when it finishes.</p></html>`, {
        status: 202,
        headers: { ...corsHeaders, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }
    });
}

export async function runChunkiverseWorkflow(env, payload, step) {
    try {
        return await executeChunkiverseWorkflow(env, payload, step);
    } catch (error) {
        return recordTerminalWorkflowFailure(env, payload, error);
    }
}

async function executeChunkiverseWorkflow(env, payload, step) {
    const { jobKey, jobId, mode, starts } = payload;
    const stage = async (name, work, config = undefined) => {
        const callback = async () => {
        await updateJob(env, jobKey, { status: 'running', currentStage: name, updatedAt: new Date().toISOString() });
        return work();
        };
        return config ? step.do(name, config, callback) : step.do(name, callback);
    };

    const baseline = await stage('load published Chunkiverse state', () => readChunkiverseState(env));
    const hydrated = await stage('hydrate legacy TMDB metadata', () => hydrateLegacyMovies(env, baseline), {
        retries: { limit: 2, delay: '10 seconds', backoff: 'exponential' }, timeout: '5 minutes'
    });
    const core = await stage('load prepared movies or fetch basic TMDB records', () => fetchIncomingMovies(env, starts), {
        retries: { limit: 2, delay: '10 seconds', backoff: 'exponential' }, timeout: '3 minutes'
    });
    const publishedBundles = await stage('load published preparation records', () => loadPublishedBundles(env, hydrated.state, core.preparedById));
    const assembled = await stage('calculate candidate state and connections', async () => {
        return assembleCandidateState(hydrated.state, starts, core, publishedBundles);
    });
    const publication = await stage(mode === 'dry-run' ? 'save isolated dry-run preview' : 'publish Chunkiverse state', async () => {
        const hasCoreFailure = starts.length > 0 && core.errors.length > 0;
        if (mode !== 'dry-run' && !hasCoreFailure) {
            await env.MOVIE_STORAGE.put(CHUNKIVERSE_STATE_KEY, JSON.stringify(assembled.state));
        }
        return { committed: mode !== 'dry-run' && !hasCoreFailure, hasCoreFailure };
    });

    const issues = [...hydrated.errors, ...core.errors, ...core.issues];
    const status = publication.hasCoreFailure ? 'failed' : issues.length ? 'partial' : 'completed';
    const tokens = await stage('create signed report links', async () => createJobLinks(env, {
        jobId,
        jobKey,
        mode,
        status,
        previewEnabled: mode === 'dry-run' && !publication.hasCoreFailure
    }));
    const finalJob = {
        status,
        currentStage: 'notification',
        completedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        result: {
            committed: publication.committed,
            processedMovieIds: core.movies.map(movie => movie.id),
            failedMovieIds: core.errors.map(error => error.archiveId).filter(Boolean),
            enrichmentPending: core.issues.length > 0,
            diff: assembled.diff,
            issues,
            modelAttempts: [],
            previewUrl: tokens.previewUrl,
            retryUrl: tokens.retryUrl
        },
        ...(mode === 'dry-run' && !publication.hasCoreFailure ? { candidateState: assembled.state } : {})
    };
    await stage('save final job report', () => updateJob(env, jobKey, finalJob));
    const email = await stage('send completion email', async () => {
        try {
            return await sendJobEmail(env, { ...finalJob, jobId, mode });
        } catch (error) {
            return { sent: false, error: errorMessage(error) };
        }
    }, { retries: { limit: 2, delay: '30 seconds', backoff: 'exponential' }, timeout: '2 minutes' });
    await stage('record notification result', () => updateJob(env, jobKey, { status, email, currentStage: 'done' }));
    return { jobId, status, committed: publication.committed, diff: assembled.diff, email };
}

async function recordTerminalWorkflowFailure(env, payload, error) {
    const message = errorMessage(error);
    const links = await createJobLinks(env, {
        jobId: payload.jobId,
        jobKey: payload.jobKey,
        mode: payload.mode,
        status: 'failed'
    }).catch(() => ({ previewUrl: null, retryUrl: null }));
    const failedJob = {
        status: 'failed',
        currentStage: 'notification',
        completedAt: new Date().toISOString(),
        result: {
            committed: false,
            processedMovieIds: [],
            failedMovieIds: (payload.starts || []).map(start => start.archiveId).filter(Boolean),
            enrichmentPending: false,
            diff: {},
            issues: [{ stage: 'workflow', message }],
            modelAttempts: [],
            previewUrl: links.previewUrl,
            retryUrl: links.retryUrl
        }
    };
    await updateJob(env, payload.jobKey, failedJob);
    let email;
    try {
        email = await sendJobEmail(env, { ...failedJob, jobId: payload.jobId, mode: payload.mode });
    } catch (emailError) {
        email = { sent: false, error: errorMessage(emailError) };
    }
    await updateJob(env, payload.jobKey, { email, currentStage: 'done' });
    return { jobId: payload.jobId, status: 'failed', committed: false, error: message, email };
}

async function createWorkflowJob(env, input, requestedWorkflowId = null) {
    if (!env.CHUNKIVERSE_WORKFLOW) throw new Error('The CHUNKIVERSE_WORKFLOW binding is not configured.');
    const jobId = requestedWorkflowId || crypto.randomUUID();
    const jobKey = `${JOB_PREFIX}${input.mode === 'dry-run' ? 'dry-run:' : ''}${jobId}`;
    const job = {
        schemaVersion: 1,
        jobId,
        jobKey,
        mode: input.mode,
        status: 'queued',
        currentStage: 'queued',
        createdAt: input.requestedAt || new Date().toISOString(),
        updatedAt: input.requestedAt || new Date().toISOString(),
        retryOf: input.retryOf || null,
        input: { starts: input.starts || [] }
    };
    await putJob(env, jobKey, job);
    try {
        const instance = await env.CHUNKIVERSE_WORKFLOW.create({
            id: `chunkiverse-${jobId}`.slice(0, 100),
            params: { jobId, jobKey, mode: input.mode, starts: input.starts || [] }
        });
        job.workflowInstanceId = instance.id;
        await putJob(env, jobKey, job);
        return job;
    } catch (error) {
        job.status = 'failed';
        job.currentStage = 'dispatch';
        job.errors = [{ stage: 'dispatch', message: errorMessage(error) }];
        await putJob(env, jobKey, job);
        throw error;
    }
}

async function storeUndispatchableJob(env, record, message) {
    const jobId = `missing-source-${record.category}-${record.archiveId}`;
    const jobKey = `${JOB_PREFIX}${jobId}`;
    await putJob(env, jobKey, {
        schemaVersion: 1,
        jobId,
        jobKey,
        mode: 'production',
        status: 'failed',
        currentStage: 'dispatch',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        input: { starts: [record] },
        errors: [{ stage: 'dispatch', message }]
    });
}

async function readChunkiverseState(env) {
    const stored = await env.MOVIE_STORAGE.get(CHUNKIVERSE_STATE_KEY, { type: 'json' });
    if (stored?.schemaVersion === CHUNKIVERSE_SCHEMA_VERSION && stored.moviesById) return stored;
    return createChunkiverseSeed();
}

async function hydrateLegacyMovies(env, baseline) {
    const state = structuredClone(baseline);
    const candidates = Object.values(state.moviesById || {}).filter(movie => movie.tmdbId && movie.tmdbMediaType && !movie.tmdb?.people);
    const errors = [];
    for (let index = 0; index < candidates.length; index += 5) {
        const batch = candidates.slice(index, index + 5);
        const results = await Promise.all(batch.map(async movie => {
            try {
                return { movie, normalized: await fetchTmdbNormalized(env, movie.tmdbMediaType, movie.tmdbId) };
            } catch (error) {
                return { movie, error };
            }
        }));
        for (const result of results) {
            if (result.error) {
                errors.push({ stage: 'legacy-tmdb', archiveId: result.movie.id, message: errorMessage(result.error) });
                continue;
            }
            state.moviesById[result.movie.id] = mergeTmdbIntoArchiveMovie(result.movie, result.normalized);
        }
    }
    return { state, errors, hydratedCount: candidates.length - errors.length };
}

async function fetchIncomingMovies(env, starts) {
    const movies = [];
    const errors = [];
    const issues = [];
    const preparedById = {};
    for (const source of starts) {
        try {
            const prepared = await env.MOVIE_STORAGE.get(`${PREPARED_PREFIX}${source.archiveId}`, { type: 'json' });
            const validPreparation = prepared?.schemaVersion === 1
                && Number(prepared.tmdbId) === Number(source.tmdbId)
                && prepared.tmdbMediaType === source.tmdbMediaType
                && prepared.category === source.category;
            const normalized = validPreparation ? prepared.tmdb : await fetchTmdbNormalized(env, source.tmdbMediaType, source.tmdbId);
            if (validPreparation) {
                preparedById[source.archiveId] = prepared;
                if (prepared.researchPending) issues.push({ stage: 'research', archiveId: source.archiveId,
                    message: 'Chunkify research is pending; TMDB metadata and deterministic connections are available.' });
            }
            else issues.push({ stage: 'preparation', archiveId: source.archiveId, message: 'No matching Chunkify preparation was uploaded; a basic TMDB card was published.' });
            movies.push(buildArchiveMovie(source, normalized));
        } catch (error) {
            errors.push({ stage: 'tmdb', archiveId: source.archiveId, message: errorMessage(error) });
        }
    }
    return { movies, errors, issues, preparedById };
}

async function loadPublishedBundles(env, state, incoming = {}) {
    const ids = Object.keys(state.moviesById || {});
    const values = await Promise.all(ids.map(id => env.MOVIE_STORAGE.get(`${PREPARED_PREFIX}${id}`, { type: 'json' })));
    return Object.fromEntries([
        ...ids.map((id, index) => [id, values[index]]).filter(([, bundle]) => bundle?.schemaVersion === 1),
        ...Object.entries(incoming)
    ]);
}

async function fetchTmdbNormalized(env, mediaType, tmdbId) {
    if (!env.TMDB_READ_ACCESS_TOKEN) throw new Error('TMDB_READ_ACCESS_TOKEN is not configured.');
    if (!ALLOWED_MEDIA_TYPES.has(mediaType) || !Number.isInteger(Number(tmdbId))) throw new Error('A valid TMDB media type and ID are required.');
    const url = `https://api.themoviedb.org/3/${mediaType}/${Number(tmdbId)}?append_to_response=credits,images&include_image_language=en,null`;
    const response = await fetch(url, {
        headers: { accept: 'application/json', Authorization: `Bearer ${env.TMDB_READ_ACCESS_TOKEN}` }
    });
    if (!response.ok) throw new Error(`TMDB ${mediaType}/${tmdbId} failed with ${response.status}.`);
    const data = await response.json();
    const title = mediaType === 'tv' ? data.name : data.title;
    const releaseDate = mediaType === 'tv' ? data.first_air_date : data.release_date;
    const crew = Array.isArray(data.credits?.crew) ? data.credits.crew : [];
    const cast = (Array.isArray(data.credits?.cast) ? data.credits.cast : []).slice(0, 10);
    const producers = [...new Set(crew
        .filter(person => ['producer', 'executive producer'].includes(String(person.job || '').toLowerCase()))
        .map(person => person.name)
        .filter(Boolean))];
    const people = [
        ...cast.map(person => ({
            tmdbId: person.id,
            name: person.name,
            profilePath: person.profile_path || null,
            roles: [`Cast${person.character ? ` — ${person.character}` : ''}`]
        })),
        ...crew.filter(isEligibleCrew).map(person => ({
            tmdbId: person.id,
            name: person.name,
            profilePath: person.profile_path || null,
            roles: [canonicalCrewRole(person)]
        }))
    ];
    return {
        id: Number(data.id),
        mediaType,
        title,
        originalTitle: mediaType === 'tv' ? data.original_name : data.original_title,
        releaseDate: releaseDate || null,
        releaseYear: releaseDate ? Number(releaseDate.slice(0, 4)) : null,
        runtime: mediaType === 'tv' ? data.episode_run_time?.[0] || null : data.runtime || null,
        genres: (data.genres || []).map(genre => genre.name),
        overview: data.overview || '',
        posterPath: data.poster_path || null,
        posterUrl: data.poster_path ? `${TMDB_IMAGE_BASE}/w500${data.poster_path}` : null,
        sourceUrl: `https://www.themoviedb.org/${mediaType}/${data.id}`,
        collection: data.belongs_to_collection ? {
            id: data.belongs_to_collection.id,
            name: data.belongs_to_collection.name,
            posterPath: data.belongs_to_collection.poster_path || null
        } : null,
        productionCompanies: (data.production_companies || []).map(company => ({ id: company.id, name: company.name })),
        producers,
        people: mergePeople(people)
    };
}

function isEligibleCrew(person) {
    const key = `${person.department || ''}|${person.job || ''}`.toLowerCase();
    return key === 'directing|director'
        || ['writing|screenplay', 'writing|story', 'writing|writer'].includes(key)
        || ['sound|original music composer', 'sound|music'].includes(key)
        || ['camera|director of photography', 'camera|cinematography'].includes(key)
        || key === 'editing|editor'
        || key === 'art|production design';
}

function canonicalCrewRole(person) {
    const key = `${person.department || ''}|${person.job || ''}`.toLowerCase();
    const roles = {
        'directing|director': 'Director',
        'writing|screenplay': 'Screenplay',
        'writing|story': 'Story',
        'writing|writer': 'Writer',
        'sound|original music composer': 'Composer',
        'sound|music': 'Composer',
        'camera|director of photography': 'Cinematographer',
        'camera|cinematography': 'Cinematographer',
        'editing|editor': 'Editor',
        'art|production design': 'Production Designer'
    };
    return roles[key] || person.job;
}

function mergePeople(people) {
    const byId = new Map();
    for (const person of people) {
        if (!Number.isInteger(Number(person.tmdbId))) continue;
        const existing = byId.get(person.tmdbId) || { ...person, roles: [] };
        existing.roles = [...new Set([...existing.roles, ...person.roles])];
        if (!existing.profilePath && person.profilePath) existing.profilePath = person.profilePath;
        byId.set(person.tmdbId, existing);
    }
    return [...byId.values()];
}

function mergeTmdbIntoArchiveMovie(movie, tmdb) {
    return {
        ...movie,
        releaseYear: movie.releaseYear || tmdb.releaseYear,
        runtime: movie.runtime || tmdb.runtime,
        genres: movie.genres?.length ? movie.genres : tmdb.genres,
        synopsis: movie.synopsis || tmdb.overview,
        poster: movie.poster || tmdb.posterUrl,
        tmdbId: tmdb.id,
        tmdbMediaType: tmdb.mediaType,
        tmdb,
        metadataStatus: 'tmdb-hydrated'
    };
}

function buildArchiveMovie(source, tmdb) {
    const directors = peopleWithRole(tmdb.people, 'Director');
    const writers = tmdb.people.filter(person => person.roles.some(role => ['Screenplay', 'Story', 'Writer'].includes(role))).map(person => person.name);
    const cast = tmdb.people.filter(person => person.roles.some(role => role.startsWith('Cast'))).map(person => person.name);
    return {
        id: source.archiveId,
        title: source.archiveTitle || tmdb.title,
        alternateTitles: tmdb.originalTitle && tmdb.originalTitle !== tmdb.title ? [tmdb.originalTitle] : [],
        type: tmdb.mediaType === 'tv' ? 'television' : 'film',
        releaseYear: tmdb.releaseYear,
        watchedDate: source.category === 'normal' ? source.startedOn : null,
        punishmentStartDate: source.category === 'punishment' ? source.startedOn : null,
        dateConfidence: source.dateConfidence || 'confirmed',
        category: source.category,
        chunkCount: null,
        runtime: tmdb.runtime,
        genres: tmdb.genres,
        poster: source.posterUrl || tmdb.posterUrl,
        directors,
        producers: tmdb.producers,
        writers: [...new Set(writers)],
        cast: [...new Set(cast)],
        connectionCredits: tmdb.people.flatMap(person => person.roles.map(role => ({ name: person.name, role }))),
        synopsis: tmdb.overview,
        trivia: [],
        sources: [{ label: 'TMDB', url: tmdb.sourceUrl }],
        tmdbId: tmdb.id,
        tmdbMediaType: tmdb.mediaType,
        tmdb,
        metadataStatus: 'tmdb-hydrated',
        enrichmentStatus: 'pending'
    };
}

function peopleWithRole(people, role) {
    return people.filter(person => person.roles.includes(role)).map(person => person.name);
}

function assembleCandidateState(baseline, starts, core, publishedBundles) {
    const state = structuredClone(baseline);
    state.moviesById ||= {};
    state.chooserByMovie ||= {};
    state.themeRegistry ||= {};
    state.confirmedConnectionsById ||= {};
    const startById = new Map(starts.map(start => [start.archiveId, start]));

    for (const movie of core.movies) {
        const source = startById.get(movie.id);
        const prepared = core.preparedById[movie.id];
        if (prepared) {
            applyPreparedEnrichment(movie, state, prepared);
            movie.chunkiversePreparationHash = prepared.contentHash;
        }
        else movie.enrichmentStatus = 'pending';
        state.moviesById[movie.id] = { ...(state.moviesById[movie.id] || {}), ...movie };
        if (movie.category === 'normal') applyChooser(state, movie, source?.chooser);
    }
    state.confirmedConnectionsById = activatePreparedConnections(state, publishedBundles);
    state.revision = Number(state.revision || 0) + 1;
    state.updatedAt = new Date().toISOString();
    return { state, diff: diffStates(baseline, state) };
}

function applyPreparedEnrichment(movie, state, prepared) {
    movie.triviaSources = prepared.triviaSources.map(item => structuredClone(item));
    movie.trivia = movie.triviaSources.map(item => item.text);
    movie.sources = dedupeSources([
        { label: 'TMDB', url: movie.tmdb.sourceUrl },
        ...movie.triviaSources.flatMap(item => item.sources)
    ]);
    movie.enrichmentStatus = prepared.researchPending ? 'pending' : 'enriched';
    for (const proposal of prepared.themes) {
        const theme = state.themeRegistry[proposal.id] || {
            id: proposal.id, label: proposal.label, type: 'theme', movies: [],
            roleByMovie: {}, citationsByMovie: {}, source: 'chunkify-derived'
        };
        if (theme.source === 'chunkify-verified') theme.source = 'chunkify-derived';
        if (!theme.movies.includes(movie.id)) theme.movies.push(movie.id);
        theme.movies.sort();
        theme.roleByMovie[movie.id] = [proposal.reason];
        theme.citationsByMovie[movie.id] = proposal.sources;
        theme.status = theme.movies.length > 1 ? 'confirmed' : 'candidate';
        state.themeRegistry[proposal.id] = theme;
    }
}

function removePreparedThemeMembership(state, movieId) {
    for (const [id, theme] of Object.entries(state.themeRegistry || {})) {
        if (!['chunkify-derived', 'chunkify-verified'].includes(theme.source) || !theme.movies?.includes(movieId)) continue;
        theme.movies = theme.movies.filter(id => id !== movieId);
        delete theme.roleByMovie?.[movieId];
        delete theme.citationsByMovie?.[movieId];
        if (!theme.movies.length) delete state.themeRegistry[id];
        else theme.status = theme.movies.length > 1 ? 'confirmed' : 'candidate';
    }
}

function activatePreparedConnections(state, bundlesById) {
    const published = new Set(Object.keys(state.moviesById || {}));
    const connections = new Map(Object.values(state.confirmedConnectionsById || {})
        .filter(item => item.sourceType !== 'chunkify-prepared')
        .map(item => [item.id, structuredClone(item)]));
    for (const bundle of Object.values(bundlesById || {})) {
        if (!published.has(bundle.archiveId)) continue;
        for (const proposal of bundle.connections || []) {
            if (!published.has(proposal.targetMovieId)) continue;
            const existing = connections.get(proposal.id) || {};
            const movies = [...new Set([...(existing.movies || []), bundle.archiveId, proposal.targetMovieId])].sort();
            const roleByMovie = { ...(existing.roleByMovie || {}) };
            for (const id of [bundle.archiveId, proposal.targetMovieId]) {
                roleByMovie[id] = [...new Set([...(roleByMovie[id] || []), ...(proposal.roleByMovie[id] || [])])];
            }
            connections.set(proposal.id, {
                ...existing,
                id: proposal.id,
                label: existing.label || proposal.label,
                type: existing.type || proposal.type,
                tmdbId: existing.tmdbId || proposal.tmdbId || undefined,
                tmdbCollectionId: existing.tmdbCollectionId || proposal.tmdbCollectionId || undefined,
                portrait: existing.portrait || proposal.portrait,
                source: existing.source || proposal.source,
                sourceType: existing.sourceType || 'chunkify-prepared',
                movies,
                roleByMovie
            });
        }
    }
    return Object.fromEntries(connections);
}

async function applyLatePreparation(env, prepared) {
    const state = await readChunkiverseState(env);
    const movie = state.moviesById?.[prepared.archiveId];
    if (!movie) return;
    removePreparedThemeMembership(state, movie.id);
    movie.tmdb = prepared.tmdb;
    movie.tmdbId = prepared.tmdbId;
    movie.tmdbMediaType = prepared.tmdbMediaType;
    movie.chunkiversePreparationHash = prepared.contentHash;
    movie.metadataStatus = 'tmdb-hydrated';
    applyPreparedEnrichment(movie, state, prepared);
    const bundles = await loadPublishedBundles(env, state, { [prepared.archiveId]: prepared });
    state.confirmedConnectionsById = activatePreparedConnections(state, bundles);
    state.revision = Number(state.revision || 0) + 1;
    state.updatedAt = new Date().toISOString();
    await env.MOVIE_STORAGE.put(CHUNKIVERSE_STATE_KEY, JSON.stringify(state));
}

function applyChooser(state, movie, requestedChooser) {
    const order = state.chooserRotation?.order || CHOOSER_ORDER;
    const chooser = order.includes(String(requestedChooser).toLowerCase())
        ? String(requestedChooser).toLowerCase()
        : state.chooserRotation?.next || order[0];
    state.chooserByMovie[movie.id] = chooser;
    state.chooserRotation ||= { order, next: order[0], ledger: [] };
    state.chooserRotation.ledger ||= [];
    if (!state.chooserRotation.ledger.some(entry => entry.movieId === movie.id)) {
        state.chooserRotation.ledger.push({ movieId: movie.id, chooser, startedOn: movie.watchedDate });
    }
    state.chooserRotation.next = order[(order.indexOf(chooser) + 1) % order.length];
}

function diffStates(before, after) {
    const beforeMovies = before.moviesById || {};
    const afterMovies = after.moviesById || {};
    const beforeConnections = before.confirmedConnectionsById || {};
    const afterConnections = after.confirmedConnectionsById || {};
    const beforeThemes = before.themeRegistry || {};
    const afterThemes = after.themeRegistry || {};
    return {
        beforeRevision: before.revision || 0,
        afterRevision: after.revision || 0,
        addedMovies: Object.keys(afterMovies).filter(id => !beforeMovies[id]),
        updatedMovies: Object.keys(afterMovies).filter(id => beforeMovies[id] && JSON.stringify(beforeMovies[id]) !== JSON.stringify(afterMovies[id])),
        addedConnections: Object.keys(afterConnections).filter(id => !beforeConnections[id]),
        updatedConnections: Object.keys(afterConnections).filter(id => beforeConnections[id] && JSON.stringify(beforeConnections[id]) !== JSON.stringify(afterConnections[id])),
        confirmedThemes: Object.keys(afterThemes).filter(id => afterThemes[id].status === 'confirmed' && beforeThemes[id]?.status !== 'confirmed'),
        candidateThemes: Object.keys(afterThemes).filter(id => afterThemes[id].status === 'candidate')
    };
}

async function createJobLinks(env, { jobId, jobKey, mode, status, previewEnabled = mode === 'dry-run' }) {
    if (!env.CHUNKIVERSE_RETRY_SECRET) return { previewUrl: null, retryUrl: null };
    const expiresAt = Math.floor(Date.now() / 1000) + DRY_RUN_TTL_SECONDS;
    const base = env.PUBLIC_WORKER_URL || 'https://chunkplayerneo.quickreactor.workers.dev';
    const archiveUrl = env.CHUNKIVERSE_ARCHIVE_URL || 'https://chunkplayer.com/archive.html';
    const previewToken = previewEnabled ? await createSignedToken({ purpose: 'preview', jobId, exp: expiresAt }, env.CHUNKIVERSE_RETRY_SECRET) : null;
    const nonce = crypto.randomUUID();
    const retryToken = status === 'completed' ? null : await createSignedToken({ purpose: 'retry', jobId, jobKey, nonce, exp: expiresAt }, env.CHUNKIVERSE_RETRY_SECRET);
    return {
        previewUrl: previewToken ? `${archiveUrl}?chunkiverseDryRun=${encodeURIComponent(jobId)}&previewToken=${encodeURIComponent(previewToken)}` : null,
        retryUrl: retryToken ? `${base}/chunkiverse/retry?token=${encodeURIComponent(retryToken)}` : null
    };
}

async function sendJobEmail(env, job) {
    if (!env.EMAIL || !env.CHUNKIVERSE_EMAIL_TO || !env.CHUNKIVERSE_EMAIL_FROM) {
        return { sent: false, skipped: true, reason: 'Email binding or addresses are not configured.' };
    }
    const prefix = job.mode === 'dry-run' ? '[DRY RUN] ' : job.mode === 'migration' ? '[MIGRATION] ' : '';
    const title = `${prefix}Chunkiverse job ${job.status}: ${job.jobId}`;
    const diff = job.result?.diff || {};
    const lines = [
        title,
        '',
        `Status: ${job.status}`,
        `Committed: ${job.result?.committed ? 'yes' : 'no'}`,
        `Movies: ${(job.result?.processedMovieIds || []).join(', ') || 'none'}`,
        `Added connections: ${(diff.addedConnections || []).length}`,
        `Confirmed themes: ${(diff.confirmedThemes || []).length}`,
        `Issues: ${(job.result?.issues || []).length}`
    ];
    if (job.result?.previewUrl) lines.push('', `Preview: ${job.result.previewUrl}`);
    if (job.result?.retryUrl) lines.push('', `Retry: ${job.result.retryUrl}`);
    if (job.result?.issues?.length) {
        lines.push('', ...job.result.issues.map(issue => `- ${issue.stage}${issue.archiveId ? ` (${issue.archiveId})` : ''}: ${issue.message}`));
    }
    const text = lines.join('\n');
    const html = `<h1>${escapeHtml(title)}</h1><p><strong>Status:</strong> ${escapeHtml(job.status)}</p><p><strong>Committed:</strong> ${job.result?.committed ? 'yes' : 'no'}</p><p><strong>Movies:</strong> ${escapeHtml((job.result?.processedMovieIds || []).join(', ') || 'none')}</p><p><strong>Added connections:</strong> ${(diff.addedConnections || []).length}<br><strong>Confirmed themes:</strong> ${(diff.confirmedThemes || []).length}<br><strong>Issues:</strong> ${(job.result?.issues || []).length}</p>${job.result?.previewUrl ? `<p><a href="${escapeHtml(job.result.previewUrl)}">Open signed dry-run preview</a></p>` : ''}${job.result?.retryUrl ? `<p><a href="${escapeHtml(job.result.retryUrl)}">Review and resume this job</a></p>` : ''}`;
    const response = await env.EMAIL.send({
        to: env.CHUNKIVERSE_EMAIL_TO,
        from: { email: env.CHUNKIVERSE_EMAIL_FROM, name: 'Chunkiverse' },
        subject: title,
        text,
        html
    });
    return { sent: true, messageId: response.messageId || null };
}

function normalizeSource(input, options = {}) {
    if (!input || typeof input !== 'object') throw new Error('Movie details are required.');
    const category = String(input.category || '').trim().toLowerCase();
    const tmdbMediaType = String(input.tmdbMediaType || '').trim().toLowerCase();
    const tmdbId = Number(input.tmdbId);
    const archiveId = String(input.archiveId || '').trim();
    const archiveTitle = String(input.archiveTitle || input.title || '').trim();
    if (!ALLOWED_CATEGORIES.has(category)) throw new Error('category must be normal or punishment.');
    if (!ALLOWED_MEDIA_TYPES.has(tmdbMediaType)) throw new Error('tmdbMediaType must be movie or tv.');
    if (!Number.isInteger(tmdbId) || tmdbId < 1) throw new Error('tmdbId must be a positive integer.');
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(archiveId)) throw new Error('archiveId must be lowercase kebab-case.');
    if (!archiveTitle) throw new Error('A movie title is required.');
    const startedOn = input.startedOn || null;
    if (options.requireStartDate && !isCalendarDate(startedOn)) throw new Error('startDate must be a real YYYY-MM-DD date.');
    const chooser = input.chooser ? String(input.chooser).trim().toLowerCase() : null;
    if (options.allowChooser && chooser && !CHOOSER_ORDER.includes(chooser)) throw new Error('chooser must be Barnaby, Robert, or Tom.');
    return {
        archiveId,
        archiveTitle,
        title: archiveTitle,
        name: String(input.name || archiveId).trim(),
        category,
        tmdbId,
        tmdbMediaType,
        posterUrl: typeof input.posterUrl === 'string' ? input.posterUrl : null,
        startedOn,
        dateConfidence: input.dateConfidence || 'confirmed',
        chooser
    };
}

function isCalendarDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

async function putJob(env, key, job) {
    const ttl = job.mode === 'dry-run' ? DRY_RUN_TTL_SECONDS : PRODUCTION_JOB_TTL_SECONDS;
    await env.MOVIE_STORAGE.put(key, JSON.stringify(job), { expirationTtl: ttl });
}

async function updateJob(env, jobKey, patch) {
    const current = await env.MOVIE_STORAGE.get(jobKey, { type: 'json' }) || {};
    const next = { ...current, ...patch, updatedAt: patch.updatedAt || new Date().toISOString() };
    await putJob(env, jobKey, next);
    return next;
}

async function findJob(env, jobId) {
    for (const key of [`${JOB_PREFIX}${jobId}`, `${JOB_PREFIX}dry-run:${jobId}`]) {
        const job = await env.MOVIE_STORAGE.get(key, { type: 'json' });
        if (job) return { key, job };
    }
    return null;
}

function sanitizeJob(job) {
    const { candidateState, input, ...safe } = job;
    return { ...safe, input: { starts: (input?.starts || []).map(start => ({ ...start })) }, previewReady: Boolean(candidateState) };
}

async function createSignedToken(payload, secret) {
    const encoded = toBase64Url(textEncoder.encode(JSON.stringify(payload)));
    const key = await crypto.subtle.importKey('raw', textEncoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, textEncoder.encode(encoded)));
    return `${encoded}.${toBase64Url(signature)}`;
}

async function verifySignedToken(token, secret, purpose) {
    if (typeof token !== 'string' || !secret) return null;
    const [encoded, signature, extra] = token.split('.');
    if (!encoded || !signature || extra) return null;
    try {
        const key = await crypto.subtle.importKey('raw', textEncoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
        const valid = await crypto.subtle.verify('HMAC', key, fromBase64Url(signature), textEncoder.encode(encoded));
        if (!valid) return null;
        const payload = JSON.parse(new TextDecoder().decode(fromBase64Url(encoded)));
        if (payload.purpose !== purpose || !Number.isInteger(payload.exp) || payload.exp <= Math.floor(Date.now() / 1000)) return null;
        return payload;
    } catch {
        return null;
    }
}

function toBase64Url(bytes) {
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/g, '');
}

function fromBase64Url(value) {
    const padded = value.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - value.length % 4) % 4);
    return Uint8Array.from(atob(padded), character => character.charCodeAt(0));
}

function dedupeSources(sources) {
    const byUrl = new Map();
    for (const source of sources || []) {
        if (!source?.url || !/^https?:\/\//i.test(source.url)) continue;
        if (!byUrl.has(source.url)) byUrl.set(source.url, source);
    }
    return [...byUrl.values()];
}

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

function jsonError(message, status, headers) {
    return Response.json({ success: false, error: message }, { status, headers });
}

function errorMessage(error) {
    return error instanceof Error ? error.message : String(error);
}
