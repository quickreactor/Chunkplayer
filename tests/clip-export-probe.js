// Flagged clip-export tail diagnostics. Loaded by index.html but inert
// unless the page URL contains ?clipProbe=1 (or clipProbe=true). It wraps
// encoders, Mediabunny sinks/conversions, and ClipExportService methods to
// capture the evidence needed to distinguish tail-selection, trim, encoder,
// and muxer faults. It never changes export inputs except for the explicit
// "Export no audio" / "Export forced AVC" probe buttons.
(function (scope) {
    'use strict';

    const VERSION = 'clip-tail-probe-20261218';
    const params = typeof scope.location !== 'undefined'
        ? new URLSearchParams(scope.location.search || '')
        : new URLSearchParams();
    const rawFlag = params.get('clipProbe');
    const enabled = params.has('clipProbe') && !['0', 'false', 'no', 'off'].includes(String(rawFlag).toLowerCase());

    if (!enabled || typeof scope.document === 'undefined') {
        scope.ClipProbe = {
            enabled: false,
            version: VERSION,
            report: () => ({ enabled: false, version: VERSION }),
            reset: () => {}
        };
        if (typeof module !== 'undefined' && module.exports) {
            module.exports = { ClipProbe: scope.ClipProbe, CLIP_PROBE_VERSION: VERSION };
        }
        return;
    }

    const document = scope.document;
    const MAX_ENCODER_EVENTS = 600;
    const MAX_SINK_EVENTS = 250;
    const MAX_SESSION_EVENTS = 250;
    const MAX_GESTURES = 80;
    const MAX_RUNS = 8;
    const MAX_ERRORS = 50;

    const state = {
        startedAt: new Date().toISOString(),
        startedAtMs: nowMs(),
        runSequence: 0,
        activeRun: null,
        nextRunLabel: null,
        runs: [],
        errors: [],
        gestures: [],
        sinkEvents: [],
        sessionEvents: [],
        conversionEvents: [],
        latestSourceAnalysis: null,
        latestSourceAnalysisAt: null,
        lastBlob: null,
        lastBlobLabel: null,
        pendingAnalyses: new Set(),
        patchStatus: {
            videoEncoder: 'not-attempted',
            audioEncoder: 'not-attempted',
            clipExportService: 'not-attempted',
            clipSession: 'not-attempted',
            mediabunnyLibrary: 'waiting-for-library',
            avcRepair: 'not-attempted'
        }
    };

    const encoderState = {
        video: createEncoderState('video'),
        audio: createEncoderState('audio')
    };

    function nowMs() {
        return scope.performance?.now ? scope.performance.now() : Date.now();
    }

    function elapsedMs() {
        return Math.round(nowMs() - state.startedAtMs);
    }

    function isFiniteNumber(value) {
        return typeof value === 'number' && Number.isFinite(value);
    }

    function safeNumber(value) {
        return isFiniteNumber(value) ? value : null;
    }

    function safeValue(value, depth = 0, seen = new WeakSet()) {
        if (value === null || value === undefined) return value ?? null;
        if (typeof value === 'number') return isFiniteNumber(value) ? value : String(value);
        if (typeof value === 'string' || typeof value === 'boolean') return value;
        if (typeof value === 'bigint') return value.toString();
        if (typeof value === 'function') return `[function ${value.name || 'anonymous'}]`;
        if (value instanceof Date) return value.toISOString();
        if (value instanceof Error) return { name: value.name, message: value.message };

        if (depth > 4) return '[depth-limit]';
        if (typeof value === 'object') {
            if (seen.has(value)) return '[circular]';
            seen.add(value);
            try {
                if (Array.isArray(value)) {
                    return value.slice(0, 40).map(item => safeValue(item, depth + 1, seen));
                }
                const result = {};
                const keys = Object.keys(value).slice(0, 40);
                for (const key of keys) {
                    if (key === 'signal' || key === 'onProgress') continue;
                    try {
                        result[key] = safeValue(value[key], depth + 1, seen);
                    } catch (error) {
                        result[key] = `[unreadable: ${error?.message || error}]`;
                    }
                }
                return result;
            } finally {
                seen.delete(value);
            }
        }
        return String(value);
    }

    function errorInfo(error) {
        return {
            name: error?.name || null,
            message: error?.message || String(error || ''),
            stack: typeof error?.stack === 'string' ? error.stack.split('\n').slice(0, 8).join('\n') : null
        };
    }

    function recordError(stage, error) {
        pushCapped(state.errors, {
            atMs: elapsedMs(),
            at: new Date().toISOString(),
            stage,
            runId: state.activeRun?.id || null,
            ...errorInfo(error)
        }, MAX_ERRORS);
        schedulePanelUpdate();
    }

    function pushCapped(list, item, max) {
        list.push(item);
        if (list.length > max) list.splice(0, list.length - max);
        return item;
    }

    function createEncoderState(kind) {
        return {
            kind,
            constructorSeen: false,
            instances: new WeakMap(),
            nextInstanceId: 1,
            configure: [],
            encodes: [],
            flushes: [],
            lifecycle: []
        };
    }

    function encoderInstanceId(kind, instance) {
        const bucket = encoderState[kind];
        let id = bucket.instances.get(instance);
        if (!id) {
            id = bucket.nextInstanceId++;
            bucket.instances.set(instance, id);
        }
        return id;
    }

    function encoderConfigInfo(config) {
        if (!config || typeof config !== 'object') return safeValue(config);
        const pick = {};
        const keys = [
            'codec', 'codecString', 'width', 'height', 'displayWidth', 'displayHeight',
            'bitrate', 'bitrateMode', 'framerate', 'frameRate', 'hardwareAcceleration',
            'latencyMode', 'avc', 'alpha', 'numberOfChannels', 'sampleRate', 'format'
        ];
        for (const key of keys) {
            if (key in config) {
                try { pick[key] = safeValue(config[key]); } catch { pick[key] = '[unreadable]'; }
            }
        }
        return pick;
    }

    function frameInfo(frame) {
        if (!frame || typeof frame !== 'object') return null;
        const info = {};
        const keys = [
            'timestamp', 'duration', 'numberOfFrames', 'sampleRate', 'numberOfChannels',
            'format', 'displayWidth', 'displayHeight', 'codedWidth', 'codedHeight', 'visibleRect'
        ];
        for (const key of keys) {
            try {
                if (key in frame && frame[key] !== undefined) info[key] = safeValue(frame[key]);
            } catch { /* frame may be detached on some browsers */ }
        }
        return info;
    }

    function patchEncoder(kind) {
        const statusKey = kind === 'video' ? 'videoEncoder' : 'audioEncoder';
        const ctor = kind === 'video' ? scope.VideoEncoder : scope.AudioEncoder;
        const bucket = encoderState[kind];
        if (!ctor?.prototype) {
            state.patchStatus[statusKey] = typeof ctor === 'undefined' ? 'constructor-unavailable' : 'prototype-unavailable';
            return;
        }
        bucket.constructorSeen = true;

        const wrap = (methodName, handler) => {
            const original = ctor.prototype[methodName];
            if (typeof original !== 'function') return;
            if (original.__clipProbeWrapped) return;
            const descriptor = Object.getOwnPropertyDescriptor(ctor.prototype, methodName);
            if (descriptor && descriptor.writable === false && !descriptor.set) {
                throw new Error(`${kind} prototype ${methodName} is not writable`);
            }
            const wrapped = function (...args) {
                return handler.call(this, original, args);
            };
            wrapped.__clipProbeWrapped = true;
            wrapped.__clipProbeOriginal = original;
            Object.defineProperty(ctor.prototype, methodName, {
                configurable: true,
                enumerable: descriptor?.enumerable || false,
                writable: true,
                value: wrapped
            });
        };

        try {
            wrap('configure', function (original, args) {
                pushCapped(bucket.configure, {
                    atMs: elapsedMs(),
                    runId: state.activeRun?.id || null,
                    instanceId: encoderInstanceId(kind, this),
                    state: safeValue(this.state),
                    decodeQueueSize: safeNumber(this.decodeQueueSize),
                    encodeQueueSize: safeNumber(this.encodeQueueSize),
                    config: encoderConfigInfo(args[0])
                }, 40);
                return original.apply(this, args);
            });

            wrap('encode', function (original, args) {
                const event = {
                    atMs: elapsedMs(),
                    runId: state.activeRun?.id || null,
                    instanceId: encoderInstanceId(kind, this),
                    state: safeValue(this.state),
                    encodeQueueSize: safeNumber(this.encodeQueueSize),
                    frame: frameInfo(args[0]),
                    options: safeValue(args[1] && typeof args[1] === 'object' ? { keyFrame: args[1].keyFrame } : args[1])
                };
                pushCapped(bucket.encodes, event, MAX_ENCODER_EVENTS);
                schedulePanelUpdate();
                return original.apply(this, args);
            });

            wrap('flush', function (original, args) {
                const event = {
                    atMs: elapsedMs(),
                    runId: state.activeRun?.id || null,
                    instanceId: encoderInstanceId(kind, this),
                    state: safeValue(this.state),
                    encodeQueueSize: safeNumber(this.encodeQueueSize),
                    phase: 'start'
                };
                pushCapped(bucket.flushes, event, 80);
                const result = original.apply(this, args);
                Promise.resolve(result).then(() => {
                    pushCapped(bucket.flushes, { ...event, atMs: elapsedMs(), phase: 'resolved' }, 80);
                    schedulePanelUpdate();
                }).catch(error => {
                    pushCapped(bucket.flushes, { ...event, atMs: elapsedMs(), phase: 'rejected', error: errorInfo(error) }, 80);
                    schedulePanelUpdate();
                });
                return result;
            });

            for (const methodName of ['close', 'reset']) {
                wrap(methodName, function (original, args) {
                    pushCapped(bucket.lifecycle, {
                        atMs: elapsedMs(),
                        runId: state.activeRun?.id || null,
                        instanceId: encoderInstanceId(kind, this),
                        method: methodName,
                        state: safeValue(this.state)
                    }, 80);
                    return original.apply(this, args);
                });
            }
            state.patchStatus[statusKey] = 'patched';
        } catch (error) {
            state.patchStatus[statusKey] = `patch-failed: ${error?.message || error}`;
            recordError(`patch-${kind}-encoder`, error);
        }
    }

    function sampleInfo(sample) {
        if (!sample) return null;
        return {
            timestamp: safeNumber(sample.timestamp),
            duration: safeNumber(sample.duration),
            end: isFiniteNumber(sample.timestamp) && isFiniteNumber(sample.duration)
                ? sample.timestamp + sample.duration
                : null
        };
    }

    function getExporter() {
        const candidates = [
            scope.chunkPlayerApp?.domService?.player?.clipExporter,
            document.getElementById('videoPlayer')?.plyr?.clipExporter,
            document.getElementById('videoPlayer')?.clipExporter
        ];
        return candidates.find(item => item && typeof item === 'object') || null;
    }

    function getMedia() {
        return getExporter()?.media || document.getElementById('videoPlayer') || null;
    }

    function mediaInfo(media) {
        if (!media) return null;
        return {
            currentTime: safeNumber(media.currentTime),
            duration: safeNumber(media.duration),
            playbackRate: safeNumber(media.playbackRate),
            paused: Boolean(media.paused),
            ended: Boolean(media.ended),
            muted: Boolean(media.muted),
            volume: safeNumber(media.volume),
            videoWidth: safeNumber(media.videoWidth),
            videoHeight: safeNumber(media.videoHeight),
            readyState: safeNumber(media.readyState),
            networkState: safeNumber(media.networkState),
            currentSrc: media.currentSrc || media.src || null,
            error: media.error ? { code: media.error.code, message: media.error.message } : null
        };
    }

    function sessionSummary(session) {
        if (!session) return null;
        return {
            sourceUrl: session.sourceUrl || null,
            duration: safeNumber(session.duration),
            firstTimestamp: safeNumber(session.firstTimestamp),
            frameRate: safeNumber(session.frameRate),
            width: safeNumber(session.width),
            height: safeNumber(session.height),
            outputSize: safeValue(session.outputSize),
            hasSourceAudio: Boolean(session.hasSourceAudio),
            audioAvailable: Boolean(session.audioAvailable),
            disposed: Boolean(session.disposed)
        };
    }

    function exporterSnapshot() {
        const exporter = getExporter();
        if (!exporter) return { found: false, media: mediaInfo(getMedia()) };
        const sessionDuration = exporter.session?.duration;
        const startSample = sampleInfo(exporter.startSample);
        const endSample = sampleInfo(exporter.endSample);
        const inclusiveEnd = endSample && isFiniteNumber(sessionDuration)
            ? Math.min(sessionDuration, endSample.end ?? NaN)
            : null;
        return {
            found: true,
            media: mediaInfo(exporter.media),
            isOpen: Boolean(exporter.isOpen),
            isExporting: Boolean(exporter.isExporting),
            isBusy: Boolean(exporter.isBusy),
            includeAudio: Boolean(exporter.includeAudio),
            sourceUrl: exporter.sourceUrl || null,
            sourceGeneration: safeNumber(exporter.sourceGeneration),
            frameRate: safeNumber(exporter.frameRate),
            viewStart: safeNumber(exporter.viewStart),
            viewEnd: safeNumber(exporter.viewEnd),
            session: sessionSummary(exporter.session),
            startSample,
            endSample,
            currentSample: sampleInfo(exporter.currentSample),
            inclusiveEnd: safeNumber(inclusiveEnd),
            selectionDuration: startSample && isFiniteNumber(inclusiveEnd)
                ? inclusiveEnd - startSample.timestamp
                : null,
            lastGestures: state.gestures.slice(-10)
        };
    }

    function trackType(track) {
        if (!track) return null;
        if (track.type) return track.type;
        try { if (track.isVideoTrack?.()) return 'video'; } catch { /* ignore */ }
        try { if (track.isAudioTrack?.()) return 'audio'; } catch { /* ignore */ }
        return null;
    }

    async function tryCall(label, fn) {
        try {
            return { value: await fn(), error: null };
        } catch (error) {
            return { value: null, error: { label, ...errorInfo(error) } };
        }
    }

    async function summarizeTrack(track) {
        if (!track) return null;
        const errors = [];
        const info = { type: trackType(track) };
        const checks = {
            codec: () => track.getCodec?.(),
            canDecode: () => track.canDecode?.(),
            firstTimestamp: () => track.getFirstTimestamp?.(),
            lastTimestamp: () => (typeof track.getLastTimestamp === 'function' ? track.getLastTimestamp() : undefined),
            metadataDuration: () => track.getDurationFromMetadata?.({ skipLiveWait: true }),
            computedDuration: () => track.computeDuration?.({ skipLiveWait: true }),
            packetStats: () => track.computePacketStats?.(512, { skipLiveWait: true })
        };
        for (const [key, fn] of Object.entries(checks)) {
            const { value, error } = await tryCall(key, fn);
            if (error) errors.push(error);
            else if (value !== undefined) info[key] = safeValue(value);
        }
        if (info.type === 'video') {
            for (const [key, fn] of Object.entries({
                displayWidth: () => track.getDisplayWidth?.(),
                displayHeight: () => track.getDisplayHeight?.(),
                codedWidth: () => track.getCodedWidth?.(),
                codedHeight: () => track.getCodedHeight?.()
            })) {
                const { value, error } = await tryCall(key, fn);
                if (error) errors.push(error);
                else if (value !== undefined) info[key] = safeValue(value);
            }
        }
        if (errors.length) info.errors = errors;
        return info;
    }

    async function collectTailSamples(sink, endHint, label) {
        if (!sink?.samples) return { label, error: 'samples() unavailable on this sink' };
        const hint = isFiniteNumber(endHint) && endHint > 0 ? endHint : 0;
        const requestedStart = Math.max(0, hint - 2.5);
        const requestedEnd = hint > 0 ? hint + 0.001 : undefined;
        const samples = [];
        try {
            const iterable = requestedEnd === undefined
                ? sink.samples(requestedStart)
                : sink.samples(requestedStart, requestedEnd);
            for await (const sample of iterable) {
                try {
                    samples.push(sampleInfo(sample));
                } finally {
                    try { sample.close?.(); } catch { /* ignore close failures */ }
                }
                if (samples.length > 500) break;
            }
        } catch (error) {
            return { label, requested: { start: requestedStart, end: requestedEnd ?? null }, error: errorInfo(error), count: samples.length, samples: samples.slice(-40) };
        }
        return {
            label,
            requested: { start: requestedStart, end: requestedEnd ?? null },
            count: samples.length,
            first: samples[0] || null,
            last: samples[samples.length - 1] || null,
            lastEnd: samples.length ? samples[samples.length - 1].end : null,
            samples: samples.slice(-40)
        };
    }

    async function analyzeSource(session, label = 'manual') {
        const exporter = getExporter();
        const media = mediaInfo(exporter?.media || getMedia());
        const library = session?.library || scope.Mediabunny || null;
        const analysis = {
            label,
            analyzedAt: new Date().toISOString(),
            atMs: elapsedMs(),
            media,
            session: sessionSummary(session),
            exporter: exporterSnapshot(),
            tracks: [],
            tailSamples: {}
        };
        if (!library || !session) {
            analysis.error = 'Mediabunny library or clip session is not available yet.';
            state.latestSourceAnalysis = analysis;
            state.latestSourceAnalysisAt = analysis.analyzedAt;
            return analysis;
        }

        let videoTrack = session.track || null;
        let audioTrack = null;
        const errors = [];
        try { videoTrack = videoTrack || await session.input?.getPrimaryVideoTrack?.(); } catch (error) { errors.push({ label: 'getPrimaryVideoTrack', ...errorInfo(error) }); }
        try { audioTrack = await session.input?.getPrimaryAudioTrack?.(); } catch (error) { errors.push({ label: 'getPrimaryAudioTrack', ...errorInfo(error) }); }

        const uniqueTracks = [...new Set([videoTrack, audioTrack].filter(Boolean))];
        analysis.tracks = await Promise.all(uniqueTracks.map(track => summarizeTrack(track)));
        const videoInfo = analysis.tracks.find(track => track.type === 'video') || {};
        const audioInfo = analysis.tracks.find(track => track.type === 'audio') || {};
        const endCandidates = [
            videoInfo.computedDuration,
            videoInfo.metadataDuration,
            session.duration,
            media?.duration
        ].filter(isFiniteNumber);
        const videoEndHint = endCandidates.length ? Math.max(...endCandidates) : 0;

        if (session.sink) {
            analysis.tailSamples.video = await collectTailSamples(session.sink, videoEndHint, 'session-video-sink');
        }
        if (audioTrack && library.AudioSampleSink) {
            try {
                const sink = new library.AudioSampleSink(audioTrack);
                const audioEndHint = Math.max(videoEndHint, audioInfo.computedDuration || 0, audioInfo.metadataDuration || 0, media?.duration || 0);
                analysis.tailSamples.audio = await collectTailSamples(sink, audioEndHint, 'audio-sink');
            } catch (error) {
                analysis.tailSamples.audio = { label: 'audio-sink', error: errorInfo(error) };
            }
        }
        if (errors.length) analysis.errors = errors;
        analysis.comparisons = {
            mediaDuration: media?.duration ?? null,
            sessionDuration: session.duration ?? null,
            mediaMinusSessionDuration: isFiniteNumber(media?.duration) && isFiniteNumber(session.duration)
                ? media.duration - session.duration
                : null,
            audioMetadataMinusVideoMetadataDuration: isFiniteNumber(audioInfo.metadataDuration) && isFiniteNumber(videoInfo.metadataDuration)
                ? audioInfo.metadataDuration - videoInfo.metadataDuration
                : null,
            audioComputedMinusVideoComputedDuration: isFiniteNumber(audioInfo.computedDuration) && isFiniteNumber(videoInfo.computedDuration)
                ? audioInfo.computedDuration - videoInfo.computedDuration
                : null,
            lastVideoSampleEnd: analysis.tailSamples.video?.lastEnd ?? null,
            videoEndHint
        };
        state.latestSourceAnalysis = analysis;
        state.latestSourceAnalysisAt = analysis.analyzedAt;
        schedulePanelUpdate();
        return analysis;
    }

    async function analyzeBlob(blob, label = 'export') {
        const analysis = {
            label,
            analyzedAt: new Date().toISOString(),
            atMs: elapsedMs(),
            blobSize: safeNumber(blob?.size),
            blobType: blob?.type || null,
            tracks: [],
            tailSamples: {}
        };
        const Service = scope.ClipExportService;
        const library = scope.Mediabunny || (Service ? await Service.loadLibrary().catch(() => null) : null);
        if (!library || !blob) {
            analysis.error = 'Mediabunny library or exported blob is unavailable.';
            return analysis;
        }

        let input = null;
        try {
            const bytes = new Uint8Array(await blob.arrayBuffer());
            analysis.repairDeltaOnResult = Service?.repairAvcConfigurationRecordsToBytes
                ? Service.repairAvcConfigurationRecordsToBytes(bytes).byteLength - bytes.byteLength
                : null;
            input = new library.Input({
                formats: library.ALL_FORMATS,
                source: new library.BufferSource(bytes)
            });
            const tracks = await input.getTracks();
            analysis.tracks = await Promise.all(tracks.map(track => summarizeTrack(track)));

            for (const track of tracks) {
                const info = analysis.tracks.find(item => item.type === trackType(track));
                const endHint = Math.max(info?.computedDuration || 0, info?.metadataDuration || 0);
                const sinkName = trackType(track) === 'audio' ? 'AudioSampleSink' : 'VideoSampleSink';
                if (library[sinkName]) {
                    try {
                        const sink = new library[sinkName](track);
                        analysis.tailSamples[trackType(track)] = await collectTailSamples(sink, endHint, `output-${trackType(track)}`);
                    } catch (error) {
                        analysis.tailSamples[trackType(track)] = { label: `output-${trackType(track)}`, error: errorInfo(error) };
                    }
                }
            }

            const videoInfo = analysis.tracks.find(track => track.type === 'video') || {};
            const audioInfo = analysis.tracks.find(track => track.type === 'audio') || {};
            analysis.comparisons = {
                videoMetadataDuration: videoInfo.metadataDuration ?? null,
                videoComputedDuration: videoInfo.computedDuration ?? null,
                audioMetadataDuration: audioInfo.metadataDuration ?? null,
                audioComputedDuration: audioInfo.computedDuration ?? null,
                audioMinusVideoMetadataDuration: isFiniteNumber(audioInfo.metadataDuration) && isFiniteNumber(videoInfo.metadataDuration)
                    ? audioInfo.metadataDuration - videoInfo.metadataDuration
                    : null,
                audioMinusVideoComputedDuration: isFiniteNumber(audioInfo.computedDuration) && isFiniteNumber(videoInfo.computedDuration)
                    ? audioInfo.computedDuration - videoInfo.computedDuration
                    : null,
                lastVideoSampleEnd: analysis.tailSamples.video?.lastEnd ?? null,
                lastAudioSampleEnd: analysis.tailSamples.audio?.lastEnd ?? null
            };
        } catch (error) {
            analysis.error = errorInfo(error);
            recordError('analyze-output-blob', error);
        } finally {
            try { input?.dispose?.(); } catch { /* ignore */ }
        }
        schedulePanelUpdate();
        return analysis;
    }

    function scheduleAnalysis(promise) {
        state.pendingAnalyses.add(promise);
        promise.finally(() => state.pendingAnalyses.delete(promise)).catch(() => {});
        return promise;
    }

    async function settlePendingAnalyses() {
        while (state.pendingAnalyses.size) {
            await Promise.allSettled([...state.pendingAnalyses]);
        }
    }

    function patchClipExportService() {
        const Service = scope.ClipExportService;
        if (!Service?.prototype) {
            state.patchStatus.clipExportService = 'service-unavailable';
            return;
        }

        try {
            if (typeof Service.prototype.openSource === 'function' && !Service.prototype.openSource.__clipProbeWrapped) {
                const original = Service.prototype.openSource;
                const wrapped = async function (...args) {
                    const started = elapsedMs();
                    try {
                        const session = await original.apply(this, args);
                        pushCapped(state.sessionEvents, {
                            atMs: elapsedMs(),
                            method: 'openSource',
                            durationMs: elapsedMs() - started,
                            sourceUrl: args[0] || null,
                            session: sessionSummary(session),
                            capabilityReport: safeValue(this.capabilityReport)
                        }, MAX_SESSION_EVENTS);
                        scheduleAnalysis(
                            analyzeSource(session, 'openSource')
                                .catch(error => recordError('analyze-source-after-open', error))
                        );
                        return session;
                    } catch (error) {
                        pushCapped(state.sessionEvents, {
                            atMs: elapsedMs(),
                            method: 'openSource',
                            durationMs: elapsedMs() - started,
                            sourceUrl: args[0] || null,
                            error: errorInfo(error),
                            capabilityReport: safeValue(this.capabilityReport)
                        }, MAX_SESSION_EVENTS);
                        recordError('open-source', error);
                        throw error;
                    }
                };
                wrapped.__clipProbeWrapped = true;
                Service.prototype.openSource = wrapped;
            }

            if (typeof Service.prototype.exportClip === 'function' && !Service.prototype.exportClip.__clipProbeWrapped) {
                const original = Service.prototype.exportClip;
                const wrapped = async function (input = {}) {
                    const label = state.nextRunLabel || 'ui-export';
                    state.nextRunLabel = null;
                    const run = {
                        id: ++state.runSequence,
                        label,
                        startedAt: new Date().toISOString(),
                        startedAtMs: elapsedMs(),
                        status: 'running',
                        includeAudio: Boolean(input.includeAudio),
                        args: {
                            startSample: sampleInfo(input.startSample),
                            endSample: sampleInfo(input.endSample),
                            session: sessionSummary(input.session)
                        },
                        exporterBefore: exporterSnapshot(),
                        computedOptions: null,
                        selectionValidation: null,
                        progress: [],
                        result: null,
                        error: null,
                        outputAnalysis: null
                    };
                    try {
                        if (Service.buildConversionOptions && input.session) {
                            run.computedOptions = safeValue(Service.buildConversionOptions({
                                startTime: input.startSample?.timestamp,
                                endTime: Service.inclusiveEnd?.(input.endSample, input.session.duration),
                                width: input.session.outputSize?.width || input.session.width,
                                height: input.session.outputSize?.height || input.session.height,
                                codec: input.session.outputSize?.codec || 'avc',
                                bitrate: input.session.outputSize?.bitrate || Service.getVideoBitrate?.(input.session.outputSize?.width || input.session.width, input.session.outputSize?.height || input.session.height),
                                includeAudio: Boolean(input.includeAudio)
                            }));
                        }
                    } catch (error) {
                        run.computedOptionsError = errorInfo(error);
                    }
                    try {
                        run.selectionValidation = safeValue(Service.validateSelection?.(input.startSample, input.endSample, input.session?.duration));
                    } catch { /* validation is diagnostic only */ }

                    pushCapped(state.runs, run, MAX_RUNS);
                    state.activeRun = run;
                    const originalProgress = typeof input.onProgress === 'function' ? input.onProgress : null;
                    let lastPercent = -1;
                    const wrappedInput = {
                        ...input,
                        onProgress: progress => {
                            const percent = Math.round(Math.max(0, Math.min(1, Number(progress) || 0)) * 100);
                            if (percent !== lastPercent && (percent % 5 === 0 || percent === 0 || percent === 100)) {
                                lastPercent = percent;
                                run.progress.push({ atMs: elapsedMs(), percent });
                            }
                            if (originalProgress) originalProgress(progress);
                        }
                    };

                    try {
                        const result = await original.apply(this, [wrappedInput]);
                        run.status = 'succeeded';
                        run.endedAt = new Date().toISOString();
                        run.endedAtMs = elapsedMs();
                        run.durationMs = run.endedAtMs - run.startedAtMs;
                        run.result = {
                            blobType: result?.blob?.type || null,
                            blobSize: safeNumber(result?.blob?.size),
                            width: safeNumber(result?.width),
                            height: safeNumber(result?.height),
                            duration: safeNumber(result?.duration),
                            startTime: safeNumber(result?.startTime),
                            endTime: safeNumber(result?.endTime)
                        };
                        run.exporterAfter = exporterSnapshot();
                        if (result?.blob) {
                            state.lastBlob = result.blob;
                            state.lastBlobLabel = label;
                            scheduleAnalysis(
                                analyzeBlob(result.blob, label)
                                    .then(analysis => { run.outputAnalysis = analysis; })
                                    .catch(error => recordError('analyze-output-after-export', error))
                            );
                        }
                        console.info('[ClipProbe] export finished', { id: run.id, label, result: run.result });
                        return result;
                    } catch (error) {
                        run.status = 'failed';
                        run.endedAt = new Date().toISOString();
                        run.endedAtMs = elapsedMs();
                        run.durationMs = run.endedAtMs - run.startedAtMs;
                        run.error = errorInfo(error);
                        run.exporterAfter = exporterSnapshot();
                        recordError('export-clip', error);
                        throw error;
                    } finally {
                        if (state.activeRun === run) state.activeRun = null;
                        schedulePanelUpdate();
                    }
                };
                wrapped.__clipProbeWrapped = true;
                Service.prototype.exportClip = wrapped;
            }

            if (typeof Service.repairAvcConfigurationRecordsToBytes === 'function' && !Service.repairAvcConfigurationRecordsToBytes.__clipProbeWrapped) {
                const original = Service.repairAvcConfigurationRecordsToBytes;
                const wrapped = function (...args) {
                    const source = args[0];
                    const sourceLength = source?.byteLength ?? null;
                    const result = original.apply(this, args);
                    state.patchStatus.avcRepair = `patched; last delta=${(result?.byteLength ?? 0) - (sourceLength ?? 0)}`;
                    pushCapped(state.conversionEvents, {
                        atMs: elapsedMs(),
                        runId: state.activeRun?.id || null,
                        type: 'avc-repair',
                        sourceBytes: sourceLength,
                        resultBytes: result?.byteLength ?? null,
                        delta: isFiniteNumber(sourceLength) && isFiniteNumber(result?.byteLength) ? result.byteLength - sourceLength : null
                    }, 50);
                    return result;
                };
                wrapped.__clipProbeWrapped = true;
                Service.repairAvcConfigurationRecordsToBytes = wrapped;
            }
            state.patchStatus.clipExportService = 'patched';
        } catch (error) {
            state.patchStatus.clipExportService = `patch-failed: ${error?.message || error}`;
            recordError('patch-clip-export-service', error);
        }

        patchClipSession();
    }

    function patchClipSession() {
        const Session = scope.MediabunnyClipSession;
        if (!Session?.prototype) {
            state.patchStatus.clipSession = 'session-unavailable';
            return;
        }
        try {
            const wrap = (methodName, handler) => {
                const original = Session.prototype[methodName];
                if (typeof original !== 'function' || original.__clipProbeWrapped) return;
                const wrapped = function (...args) { return handler.call(this, original, args); };
                wrapped.__clipProbeWrapped = true;
                Session.prototype[methodName] = wrapped;
            };
            wrap('resolveSample', async function (original, args) {
                const started = elapsedMs();
                try {
                    const result = await original.apply(this, args);
                    pushCapped(state.sessionEvents, {
                        atMs: elapsedMs(),
                        method: 'resolveSample',
                        durationMs: elapsedMs() - started,
                        requested: safeNumber(args[0]),
                        returned: sampleInfo(result),
                        sessionDuration: safeNumber(this.duration),
                        firstTimestamp: safeNumber(this.firstTimestamp)
                    }, MAX_SESSION_EVENTS);
                    schedulePanelUpdate();
                    return result;
                } catch (error) {
                    pushCapped(state.sessionEvents, {
                        atMs: elapsedMs(),
                        method: 'resolveSample',
                        durationMs: elapsedMs() - started,
                        requested: safeNumber(args[0]),
                        error: errorInfo(error)
                    }, MAX_SESSION_EVENTS);
                    recordError('resolve-sample', error);
                    throw error;
                }
            });
            wrap('getAdjacentFrame', async function (original, args) {
                const started = elapsedMs();
                try {
                    const result = await original.apply(this, args);
                    pushCapped(state.sessionEvents, {
                        atMs: elapsedMs(),
                        method: 'getAdjacentFrame',
                        durationMs: elapsedMs() - started,
                        currentTimestamp: safeNumber(args[0]),
                        direction: safeNumber(args[1]),
                        returned: sampleInfo(result),
                        sessionDuration: safeNumber(this.duration)
                    }, MAX_SESSION_EVENTS);
                    schedulePanelUpdate();
                    return result;
                } catch (error) {
                    pushCapped(state.sessionEvents, {
                        atMs: elapsedMs(),
                        method: 'getAdjacentFrame',
                        durationMs: elapsedMs() - started,
                        currentTimestamp: safeNumber(args[0]),
                        direction: safeNumber(args[1]),
                        error: errorInfo(error)
                    }, MAX_SESSION_EVENTS);
                    recordError('get-adjacent-frame', error);
                    throw error;
                }
            });
            state.patchStatus.clipSession = 'patched';
        } catch (error) {
            state.patchStatus.clipSession = `patch-failed: ${error?.message || error}`;
            recordError('patch-clip-session', error);
        }
    }

    function summarizeConversionOptions(options = {}) {
        return {
            trim: safeValue(options.trim),
            tracks: safeValue(options.tracks),
            video: options.video && typeof options.video === 'object' && !Array.isArray(options.video)
                ? safeValue({
                    width: options.video.width,
                    height: options.video.height,
                    fit: options.video.fit,
                    codec: options.video.codec,
                    bitrate: options.video.bitrate,
                    frameRate: options.video.frameRate,
                    hardwareAcceleration: options.video.hardwareAcceleration,
                    forceTranscode: options.video.forceTranscode
                })
                : safeValue(options.video),
            audio: safeValue(options.audio)
        };
    }

    function summarizeTracks(tracks) {
        if (!Array.isArray(tracks)) return null;
        return tracks.slice(0, 20).map(item => {
            const track = item?.track || item;
            return {
                type: trackType(track),
                reason: item?.reason || null,
                trackOptions: safeValue(item?.trackOptions)
            };
        });
    }

    function patchSinkPrototype(sinkName, ctor) {
        if (!ctor?.prototype) return;
        const wrap = (methodName, handler) => {
            const original = ctor.prototype[methodName];
            if (typeof original !== 'function' || original.__clipProbeWrapped) return;
            try {
                const wrapped = function (...args) { return handler.call(this, original, args); };
                wrapped.__clipProbeWrapped = true;
                ctor.prototype[methodName] = wrapped;
            } catch (error) {
                recordError(`patch-${sinkName}-${methodName}`, error);
            }
        };

        wrap('getSample', async function (original, args) {
            const started = elapsedMs();
            try {
                const sample = await original.apply(this, args);
                pushCapped(state.sinkEvents, {
                    atMs: elapsedMs(),
                    sink: sinkName,
                    method: 'getSample',
                    durationMs: elapsedMs() - started,
                    requested: safeValue(args),
                    returned: sampleInfo(sample)
                }, MAX_SINK_EVENTS);
                return sample;
            } catch (error) {
                pushCapped(state.sinkEvents, {
                    atMs: elapsedMs(),
                    sink: sinkName,
                    method: 'getSample',
                    durationMs: elapsedMs() - started,
                    requested: safeValue(args),
                    error: errorInfo(error)
                }, MAX_SINK_EVENTS);
                throw error;
            }
        });

        wrap('samples', function (original, args) {
            const self = this;
            const started = elapsedMs();
            const iterable = original.apply(self, args);
            return (async function* () {
                let count = 0;
                let first = null;
                let last = null;
                try {
                    for await (const sample of iterable) {
                        const info = sampleInfo(sample);
                        if (!first) first = info;
                        last = info;
                        count += 1;
                        if (count <= 3 || count % 25 === 0) {
                            pushCapped(state.sinkEvents, {
                                atMs: elapsedMs(),
                                sink: sinkName,
                                method: 'samples',
                                requested: safeValue(args),
                                countSoFar: count,
                                sample: info
                            }, MAX_SINK_EVENTS);
                        }
                        yield sample;
                    }
                    pushCapped(state.sinkEvents, {
                        atMs: elapsedMs(),
                        sink: sinkName,
                        method: 'samples-complete',
                        durationMs: elapsedMs() - started,
                        requested: safeValue(args),
                        count,
                        first,
                        last
                    }, MAX_SINK_EVENTS);
                } catch (error) {
                    pushCapped(state.sinkEvents, {
                        atMs: elapsedMs(),
                        sink: sinkName,
                        method: 'samples-error',
                        durationMs: elapsedMs() - started,
                        requested: safeValue(args),
                        count,
                        first,
                        last,
                        error: errorInfo(error)
                    }, MAX_SINK_EVENTS);
                    throw error;
                } finally {
                    schedulePanelUpdate();
                }
            })();
        });
    }

    function patchConversion(lib) {
        const Conversion = lib.Conversion;
        if (!Conversion) return;
        try {
            if (typeof Conversion.init === 'function' && !Conversion.init.__clipProbeWrapped) {
                const original = Conversion.init;
                const wrapped = async function (...args) {
                    const options = args[0] || {};
                    const started = elapsedMs();
                    const result = await original.apply(this, args);
                    pushCapped(state.conversionEvents, {
                        atMs: elapsedMs(),
                        runId: state.activeRun?.id || null,
                        type: 'conversion-init',
                        durationMs: elapsedMs() - started,
                        options: summarizeConversionOptions(options),
                        isValid: Boolean(result?.isValid),
                        utilizedTracks: summarizeTracks(result?.utilizedTracks),
                        discardedTracks: summarizeTracks(result?.discardedTracks)
                    }, 50);
                    schedulePanelUpdate();
                    return result;
                };
                wrapped.__clipProbeWrapped = true;
                Conversion.init = wrapped;
            }
        } catch (error) {
            recordError('patch-conversion-init', error);
        }

        try {
            const proto = Conversion.prototype;
            if (proto && typeof proto.execute === 'function' && !proto.execute.__clipProbeWrapped) {
                const original = proto.execute;
                const wrapped = async function (...args) {
                    const started = elapsedMs();
                    pushCapped(state.conversionEvents, {
                        atMs: elapsedMs(),
                        runId: state.activeRun?.id || null,
                        type: 'conversion-execute-start',
                        state: safeValue(this.state)
                    }, 50);
                    try {
                        const result = await original.apply(this, args);
                        pushCapped(state.conversionEvents, {
                            atMs: elapsedMs(),
                            runId: state.activeRun?.id || null,
                            type: 'conversion-execute-end',
                            durationMs: elapsedMs() - started,
                            state: safeValue(this.state)
                        }, 50);
                        schedulePanelUpdate();
                        return result;
                    } catch (error) {
                        pushCapped(state.conversionEvents, {
                            atMs: elapsedMs(),
                            runId: state.activeRun?.id || null,
                            type: 'conversion-execute-error',
                            durationMs: elapsedMs() - started,
                            state: safeValue(this.state),
                            error: errorInfo(error)
                        }, 50);
                        recordError('conversion-execute', error);
                        throw error;
                    }
                };
                wrapped.__clipProbeWrapped = true;
                proto.execute = wrapped;
            }
        } catch (error) {
            recordError('patch-conversion-execute', error);
        }
    }

    const patchedLibraries = new WeakSet();
    function patchMediabunnyLibrary(lib = scope.Mediabunny) {
        if (!lib || patchedLibraries.has(lib)) return;
        patchedLibraries.add(lib);
        patchSinkPrototype('VideoSampleSink', lib.VideoSampleSink);
        patchSinkPrototype('AudioSampleSink', lib.AudioSampleSink);
        patchConversion(lib);
        state.patchStatus.mediabunnyLibrary = 'patched';
        schedulePanelUpdate();
    }

    function startLibraryWatcher() {
        if (scope.Mediabunny) patchMediabunnyLibrary(scope.Mediabunny);
        const timer = scope.setInterval(() => {
            if (scope.Mediabunny) patchMediabunnyLibrary(scope.Mediabunny);
        }, 250);
        // Stop after two minutes; exports lazy-load the library well before then.
        scope.setTimeout(() => scope.clearInterval(timer), 2 * 60 * 1000);
    }

    function encoderRunSummary(run) {
        const forRun = events => events.filter(event => event.runId === run.id);
        const video = forRun(encoderState.video.encodes);
        const audio = forRun(encoderState.audio.encodes);
        return {
            videoEncodeCount: video.length,
            audioEncodeCount: audio.length,
            videoConfigureCount: forRun(encoderState.video.configure).length,
            audioConfigureCount: forRun(encoderState.audio.configure).length,
            lastVideoEncodes: video.slice(-20),
            lastAudioEncodes: audio.slice(-20),
            lastVideoFlushes: encoderState.video.flushes.filter(event => event.runId === run.id).slice(-10),
            lastAudioFlushes: encoderState.audio.flushes.filter(event => event.runId === run.id).slice(-10)
        };
    }

    function comparisonsForReport() {
        const source = state.latestSourceAnalysis;
        const lastRun = [...state.runs].reverse().find(run => run.outputAnalysis);
        const output = lastRun?.outputAnalysis;
        return {
            mediaMinusSessionDuration: source?.comparisons?.mediaMinusSessionDuration ?? null,
            sourceAudioMinusVideo: source?.comparisons?.audioComputedMinusVideoComputedDuration
                ?? source?.comparisons?.audioMetadataMinusVideoMetadataDuration
                ?? null,
            outputAudioMinusVideo: output?.comparisons?.audioMinusVideoComputedDuration
                ?? output?.comparisons?.audioMinusVideoMetadataDuration
                ?? null,
            lastRunId: lastRun?.id || null,
            lastRunLabel: lastRun?.label || null,
            lastOutputVideoLastEnd: output?.comparisons?.lastVideoSampleEnd ?? null,
            lastOutputAudioLastEnd: output?.comparisons?.lastAudioSampleEnd ?? null
        };
    }

    function buildReport() {
        const exporter = getExporter();
        return {
            probe: {
                version: VERSION,
                enabled: true,
                startedAt: state.startedAt,
                generatedAt: new Date().toISOString(),
                generatedAtMs: elapsedMs(),
                patchStatus: { ...state.patchStatus },
                pendingAnalyses: state.pendingAnalyses.size,
                runCount: state.runs.length
            },
            browser: {
                userAgent: scope.navigator?.userAgent || null,
                platform: scope.navigator?.platform || null,
                language: scope.navigator?.language || null,
                secureContext: Boolean(scope.isSecureContext),
                location: {
                    origin: scope.location?.origin || null,
                    pathname: scope.location?.pathname || null,
                    clipProbe: rawFlag
                },
                viewport: {
                    width: scope.innerWidth || null,
                    height: scope.innerHeight || null,
                    devicePixelRatio: safeNumber(scope.devicePixelRatio)
                }
            },
            capabilities: scope.ClipExportService?.getCapabilityReport
                ? safeValue(scope.ClipExportService.getCapabilityReport())
                : null,
            exporter: exporterSnapshot(),
            media: mediaInfo(exporter?.media || getMedia()),
            sourceAnalysis: state.latestSourceAnalysis,
            sourceAnalysisAt: state.latestSourceAnalysisAt,
            runs: state.runs.map(run => ({
                ...safeValue(run),
                encoderSummary: encoderRunSummary(run)
            })),
            encoders: {
                video: {
                    configure: encoderState.video.configure.slice(-20),
                    encodes: encoderState.video.encodes.slice(-160),
                    encodeCount: encoderState.video.encodes.length,
                    flushes: encoderState.video.flushes.slice(-20),
                    lifecycle: encoderState.video.lifecycle.slice(-20)
                },
                audio: {
                    configure: encoderState.audio.configure.slice(-20),
                    encodes: encoderState.audio.encodes.slice(-160),
                    encodeCount: encoderState.audio.encodes.length,
                    flushes: encoderState.audio.flushes.slice(-20),
                    lifecycle: encoderState.audio.lifecycle.slice(-20)
                }
            },
            sessionEvents: state.sessionEvents.slice(-200),
            sinkEvents: state.sinkEvents.slice(-200),
            conversionEvents: state.conversionEvents.slice(-50),
            gestures: state.gestures.slice(-80),
            errors: state.errors.slice(-50),
            lastBlob: state.lastBlob
                ? { label: state.lastBlobLabel, size: safeNumber(state.lastBlob.size), type: state.lastBlob.type || null }
                : null,
            comparisons: comparisonsForReport()
        };
    }

    async function refreshReport({ analyzeSourceNow = false } = {}) {
        await settlePendingAnalyses();
        const exporter = getExporter();
        if (analyzeSourceNow && exporter?.session) {
            try {
                await analyzeSource(exporter.session, 'manual-refresh');
            } catch (error) {
                recordError('manual-source-analysis', error);
            }
        }
        return buildReport();
    }

    async function copyReport() {
        const report = await refreshReport();
        const json = JSON.stringify(report, null, 2);
        try {
            await scope.navigator.clipboard.writeText(json);
            setPanelStatus(`Copied ${json.length.toLocaleString()} chars of debug JSON.`);
        } catch {
            const textarea = panelElements?.textarea;
            if (textarea) {
                textarea.value = json;
                textarea.focus();
                textarea.select();
                const copied = document.execCommand?.('copy');
                setPanelStatus(copied ? 'Copied debug JSON (fallback).' : 'Clipboard blocked — long-press/select the textarea text to copy.');
            } else {
                setPanelStatus('Clipboard blocked and no probe panel is available.');
            }
        }
        return report;
    }

    function downloadJson() {
        const json = JSON.stringify(buildReport(), null, 2);
        const blob = new Blob([json], { type: 'application/json' });
        triggerDownload(URL.createObjectURL(blob), `chunkplayer-clip-probe-${Date.now()}.json`);
        setPanelStatus('Downloaded debug JSON.');
    }

    function downloadMp4() {
        if (!state.lastBlob) {
            setPanelStatus('No exported MP4 captured yet. Run an export first.');
            return;
        }
        triggerDownload(URL.createObjectURL(state.lastBlob), `chunkplayer-clip-probe-${state.lastBlobLabel || 'export'}.mp4`);
        setPanelStatus('Downloading the last captured MP4.');
    }

    function triggerDownload(url, filename) {
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        scope.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    function resetProbe() {
        state.runs.length = 0;
        state.errors.length = 0;
        state.gestures.length = 0;
        state.sinkEvents.length = 0;
        state.sessionEvents.length = 0;
        state.conversionEvents.length = 0;
        state.latestSourceAnalysis = null;
        state.latestSourceAnalysisAt = null;
        state.lastBlob = null;
        state.lastBlobLabel = null;
        state.activeRun = null;
        state.nextRunLabel = null;
        encoderState.video.configure.length = 0;
        encoderState.video.encodes.length = 0;
        encoderState.video.flushes.length = 0;
        encoderState.video.lifecycle.length = 0;
        encoderState.audio.configure.length = 0;
        encoderState.audio.encodes.length = 0;
        encoderState.audio.flushes.length = 0;
        encoderState.audio.lifecycle.length = 0;
        setPanelStatus('Probe evidence cleared. Encoders/services remain patched for the next run.');
        schedulePanelUpdate(true);
    }

    async function exportVariant({ label, includeAudio = true, forceAvc = false }) {
        const exporter = getExporter();
        if (!exporter?.session) throw new Error('Open the clip editor first so a session exists.');
        if (!exporter.startSample || !exporter.endSample) throw new Error('Set both clip handles before using a probe export button.');
        if (exporter.isExporting) throw new Error('An export is already running.');
        if (exporter.session.audioAvailable === false && includeAudio) throw new Error('Source audio is not available for MP4 export in this browser.');

        const Service = scope.ClipExportService;
        const service = exporter.service || new Service();
        const session = exporter.session;
        const originalOutputSize = session.outputSize;
        if (forceAvc && originalOutputSize?.codec !== 'avc') {
            const size = Service.fitWithin(session.width, session.height);
            session.outputSize = {
                codec: 'avc',
                codecString: Service.AVC_CONSTRAINED_BASELINE_CODEC,
                profile: 'probe-forced constrained baseline',
                ...size,
                bitrate: Service.getVideoBitrate(size.width, size.height)
            };
        }
        state.nextRunLabel = label;
        try {
            return await service.exportClip({
                session,
                startSample: exporter.startSample,
                endSample: exporter.endSample,
                signal: new scope.AbortController().signal,
                includeAudio,
                onProgress: () => {}
            });
        } finally {
            if (forceAvc) session.outputSize = originalOutputSize;
        }
    }

    let panelElements = null;
    let panelUpdateTimer = null;
    let panelStatusTimer = null;

    function setPanelStatus(message) {
        if (!panelElements?.status) return;
        panelElements.status.textContent = message;
        scope.clearTimeout(panelStatusTimer);
        panelStatusTimer = scope.setTimeout(() => {
            if (panelElements?.status) panelElements.status.textContent = '';
        }, 6000);
    }

    function schedulePanelUpdate(force = false) {
        if (!panelElements) return;
        if (!force && !panelElements.details.open) return;
        scope.clearTimeout(panelUpdateTimer);
        panelUpdateTimer = scope.setTimeout(() => {
            if (panelElements?.textarea && document.activeElement !== panelElements.textarea) {
                panelElements.textarea.value = JSON.stringify(buildReport(), null, 2);
            }
        }, 250);
    }

    function buildPanel() {
        if (panelElements || !document.body) return;
        const style = document.createElement('style');
        style.id = 'clip-probe-style';
        style.textContent = `
            #clip-probe-panel{position:fixed;left:12px;bottom:12px;z-index:2147483000;max-width:min(94vw,620px);background:#111827;color:#f9fafb;border:1px solid #4b5563;border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,.45);font:13px/1.4 system-ui,sans-serif}
            #clip-probe-panel summary{cursor:pointer;padding:8px 12px;font-weight:700}
            #clip-probe-panel .clip-probe-body{padding:0 10px 10px}
            #clip-probe-panel .clip-probe-actions{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px}
            #clip-probe-panel button{background:#1f2937;color:#f9fafb;border:1px solid #6b7280;border-radius:6px;padding:6px 8px;cursor:pointer}
            #clip-probe-panel button:active{background:#374151}
            #clip-probe-panel textarea{width:min(88vw,580px);height:190px;box-sizing:border-box;background:#030712;color:#d1d5db;border:1px solid #4b5563;border-radius:6px;padding:8px;font:11px/1.35 ui-monospace,SFMono-Regular,monospace}
            #clip-probe-panel .clip-probe-status{min-height:18px;color:#fbbf24}
        `;
        document.head.appendChild(style);

        const panel = document.createElement('details');
        panel.id = 'clip-probe-panel';
        panel.innerHTML = `
            <summary>Clip probe</summary>
            <div class="clip-probe-body">
                <div class="clip-probe-actions">
                    <button type="button" data-probe="refresh">Refresh</button>
                    <button type="button" data-probe="copy">Copy JSON</button>
                    <button type="button" data-probe="download-json">Download JSON</button>
                    <button type="button" data-probe="download-mp4">Download MP4</button>
                    <button type="button" data-probe="no-audio">Export no audio</button>
                    <button type="button" data-probe="forced-avc">Export forced AVC</button>
                    <button type="button" data-probe="reset">Reset</button>
                </div>
                <div class="clip-probe-status" role="status"></div>
                <textarea readonly aria-label="Clip probe JSON report"></textarea>
            </div>`;
        document.body.appendChild(panel);
        panelElements = {
            details: panel,
            textarea: panel.querySelector('textarea'),
            status: panel.querySelector('.clip-probe-status')
        };
        panel.addEventListener('toggle', () => schedulePanelUpdate(true));
        panel.addEventListener('click', async event => {
            const button = event.target.closest?.('[data-probe]');
            if (!button) return;
            const action = button.dataset.probe;
            button.disabled = true;
            try {
                if (action === 'refresh') {
                    await refreshReport({ analyzeSourceNow: true });
                    setPanelStatus('Report refreshed.');
                } else if (action === 'copy') {
                    await copyReport();
                } else if (action === 'download-json') {
                    downloadJson();
                } else if (action === 'download-mp4') {
                    downloadMp4();
                } else if (action === 'reset') {
                    resetProbe();
                } else if (action === 'no-audio') {
                    setPanelStatus('Exporting probe variant without audio…');
                    await exportVariant({ label: 'probe-no-audio', includeAudio: false });
                    setPanelStatus('No-audio probe export finished. Refresh/copy when analysis completes.');
                } else if (action === 'forced-avc') {
                    setPanelStatus('Exporting probe variant with forced AVC…');
                    await exportVariant({ label: 'probe-forced-avc', includeAudio: true, forceAvc: true });
                    setPanelStatus('Forced-AVC probe export finished. Refresh/copy when analysis completes.');
                }
            } catch (error) {
                recordError(`probe-panel-${action}`, error);
                setPanelStatus(error?.message || String(error));
            } finally {
                button.disabled = false;
                schedulePanelUpdate(true);
            }
        });
        schedulePanelUpdate(true);
    }

    function recordGesture(event) {
        if (panelElements?.details.contains(event.target)) return;
        const labelled = event.target?.closest?.('[data-drag], [data-clip], .clip-overview, .clip-timeline');
        if (!labelled) return;
        const rect = labelled.getBoundingClientRect?.();
        const ratio = rect && rect.width > 0 ? (event.clientX - rect.left) / rect.width : null;
        pushCapped(state.gestures, {
            atMs: elapsedMs(),
            type: event.type,
            drag: labelled.dataset?.drag || null,
            clipAction: labelled.dataset?.clip || null,
            className: typeof labelled.className === 'string' ? labelled.className : null,
            clientX: safeNumber(event.clientX),
            clientY: safeNumber(event.clientY),
            ratio: safeNumber(ratio),
            exporter: (() => {
                const exporter = getExporter();
                if (!exporter) return null;
                return {
                    isOpen: Boolean(exporter.isOpen),
                    startSample: sampleInfo(exporter.startSample),
                    endSample: sampleInfo(exporter.endSample),
                    sessionDuration: safeNumber(exporter.session?.duration),
                    mediaCurrentTime: safeNumber(exporter.media?.currentTime),
                    mediaDuration: safeNumber(exporter.media?.duration)
                };
            })()
        }, MAX_GESTURES);
        schedulePanelUpdate();
    }

    function install() {
        patchEncoder('video');
        patchEncoder('audio');
        patchClipExportService();
        startLibraryWatcher();
        document.addEventListener('pointerdown', recordGesture, true);
        document.addEventListener('click', recordGesture, true);
        scope.addEventListener('error', event => {
            if (event.error) recordError('window-error', event.error);
        });
        scope.addEventListener('unhandledrejection', event => {
            if (event.reason) recordError('unhandled-rejection', event.reason);
        });
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', buildPanel, { once: true });
        } else {
            buildPanel();
        }
        console.info('[ClipProbe] enabled', { version: VERSION, url: scope.location?.href });
    }

    const api = {
        enabled: true,
        version: VERSION,
        report: buildReport,
        refresh: refreshReport,
        copy: copyReport,
        downloadJson,
        downloadMp4,
        reset: resetProbe,
        analyzeSource: () => {
            const exporter = getExporter();
            return exporter?.session
                ? analyzeSource(exporter.session, 'api')
                : Promise.reject(new Error('No clip session is open yet.'));
        },
        exportNoAudio: () => exportVariant({ label: 'probe-no-audio', includeAudio: false }),
        exportForcedAvc: () => exportVariant({ label: 'probe-forced-avc', includeAudio: true, forceAvc: true }),
        exporterSnapshot,
        // Exposed for quick console checks: ClipProbe.state / ClipProbe.encoders
        state,
        encoders: encoderState
    };
    scope.ClipProbe = api;

    install();

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = { ClipProbe: api, CLIP_PROBE_VERSION: VERSION };
    }
})(typeof window !== 'undefined' ? window : globalThis);
