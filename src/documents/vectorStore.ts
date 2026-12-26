import RNFS from 'react-native-fs';
import type { DocumentRecord } from './documentIndex';
import { SEARCH_MODELS, type SearchModel } from './searchModels';

const vectorPath = (document: DocumentRecord, modelId: string) =>
  `${document.path.slice(0, document.path.lastIndexOf('/'))}/${
    document.id
  }.${modelId}.vectors.json`;

/** Cosine similarity ignores scale, so each vector uses the full int8 range. */
export function quantize(values: number[]): Int8Array {
  const peak = values.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
  return Int8Array.from(values, value =>
    peak ? Math.round((value / peak) * 127) : 0,
  );
}

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return normA && normB ? dot / Math.sqrt(normA * normB) : 0;
}

/** Vectors follow passage order. A shorter list means indexing was interrupted. */
export async function loadVectors(
  document: DocumentRecord,
  model: SearchModel,
): Promise<Int8Array[]> {
  try {
    const path = vectorPath(document, model.id);
    if (!(await RNFS.exists(path))) return [];
    const saved = JSON.parse(await RNFS.readFile(path, 'utf8'));
    if (
      saved.version !== 1 ||
      saved.model !== model.sha256 ||
      saved.contentHash !== document.contentHash ||
      !Array.isArray(saved.vectors)
    )
      return [];
    return saved.vectors.map((text: string) =>
      Int8Array.from(atob(text), character => character.charCodeAt(0)),
    );
  } catch {
    return []; // The index can always be rebuilt from the passages.
  }
}

export async function saveVectors(
  document: DocumentRecord,
  model: SearchModel,
  vectors: Int8Array[],
): Promise<void> {
  await RNFS.writeFile(
    vectorPath(document, model.id),
    JSON.stringify({
      version: 1,
      model: model.sha256,
      contentHash: document.contentHash,
      vectors: vectors.map(vector =>
        btoa(String.fromCharCode(...new Uint8Array(vector.buffer))),
      ),
    }),
    'utf8',
  );
}

export async function deleteVectors(
  document: DocumentRecord,
  modelIds: string[] = SEARCH_MODELS.map(model => model.id),
): Promise<void> {
  for (const id of modelIds) {
    const path = vectorPath(document, id);
    if (await RNFS.exists(path)) await RNFS.unlink(path);
  }
}
