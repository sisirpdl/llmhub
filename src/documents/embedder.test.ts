jest.mock('llama.rn', () => ({ initLlama: jest.fn() }));
jest.mock('./searchModels', () => ({
  searchModelPath: (model: { id: string }) => `/models/${model.id}`,
}));
import { initLlama } from 'llama.rn';
import { embedPassage, embedQuery, releaseEmbedder } from './embedder';
import type { SearchModel } from './searchModels';
const model = (id: string) =>
  ({ id, queryPrefix: 'query: ', passagePrefix: 'passage: ' } as SearchModel);
const calls: string[] = [];
const context = {
  tokenize: jest.fn(async (text: string) => ({ tokens: text.split(' ') })),
  clearCache: jest.fn(async () => calls.push('clear')),
  embedding: jest.fn(async (text: string) => {
    calls.push(text);
    return { embedding: [1, 0] };
  }),
  release: jest.fn(async () => {}),
};
beforeEach(() => {
  calls.length = 0;
  (initLlama as jest.Mock).mockClear().mockResolvedValue(context);
  context.release.mockClear();
});
afterEach(releaseEmbedder);
test('adds the model prefixes and resets the context before every text', async () => {
  await Promise.all([
    embedPassage(model('a'), 'dogs'),
    embedQuery(model('a'), 'pets?'),
  ]);
  expect(calls).toEqual(['clear', 'passage: dogs', 'clear', 'query: pets?']);
  expect(initLlama).toHaveBeenCalledTimes(1);
});
test('trims text that would overflow the window', async () => {
  await embedPassage(model('a'), 'word '.repeat(900));
  expect(calls[1].split(' ').length).toBeLessThanOrEqual(504);
  expect(calls[1].split(' ').length).toBeGreaterThan(400);
});
test('switching models releases the previous one', async () => {
  await embedQuery(model('a'), 'x');
  await embedQuery(model('b'), 'x');
  expect(context.release).toHaveBeenCalledTimes(1);
  expect(initLlama).toHaveBeenCalledTimes(2);
});
