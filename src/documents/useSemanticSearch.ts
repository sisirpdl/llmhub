import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type {
  DocumentChunk,
  DocumentRecord,
  RetrievedChunk,
} from './documentIndex';
import { embedPassage, embedQuery, releaseEmbedder } from './embedder';
import {
  deleteSearchModel,
  downloadSearchModel,
  isSearchModelInstalled,
  SEARCH_MODELS,
  searchModel,
  type SearchModelId,
} from './searchModels';
import {
  cosine,
  deleteVectors,
  loadVectors,
  quantize,
  saveVectors,
} from './vectorStore';

const KEY = '@llmhub/search-model-v1';
const SAVE_EVERY = 100;
const message = (cause: unknown, fallback: string) =>
  cause instanceof Error ? cause.message : fallback;

/** Optional meaning-based ranking. Without a chosen model, search stays keyword-only. */
export function useSemanticSearch(
  documents: DocumentRecord[],
  chunks: DocumentChunk[],
  paused: boolean,
) {
  const [selected, setSelected] = useState<SearchModelId | null>(null);
  const [installed, setInstalled] = useState<SearchModelId[]>([]);
  const [download, setDownload] = useState<{
    id: SearchModelId;
    percent: number;
  } | null>(null);
  const [indexing, setIndexing] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [error, setError] = useState('');
  const [foreground, setForeground] = useState(true);
  const vectors = useRef(new Map<string, Int8Array[]>());
  const mounted = useRef(true);
  const busy = useRef(false);
  const run = useRef<Promise<void>>(Promise.resolve());
  const model = searchModel(selected);
  const ready = Boolean(model && installed.includes(model.id));

  const refresh = useCallback(async () => {
    const found: SearchModelId[] = [];
    for (const item of SEARCH_MODELS)
      if (await isSearchModelInstalled(item)) found.push(item.id);
    if (mounted.current) setInstalled(found);
  }, []);

  useEffect(() => {
    mounted.current = true;
    (async () => {
      const saved = searchModel(await AsyncStorage.getItem(KEY));
      await refresh();
      if (mounted.current && saved) setSelected(saved.id);
    })().catch(() => {});
    const state = AppState.addEventListener('change', next => {
      // 'inactive' covers iOS system prompts, where the app is still visible.
      if (next === 'inactive') return;
      setForeground(next === 'active');
      if (next !== 'active') releaseEmbedder();
    });
    const memory = AppState.addEventListener('memoryWarning', () => {
      releaseEmbedder();
    });
    return () => {
      mounted.current = false;
      state.remove();
      memory.remove();
      releaseEmbedder();
    };
  }, [refresh]);

  useEffect(() => {
    vectors.current = new Map();
  }, [selected]);

  useEffect(() => {
    if (!model || !ready || !foreground || paused) return;
    let cancelled = false;
    async function build() {
      if (cancelled || !model) return;
      const work = [];
      let done = 0;
      let total = 0;
      for (const document of documents) {
        const passages = chunks.filter(
          chunk => chunk.documentId === document.id,
        );
        const existing =
          vectors.current.get(document.id) ||
          (await loadVectors(document, model));
        if (cancelled) return;
        const usable = existing.length <= passages.length ? existing : [];
        vectors.current.set(document.id, usable);
        done += usable.length;
        total += passages.length;
        if (usable.length < passages.length)
          work.push({ document, passages, list: usable });
      }
      if (!work.length) return;
      setError('');
      for (const { document, passages, list } of work) {
        let unsaved = 0;
        try {
          while (list.length < passages.length) {
            if (done % 5 === 0) setIndexing({ done, total });
            const { heading, text } = passages[list.length];
            const values = await embedPassage(
              model,
              heading && !text.includes(heading) ? `${heading}\n${text}` : text,
            );
            // The state update can lag behind the app leaving the foreground.
            if (cancelled || AppState.currentState === 'background') return;
            list.push(quantize(values));
            done += 1;
            unsaved += 1;
            if (unsaved === SAVE_EVERY) {
              await saveVectors(document, model, list);
              unsaved = 0;
            }
          }
        } finally {
          // Keep partial progress so an interrupted index can continue.
          if (unsaved && vectors.current.get(document.id) === list)
            await saveVectors(document, model, list);
        }
      }
    }
    // Wait for the previous run to stop, so two runs never fill the same list.
    run.current = run.current.then(build).catch(cause => {
      if (!cancelled && mounted.current)
        setError(message(cause, 'Documents could not be prepared.'));
    });
    run.current.then(() => {
      if (!cancelled && mounted.current) setIndexing(null);
    });
    return () => {
      cancelled = true;
      setIndexing(null);
    };
  }, [model, ready, foreground, paused, documents, chunks]);

  /** Passages ranked by meaning, or none when no model is ready. */
  async function rank(
    query: string,
    candidates: DocumentChunk[],
  ): Promise<RetrievedChunk[]> {
    if (!model || !ready) return [];
    const positions = new Map<string, number>();
    const indexed = candidates.flatMap(chunk => {
      const position = positions.get(chunk.documentId) || 0;
      positions.set(chunk.documentId, position + 1);
      const vector = vectors.current.get(chunk.documentId)?.[position];
      return vector ? [{ chunk, vector }] : [];
    });
    if (!indexed.length) return [];
    try {
      const target = await embedQuery(model, query);
      return indexed
        .map(({ chunk, vector }) => ({
          ...chunk,
          score: cosine(target, vector),
        }))
        .filter(chunk => chunk.score >= model.minimumSimilarity)
        .sort((a, b) => b.score - a.score);
    } catch (cause) {
      if (mounted.current)
        setError(
          message(
            cause,
            'Searching by meaning is not working, so only the same words are matched.',
          ),
        );
      return []; // Keyword results still answer the question.
    }
  }

  async function choose(id: SearchModelId | null) {
    setError('');
    try {
      if (id) await AsyncStorage.setItem(KEY, id);
      else await AsyncStorage.removeItem(KEY);
      setSelected(id);
      if (!id) await releaseEmbedder();
    } catch (cause) {
      setError(message(cause, 'Your choice could not be saved.'));
    }
  }

  async function install(id: SearchModelId) {
    const item = searchModel(id);
    if (!item || busy.current) return;
    busy.current = true;
    setError('');
    setDownload({ id, percent: 0 });
    try {
      await downloadSearchModel(item, ({ bytesWritten, totalBytes }) => {
        if (mounted.current)
          setDownload({
            id,
            percent: Math.min(
              100,
              Math.floor((bytesWritten / totalBytes) * 100),
            ),
          });
      });
      await refresh();
      await choose(id);
    } catch (cause) {
      if (mounted.current) setError(message(cause, 'Download failed.'));
    } finally {
      busy.current = false;
      if (mounted.current) setDownload(null);
    }
  }

  async function uninstall(id: SearchModelId) {
    const item = searchModel(id);
    if (!item || busy.current) return;
    busy.current = true;
    try {
      if (selected === id) await choose(null);
      await releaseEmbedder();
      await deleteSearchModel(item);
      for (const document of documents) await deleteVectors(document, [id]);
    } catch (cause) {
      setError(message(cause, 'The download could not be deleted.'));
    } finally {
      busy.current = false;
      await refresh().catch(() => {});
    }
  }

  return {
    selected: ready ? selected : null,
    installed,
    download,
    indexing,
    error,
    rank,
    choose,
    install,
    uninstall,
  };
}
export type SemanticSearch = ReturnType<typeof useSemanticSearch>;
