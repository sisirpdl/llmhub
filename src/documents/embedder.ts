import { initLlama, type LlamaContext } from 'llama.rn';
import { searchModelPath, type SearchModel } from './searchModels';

const CONTEXT = 512;
// Free the memory when nobody is searching; reloading takes well under a second.
const IDLE_MS = 60_000;
// Leave room for the start and end markers.
const MAX_TOKENS = CONTEXT - 8;

let loaded: { id: string; context: LlamaContext } | null = null;
let queue: Promise<unknown> = Promise.resolve();
let idle: ReturnType<typeof setTimeout> | undefined;

/** The native context handles one request at a time. */
function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const result = queue.then(task, task);
  queue = result.catch(() => {});
  return result;
}

async function unload() {
  clearTimeout(idle);
  const previous = loaded;
  loaded = null;
  await previous?.context.release().catch(() => {});
}

async function contextFor(model: SearchModel): Promise<LlamaContext> {
  if (loaded?.id === model.id) return loaded.context;
  await unload();
  const context = await initLlama({
    model: searchModelPath(model),
    embedding: true,
    pooling_type: 'mean',
    n_ctx: CONTEXT,
    n_batch: CONTEXT,
    n_ubatch: CONTEXT,
    // Stay off the GPU, which the chat model may be using.
    n_gpu_layers: 0,
  });
  loaded = { id: model.id, context };
  return context;
}

function embed(model: SearchModel, prefix: string, text: string) {
  return enqueue(async () => {
    const context = await contextFor(model);
    let input = prefix + text;
    // Text over the window silently returns the previous result, so trim first.
    for (;;) {
      const { tokens } = await context.tokenize(input);
      if (tokens.length <= MAX_TOKENS) break;
      input = input.slice(
        0,
        Math.floor((input.length * MAX_TOKENS * 0.95) / tokens.length),
      );
    }
    // Otherwise the context skips words shared with the previous text.
    await context.clearCache();
    const { embedding } = await context.embedding(input, { embd_normalize: 2 });
    if (!embedding.some(number => number !== 0))
      throw new Error('This passage could not be read by the search model.');
    clearTimeout(idle);
    idle = setTimeout(releaseEmbedder, IDLE_MS);
    return embedding;
  });
}

export const embedQuery = (model: SearchModel, text: string) =>
  embed(model, model.queryPrefix, text);
export const embedPassage = (model: SearchModel, text: string) =>
  embed(model, model.passagePrefix, text);
export const releaseEmbedder = () => enqueue(unload);
