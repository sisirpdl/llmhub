import RNFS from 'react-native-fs';
import {
  artifactPath,
  downloadVerifiedArtifact,
  type DownloadProgress,
} from '../models/modelStore';

export type SearchModelId = 'multilingual' | 'english';

export type SearchModel = {
  id: SearchModelId;
  name: string;
  detail: string;
  fileName: string;
  url: string;
  byteSize: number;
  sha256: string;
  license: string;
  /** Prefixes the model was trained with; empty when it uses none. */
  queryPrefix: string;
  passagePrefix: string;
  /** Differs by model: E5 scores even unrelated text above 0.7. Matches below this cosine similarity are treated as unrelated. */
  minimumSimilarity: number;
};

export const SEARCH_MODELS: SearchModel[] = [
  {
    id: 'multilingual',
    name: 'Same meaning, many languages',
    detail:
      'Also finds parts that say it differently, in more than 90 languages.',
    fileName: 'search-multilingual-e5-small-q8_0.gguf',
    url: 'https://huggingface.co/TwinSunsLLC/multilingual-e5-small-gguf/resolve/b6cac9615d4ecce28d7f22539b7322d695fc2886/multilingual-e5-small-q8_0.gguf',
    byteSize: 132439008,
    sha256: 'e011debc1208e31bf7b6aebee2d9fc8bd2ca11694a77ed66ac9d0c9d0a877c93',
    license: 'MIT',
    queryPrefix: 'query: ',
    passagePrefix: 'passage: ',
    minimumSimilarity: 0.775,
  },
  {
    id: 'english',
    name: 'Same meaning, English only',
    detail: 'Also finds parts that say it differently. Smaller and faster.',
    fileName: 'search-all-minilm-l6-v2-q8_0.gguf',
    url: 'https://huggingface.co/second-state/All-MiniLM-L6-v2-Embedding-GGUF/resolve/544f204f2eaa2d71361ffc74d6df7170285b286a/all-MiniLM-L6-v2-Q8_0.gguf',
    byteSize: 25008064,
    sha256: '263215c3cadd6e16740741a7624ab4cbb6c8e777688bd5331ecfbf5681c2f8ed',
    license: 'Apache-2.0',
    queryPrefix: '',
    passagePrefix: '',
    minimumSimilarity: 0.18,
  },
];

export const searchModel = (id: string | null): SearchModel | undefined =>
  SEARCH_MODELS.find(model => model.id === id);

export const searchModelPath = (model: SearchModel) =>
  artifactPath(model.fileName);

/** The checksum is verified on download, so later checks only compare size. */
export async function isSearchModelInstalled(
  model: SearchModel,
): Promise<boolean> {
  const path = searchModelPath(model);
  return (
    (await RNFS.exists(path)) &&
    Number((await RNFS.stat(path)).size) === model.byteSize
  );
}

export async function downloadSearchModel(
  model: SearchModel,
  onProgress: (progress: DownloadProgress) => void,
): Promise<void> {
  await downloadVerifiedArtifact(model, onProgress);
}

export async function deleteSearchModel(model: SearchModel): Promise<void> {
  const path = searchModelPath(model);
  for (const file of [path, `${path}.part`])
    if (await RNFS.exists(file)) await RNFS.unlink(file);
}
