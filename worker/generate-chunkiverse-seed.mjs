import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const workerDir = path.dirname(fileURLToPath(import.meta.url));
const archiveDir = path.resolve(workerDir, '..', 'archive');
const context = { window: {} };
vm.createContext(context);

for (const filename of ['data.js', 'verified-connections.js', 'connection-images.js']) {
    vm.runInContext(fs.readFileSync(path.join(archiveDir, filename), 'utf8'), context, { filename });
}

const archive = context.window.CHUNKPLAYER_ARCHIVE;
const verifiedConnections = context.window.CHUNKPLAYER_VERIFIED_CONNECTIONS || [];
const connectionImages = context.window.CHUNKPLAYER_CONNECTION_IMAGES || {};
const moviesById = Object.fromEntries(archive.movies.map(movie => {
    const tmdbSource = movie.sources?.find(source => /themoviedb\.org\/(movie|tv)\/\d+/.test(source.url));
    const match = tmdbSource?.url.match(/themoviedb\.org\/(movie|tv)\/(\d+)/);
    return [movie.id, {
        ...movie,
        ...(match ? { tmdbMediaType: match[1], tmdbId: Number(match[2]) } : {}),
        metadataStatus: match ? 'legacy-awaiting-tmdb-hydration' : 'legacy'
    }];
}));
const themeRegistry = Object.fromEntries((archive.themes || []).map(theme => [theme.id, {
    ...theme,
    status: 'confirmed',
    source: 'legacy-curated'
}]));
const confirmedConnectionsById = Object.fromEntries(verifiedConnections.map(connection => [connection.id, {
    ...connection,
    sourceType: 'legacy-curated'
}]));
const chooserOrder = ['barnaby', 'robert', 'tom'];
const chooserLedger = archive.movies
    .filter(movie => movie.category === 'normal' && chooserOrder.includes(archive.chooserByMovie?.[movie.id]))
    .sort((left, right) => (left.watchedDate || '').localeCompare(right.watchedDate || ''))
    .map(movie => ({ movieId: movie.id, chooser: archive.chooserByMovie[movie.id], startedOn: movie.watchedDate }));

const state = {
    schemaVersion: 1,
    revision: 1,
    updatedAt: new Date().toISOString(),
    migration: {
        source: 'archive static files',
        movieCount: archive.movies.length,
        connectionCount: verifiedConnections.length,
        generatedAt: archive.generated || null
    },
    chooserRotation: {
        order: chooserOrder,
        next: 'tom',
        ledger: chooserLedger
    },
    chooserByMovie: archive.chooserByMovie || {},
    timelineEvents: archive.timelineEvents || [],
    moviesById,
    confirmedConnectionsById,
    themeRegistry,
    connectionImages
};

fs.writeFileSync(path.join(workerDir, 'chunkiverse-seed.json'), `${JSON.stringify(state, null, 2)}\n`, 'utf8');
console.log(`Generated Chunkiverse seed with ${archive.movies.length} movies, ${verifiedConnections.length} connections, and ${Object.keys(themeRegistry).length} themes.`);
