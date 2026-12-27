const mockFiles = new Map<string, string>();
const mockStorage = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: async (key: string) => mockStorage.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      mockStorage.set(key, value);
    },
    removeItem: async (key: string) => {
      mockStorage.delete(key);
    },
  },
}));
jest.mock('react-native-fs', () => ({
  __esModule: true,
  default: {
    exists: async (path: string) => mockFiles.has(path),
    readFile: async (path: string) => mockFiles.get(path),
    writeFile: async (path: string, text: string) => {
      mockFiles.set(path, text);
    },
    unlink: async (path: string) => {
      mockFiles.delete(path);
    },
    stat: async (path: string) => ({ size: Number(mockFiles.get(path)) }),
  },
}));
jest.mock('../models/modelStore', () => ({
  artifactPath: (name: string) => `/models/${name}`,
  downloadVerifiedArtifact: jest.fn(),
}));
jest.mock('./embedder', () => ({
  embedPassage: jest.fn(),
  embedQuery: jest.fn(),
  releaseEmbedder: jest.fn(async () => {}),
}));
import React from 'react';
import Renderer from 'react-test-renderer';
import { downloadVerifiedArtifact } from '../models/modelStore';
import type { DocumentChunk, DocumentRecord } from './documentIndex';
import { embedPassage, embedQuery } from './embedder';
import { SEARCH_MODELS, searchModelPath } from './searchModels';
import { useSemanticSearch, type SemanticSearch } from './useSemanticSearch';

const [multilingual, english] = SEARCH_MODELS;
const documents: DocumentRecord[] = [
  {
    id: 'document-lease',
    name: 'Lease.md',
    path: '/docs/document-lease.txt',
    contentHash: 'a'.repeat(64),
    size: 1,
    importedAt: 1,
  },
];
const chunks: DocumentChunk[] = ['Dogs are allowed.', 'Rent is due.'].map(
  (text, index) => ({
    id: `document-lease:${index}`,
    documentId: 'document-lease',
    documentName: 'Lease.md',
    text,
    start: index,
    end: index + 1,
  }),
);
const vectorFile = (id: string) => `/docs/document-lease.${id}.vectors.json`;
let search: SemanticSearch;
let renderer: Renderer.ReactTestRenderer;
function Harness({ paused = false }: { paused?: boolean }) {
  search = useSemanticSearch(documents, chunks, paused);
  return null;
}
const mount = (paused = false) =>
  Renderer.act(async () => {
    renderer = Renderer.create(<Harness paused={paused} />);
  });
beforeEach(() => {
  mockFiles.clear();
  mockStorage.clear();
  (downloadVerifiedArtifact as jest.Mock)
    .mockReset()
    .mockImplementation(async artifact => {
      mockFiles.set(`/models/${artifact.fileName}`, String(artifact.byteSize));
    });
  const embed = async (_model: unknown, text: string) =>
    /dog|puppy/i.test(text) ? [1, 0.1] : [-1, 0.1];
  (embedPassage as jest.Mock).mockReset().mockImplementation(embed);
  (embedQuery as jest.Mock).mockReset().mockImplementation(embed);
});
afterEach(async () => {
  await Renderer.act(async () => renderer.unmount());
});

test('without a model nothing is indexed and keyword search is left alone', async () => {
  await mount();
  expect(search.selected).toBeNull();
  expect(await search.rank('puppy', chunks)).toEqual([]);
  expect(embedPassage).not.toHaveBeenCalled();
});

test('downloading a model selects it, indexes documents and ranks by meaning', async () => {
  await mount();
  await Renderer.act(async () => search.install('english'));
  expect(search.selected).toBe('english');
  expect(search.indexing).toBeNull();
  expect(embedPassage).toHaveBeenCalledTimes(2);
  expect(mockFiles.has(vectorFile('english'))).toBe(true);
  const results = await search.rank('puppy', chunks);
  expect(results.map(result => result.text)).toEqual(['Dogs are allowed.']);
});

test('a restart reuses the saved index', async () => {
  await mount();
  await Renderer.act(async () => search.install('english'));
  await Renderer.act(async () => renderer.unmount());
  (embedPassage as jest.Mock).mockClear();
  await mount();
  expect(search.selected).toBe('english');
  expect(embedPassage).not.toHaveBeenCalled();
  expect(await search.rank('puppy', chunks)).toHaveLength(1);
});

test('switching models indexes again, and switching back does not', async () => {
  await mount();
  await Renderer.act(async () => search.install('english'));
  await Renderer.act(async () => search.install('multilingual'));
  expect(embedPassage).toHaveBeenCalledTimes(4);
  expect(embedPassage).toHaveBeenLastCalledWith(
    multilingual,
    expect.any(String),
  );
  await Renderer.act(async () => search.choose('english'));
  expect(embedPassage).toHaveBeenCalledTimes(4);
  expect(await search.rank('puppy', chunks)).toHaveLength(1);
});

test('indexing waits while a reply is being generated and then continues', async () => {
  mockStorage.set('@llmhub/search-model-v1', 'english');
  mockFiles.set(searchModelPath(english), String(english.byteSize));
  await mount(true);
  expect(embedPassage).not.toHaveBeenCalled();
  await Renderer.act(async () => renderer.update(<Harness paused={false} />));
  expect(embedPassage).toHaveBeenCalledTimes(2);
});

test('an interrupted index resumes where it stopped', async () => {
  (embedPassage as jest.Mock)
    .mockResolvedValueOnce([1, 0.1])
    .mockRejectedValueOnce(new Error('Out of memory'));
  await mount();
  await Renderer.act(async () => search.install('english'));
  expect(search.error).toBe('Out of memory');
  await Renderer.act(async () => renderer.unmount());
  (embedPassage as jest.Mock).mockClear();
  await mount();
  expect(embedPassage).toHaveBeenCalledTimes(1);
  expect(embedPassage).toHaveBeenCalledWith(english, 'Rent is due.');
});

test('a failed download keeps word search and shows the reason', async () => {
  (downloadVerifiedArtifact as jest.Mock).mockRejectedValue(
    new Error('No connection'),
  );
  await mount();
  await Renderer.act(async () => search.install('english'));
  expect(search.selected).toBeNull();
  expect(search.error).toBe('No connection');
  expect(search.download).toBeNull();
});

test('a failing search model falls back to keyword results', async () => {
  await mount();
  await Renderer.act(async () => search.install('english'));
  (embedQuery as jest.Mock).mockRejectedValue(new Error('Not enough memory'));
  let results: unknown;
  await Renderer.act(async () => {
    results = await search.rank('puppy', chunks);
  });
  expect(results).toEqual([]);
  expect(search.error).toBe('Not enough memory');
});

test('deleting a model removes its file and index and returns to word search', async () => {
  await mount();
  await Renderer.act(async () => search.install('english'));
  await Renderer.act(async () => search.uninstall('english'));
  expect(search.selected).toBeNull();
  expect(search.installed).toEqual([]);
  expect(mockFiles.size).toBe(0);
  expect(mockStorage.size).toBe(0);
});
