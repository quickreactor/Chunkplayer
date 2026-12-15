import { WorkflowEntrypoint } from 'cloudflare:workers';
import { runChunkiverseWorkflow } from './chunkiverse.js';

export class ChunkiverseWorkflow extends WorkflowEntrypoint {
    async run(event, step) {
        return runChunkiverseWorkflow(this.env, event.payload, step);
    }
}
