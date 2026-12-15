import {
    dispatchPendingChunkiverseStarts,
    getChunkiversePublicState,
    getChunkiversePreparationContext,
    getChunkiverseSource,
    handleChunkiverseDryRun,
    handleChunkiverseJobStatus,
    handleChunkiverseMigration,
    handleChunkiversePreview,
    handleChunkiverseRetryConfirmation,
    handleChunkiverseRetrySubmission,
    saveChunkiverseSource,
    uploadChunkiversePreparation
} from './chunkiverse.js';

export default {
    async scheduled(event, env, ctx) {
        ctx.waitUntil(this.rollTheDice(env, { useForcedRoll: true, runCommunityMaintenance: true }));
    },
    async rollTheDice(env, { useForcedRoll = false, runCommunityMaintenance = false, now = new Date() } = {}) {

        const previousDailyData = runCommunityMaintenance
            ? await env.MOVIE_STORAGE.get("daily_data", { type: "json" })
            : null;
        if (runCommunityMaintenance && getAucklandWeekday(now) === 'Saturday') {
            await stageWeeklyGraffitiSnapshot(env, previousDailyData, now);
        }

        // 1. Fetch current state from KV
        let state = await env.MOVIE_STORAGE.get("app_state", { type: "json" });
        // Initialize state if it doesn't exist
        if (!state) {
            state = {
                "normalMoviesArray": [
                    {
                        "name": "fanatic",
                        "archiveId": "the-fanatic",
                        "archiveTitle": "The Fanatic",
                        "bgColor": "#DF0001",
                        "pointer": 1,
                        "chunks": [],
                        "titles": [],
                        "verbs": []
                    }
                ],
                "punishmentMoviesArray": [
                    {
                        "name": "joker",
                        "archiveId": "joker-folie-a-deux",
                        "archiveTitle": "Joker: Folie à Deux",
                        "bgColor": "#DF0001",
                        "pointer": 1,
                        "chunks": [],
                        "titles": [],
                        "sound": "audio/kevin.mp3",
                        "poster": "images/joker.jpg",
                        "favicon": "images/favicons/morb.png"
                    }
                ],
                "rewardMoviesArray": [
                    {
                        "name": "reward",
                        "title": "Reward",
                        "pointer": 1,
                        "chunks": [],
                        "sound": "audio/reward.mp3"
                    }
                ],
                "movieStartHistoryVersion": MOVIE_START_HISTORY_VERSION,
                "movieStartHistory": MOVIE_START_HISTORY_SEED.map(record => ({ ...record })),
                "jokerlessDays": 0,
                "jokerlessDaysOld": 0
            };
        }

        // 2. Before roll: copy jokerlessDays to jokerlessDaysOld
        state.jokerlessDaysOld = state.jokerlessDays;

        // 3. Roll the dice. Scheduled runs may consume one Level 2 override.
        const todayInAuckland = getAucklandDate(now);
        let forcedRoll = null;
        if (useForcedRoll) {
            const override = await env.MOVIE_STORAGE.get("forced_roll", { type: "json" });
            if (isValidForcedRoll(override) && override.date === todayInAuckland) {
                forcedRoll = override;
            } else if (override && (!isValidForcedRoll(override) || override.date < todayInAuckland)) {
                await env.MOVIE_STORAGE.delete("forced_roll");
            }
        }

        const diceRoll = forcedRoll?.roll ?? (Math.floor(Math.random() * 20) + 1);
        console.log(`Dice roll: ${diceRoll}`);

        const morbed = (diceRoll === 1) ? true : false;
        const criticalRoll = (diceRoll === 20);

        // 4. After roll: update jokerlessDays (reset if 1, increment if not)
        if (diceRoll === 1) {
            state.jokerlessDays = 0;
            console.log(`Rolled a 1! Jokerless days reset to 0`);
        } else {
            state.jokerlessDays++;
            console.log(`Rolled a ${diceRoll}. Jokerless days incremented to ${state.jokerlessDays}`);
        }

        // Each collection snapshots today's clip(s) into daily_data before its
        // stored pointer advances. All pointers are 1-based.
        const normalMovieForToday = morbed
            ? getCurrentChunkMovie(state.normalMoviesArray)
            : consumeChunkMovie(state.normalMoviesArray, "normal");
        const punishmentMovieForToday = morbed
            ? consumeChunkMovie(state.punishmentMoviesArray, "punishment")
            : getCurrentChunkMovie(state.punishmentMoviesArray);
        const rewardMovieForToday = criticalRoll
            ? consumeRewardMovie(state.rewardMoviesArray)
            : state.rewardMoviesArray[0];

        if (runCommunityMaintenance && !morbed && normalMovieForToday) {
            await stageCommunityReelTransition(env, state, normalMovieForToday, now);
        }

        const newMovieStartRecord = morbed
            ? recordMovieStart(state, punishmentMovieForToday, "punishment", todayInAuckland)
            : recordMovieStart(state, normalMovieForToday, "normal", todayInAuckland);

        const targetMovie = morbed ? punishmentMovieForToday : normalMovieForToday;
        if (!targetMovie) return { error: "No movie available for this roll" };
        let targetMovieName = targetMovie.name;
        console.log(`Target name : ${targetMovie.name}`);


        // 5. Store the updated state back to KV
        await saveAppState(env, state);

        // 6. Create the data digest that the site needs
        const dailyDataDigest = {
            roll: diceRoll,
            morbed,
            criticalRoll,
            result: targetMovieName,
            normalMovie: normalMovieForToday,
            punishmentMovie: punishmentMovieForToday,
            rewardMovie: rewardMovieForToday,
            jokerlessDays: state.jokerlessDays,
            jokerlessDaysOld: state.jokerlessDaysOld,
        }

        // 7. Store the daily digest to KV
        await env.MOVIE_STORAGE.put("daily_data", JSON.stringify(dailyDataDigest));

        // Consume a scheduled override only once its day's result is safely stored.
        if (forcedRoll) {
            await env.MOVIE_STORAGE.delete("forced_roll");
        }

        const dispatchedChunkiverseJobs = await dispatchChunkiverseForNewRecord(
            env, state, newMovieStartRecord, 'rollTheDice'
        );

        if (runCommunityMaintenance) {
            await processPendingCommunityMedia(env).catch(error => {
                console.error('Community media maintenance failed; it will retry on the next scheduled run.', error);
            });
        }

        console.log(`Executed roll: ${diceRoll}. Played ${targetMovieName} chunk ${targetMovie.pointer}.`);
        console.log(JSON.stringify({
            event: 'daily_roll',
            source: runCommunityMaintenance ? 'scheduled' : 'rollTheDice',
            roll: diceRoll,
            morbed,
            criticalRoll,
            result: targetMovieName,
            playedChunk: targetMovie.pointer,
            snapshots: {
                normal: normalMovieForToday?.pointer ?? null,
                punishment: punishmentMovieForToday?.pointer ?? null,
                reward: rewardMovieForToday?.pointer ?? null
            },
            next: {
                normal: summarizeQueueHead(state.normalMoviesArray),
                punishment: summarizeQueueHead(state.punishmentMoviesArray),
                reward: summarizeQueueHead(state.rewardMoviesArray)
            },
            jokerlessDays: state.jokerlessDays,
            jokerlessDaysOld: state.jokerlessDaysOld,
            forcedRoll: Boolean(forcedRoll),
            newMovieStart: newMovieStartRecord
                ? { archiveId: newMovieStartRecord.archiveId, category: newMovieStartRecord.category, startedOn: newMovieStartRecord.startedOn }
                : null,
            chunkiverseDispatched: dispatchedChunkiverseJobs.length
        }));
        return dailyDataDigest
    },

    // API routes. Sensitive routes require a signed Worker-issued clearance token.
    async fetch(request, env) {
        const url = new URL(request.url);
        const corsHeaders = getCorsHeaders(request, env);
        if (request.headers.get('Origin') && !corsHeaders['Access-Control-Allow-Origin']) {
            return new Response('Origin not allowed', { status: 403 });
        }

        if (request.method === "OPTIONS") {
            return new Response(null, { headers: corsHeaders });
        }

        if (url.pathname === '/admin/login') {
            return handleAdminLogin(request, env, corsHeaders);
        }

        const requiredLevel = getRequiredClearance(url.pathname);
        if (requiredLevel > 0) {
            const session = await getSessionClearance(request, env);
            if (!session || session.level < requiredLevel) {
                return Response.json({ success: false, error: 'Admin clearance required' }, { status: 401, headers: corsHeaders });
            }
        }

        if (url.pathname.startsWith('/chunkiverse/jobs/')) {
            const jobId = decodeURIComponent(url.pathname.slice('/chunkiverse/jobs/'.length));
            return handleChunkiverseJobStatus(request, env, corsHeaders, jobId);
        }

        switch (url.pathname) {
            case '/community-clips':
                if (request.method === 'GET') return handleCommunityClipListing(url, env, corsHeaders);
                return handleCommunityClipUpload(request, env, corsHeaders);

            case '/community-clips/list':
                return handleCommunityClipListing(url, env, corsHeaders);

            case '/test-roll': {
                if (request.method !== 'POST') return new Response('POST required', { status: 405, headers: corsHeaders });
                const result = await this.rollTheDice(env, { useForcedRoll: false });
                return Response.json(result, { headers: corsHeaders });
            }

            case '/state': {
                let state = await env.MOVIE_STORAGE.get("app_state", { type: "json" });
                if (state) ensureMovieStartHistory(state);
                console.log(state);
                return Response.json(state, { headers: corsHeaders });
            }

            case '/get-daily-data': {
                const dailyData = await env.MOVIE_STORAGE.get("daily_data", { type: "json" });
                console.log(dailyData);
                return Response.json(dailyData, { headers: { ...corsHeaders, 'Cache-Control': 'no-store' } });
            }

            case '/refresh-daily-data': {
                if (request.method !== 'POST') return new Response('POST required', { status: 405, headers: corsHeaders });
                try {
                    const state = await env.MOVIE_STORAGE.get("app_state", { type: "json" });
                    if (!state) {
                        return Response.json({ success: false, error: 'State missing' }, { status: 500, headers: corsHeaders });
                    }

                    const dailyData = await refreshDailyDataFromState(env, state);
                    return Response.json({ success: true, dailyData }, { headers: corsHeaders });
                } catch (error) {
                    console.error('Refresh daily data error:', error);
                    return Response.json({ success: false, error: 'Failed to refresh daily data' }, { status: 500, headers: corsHeaders });
                }
            }

            case '/movie-start-history': {
                if (request.method !== 'GET') return new Response('GET required', { status: 405, headers: corsHeaders });
                const state = await env.MOVIE_STORAGE.get("app_state", { type: "json" }) || {};
                ensureMovieStartHistory(state);
                const chunkiverse = await getChunkiversePublicState(env);
                const queuedMovies = new Map([...(state.normalMoviesArray || []), ...(state.punishmentMoviesArray || [])]
                    .filter(movie => typeof movie?.archiveId === 'string')
                    .map(movie => [movie.archiveId, movie]));
                const records = await Promise.all(state.movieStartHistory.map(async record => {
                    const movie = queuedMovies.get(record.archiveId);
                    const archived = chunkiverse.moviesById?.[record.archiveId];
                    const source = (!archived?.tmdbId || !archived?.title || (record.title !== archived.title && !record.tmdbId))
                        ? await getChunkiverseSource(env, record.archiveId)
                        : null;
                    return sanitizeMovieStartRecord({
                        ...record,
                        title: source?.archiveTitle || movie?.archiveTitle
                            || (record.title === movie?.titles?.[0] ? archived?.title : null) || record.title,
                        tmdbId: record.tmdbId || source?.tmdbId || movie?.tmdbId || archived?.tmdbId,
                        tmdbMediaType: record.tmdbMediaType || source?.tmdbMediaType || movie?.tmdbMediaType || archived?.tmdbMediaType
                    });
                }));
                return Response.json({
                    schemaVersion: MOVIE_START_HISTORY_VERSION,
                    records
                }, { headers: { ...corsHeaders, 'Cache-Control': 'no-store' } });
            }

            case '/chunkiverse-state': {
                if (request.method !== 'GET') return new Response('GET required', { status: 405, headers: corsHeaders });
                const state = await getChunkiversePublicState(env);
                return Response.json(state, { headers: { ...corsHeaders, 'Cache-Control': 'no-store' } });
            }

            case '/chunkiverse/dry-run':
                return handleChunkiverseDryRun(request, env, corsHeaders);

            case '/admin/chunkiverse/preparation-context':
                return getChunkiversePreparationContext(request, env, corsHeaders);

            case '/admin/chunkiverse/prepared':
                return uploadChunkiversePreparation(request, env, corsHeaders);

            case '/chunkiverse/dry-run/preview':
                return handleChunkiversePreview(request, env, corsHeaders);

            case '/chunkiverse/retry':
                return request.method === 'GET'
                    ? handleChunkiverseRetryConfirmation(request, env, corsHeaders)
                    : handleChunkiverseRetrySubmission(request, env, corsHeaders);

            case '/admin/chunkiverse/migrate':
                return handleChunkiverseMigration(request, env, corsHeaders);

            case '/add-normal-movie': {
                if (request.method !== 'POST') return new Response("POST required", { status: 405, headers: corsHeaders });
                const movie = await request.json();
                const validationError = validateChunkMovie(movie, "Normal movie");
                if (validationError) return new Response(validationError, { status: 400, headers: corsHeaders });
                const state = await env.MOVIE_STORAGE.get("app_state", { type: "json" });
                if (!state?.normalMoviesArray) return new Response("State missing", { status: 500, headers: corsHeaders });
                movie.pointer = movie.pointer || 1;
                await saveChunkiverseSource(env, movie, 'normal');
                state.normalMoviesArray.push(movie);
                await saveAppState(env, state);
                return Response.json({ success: true, count: state.normalMoviesArray.length }, { headers: corsHeaders });
            }

            case '/remove-normal-movie': {
                return Response.json({
                    success: false,
                    error: 'This endpoint has been retired. Use /admin/finish-active-normal-movie.'
                }, { status: 410, headers: corsHeaders });
            }

            case '/admin/finish-active-normal-movie': {
                const [state, dailyData] = await Promise.all([
                    env.MOVIE_STORAGE.get('app_state', { type: 'json' }),
                    env.MOVIE_STORAGE.get('daily_data', { type: 'json' })
                ]);
                const preview = getFinishActiveNormalMoviePreview(state, dailyData);
                const responseHeaders = { ...corsHeaders, 'Cache-Control': 'no-store' };

                if (request.method === 'GET') {
                    return Response.json({ success: true, ...preview }, { headers: responseHeaders });
                }
                if (request.method !== 'POST') {
                    return new Response('GET or POST required', { status: 405, headers: responseHeaders });
                }

                let confirmation;
                try {
                    confirmation = await request.json();
                } catch {
                    return Response.json({ success: false, error: 'A JSON confirmation is required' }, { status: 400, headers: responseHeaders });
                }

                const requiredStrings = ['confirmationName', 'expectedCurrentName', 'expectedNextName'];
                if (!confirmation || requiredStrings.some(key => typeof confirmation[key] !== 'string')
                    || !Number.isInteger(confirmation.expectedCurrentPointer)) {
                    return Response.json({ success: false, error: 'Invalid confirmation details' }, { status: 400, headers: responseHeaders });
                }
                if (!preview.canFinish) {
                    return Response.json({ success: false, error: preview.reason, ...preview }, { status: 409, headers: responseHeaders });
                }
                if (confirmation.confirmationName !== preview.activeMovie.name) {
                    return Response.json({ success: false, error: 'Type the current movie name exactly to confirm' }, { status: 400, headers: responseHeaders });
                }
                if (confirmation.expectedCurrentName !== preview.activeMovie.name
                    || confirmation.expectedCurrentPointer !== preview.activeMovie.pointer
                    || confirmation.expectedNextName !== preview.nextMovie.name) {
                    return Response.json({ success: false, error: 'The normal movie queue changed. Review it again before confirming.' }, { status: 409, headers: responseHeaders });
                }

                const [removedMovie] = state.normalMoviesArray.splice(0, 1);
                state.normalMoviesArray[0].pointer = 1;
                await saveAppState(env, state);

                const removedSummary = summarizeChunkMovie(removedMovie);
                const nextSummary = summarizeChunkMovie(state.normalMoviesArray[0]);
                console.log(JSON.stringify({
                    event: 'finish_active_normal_movie',
                    removedMovie: removedSummary.name,
                    removedPointer: removedSummary.pointer,
                    nextMovie: nextSummary.name,
                    nextPointer: nextSummary.pointer
                }));

                return Response.json({
                    success: true,
                    removedMovie: removedSummary,
                    nextMovie: nextSummary,
                    todayUnchanged: true
                }, { headers: responseHeaders });
            }

            case '/add-punishment-movie': {
                if (request.method !== 'POST') return new Response("POST required", { status: 405, headers: corsHeaders });
                const movie = await request.json();
                const validationError = validateChunkMovie(movie, "Punishment movie");
                if (validationError) return new Response(validationError, { status: 400, headers: corsHeaders });
                const state = await env.MOVIE_STORAGE.get("app_state", { type: "json" });
                if (!state?.punishmentMoviesArray) return new Response("State missing", { status: 500, headers: corsHeaders });
                movie.pointer = movie.pointer || 1;
                await saveChunkiverseSource(env, movie, 'punishment');
                state.punishmentMoviesArray.push(movie);
                await saveAppState(env, state);
                return Response.json({ success: true, count: state.punishmentMoviesArray.length }, { headers: corsHeaders });
            }

            case '/add-reward-movie': {
                if (request.method !== 'POST') return new Response("POST required", { status: 405, headers: corsHeaders });
                const movie = await request.json();
                const validationError = validateRewardMovie(movie);
                if (validationError) return new Response(validationError, { status: 400, headers: corsHeaders });
                const state = await env.MOVIE_STORAGE.get("app_state", { type: "json" });
                if (!state?.rewardMoviesArray) return new Response("State missing", { status: 500, headers: corsHeaders });
                movie.pointer = movie.pointer || 1;
                state.rewardMoviesArray.push(movie);
                await saveAppState(env, state);
                return Response.json({ success: true, count: state.rewardMoviesArray.length }, { headers: corsHeaders });
            }

            case '/set-normal-pointer': {
                if (request.method !== 'POST') return new Response('POST required', { status: 405, headers: corsHeaders });
                const value = Number(url.searchParams.get("value"));
                const state = await env.MOVIE_STORAGE.get("app_state", { type: "json" });
                const movie = state?.normalMoviesArray?.[0];
                const validationError = validateChunkPointer(value, movie, "Normal");
                if (validationError) return new Response(validationError, { status: 400, headers: corsHeaders });

                const dailyData = await getOrCreateDailyData(env, state);
                dailyData.normalMovie = { ...movie, pointer: value };
                const newMovieStartRecord = recordMovieStart(state, movie, "normal", getAucklandDate());
                advanceChunkQueueFromPointer(state.normalMoviesArray, value);
                await Promise.all([
                    saveAppState(env, state),
                    env.MOVIE_STORAGE.put("daily_data", JSON.stringify(dailyData))
                ]);
                const dispatchedChunkiverseJobs = await dispatchChunkiverseForNewRecord(
                    env, state, newMovieStartRecord, 'set-normal-pointer'
                );
                console.log(JSON.stringify({
                    event: 'pointer_set',
                    kind: 'normal',
                    value,
                    snapshotPointer: value,
                    next: summarizeQueueHead(state.normalMoviesArray),
                    newMovieStart: newMovieStartRecord
                        ? { archiveId: newMovieStartRecord.archiveId, category: newMovieStartRecord.category, startedOn: newMovieStartRecord.startedOn }
                        : null,
                    chunkiverseDispatched: dispatchedChunkiverseJobs.length
                }));

                return Response.json({ success: true, pointer: value }, { headers: corsHeaders });
            }

            case '/set-punishment-pointer': {
                if (request.method !== 'POST') return new Response('POST required', { status: 405, headers: corsHeaders });
                const value = Number(url.searchParams.get("value"));
                const state = await env.MOVIE_STORAGE.get("app_state", { type: "json" });
                const movie = state?.punishmentMoviesArray?.[0];
                const validationError = validateChunkPointer(value, movie, "Punishment");
                if (validationError) return new Response(validationError, { status: 400, headers: corsHeaders });

                const dailyData = await getOrCreateDailyData(env, state);
                dailyData.punishmentMovie = { ...movie, pointer: value };
                const newMovieStartRecord = recordMovieStart(state, movie, "punishment", getAucklandDate());
                advanceChunkQueueFromPointer(state.punishmentMoviesArray, value);
                await Promise.all([
                    saveAppState(env, state),
                    env.MOVIE_STORAGE.put("daily_data", JSON.stringify(dailyData))
                ]);
                const dispatchedChunkiverseJobs = await dispatchChunkiverseForNewRecord(
                    env, state, newMovieStartRecord, 'set-punishment-pointer'
                );
                console.log(JSON.stringify({
                    event: 'pointer_set',
                    kind: 'punishment',
                    value,
                    snapshotPointer: value,
                    next: summarizeQueueHead(state.punishmentMoviesArray),
                    newMovieStart: newMovieStartRecord
                        ? { archiveId: newMovieStartRecord.archiveId, category: newMovieStartRecord.category, startedOn: newMovieStartRecord.startedOn }
                        : null,
                    chunkiverseDispatched: dispatchedChunkiverseJobs.length
                }));

                return Response.json({ success: true, pointer: value }, { headers: corsHeaders });
            }

            case '/set-reward-pointer': {
                if (request.method !== 'POST') return new Response('POST required', { status: 405, headers: corsHeaders });
                const value = Number(url.searchParams.get("value"));
                if (!Number.isInteger(value) || value < 1 || value % 2 === 0) {
                    return new Response("Reward pointer must be an odd positive integer (1, 3, 5, ...)", { status: 400, headers: corsHeaders });
                }
                const state = await env.MOVIE_STORAGE.get("app_state", { type: "json" });
                const rewardMovie = state?.rewardMoviesArray?.[0];
                if (!rewardMovie) return new Response("No reward movie available", { status: 404, headers: corsHeaders });
                if (!Array.isArray(rewardMovie.chunks)) {
                    return new Response("Reward movie must provide a chunks array", { status: 400, headers: corsHeaders });
                }
                if (value > rewardMovie.chunks.length - 1) {
                    return new Response("Reward pointer is beyond the available clip pairs", { status: 400, headers: corsHeaders });
                }

                const dailyData = await getOrCreateDailyData(env, state);
                dailyData.rewardMovie = { ...rewardMovie, pointer: value };
                advanceRewardQueueFromPointer(state.rewardMoviesArray, value);
                await Promise.all([
                    saveAppState(env, state),
                    env.MOVIE_STORAGE.put("daily_data", JSON.stringify(dailyData))
                ]);
                console.log(JSON.stringify({
                    event: 'pointer_set',
                    kind: 'reward',
                    value,
                    snapshotPointer: value,
                    next: summarizeQueueHead(state.rewardMoviesArray)
                }));
                return Response.json({ success: true, pointer: value }, { headers: corsHeaders });
            }

            case '/set-jokerless-days': {
                if (request.method !== 'POST') return new Response('POST required', { status: 405, headers: corsHeaders });
                const value = Number(url.searchParams.get("value"));
                if (Number.isNaN(value)) return new Response("Missing value", { status: 400, headers: corsHeaders });
                const state = await env.MOVIE_STORAGE.get("app_state", { type: "json" });
                state.jokerlessDays = value;
                await saveAppState(env, state);

                // Also update daily_data (create if missing)
                const dailyData = await getOrCreateDailyData(env, state);
                dailyData.jokerlessDays = value;
                await env.MOVIE_STORAGE.put("daily_data", JSON.stringify(dailyData));

                return Response.json({ success: true, jokerlessDays: value }, { headers: corsHeaders });
            }

            case '/set-jokerless-days-old': {
                if (request.method !== 'POST') return new Response('POST required', { status: 405, headers: corsHeaders });
                const value = Number(url.searchParams.get("value"));
                if (Number.isNaN(value)) return new Response("Missing value", { status: 400, headers: corsHeaders });
                const state = await env.MOVIE_STORAGE.get("app_state", { type: "json" });
                state.jokerlessDaysOld = value;
                await saveAppState(env, state);

                // Also update daily_data (create if missing)
                const dailyData = await getOrCreateDailyData(env, state);
                dailyData.jokerlessDaysOld = value;
                await env.MOVIE_STORAGE.put("daily_data", JSON.stringify(dailyData));

                return Response.json({ success: true, jokerlessDaysOld: value }, { headers: corsHeaders });
            }

            case '/self-morb':
            case '/report-punishment': {
                if (request.method !== 'POST') return new Response('POST required', { status: 405, headers: corsHeaders });
                const state = await env.MOVIE_STORAGE.get("app_state", { type: "json" });
                if (!state || !state.punishmentMoviesArray?.length) return new Response("State missing", { status: 500, headers: corsHeaders });
                const punishmentMovieForToday = consumeChunkMovie(state.punishmentMoviesArray, "punishment");
                if (!punishmentMovieForToday) return new Response("No punishment movie available", { status: 404, headers: corsHeaders });
                const newMovieStartRecord = recordMovieStart(state, punishmentMovieForToday, "punishment", getAucklandDate());
                await saveAppState(env, state);

                // Serve the next selected punishment chunk while leaving state
                // positioned on the chunk after it.
                const dailyData = await getOrCreateDailyData(env, state);
                dailyData.punishmentMovie = punishmentMovieForToday;
                await env.MOVIE_STORAGE.put("daily_data", JSON.stringify(dailyData));
                const dispatchedChunkiverseJobs = await dispatchChunkiverseForNewRecord(
                    env, state, newMovieStartRecord, url.pathname
                );
                console.log(JSON.stringify({
                    event: 'punishment_reported',
                    endpoint: url.pathname,
                    movie: { name: punishmentMovieForToday.name, archiveId: punishmentMovieForToday.archiveId ?? null },
                    snapshotPointer: punishmentMovieForToday.pointer,
                    next: summarizeQueueHead(state.punishmentMoviesArray),
                    newMovieStart: newMovieStartRecord
                        ? { archiveId: newMovieStartRecord.archiveId, category: newMovieStartRecord.category, startedOn: newMovieStartRecord.startedOn }
                        : null,
                    chunkiverseDispatched: dispatchedChunkiverseJobs.length
                }));
                return Response.json({ success: true, pointer: punishmentMovieForToday.pointer }, { headers: corsHeaders });
            }

            case '/get-graffiti': {
                const graffiti = await env.MOVIE_STORAGE.get("daily_graffiti", { type: "json" });
                return Response.json(Array.isArray(graffiti) ? graffiti : [], { headers: corsHeaders });
            }

            case '/submit-graffiti': {
                if (request.method !== 'POST') {
                    return new Response("POST required", { status: 405, headers: corsHeaders });
                }

                const graffitiData = await request.json();
                const newEntry = {
                    id: crypto.randomUUID(),
                    ...graffitiData,
                    timestamp: new Date().toISOString()
                };

                const existing = await env.MOVIE_STORAGE.get("daily_graffiti", { type: "json" });
                const entries = Array.isArray(existing) ? existing : [];
                entries.push(newEntry);
                await env.MOVIE_STORAGE.put("daily_graffiti", JSON.stringify(entries));
                return Response.json({ success: true, graffiti: newEntry, all: entries }, { headers: corsHeaders });
            }

            case '/update-graffiti': {
                if (request.method !== 'POST') {
                    return new Response("POST required", { status: 405, headers: corsHeaders });
                }

                const { index, data } = await request.json();
                const existing = await env.MOVIE_STORAGE.get("daily_graffiti", { type: "json" });
                const entries = Array.isArray(existing) ? existing : [];

                if (index < 0 || index >= entries.length) {
                    return Response.json({ success: false, error: "Invalid index" }, { status: 400, headers: corsHeaders });
                }

                entries[index] = data;
                await env.MOVIE_STORAGE.put("daily_graffiti", JSON.stringify(entries));
                return Response.json({ success: true, all: entries }, { headers: corsHeaders });
            }

            case '/clear-graffiti': {
                if (request.method !== 'POST') return new Response('POST required', { status: 405, headers: corsHeaders });
                await env.MOVIE_STORAGE.put("daily_graffiti", JSON.stringify([]));
                return Response.json({ success: true, message: "Graffiti cleared" }, { headers: corsHeaders });
            }

            case '/admin/forced-roll': {
                if (request.method === 'GET') {
                    const override = await env.MOVIE_STORAGE.get('forced_roll', { type: 'json' });
                    return Response.json({ success: true, forcedRoll: isValidForcedRoll(override) ? override : null }, { headers: corsHeaders });
                }
                if (request.method === 'PUT') {
                    const override = await request.json();
                    if (!isValidForcedRoll(override) || override.date < getAucklandDate()) {
                        return Response.json({ success: false, error: 'Use a valid Auckland date today or later and a roll from 1 to 20.' }, { status: 400, headers: corsHeaders });
                    }
                    await env.MOVIE_STORAGE.put('forced_roll', JSON.stringify({ date: override.date, roll: override.roll }));
                    return Response.json({ success: true, forcedRoll: { date: override.date, roll: override.roll } }, { headers: corsHeaders });
                }
                if (request.method === 'DELETE') {
                    await env.MOVIE_STORAGE.delete('forced_roll');
                    return Response.json({ success: true }, { headers: corsHeaders });
                }
                return new Response('GET, PUT, or DELETE required', { status: 405, headers: corsHeaders });
            }

            case '/admin/movie-start-history': {
                if (request.method !== 'PUT') return new Response('PUT required', { status: 405, headers: corsHeaders });
                let record;
                try {
                    record = await request.json();
                } catch {
                    return Response.json({ success: false, error: 'A JSON history record is required' }, { status: 400, headers: corsHeaders });
                }
                const validationError = validateMovieStartRecord(record);
                if (validationError) return Response.json({ success: false, error: validationError }, { status: 400, headers: corsHeaders });
                const state = await env.MOVIE_STORAGE.get("app_state", { type: "json" });
                if (!state) return Response.json({ success: false, error: 'State missing' }, { status: 500, headers: corsHeaders });
                ensureMovieStartHistory(state);
                const sanitized = sanitizeMovieStartRecord(record);
                const key = movieStartRecordKey(sanitized);
                const existingIndex = state.movieStartHistory.findIndex(item => movieStartRecordKey(item) === key);
                let dispatchRecord = null;
                if (existingIndex >= 0) {
                    const previousRecord = state.movieStartHistory[existingIndex];
                    state.movieStartHistory[existingIndex] = sanitized;
                    if (previousRecord.startedOn !== sanitized.startedOn) dispatchRecord = sanitized;
                } else {
                    state.movieStartHistory.push(sanitized);
                    dispatchRecord = sanitized;
                }
                await saveAppState(env, state);
                const dispatchedChunkiverseJobs = await dispatchChunkiverseForNewRecord(
                    env, state, dispatchRecord, 'admin/movie-start-history PUT'
                );
                console.log(JSON.stringify({
                    event: 'movie_start_history_recorded',
                    inserted: existingIndex < 0,
                    archiveId: sanitized.archiveId,
                    category: sanitized.category,
                    startedOn: sanitized.startedOn,
                    chunkiverseDispatched: dispatchedChunkiverseJobs.length
                }));
                return Response.json({ success: true, record: sanitized }, { headers: corsHeaders });
            }

            case '/set-logo-bg-color': {
                if (request.method !== 'POST') {
                    return new Response("POST required", { status: 405, headers: corsHeaders });
                }

                const { color } = await request.json();
                if (typeof color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(color)) {
                    return Response.json(
                        { success: false, error: "A six-digit hex colour is required" },
                        { status: 400, headers: corsHeaders }
                    );
                }

                const state = await env.MOVIE_STORAGE.get("app_state", { type: "json" });
                const dailyData = await env.MOVIE_STORAGE.get("daily_data", { type: "json" });
                if (!state || !dailyData) {
                    return Response.json(
                        { success: false, error: "State missing" },
                        { status: 500, headers: corsHeaders }
                    );
                }

                const movieType = dailyData.morbed ? "punishment" : "normal";
                const stateKey = movieType === "punishment"
                    ? "punishmentMoviesArray"
                    : "normalMoviesArray";
                const dailyKey = movieType === "punishment"
                    ? "punishmentMovie"
                    : "normalMovie";

                if (!state[stateKey]?.[0] || !dailyData[dailyKey]) {
                    return Response.json(
                        { success: false, error: `Active ${movieType} movie missing` },
                        { status: 500, headers: corsHeaders }
                    );
                }

                state[stateKey][0].bgColor = color;
                dailyData[dailyKey].bgColor = color;
                await Promise.all([
                    saveAppState(env, state),
                    env.MOVIE_STORAGE.put("daily_data", JSON.stringify(dailyData))
                ]);

                return Response.json({ success: true, color, movieType }, { headers: corsHeaders });
            }

            case '/upload-poster': {
                if (request.method !== 'POST') {
                    return new Response('POST required', { status: 405, headers: corsHeaders });
                }

                let uploaded = false;
                try {
                    // 1. Parse multipart form data
                    const formData = await request.formData();
                    const file = formData.get('file');
                    const movieName = formData.get('movieName');

                    // 2. Validate inputs
                    if (!(file instanceof File) || typeof movieName !== 'string' || !movieName.trim()) {
                        return Response.json({ success: false, error: 'Missing file or movieName' }, { status: 400, headers: corsHeaders });
                    }
                    if (/[\/\\\u0000-\u001f\u007f]/.test(movieName)) {
                        return Response.json({ success: false, error: 'Invalid movie name' }, { status: 400, headers: corsHeaders });
                    }

                    // 3. Validate file type
                    const allowedTypes = ['image/jpeg', 'image/png'];
                    if (!allowedTypes.includes(file.type)) {
                        return Response.json({ success: false, error: 'Invalid file type. Only JPEG and PNG allowed.' }, { status: 400, headers: corsHeaders });
                    }
                    if (file.size === 0 || file.size > 10 * 1024 * 1024) {
                        return Response.json({ success: false, error: 'Choose a non-empty image no larger than 10MB.' }, { status: 400, headers: corsHeaders });
                    }

                    const initialData = await readPosterData(env);
                    const initialMatches = findPosterMovies(initialData, movieName);
                    if (!initialMatches.stateMovies.length && !initialMatches.dailyMovies.length) {
                        return Response.json({ success: false, error: 'Movie not found in state or daily data.' }, { status: 404, headers: corsHeaders });
                    }

                    // 4. Construct B2 path and final URL
                    const extension = file.type === 'image/png' ? 'png' : 'jpg';
                    const posterPath = `${encodeURIComponent(movieName + 'chunks')}/other/poster-${crypto.randomUUID()}.${extension}`;
                    const posterUrl = `https://chunkplayer.barnaby.tv/${posterPath}`;

                    // 5. Authorize with B2
                    const b2Creds = btoa(`${env.B2_KEY_ID}:${env.B2_APPLICATION_KEY}`);
                    const b2Auth = await fetch('https://api.backblazeb2.com/b2api/v2/b2_authorize_account', {
                        method: 'GET',
                        headers: {
                            'Authorization': 'Basic ' + b2Creds
                        }
                    });

                    if (!b2Auth.ok) {
                        const authError = await b2Auth.text();
                        console.error('B2 Auth Error:', authError);
                        return Response.json({
                            success: false,
                            error: 'B2 authorization failed',
                            details: authError,
                            status: b2Auth.status
                        }, { status: 500, headers: corsHeaders });
                    }

                    const b2AuthData = await b2Auth.json();
                    const { apiUrl, authorizationToken, allowed } = b2AuthData;

                    // For restricted keys, get bucketId from 'allowed'. For master keys, we need to list buckets.
                    let bucketId = allowed?.bucketId;

                    if (!bucketId) {
                        // Master key - need to list buckets to get the bucket ID
                        console.log('Master key detected, listing buckets to find bucketId...');
                        const bucketsResp = await fetch(`${apiUrl}/b2api/v2/b2_list_buckets`, {
                            method: 'POST',
                            headers: {
                                'Authorization': authorizationToken,
                                'Content-Type': 'application/json'
                            },
                            body: JSON.stringify({
                                accountId: b2AuthData.accountId,
                                bucketName: env.B2_BUCKET_NAME
                            })
                        });

                        if (!bucketsResp.ok) {
                            const bucketsError = await bucketsResp.text();
                            console.error('B2 List Buckets Error:', bucketsError);
                            return Response.json({ success: false, error: 'Failed to list buckets', details: bucketsError }, { status: 500, headers: corsHeaders });
                        }

                        const bucketsData = await bucketsResp.json();
                        const bucket = bucketsData.buckets?.find(b => b.bucketName === env.B2_BUCKET_NAME);
                        if (!bucket) {
                            return Response.json({ success: false, error: `Bucket '${env.B2_BUCKET_NAME}' not found` }, { status: 500, headers: corsHeaders });
                        }
                        bucketId = bucket.bucketId;
                        console.log(`Found bucketId: ${bucketId} for bucket: ${env.B2_BUCKET_NAME}`);
                    }

                    // 6. Get upload URL
                    const uploadUrlResp = await fetch(`${apiUrl}/b2api/v2/b2_get_upload_url`, {
                        method: 'POST',
                        headers: {
                            'Authorization': authorizationToken,
                            'Content-Type': 'application/json'
                        },
                        body: JSON.stringify({ bucketId })
                    });

                    if (!uploadUrlResp.ok) {
                        const urlError = await uploadUrlResp.text();
                        console.error('B2 Upload URL Error:', urlError);
                        return Response.json({ success: false, error: 'Failed to get upload URL' }, { status: 500, headers: corsHeaders });
                    }

                    const uploadUrlData = await uploadUrlResp.json();
                    const { uploadUrl, authorizationToken: uploadAuthToken } = uploadUrlData;

                    // 7. Read file content
                    const fileBuffer = await file.arrayBuffer();

                    // 8. Calculate SHA1 hash for B2
                    const hashBuffer = await crypto.subtle.digest('SHA-1', fileBuffer);
                    const sha1Hash = Array.from(new Uint8Array(hashBuffer))
                        .map(b => b.toString(16).padStart(2, '0'))
                        .join('');

                    // 9. Upload to B2
                    const uploadResp = await fetch(uploadUrl, {
                        method: 'POST',
                        headers: {
                            'Authorization': uploadAuthToken,
                            'X-Bz-File-Name': posterPath,
                            'Content-Type': file.type || 'image/jpeg',
                            'X-Bz-Content-Sha1': sha1Hash,
                            'X-Bz-Info-b2-cache-control': encodeURIComponent(
                                'public, max-age=86400, stale-while-revalidate=604800'
                            )
                        },
                        body: fileBuffer
                    });

                    if (!uploadResp.ok) {
                        const uploadError = await uploadResp.text();
                        console.error('B2 Upload Error:', uploadError);
                        return Response.json({ success: false, error: 'Failed to upload to B2' }, { status: 500, headers: corsHeaders });
                    }

                    uploaded = true;

                    // Re-read after the network upload, preserving any newer playback state.
                    // KV writes are not transactional: retain completed writes if another fails.
                    const latestData = await readPosterData(env);
                    const { stateMovies, dailyMovies } = findPosterMovies(latestData, movieName);
                    if (!stateMovies.length && !dailyMovies.length) {
                        throw new Error('Movie no longer present in state or daily data');
                    }
                    for (const movie of [...stateMovies, ...dailyMovies]) movie.posterUrl = posterUrl;
                    if (stateMovies.length) {
                        await saveAppState(env, latestData.state);
                    }
                    if (dailyMovies.length) {
                        await env.MOVIE_STORAGE.put('daily_data', JSON.stringify(latestData.dailyData));
                    }

                    return Response.json({
                        success: true,
                        posterUrl
                    }, { headers: corsHeaders });

                } catch (error) {
                    console.error('Upload poster error:', error);
                    const message = uploaded
                        ? 'Image uploaded, but the poster URL could not be fully published. Some updates may have saved. Please retry the upload.'
                        : 'Poster upload failed. Please try again.';
                    return Response.json({ success: false, error: message }, { status: 500, headers: corsHeaders });
                }
            }

            // 3. Instruction Manual / Base Path
            case '/':
            default: {
                const helpText = `
MOVIE STORAGE API
-----------------
PUBLIC:
GET  /get-daily-data
GET  /movie-start-history
GET  /chunkiverse-state
GET  /chunkiverse/dry-run/preview : Signed read-only candidate state
GET|POST /chunkiverse/retry      : Signed confirmation and resume
GET  /get-graffiti
POST /submit-graffiti
POST /community-clips           : Save a completed normal-movie clip

AUTH:
POST /admin/login              : Obtain a signed Level 1 or Level 2 session

LEVEL 1 (Bearer token required):
POST /report-punishment
POST /self-morb
POST /clear-graffiti
POST /set-logo-bg-color
POST /upload-poster

LEVEL 2 (Bearer token required):
POST   /test-roll
GET    /state
 POST   /refresh-daily-data
 GET|POST /admin/finish-active-normal-movie
 POST   /set-normal-pointer?value=X
POST   /set-punishment-pointer?value=X
POST   /set-reward-pointer?value=X
GET|PUT|DELETE /admin/forced-roll
PUT    /admin/movie-start-history
POST   /add-normal-movie
POST   /add-punishment-movie
POST   /add-reward-movie
POST   /chunkiverse/dry-run
GET    /chunkiverse/jobs/:jobId
POST   /admin/chunkiverse/migrate

Browser CORS is restricted to the Chunkplayer site and loopback development origins.
         `.trim();

                return new Response(helpText, {
                    status: 200,
                    headers: { ...corsHeaders, 'Content-Type': 'text/plain' },
                });
            }
        }
    }
};

const textEncoder = new TextEncoder();
const SESSION_DURATION_SECONDS = 12 * 60 * 60;
const COMMUNITY_MEDIA_PREFIX = 'community-media';
const COMMUNITY_REEL_PENDING_KEY = 'community_reel_pending';
const COMMUNITY_GRAFFITI_PENDING_KEY = 'community_graffiti_pending';
const MAX_COMMUNITY_CLIP_BYTES = 8 * 1024 * 1024;
const MOVIE_START_HISTORY_VERSION = 1;
const MOVIE_START_HISTORY_SEED = [
    { archiveId: "unfrosted", workerName: "unfrosted", title: "Unfrosted", category: "normal", startedOn: "2024-05-07", dateConfidence: "confirmed" },
    { archiveId: "madame-web", workerName: "madame-web", title: "Madame Web", category: "normal", startedOn: "2024-05-29", dateConfidence: "confirmed" },
    { archiveId: "pinocchio", workerName: "pinocchio", title: "Pinocchio", category: "normal", startedOn: "2024-06-24", dateConfidence: "confirmed" },
    { archiveId: "golden-arm", workerName: "golden-arm", title: "The Golden Arm", category: "normal", startedOn: "2024-07-16", dateConfidence: "confirmed" },
    { archiveId: "hundreds-of-beavers", workerName: "hundreds-of-beavers", title: "Hundreds of Beavers", category: "normal", startedOn: "2024-07-22", dateConfidence: "confirmed" },
    { archiveId: "ball-of-twine", workerName: "ball-of-twine", title: "America's Largest Ball of Twine", category: "normal", startedOn: "2024-08-16", dateConfidence: "confirmed" },
    { archiveId: "hard-ticket-to-hawaii", workerName: "hard-ticket-to-hawaii", title: "Hard Ticket to Hawaii", category: "normal", startedOn: "2024-08-20", dateConfidence: "confirmed" },
    { archiveId: "bedtime-stories", workerName: "bedtime-stories", title: "Tim and Eric's Bedtime Stories", category: "normal", startedOn: "2024-09-12", dateConfidence: "confirmed" },
    { archiveId: "trancers-5", workerName: "trancers-5", title: "Trancers 5: Sudden Deth", category: "normal", startedOn: "2024-10-11", dateConfidence: "confirmed" },
    { archiveId: "chopping-mall", workerName: "chopping-mall", title: "Chopping Mall", category: "normal", startedOn: "2024-10-28", dateConfidence: "confirmed" },
    { archiveId: "the-mask", workerName: "the-mask", title: "The Mask", category: "normal", startedOn: "2024-11-14", dateConfidence: "confirmed" },
    { archiveId: "shakma", workerName: "shakma", title: "Shakma", category: "normal", startedOn: "2024-12-11", dateConfidence: "confirmed" },
    { archiveId: "better-off-dead", workerName: "better-off-dead", title: "Better Off Dead", category: "normal", startedOn: "2025-01-04", dateConfidence: "confirmed" },
    { archiveId: "electric-dreams", workerName: "electric-dreams", title: "Electric Dreams", category: "normal", startedOn: "2025-01-31", dateConfidence: "confirmed" },
    { archiveId: "the-stunt-man", workerName: "the-stunt-man", title: "The Stunt Man", category: "normal", startedOn: "2025-02-26", dateConfidence: "confirmed" },
    { archiveId: "lifeforce", workerName: "lifeforce", title: "Lifeforce", category: "normal", startedOn: "2025-03-29", dateConfidence: "confirmed" },
    { archiveId: "lethal-weapon", workerName: "lethal-weapon", title: "Lethal Weapon", category: "normal", startedOn: "2025-04-26", dateConfidence: "confirmed" },
    { archiveId: "com-for-murder", workerName: "com-for-murder", title: ".com for Murder", category: "normal", startedOn: "2025-05-21", dateConfidence: "confirmed" },
    { archiveId: "uninvited", workerName: "uninvited", title: "Uninvited", category: "normal", startedOn: "2025-06-11", dateConfidence: "estimated" },
    { archiveId: "dragonball-evolution", workerName: "dragonball-evolution", title: "Dragonball Evolution", category: "normal", startedOn: "2025-07-01", dateConfidence: "estimated" },
    { archiveId: "the-fury", workerName: "the-fury", title: "The Fury", category: "normal", startedOn: "2025-07-21", dateConfidence: "estimated" },
    { archiveId: "champagne-and-bullets", workerName: "champagne-and-bullets", title: "Champagne and Bullets", category: "normal", startedOn: "2025-08-18", dateConfidence: "estimated" },
    { archiveId: "tammy-and-the-t-rex", workerName: "tammy-and-the-t-rex", title: "Tammy and the T-Rex", category: "normal", startedOn: "2025-09-17", dateConfidence: "estimated" },
    { archiveId: "innerspace", workerName: "innerspace", title: "Innerspace", category: "normal", startedOn: "2025-09-29", dateConfidence: "confirmed" },
    { archiveId: "maximum-overdrive", workerName: "maximum-overdrive", title: "Maximum Overdrive", category: "normal", startedOn: "2025-10-30", dateConfidence: "confirmed" },
    { archiveId: "toxic-avenger", workerName: "toxic-avenger", title: "The Toxic Avenger", category: "normal", startedOn: "2025-11-26", dateConfidence: "confirmed" },
    { archiveId: "the-fanatic", workerName: "fanatic", title: "The Fanatic", category: "normal", startedOn: "2025-12-19", dateConfidence: "confirmed" },
    { archiveId: "buckaroo-banzai", workerName: "buckaroo-banzai", title: "The Adventures of Buckaroo Banzai Across the 8th Dimension", category: "normal", startedOn: "2026-01-30", dateConfidence: "estimated" },
    { archiveId: "police-story", workerName: "police-story", title: "Police Story", category: "normal", startedOn: "2026-02-23", dateConfidence: "confirmed" },
    { archiveId: "live-wire", workerName: "live-wire", title: "Live Wire", category: "normal", startedOn: "2026-03-18", dateConfidence: "confirmed" },
    { archiveId: "good-luck-have-fun-dont-die", workerName: "good-luck-have-fun-dont-die", title: "Good Luck, Have Fun, Don't Die", category: "normal", startedOn: "2026-04-06", dateConfidence: "confirmed" },
    { archiveId: "the-dead-zone", workerName: "the-dead-zone", title: "The Dead Zone", category: "normal", startedOn: "2026-05-09", dateConfidence: "confirmed" },
    { archiveId: "the-napa-boys", workerName: "the-napa-boys", title: "The Napa Boys", category: "normal", startedOn: "2026-06-06", dateConfidence: "confirmed" },
    { archiveId: "cherry-2000", workerName: "cherry-2000", title: "Cherry 2000", category: "normal", startedOn: "2026-06-27", dateConfidence: "confirmed" },
    { archiveId: "from-beyond", workerName: "from-beyond", title: "From Beyond", category: "normal", startedOn: "2026-07-20", dateConfidence: "confirmed" },
    { archiveId: "mockbuster", workerName: "mock", title: "Mockbuster", category: "normal", startedOn: "2026-08-10", dateConfidence: "confirmed" },
    { archiveId: "the-running-man", workerName: "running", title: "The Running Man", category: "normal", startedOn: "2026-08-29", dateConfidence: "confirmed" },
    { archiveId: "morbius", workerName: "morbius", title: "Morbius", category: "punishment", startedOn: "2024-05-07", dateConfidence: "confirmed" },
    { archiveId: "clifford", workerName: "clifford", title: "Clifford", category: "punishment", startedOn: "2025-02-27", dateConfidence: "confirmed" },
    { archiveId: "joker-folie-a-deux", workerName: "joker", title: "Joker: Folie à Deux", category: "punishment", startedOn: "2025-11-09", dateConfidence: "confirmed" }
];
const LEGACY_MOVIE_IDENTITIES = new Map([
    ["fanatic", { archiveId: "the-fanatic", title: "The Fanatic" }],
    ["mock", { archiveId: "mockbuster", title: "Mockbuster" }],
    ["running", { archiveId: "the-running-man", title: "The Running Man" }],
    ["peter", { archiveId: "peter-five-eight", title: "Peter Five Eight" }],
    ["joker", { archiveId: "joker-folie-a-deux", title: "Joker: Folie à Deux" }]
]);
// Archive ids that a stale client may still send after the corresponding app state
// was migrated to a title kebab-case id. Values are the canonical replacements.
const LEGACY_ARCHIVE_ID_ALIASES = new Map([
    ["movie-1154538", "nirvanna-the-band-the-show-the-movie"]
]);
const PRODUCTION_APP_ORIGINS = new Set([
    'https://chunkplayer.com',
    'https://www.chunkplayer.com',
    'https://chunkplayer.barnaby.tv',
    'https://quickreactor.github.io'
]);
const TRUSTED_DEVELOPMENT_ORIGINS = new Set([
    'http://192.168.1.99:5500',
    'http://100.100.1.99:5500',
    'https://192.168.1.99:5500',
    'https://100.100.1.99:5500',
    'https://chipmunk-mermaid.ts.net:5500'
]);

function getCorsHeaders(request, env) {
    const origin = request.headers.get('Origin');
    const isLocalOrigin = origin && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
    const allowedOrigin = PRODUCTION_APP_ORIGINS.has(origin)
        || isLocalOrigin
        || TRUSTED_DEVELOPMENT_ORIGINS.has(origin)
        ? origin
        : null;

    if (!allowedOrigin) return { Vary: 'Origin' };
    return {
        'Access-Control-Allow-Origin': allowedOrigin,
        'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Max-Age': '86400',
        Vary: 'Origin'
    };
}

function getRequiredClearance(pathname) {
    if (pathname === '/' || pathname === '/get-daily-data' || pathname === '/movie-start-history' || pathname === '/chunkiverse-state' || pathname === '/chunkiverse/dry-run/preview' || pathname === '/chunkiverse/retry' || pathname === '/get-graffiti' || pathname === '/submit-graffiti' || pathname === '/community-clips' || pathname === '/community-clips/list') {
        return 0;
    }
    if (['/self-morb', '/report-punishment', '/clear-graffiti', '/set-logo-bg-color', '/upload-poster'].includes(pathname)) {
        return 1;
    }
    if (pathname.startsWith('/chunkiverse/jobs/') || [
        '/test-roll', '/state', '/add-normal-movie', '/remove-normal-movie',
        '/add-punishment-movie', '/add-reward-movie', '/set-normal-pointer',
        '/set-punishment-pointer', '/set-reward-pointer', '/set-jokerless-days',
        '/set-jokerless-days-old', '/update-graffiti', '/admin/forced-roll',
        '/admin/movie-start-history', '/admin/finish-active-normal-movie', '/refresh-daily-data',
        '/chunkiverse/dry-run', '/admin/chunkiverse/migrate',
        '/admin/chunkiverse/preparation-context', '/admin/chunkiverse/prepared'
    ].includes(pathname)) {
        return 2;
    }
    return 0;
}

async function handleCommunityClipUpload(request, env, corsHeaders) {
    if (request.method !== 'POST') {
        return new Response('POST required', { status: 405, headers: corsHeaders });
    }

    const clientAddress = request.headers.get('CF-Connecting-IP') || 'unknown';
    const rateLimit = env.CLIP_UPLOAD_RATE_LIMITER
        ? await env.CLIP_UPLOAD_RATE_LIMITER.limit({ key: clientAddress })
        : { success: true };
    if (!rateLimit.success) {
        return Response.json({ success: false, error: 'Too many clip uploads. Please try again shortly.' }, { status: 429, headers: corsHeaders });
    }

    let formData;
    try {
        formData = await request.formData();
    } catch {
        return Response.json({ success: false, error: 'A multipart clip upload is required.' }, { status: 400, headers: corsHeaders });
    }

    const file = formData.get('file');
    let metadata;
    try {
        metadata = JSON.parse(formData.get('metadata'));
    } catch {
        return Response.json({ success: false, error: 'Valid clip metadata is required.' }, { status: 400, headers: corsHeaders });
    }

    if (!(file instanceof File) || file.type !== 'video/mp4' || file.size === 0 || file.size > MAX_COMMUNITY_CLIP_BYTES) {
        return Response.json({ success: false, error: 'Choose a non-empty MP4 no larger than 8MB.' }, { status: 400, headers: corsHeaders });
    }

    const dailyData = await env.MOVIE_STORAGE.get('daily_data', { type: 'json' });
    const normalMovie = dailyData?.normalMovie;
    const identity = movieHistoryIdentity(normalMovie);
    const chunks = Array.isArray(normalMovie?.chunks) ? normalMovie.chunks : [];
    const chunkIndex = metadata?.sourceChunkIndex;
    const startTime = Number(metadata?.startTime);
    const endTime = Number(metadata?.endTime);
    // A stale browser tab may still hold a pre-migration archive id. Accept the
    // legacy alias so the clip lands in the canonical, renamed storage paths.
    if (metadata?.archiveId !== identity.archiveId && LEGACY_ARCHIVE_ID_ALIASES.get(metadata?.archiveId) === identity.archiveId) {
        metadata.archiveId = identity.archiveId;
    }
    const validMovie = identity.archiveId && metadata?.archiveId === identity.archiveId;
    const validSource = Number.isInteger(chunkIndex)
        && chunkIndex >= 0
        && chunkIndex < chunks.length
        && metadata?.sourceUrl === chunks[chunkIndex];
    const validTrim = Number.isFinite(startTime)
        && Number.isFinite(endTime)
        && startTime >= 0
        && endTime > startTime
        && endTime - startTime <= 8.1;
    if (!validMovie || !validSource || !validTrim) {
        return Response.json({ success: false, error: 'This clip does not match the current normal movie.' }, { status: 409, headers: corsHeaders });
    }

    const bytes = await file.arrayBuffer();
    const signature = bytes.byteLength >= 8 ? new Uint8Array(bytes, 4, 4) : new Uint8Array();
    if (signature.length !== 4 || String.fromCharCode(...signature) !== 'ftyp') {
        return Response.json({ success: false, error: 'The uploaded file is not a valid MP4.' }, { status: 400, headers: corsHeaders });
    }

    const contentHash = await sha1Hex(bytes);
    // Community clips live entirely in B2, named by content hash, so the sidecar
    // doubles as the upload receipt: one exact-key download answers whether we
    // have seen these exact bytes before. The lookup is best effort — when it
    // cannot run (e.g. a write-only application key) we continue, because hash
    // naming keeps a re-upload idempotent (it overwrites the same keys).
    const rawPrefix = `${COMMUNITY_MEDIA_PREFIX}/clips/${identity.archiveId}/raw/`;
    const objectKey = `${rawPrefix}${contentHash}.mp4`;
    const sidecarKey = `${rawPrefix}${contentHash}.json`;
    let existingSidecar = null;
    try {
        existingSidecar = await fetchJsonFromB2(env, sidecarKey);
    } catch (error) {
        console.error('Community clip lookup failed; continuing with the upload.', error);
    }
    if (existingSidecar) {
        return Response.json({ success: true, duplicate: true, clipId: existingSidecar.clipId, objectKey: existingSidecar.objectKey || objectKey }, { headers: corsHeaders });
    }

    const receivedAt = new Date().toISOString();
    const clipId = `${compactIsoTimestamp(receivedAt)}-${crypto.randomUUID()}`;
    await uploadBytesToB2(env, {
        objectKey,
        bytes,
        contentType: 'video/mp4',
        cacheControl: 'private, no-store'
    });

    const storedMetadata = {
        schemaVersion: 1,
        clipId,
        objectKey,
        contentHash,
        createdAt: receivedAt,
        clientCreatedAt: typeof metadata.createdAt === 'string' ? metadata.createdAt : null,
        movie: identity,
        sourceChunkIndex: chunkIndex,
        sourceUrl: chunks[chunkIndex],
        startTime,
        endTime,
        includeAudio: metadata.includeAudio !== false,
        originalFilename: file.name || null
    };
    try {
        await uploadJsonToB2(env, sidecarKey, storedMetadata);
    } catch (error) {
        // B2 is the single source of truth and hash-named keys make retries
        // idempotent: a re-upload overwrites the same MP4 and sidecar. A missing
        // sidecar only costs the listing endpoint one entry, so it is logged
        // rather than failing the upload.
        console.error('Community clip metadata sidecar upload failed.', error);
    }

    return Response.json({ success: true, duplicate: false, clipId, objectKey }, { status: 201, headers: corsHeaders });
}

async function stageCommunityReelTransition(env, state, normalMovie, now = new Date()) {
    const current = movieHistoryIdentity(normalMovie);
    if (!current.archiveId) return;
    state.communityMedia ||= {};
    const previous = state.communityMedia.lastPlayedNormalMovie;
    if (!previous?.archiveId || previous.archiveId === current.archiveId) {
        state.communityMedia.lastPlayedNormalMovie = current;
        return;
    }

    const pending = await env.MOVIE_STORAGE.get(COMMUNITY_REEL_PENDING_KEY, { type: 'json' });
    if (pending) {
        console.warn(`A community reel job is still pending; ${previous.archiveId} will be retried on the next scheduled run.`);
        return;
    }

    const createdAt = now.toISOString();
    const job = {
        schemaVersion: 1,
        jobId: `reel-${previous.archiveId}`,
        type: 'movie-reel',
        createdAt,
        readyAfter: createdAt,
        movie: previous,
        inputPrefix: `${COMMUNITY_MEDIA_PREFIX}/clips/${previous.archiveId}/raw/`,
        outputKey: `${COMMUNITY_MEDIA_PREFIX}/clips/${previous.archiveId}/final/${previous.archiveId}-community-reel.mp4`,
        ordering: 'createdAt',
        edit: { transition: 'hard-cut' }
    };
    await env.MOVIE_STORAGE.put(COMMUNITY_REEL_PENDING_KEY, JSON.stringify(job));
    state.communityMedia.lastPlayedNormalMovie = current;
}

async function stageWeeklyGraffitiSnapshot(env, previousDailyData, now = new Date()) {
    const existingPending = await env.MOVIE_STORAGE.get(COMMUNITY_GRAFFITI_PENDING_KEY, { type: 'json' });
    if (existingPending) return;

    const entries = await env.MOVIE_STORAGE.get('daily_graffiti', { type: 'json' });
    if (!Array.isArray(entries) || entries.length === 0) return;
    const normalMovie = previousDailyData?.normalMovie;
    const posterUrl = normalMovie?.posterUrl || normalMovie?.poster;
    const movie = movieHistoryIdentity(normalMovie);
    if (!posterUrl || !movie.archiveId) {
        console.error('Weekly graffiti was not cleared because its normal-movie poster could not be identified.');
        return;
    }

    const weekEnding = getAucklandDate(now);
    const snapshot = {
        schemaVersion: 1,
        snapshotId: `graffiti-${weekEnding}-${movie.archiveId}`,
        createdAt: now.toISOString(),
        weekEnding,
        postAfter: addCalendarDays(weekEnding, 2),
        movie,
        posterUrl,
        entries
    };
    await env.MOVIE_STORAGE.put(COMMUNITY_GRAFFITI_PENDING_KEY, JSON.stringify(snapshot));

    const latestEntries = await env.MOVIE_STORAGE.get('daily_graffiti', { type: 'json' });
    const capturedIds = new Set(entries.map(entry => entry?.id).filter(Boolean));
    const remaining = Array.isArray(latestEntries)
        ? latestEntries.filter(entry => !capturedIds.has(entry?.id))
        : [];
    await env.MOVIE_STORAGE.put('daily_graffiti', JSON.stringify(remaining));
}

async function processPendingCommunityMedia(env) {
    const reelJob = await env.MOVIE_STORAGE.get(COMMUNITY_REEL_PENDING_KEY, { type: 'json' });
    if (reelJob) {
        await uploadJsonToB2(env, `${COMMUNITY_MEDIA_PREFIX}/jobs/ready/${reelJob.jobId}.json`, reelJob);
        await env.MOVIE_STORAGE.delete(COMMUNITY_REEL_PENDING_KEY);
    }

    const graffitiSnapshot = await env.MOVIE_STORAGE.get(COMMUNITY_GRAFFITI_PENDING_KEY, { type: 'json' });
    if (!graffitiSnapshot) return;
    const imageKey = `${COMMUNITY_MEDIA_PREFIX}/graffiti/${graffitiSnapshot.weekEnding}/${graffitiSnapshot.movie.archiveId}.png`;
    const image = await renderGraffitiSnapshot(env, graffitiSnapshot);
    await uploadBytesToB2(env, {
        objectKey: imageKey,
        bytes: image,
        contentType: 'image/png',
        cacheControl: 'public, max-age=31536000, immutable'
    });
    const job = {
        schemaVersion: 1,
        jobId: graffitiSnapshot.snapshotId,
        type: 'weekly-graffiti',
        createdAt: graffitiSnapshot.createdAt,
        postAfter: graffitiSnapshot.postAfter,
        weekEnding: graffitiSnapshot.weekEnding,
        movie: graffitiSnapshot.movie,
        imageKey
    };
    await uploadJsonToB2(env, `${COMMUNITY_MEDIA_PREFIX}/jobs/ready/${job.jobId}.json`, job);
    await env.MOVIE_STORAGE.delete(COMMUNITY_GRAFFITI_PENDING_KEY);
}

async function renderGraffitiSnapshot(env, snapshot) {
    if (!env.BROWSER?.quickAction) throw new Error('The BROWSER binding is not configured.');
    const html = buildGraffitiSnapshotHtml(snapshot);
    const response = await env.BROWSER.quickAction('screenshot', {
        html,
        selector: '#poster',
        viewport: { width: 1500, height: 2400, deviceScaleFactor: 1 },
        waitForSelector: { selector: '#render-ready', visible: true, timeout: 60000 },
        screenshotOptions: { type: 'png', optimizeForSpeed: true }
    });
    if (!response.ok) throw new Error(`Browser Run screenshot failed (${response.status}): ${await response.text()}`);
    return response.arrayBuffer();
}

function buildGraffitiSnapshotHtml(snapshot) {
    const data = JSON.stringify({ posterUrl: snapshot.posterUrl, entries: snapshot.entries }).replaceAll('<', '\\u003c');
    return `<!doctype html>
<html><head><meta charset="utf-8"><style>
*{box-sizing:border-box}html,body{margin:0;background:transparent}#poster{position:relative;width:1400px;overflow:hidden;background:#111}#poster-image{display:block;width:100%;height:auto}.layer{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}.text{position:absolute;z-index:2;white-space:pre-wrap;font-weight:700;line-height:1.05;text-align:center;overflow-wrap:anywhere}.drawing{z-index:1}
</style><script src="https://cdnjs.cloudflare.com/ajax/libs/fabric.js/5.3.1/fabric.min.js"><\/script></head>
<body><div id="poster"><img id="poster-image"><div id="layers" class="layer"></div></div>
<script>(async()=>{const payload=${data};const poster=document.getElementById('poster');const image=document.getElementById('poster-image');const layers=document.getElementById('layers');image.src=payload.posterUrl;await new Promise((resolve,reject)=>{image.onload=resolve;image.onerror=()=>reject(new Error('Poster failed to load'));});poster.style.height=(1400*image.naturalHeight/image.naturalWidth)+'px';const fontMap={'sans-serif':'Segoe UI,Arial,sans-serif','serif':'Georgia,serif','monospace':'Courier New,monospace','cursive':'Comic Sans MS,cursive','fantasy':'Anton,Impact,sans-serif','system-ui':'system-ui,sans-serif','rounded':'Varela Round,sans-serif','typewriter':'Special Elite,Courier New,monospace','graffiti-marker':'Permanent Marker,cursive'};const drawings=[];for(const entry of payload.entries){if(entry&&entry.type==='drawing'&&entry.data){drawings.push(new Promise(resolve=>{const canvas=document.createElement('canvas');canvas.className='layer drawing';canvas.width=Number(entry.width)||1400;canvas.height=Number(entry.height)||2000;layers.appendChild(canvas);const surface=new fabric.StaticCanvas(canvas,{width:canvas.width,height:canvas.height,renderOnAddRemove:false});surface.loadFromJSON(entry.data,()=>{surface.renderAll();resolve();});}));continue;}if(!entry||typeof entry.text!=='string')continue;const el=document.createElement('div');el.className='text';el.textContent=entry.text;el.style.left=Number(entry.x)+'%';el.style.top=Number(entry.y)+'%';const size=Number(entry.fontSize)||4;el.style.fontSize=(size>30?size:size*20)+'px';el.style.transform='translate(-50%,-50%) rotate('+(Number(entry.rotation)||0)+'deg)';el.style.color=entry.color||'#fff';el.style.fontFamily=fontMap[entry.font]||fontMap['sans-serif'];el.style.textShadow=entry.shadowEnabled?(Number(entry.shadowOffset)||2)+'px '+(Number(entry.shadowOffset)||2)+'px '+(Number(entry.shadowBlur)||4)+'px rgba(0,0,0,'+(Number(entry.shadowOpacity)||.8)+')':'none';layers.appendChild(el);}await Promise.all(drawings);await document.fonts.ready;const ready=document.createElement('i');ready.id='render-ready';ready.style.position='absolute';ready.style.left='1px';ready.style.top='1px';document.body.appendChild(ready);})().catch(error=>{document.body.dataset.error=error.message;});<\/script></body></html>`;
}

async function uploadJsonToB2(env, objectKey, value) {
    return uploadBytesToB2(env, {
        objectKey,
        bytes: textEncoder.encode(JSON.stringify(value, null, 2)),
        contentType: 'application/json',
        cacheControl: 'private, no-store'
    });
}

async function uploadBytesToB2(env, { objectKey, bytes, contentType, cacheControl }) {
    const authorization = await getB2Authorization(env);
    const uploadUrlResponse = await fetch(`${authorization.auth.apiUrl}/b2api/v2/b2_get_upload_url`, {
        method: 'POST',
        headers: { Authorization: authorization.auth.authorizationToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ bucketId: authorization.bucketId })
    });
    if (!uploadUrlResponse.ok) throw new Error(`B2 upload URL request failed (${uploadUrlResponse.status}).`);
    const uploadTarget = await uploadUrlResponse.json();
    const body = bytes instanceof ArrayBuffer ? bytes : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const uploadResponse = await fetch(uploadTarget.uploadUrl, {
        method: 'POST',
        headers: {
            Authorization: uploadTarget.authorizationToken,
            'X-Bz-File-Name': encodeURIComponent(objectKey).replaceAll('%2F', '/'),
            'X-Bz-Content-Sha1': await sha1Hex(body),
            'Content-Type': contentType,
            'X-Bz-Info-b2-cache-control': encodeURIComponent(cacheControl)
        },
        body
    });
    if (!uploadResponse.ok) throw new Error(`B2 upload failed (${uploadResponse.status}): ${await uploadResponse.text()}`);
    return uploadResponse.json();
}

async function getB2Authorization(env) {
    if (!env.B2_KEY_ID || !env.B2_APPLICATION_KEY || !env.B2_BUCKET_NAME) {
        throw new Error('Backblaze B2 secrets are not configured.');
    }
    const authorization = btoa(`${env.B2_KEY_ID}:${env.B2_APPLICATION_KEY}`);
    const authResponse = await fetch('https://api.backblazeb2.com/b2api/v2/b2_authorize_account', {
        headers: { Authorization: `Basic ${authorization}` }
    });
    if (!authResponse.ok) throw new Error(`B2 authorization failed (${authResponse.status}).`);
    const auth = await authResponse.json();
    let bucketId = auth.allowed?.bucketId;
    if (!bucketId) {
        const bucketsResponse = await fetch(`${auth.apiUrl}/b2api/v2/b2_list_buckets`, {
            method: 'POST',
            headers: { Authorization: auth.authorizationToken, 'Content-Type': 'application/json' },
            body: JSON.stringify({ accountId: auth.accountId, bucketName: env.B2_BUCKET_NAME })
        });
        if (!bucketsResponse.ok) throw new Error(`B2 bucket lookup failed (${bucketsResponse.status}).`);
        const buckets = await bucketsResponse.json();
        bucketId = buckets.buckets?.find(bucket => bucket.bucketName === env.B2_BUCKET_NAME)?.bucketId;
        if (!bucketId) throw new Error(`B2 bucket '${env.B2_BUCKET_NAME}' was not found.`);
    }
    return { auth, bucketId };
}

/**
 * Download one object by name and parse its JSON body. Returns null on a 404
 * (anything else is treated as a hard failure), so callers can use it as an
 * "exists?" check on an exact key.
 */
async function fetchJsonFromB2(env, objectKey) {
    const { auth } = await getB2Authorization(env);
    if (!auth.downloadUrl) throw new Error('B2 authorization did not include a download URL.');
    const response = await fetch(`${auth.downloadUrl}/file/${encodeURIComponent(env.B2_BUCKET_NAME)}/${encodeURIComponent(objectKey).replaceAll('%2F', '/')}`, {
        headers: { Authorization: auth.authorizationToken }
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`B2 file download failed (${response.status}).`);
    const bodyText = await response.text();
    try {
        return JSON.parse(bodyText);
    } catch {
        return null;
    }
}

/**
 * Page through b2_list_file_names up to maxResults. Returns plain file entries
 * ({ fileName, fileId, contentLength, ... }).
 */
async function listB2FileNames(env, { auth, bucketId }, prefix, { maxResults = 500 } = {}) {
    const files = [];
    let startFileName = null;
    while (files.length < maxResults) {
        const body = startFileName
            ? { bucketId, prefix, startFileName, maxFileCount: Math.min(1000, maxResults - files.length) }
            : { bucketId, prefix, maxFileCount: Math.min(1000, maxResults - files.length) };
        const response = await fetch(`${auth.apiUrl}/b2api/v2/b2_list_file_names`, {
            method: 'POST',
            headers: { Authorization: auth.authorizationToken, 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        if (!response.ok) throw new Error(`B2 file listing failed (${response.status}).`);
        const payload = await response.json();
        files.push(...(payload.files || []));
        startFileName = payload.nextFileName || null;
        if (!startFileName || (payload.files || []).length === 0) break;
    }
    return files;
}

/**
 * Community clip sidecars follow community-media/clips/{archiveId}/raw/{hash}.json
 */
const COMMUNITY_CLIP_SIDECAR_PATTERN = /^community-media\/clips\/[^/]+\/raw\/[^/]+\.json$/;

async function handleCommunityClipListing(url, env, corsHeaders) {
    const requestedArchiveId = url.searchParams.get('archiveId');
    let prefix = `${COMMUNITY_MEDIA_PREFIX}/clips/`;
    if (requestedArchiveId) {
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(requestedArchiveId)) {
            return Response.json({ success: false, error: 'archiveId must be lowercase kebab-case.' }, { status: 400, headers: corsHeaders });
        }
        prefix += `${requestedArchiveId.toLowerCase()}/raw/`;
    }

    const clips = [];
    try {
        const authorization = await getB2Authorization(env);
        const sidecarNames = (await listB2FileNames(env, authorization, prefix, { maxResults: 500 }))
            .map(file => file.fileName)
            .filter(name => COMMUNITY_CLIP_SIDECAR_PATTERN.test(name));
        const sidecars = await Promise.all(sidecarNames.map(name => fetchJsonFromB2(env, name).catch(() => null)));
        for (const sidecar of sidecars) {
            if (sidecar && (sidecar.schemaVersion === 1 || typeof sidecar.clipId === 'string')) clips.push(sidecar);
        }
    } catch (error) {
        return Response.json({ success: false, error: `Community clip listing failed: ${error.message}` }, { status: 502, headers: corsHeaders });
    }
    clips.sort((left, right) => String(right.createdAt || '').localeCompare(String(left.createdAt || '')));
    return Response.json({
        schemaVersion: 1,
        archiveId: requestedArchiveId ? requestedArchiveId.toLowerCase() : null,
        count: clips.length,
        clips
    }, { headers: corsHeaders });
}

async function sha1Hex(bytes) {
    const digest = await crypto.subtle.digest('SHA-1', bytes);
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function compactIsoTimestamp(value) {
    return value.replace(/[-:.]/g, '');
}

function getAucklandWeekday(date = new Date()) {
    return new Intl.DateTimeFormat('en-US', { timeZone: 'Pacific/Auckland', weekday: 'long' }).format(date);
}

function addCalendarDays(dateString, days) {
    const date = new Date(`${dateString}T12:00:00.000Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
}

async function handleAdminLogin(request, env, corsHeaders) {
    if (request.method !== 'POST') {
        return new Response('POST required', { status: 405, headers: corsHeaders });
    }

    if (!env.ADMIN_LEVEL_1_PASSWORD || !env.ADMIN_LEVEL_2_PASSWORD || !env.ADMIN_SESSION_SECRET) {
        console.error('Admin authentication secrets are not configured.');
        return Response.json({ success: false, error: 'Admin login is not configured' }, { status: 503, headers: corsHeaders });
    }

    const rateLimit = env.ADMIN_LOGIN_RATE_LIMITER
        ? await env.ADMIN_LOGIN_RATE_LIMITER.limit({ key: request.headers.get('CF-Connecting-IP') || 'unknown' })
        : { success: true };
    if (!rateLimit.success) {
        return Response.json({ success: false, error: 'Too many login attempts. Please try again shortly.' }, { status: 429, headers: corsHeaders });
    }

    let password;
    try {
        ({ password } = await request.json());
    } catch {
        return Response.json({ success: false, error: 'A password is required' }, { status: 400, headers: corsHeaders });
    }

    if (typeof password !== 'string' || password.length === 0) {
        return Response.json({ success: false, error: 'A password is required' }, { status: 400, headers: corsHeaders });
    }

    let level = 0;
    if (await secureStringEquals(password, env.ADMIN_LEVEL_2_PASSWORD, env.ADMIN_SESSION_SECRET)) {
        level = 2;
    } else if (await secureStringEquals(password, env.ADMIN_LEVEL_1_PASSWORD, env.ADMIN_SESSION_SECRET)) {
        level = 1;
    }

    if (!level) {
        return Response.json({ success: false, error: 'Invalid clearance code' }, { status: 401, headers: corsHeaders });
    }

    const token = await createSessionToken(level, env.ADMIN_SESSION_SECRET);
    return Response.json({ success: true, level, token, expiresIn: SESSION_DURATION_SECONDS }, { headers: corsHeaders });
}

async function getSessionClearance(request, env) {
    if (!env.ADMIN_SESSION_SECRET) return null;
    const authorization = request.headers.get('Authorization') || '';
    if (!authorization.startsWith('Bearer ')) return null;

    const token = authorization.slice('Bearer '.length);
    const [encodedPayload, encodedSignature, extra] = token.split('.');
    if (!encodedPayload || !encodedSignature || extra) return null;

    let payload;
    try {
        payload = JSON.parse(new TextDecoder().decode(fromBase64Url(encodedPayload)));
    } catch {
        return null;
    }
    if (!payload || ![1, 2].includes(payload.level) || !Number.isInteger(payload.exp) || payload.exp <= Math.floor(Date.now() / 1000)) {
        return null;
    }

    try {
        const key = await getHmacKey(env.ADMIN_SESSION_SECRET);
        const valid = await crypto.subtle.verify('HMAC', key, fromBase64Url(encodedSignature), textEncoder.encode(encodedPayload));
        return valid ? { level: payload.level, exp: payload.exp } : null;
    } catch {
        return null;
    }
}

async function createSessionToken(level, sessionSecret) {
    const now = Math.floor(Date.now() / 1000);
    const payload = toBase64Url(textEncoder.encode(JSON.stringify({ level, iat: now, exp: now + SESSION_DURATION_SECONDS })));
    const key = await getHmacKey(sessionSecret);
    const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, textEncoder.encode(payload)));
    return `${payload}.${toBase64Url(signature)}`;
}

async function secureStringEquals(candidate, expected, sessionSecret) {
    if (typeof candidate !== 'string' || typeof expected !== 'string') return false;
    const key = await getHmacKey(sessionSecret);
    const expectedProof = await crypto.subtle.sign('HMAC', key, textEncoder.encode(`password:${expected}`));
    return crypto.subtle.verify('HMAC', key, expectedProof, textEncoder.encode(`password:${candidate}`));
}

async function getHmacKey(secret) {
    return crypto.subtle.importKey('raw', textEncoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

function toBase64Url(bytes) {
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/g, '');
}

function fromBase64Url(value) {
    const padded = value.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - value.length % 4) % 4);
    const binary = atob(padded);
    return Uint8Array.from(binary, character => character.charCodeAt(0));
}

function getAucklandDate(date = new Date()) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Pacific/Auckland', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(date);
    const getPart = type => parts.find(part => part.type === type)?.value;
    return `${getPart('year')}-${getPart('month')}-${getPart('day')}`;
}

function isValidCalendarDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function movieStartRecordKey(record) {
    return `${record.category}:${record.archiveId}`;
}

function validateMovieStartRecord(record) {
    if (!record || typeof record !== 'object') return 'A movie history record is required';
    if (typeof record.archiveId !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(record.archiveId)) {
        return 'archiveId must be a lowercase kebab-case identifier';
    }
    if (typeof record.workerName !== 'string' || !record.workerName.trim()) return 'workerName is required';
    if (typeof record.title !== 'string' || !record.title.trim()) return 'title is required';
    if (!['normal', 'punishment'].includes(record.category)) return 'category must be normal or punishment';
    if (!isValidCalendarDate(record.startedOn)) return 'startedOn must be a real YYYY-MM-DD date';
    if (!['confirmed', 'estimated'].includes(record.dateConfidence)) return 'dateConfidence must be confirmed or estimated';
    if (record.tmdbId !== undefined && record.tmdbId !== null
        && (!Number.isInteger(record.tmdbId) || record.tmdbId < 1)) return 'tmdbId must be a positive integer';
    if (record.tmdbMediaType !== undefined && record.tmdbMediaType !== null
        && !['movie', 'tv'].includes(record.tmdbMediaType)) return 'tmdbMediaType must be movie or tv';
    return null;
}

function sanitizeMovieStartRecord(record) {
    return {
        archiveId: record.archiveId.trim(),
        workerName: record.workerName.trim(),
        title: record.title.trim(),
        ...(Number.isInteger(record.tmdbId) && record.tmdbId > 0 ? { tmdbId: record.tmdbId } : {}),
        ...(['movie', 'tv'].includes(record.tmdbMediaType) ? { tmdbMediaType: record.tmdbMediaType } : {}),
        category: record.category,
        startedOn: record.startedOn,
        dateConfidence: record.dateConfidence
    };
}

function sortMovieStartHistory(records) {
    return records.sort((left, right) => left.startedOn.localeCompare(right.startedOn)
        || left.category.localeCompare(right.category)
        || left.archiveId.localeCompare(right.archiveId));
}

function ensureMovieStartHistory(state) {
    const records = [];
    const seen = new Set();
    const candidates = Array.isArray(state.movieStartHistory) ? state.movieStartHistory : [];
    for (const candidate of candidates) {
        if (validateMovieStartRecord(candidate)) continue;
        const record = sanitizeMovieStartRecord(candidate);
        const key = movieStartRecordKey(record);
        if (seen.has(key)) continue;
        seen.add(key);
        records.push(record);
    }
    for (const seed of MOVIE_START_HISTORY_SEED) {
        const key = movieStartRecordKey(seed);
        if (seen.has(key)) continue;
        seen.add(key);
        records.push({ ...seed });
    }
    state.movieStartHistoryVersion = MOVIE_START_HISTORY_VERSION;
    state.movieStartHistory = sortMovieStartHistory(records);
    return state;
}

function movieHistoryIdentity(movie) {
    const workerName = typeof movie?.name === 'string' ? movie.name.trim() : '';
    const legacy = LEGACY_MOVIE_IDENTITIES.get(workerName.toLowerCase());
    const archiveId = typeof movie?.archiveId === 'string' && movie.archiveId.trim()
        ? movie.archiveId.trim()
        : legacy?.archiveId || workerName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const title = typeof movie?.archiveTitle === 'string' && movie.archiveTitle.trim()
        ? movie.archiveTitle.trim()
        : legacy?.title || movie?.title || movie?.titles?.[0] || workerName;
    return {
        archiveId, workerName, title,
        ...(Number.isInteger(Number(movie?.tmdbId)) && Number(movie.tmdbId) > 0 ? { tmdbId: Number(movie.tmdbId) } : {}),
        ...(['movie', 'tv'].includes(movie?.tmdbMediaType) ? { tmdbMediaType: movie.tmdbMediaType } : {})
    };
}

function recordMovieStart(state, movie, category, startedOn = getAucklandDate()) {
    if (!movie || !['normal', 'punishment'].includes(category)) return null;
    ensureMovieStartHistory(state);
    const identity = movieHistoryIdentity(movie);
    const record = { ...identity, category, startedOn, dateConfidence: 'confirmed' };
    if (validateMovieStartRecord(record)) return null;
    const key = movieStartRecordKey(record);
    if (state.movieStartHistory.some(item => movieStartRecordKey(item) === key)) return null;
    state.movieStartHistory.push(record);
    sortMovieStartHistory(state.movieStartHistory);
    return record;
}

function summarizeChunkMovie(movie) {
    if (!movie) return null;
    return {
        name: typeof movie.name === 'string' ? movie.name : '',
        pointer: Number.isInteger(movie.pointer) && movie.pointer > 0 ? movie.pointer : 1,
        totalChunks: Array.isArray(movie.chunks) ? movie.chunks.length : 0
    };
}

function getFinishActiveNormalMoviePreview(state, dailyData) {
    const movies = state?.normalMoviesArray;
    const activeMovie = summarizeChunkMovie(movies?.[0]);
    const nextMovie = summarizeChunkMovie(movies?.[1]);
    const todayMovie = summarizeChunkMovie(dailyData?.normalMovie);
    let reason = null;

    if (!state || !dailyData || !Array.isArray(movies)) {
        reason = 'Application state or daily data is missing.';
    } else if (dailyData.morbed) {
        reason = 'Today is a punishment day, so the active normal movie cannot be finished from this control.';
    } else if (movies.length < 2 || !nextMovie) {
        reason = 'There is no next normal movie in the queue.';
    } else if (!activeMovie?.name || !todayMovie?.name) {
        reason = 'The active or published normal movie is invalid.';
    } else if (activeMovie.name !== todayMovie.name) {
        reason = 'The queue has already moved past today\'s published normal movie.';
    } else if (!Array.isArray(movies[1].chunks) || !movies[1].chunks[0]) {
        reason = 'The next normal movie does not have a valid first chunk.';
    }

    return {
        canFinish: reason === null,
        reason,
        todayMovie,
        activeMovie,
        nextMovie
    };
}

async function saveAppState(env, state) {
    ensureMovieStartHistory(state);
    await env.MOVIE_STORAGE.put('app_state', JSON.stringify(state));
    console.log(JSON.stringify({
        event: 'app_state_saved',
        normal: summarizeQueueHead(state.normalMoviesArray),
        punishment: summarizeQueueHead(state.punishmentMoviesArray),
        reward: summarizeQueueHead(state.rewardMoviesArray),
        jokerlessDays: state.jokerlessDays ?? null,
        jokerlessDaysOld: state.jokerlessDaysOld ?? null
    }));
}

function summarizeQueueHead(movieArray) {
    const movie = movieArray?.[0];
    if (!movie) return { name: null, pointer: null };
    return {
        name: movie.name ?? null,
        pointer: Number.isInteger(movie.pointer) && movie.pointer > 0 ? movie.pointer : 1
    };
}

// Chunkiverse only runs when a movie has just started (a new
// movieStartHistory record was created by this request). Failures are
// logged and swallowed so dispatch can never fail the already-saved
// pointer update that triggered it.
async function dispatchChunkiverseForNewRecord(env, state, newRecord, context) {
    if (!newRecord) return [];
    try {
        return await dispatchPendingChunkiverseStarts(env, state, [newRecord]);
    } catch (error) {
        console.error(JSON.stringify({
            event: 'chunkiverse_dispatch_failed',
            context,
            error: error instanceof Error ? error.message : String(error)
        }));
        return [];
    }
}

function isValidForcedRoll(value) {
    const isRealDate = typeof value?.date === 'string'
        && /^\d{4}-\d{2}-\d{2}$/.test(value.date)
        && new Date(`${value.date}T00:00:00.000Z`).toISOString().slice(0, 10) === value.date;
    return Boolean(value)
        && isRealDate
        && Number.isInteger(value.roll)
        && value.roll >= 1
        && value.roll <= 20;
}

/**
 * Read existing poster metadata without manufacturing or advancing daily data.
 */
async function readPosterData(env) {
    const [state, dailyData] = await Promise.all([
        env.MOVIE_STORAGE.get('app_state', { type: 'json' }),
        env.MOVIE_STORAGE.get('daily_data', { type: 'json' })
    ]);
    if (!state || !dailyData) throw new Error('State or daily data missing');
    return { state, dailyData };
}

/** Match identity, never queue position: today's movie may already be exhausted. */
function findPosterMovies({ state, dailyData }, movieName) {
    const matches = movie => movie?.name === movieName;
    return {
        stateMovies: [
            ...(state.normalMoviesArray || []),
            ...(state.punishmentMoviesArray || []),
            ...(state.rewardMoviesArray || [])
        ].filter(matches),
        dailyMovies: [
            dailyData.normalMovie, dailyData.punishmentMovie, dailyData.rewardMovie,
            dailyData.coinFlip?.movie1, dailyData.coinFlip?.movie2
        ].filter(matches)
    };
}

/**
 * Get the current one-clip movie without moving its stored pointer.
 * @param {Array} movieArray
 * @returns {Object|null}
 */
function getCurrentChunkMovie(movieArray) {
    const movie = movieArray?.[0];
    if (!movie) return null;

    const pointer = Number.isInteger(movie.pointer) && movie.pointer > 0
        ? movie.pointer
        : 1;
    return movie.chunks?.[pointer - 1] ? { ...movie, pointer } : null;
}

/**
 * Snapshot one movie chunk for today, then advance the stored queue by one.
 * @param {Array} movieArray
 * @param {string} movieType
 * @returns {Object|null}
 */
function consumeChunkMovie(movieArray, movieType) {
    while (movieArray?.length) {
        const movie = movieArray[0];
        const pointer = Number.isInteger(movie.pointer) && movie.pointer > 0
            ? movie.pointer
            : 1;

        if (movie.chunks?.[pointer - 1]) {
            const movieForToday = { ...movie, pointer };
            movie.pointer = pointer + 1;

            if (movie.pointer > movie.chunks.length) {
                console.log(`Finished ${movieType} movie ${movie.name}. Moving to the next collection.`);
                movieArray.shift();
                if (movieArray[0]) movieArray[0].pointer = 1;
            }

            return movieForToday;
        }

        console.warn(`Skipping invalid or exhausted ${movieType} movie ${movie.name || "(unnamed)"}.`);
        movieArray.shift();
    }

    return null;
}

/**
 * Treat an admin-selected chunk as today's snapshot, then position the queue
 * on the chunk after it. This preserves the daily_data/app_state split used
 * by the scheduled roll.
 * @param {Array} movieArray
 * @param {number} value - Selected 1-based chunk pointer
 */
function advanceChunkQueueFromPointer(movieArray, value) {
    const movie = movieArray?.[0];
    if (!movie) return;

    movie.pointer = value + 1;
    if (movie.pointer > movie.chunks.length) {
        movieArray.shift();
        if (movieArray[0]) movieArray[0].pointer = 1;
    }
}

/**
 * Validate a standard, one-clip-per-play collection before it enters a queue.
 * @param {Object} movie
 * @param {string} movieType
 * @returns {string|null} Validation error, if any
 */
function validateChunkMovie(movie, movieType) {
    if (typeof movie?.archiveId !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(movie.archiveId)) {
        return `${movieType} must provide a lowercase kebab-case archiveId`;
    }
    if (/^(movie|tv)-\d+$/.test(movie.archiveId)) {
        return `${movieType} archiveId '${movie.archiveId}' looks like a bare TMDB id; use the title kebab-case id instead`;
    }
    if (typeof movie.archiveTitle !== "string" || !movie.archiveTitle.trim()) {
        return `${movieType} must provide an archiveTitle`;
    }
    if (!Number.isInteger(Number(movie.tmdbId)) || Number(movie.tmdbId) < 1) {
        return `${movieType} must provide a positive integer tmdbId`;
    }
    if (!['movie', 'tv'].includes(movie.tmdbMediaType)) {
        return `${movieType} must provide tmdbMediaType as movie or tv`;
    }
    if (!movie || !Array.isArray(movie.chunks) || movie.chunks.length === 0) {
        return `${movieType} must provide a non-empty chunks array`;
    }
    if (movie.chunks.some(chunk => typeof chunk !== "string" || !chunk.trim())) {
        return `Every ${movieType.toLowerCase()} chunk must be a non-empty URL string`;
    }
    if (!Array.isArray(movie.titles) || movie.titles.length !== movie.chunks.length) {
        return `${movieType} must provide one title for each chunk`;
    }
    if (movie.pointer !== undefined && (!Number.isInteger(movie.pointer) || movie.pointer < 1 || movie.pointer > movie.chunks.length)) {
        return `${movieType} pointer must be a whole number within its chunks array`;
    }
    return null;
}

/**
 * Validate the active pointer for a standard one-clip-per-play collection.
 * @param {number} value
 * @param {Object} movie
 * @param {string} movieType
 * @returns {string|null} Validation error, if any
 */
function validateChunkPointer(value, movie, movieType) {
    if (!movie) return `No ${movieType.toLowerCase()} movie available`;
    if (!Number.isInteger(value) || value < 1 || value > movie.chunks.length) {
        return `${movieType} pointer must be a whole number within its chunks array`;
    }
    return null;
}

/**
 * Validate a reward collection before it enters the queue.
 * A reward is one ordered list of clips; every critical success needs two.
 * @param {Object} movie
 * @returns {string|null} Validation error, if any
 */
function validateRewardMovie(movie) {
    if (!movie || !Array.isArray(movie.chunks)) {
        return "Reward movies must provide a chunks array";
    }
    if (movie.title !== undefined && (typeof movie.title !== "string" || !movie.title.trim())) {
        return "Reward title must be a non-empty string";
    }
    if (movie.chunks.length === 0 || movie.chunks.length % 2 !== 0) {
        return "Reward chunks must contain an even number of clips";
    }
    if (movie.chunks.some(chunk => typeof chunk !== "string" || !chunk.trim())) {
        return "Every reward chunk must be a non-empty URL string";
    }
    if (movie.pointer !== undefined && (!Number.isInteger(movie.pointer) || movie.pointer < 1 || movie.pointer % 2 === 0)) {
        return "Reward pointer must be an odd positive integer (1, 3, 5, ...)";
    }
    return null;
}

/**
 * Take the current two-clip reward pair and advance the stored queue pointer.
 * The returned object is a snapshot for today's daily_data, so advancing the
 * persisted state cannot change which clips today's client plays.
 * @param {Array} rewardMoviesArray
 * @returns {Object|null}
 */
function consumeRewardMovie(rewardMoviesArray) {
    while (rewardMoviesArray?.length) {
        const rewardMovie = rewardMoviesArray[0];
        const pointer = Number.isInteger(rewardMovie.pointer) && rewardMovie.pointer > 0
            ? rewardMovie.pointer
            : 1;
        const introClip = rewardMovie.chunks?.[pointer - 1];
        const outroClip = rewardMovie.chunks?.[pointer];

        if (pointer % 2 === 1 && introClip && outroClip) {
            const rewardMovieForToday = { ...rewardMovie, pointer };
            rewardMovie.pointer = pointer + 2;

            if (rewardMovie.pointer > rewardMovie.chunks.length - 1) {
                console.log(`Finished reward movie ${rewardMovie.name}. Moving to the next reward collection.`);
                rewardMoviesArray.shift();
                if (rewardMoviesArray[0]) rewardMoviesArray[0].pointer = 1;
            }

            return rewardMovieForToday;
        }

        console.warn(`Skipping invalid or exhausted reward movie ${rewardMovie.name || "(unnamed)"}.`);
        rewardMoviesArray.shift();
    }

    console.warn("Critical success rolled without a valid reward collection.");
    return null;
}

/**
 * Treat an admin-selected reward pair as today's snapshot, then position the
 * queue on the following pair.
 * @param {Array} rewardMoviesArray
 * @param {number} value - Selected odd 1-based pair pointer
 */
function advanceRewardQueueFromPointer(rewardMoviesArray, value) {
    const rewardMovie = rewardMoviesArray?.[0];
    if (!rewardMovie) return;

    rewardMovie.pointer = value + 2;
    if (rewardMovie.pointer > rewardMovie.chunks.length - 1) {
        rewardMoviesArray.shift();
        if (rewardMoviesArray[0]) rewardMoviesArray[0].pointer = 1;
    }
}

/**
 * Get daily_data from KV, or create a minimal version from app_state if it doesn't exist
 * @param {Object} env - Environment with KV bindings
 * @param {Object} state - Current app_state
 * @returns {Promise<Object>} daily_data object
 */
async function getOrCreateDailyData(env, state) {
    const dailyData = await env.MOVIE_STORAGE.get("daily_data", { type: "json" });
    if (dailyData) return dailyData;

    return {
        roll: 0,
        morbed: false,
        criticalRoll: false,
        result: state.normalMoviesArray?.[0]?.name || "",
        normalMovie: state.normalMoviesArray?.[0],
        punishmentMovie: state.punishmentMoviesArray?.[0],
        rewardMovie: state.rewardMoviesArray?.[0],
        jokerlessDays: state.jokerlessDays ?? 0,
        jokerlessDaysOld: state.jokerlessDaysOld ?? 0,
    };
}

/**
 * Rebuild the cached daily digest from the current app_state. Only today's
 * existing roll is retained; movies, pointers, counters, result, and roll
 * flags are regenerated from the authoritative state. The selected clips are
 * consumed exactly as they are during a scheduled roll, keeping app_state one
 * play ahead of the snapshots published in daily_data.
 * @param {Object} env - Environment with KV bindings
 * @param {Object} state - Current app_state
 * @returns {Promise<Object>} Refreshed daily_data object
 */
async function refreshDailyDataFromState(env, state) {
    const existingDailyData = await env.MOVIE_STORAGE.get("daily_data", { type: "json" });
    const roll = Number.isInteger(existingDailyData?.roll) ? existingDailyData.roll : 0;
    const morbed = roll === 1;
    const criticalRoll = roll === 20;
    const normalMovie = morbed
        ? getCurrentChunkMovie(state.normalMoviesArray)
        : consumeChunkMovie(state.normalMoviesArray, "normal");
    const punishmentMovie = morbed
        ? consumeChunkMovie(state.punishmentMoviesArray, "punishment")
        : getCurrentChunkMovie(state.punishmentMoviesArray);
    const rewardMovie = criticalRoll
        ? consumeRewardMovie(state.rewardMoviesArray)
        : state.rewardMoviesArray?.[0] || null;
    const activeMovie = morbed ? punishmentMovie : normalMovie;

    if (!activeMovie) {
        throw new Error('No movie available for the retained roll');
    }

    const dailyData = {
        roll,
        morbed,
        criticalRoll,
        result: activeMovie?.name || "",
        normalMovie,
        punishmentMovie,
        rewardMovie,
        jokerlessDays: state.jokerlessDays ?? 0,
        jokerlessDaysOld: state.jokerlessDaysOld ?? 0
    };

    await saveAppState(env, state);
    await env.MOVIE_STORAGE.put("daily_data", JSON.stringify(dailyData));
    console.log(JSON.stringify({
        event: 'daily_data_refreshed',
        roll,
        morbed,
        criticalRoll,
        result: dailyData.result,
        snapshots: {
            normal: normalMovie?.pointer ?? null,
            punishment: punishmentMovie?.pointer ?? null,
            reward: rewardMovie?.pointer ?? null
        },
        next: {
            normal: summarizeQueueHead(state.normalMoviesArray),
            punishment: summarizeQueueHead(state.punishmentMoviesArray),
            reward: summarizeQueueHead(state.rewardMoviesArray)
        }
    }));
    return dailyData;
}
