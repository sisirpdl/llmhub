import {
  chunkMarkdown,
  chunkPdfPages,
  formatRetrievedContext,
  mergeRankings,
  retrieveChunks,
} from './documentIndex';

const document = {
  id: 'notes',
  name: 'Notes.md',
  path: '/documents/notes.md',
  contentHash: 'hash',
  size: 100,
  importedAt: 1,
};

test('chunks markdown while retaining headings and source offsets', () => {
  const chunks = chunkMarkdown(
    document,
    '# Offline notes\n\nThe phone keeps private notes locally.\n\n## Storage\n\nModels stay on the device.',
    80,
    10,
  );
  expect(chunks).toHaveLength(4);
  expect(chunks[0]).toMatchObject({ heading: 'Offline notes' });
  expect(chunks[1].text).toContain('private notes');
  expect(chunks[2]).toMatchObject({ heading: 'Storage' });
  expect(chunks[1].start).toBeGreaterThan(chunks[0].start);
});

test('retrieves relevant chunks and formats stable source markers', () => {
  const chunks = chunkMarkdown(
    document,
    '# Food\n\nApples and pears are fruit.\n\n# Travel\n\nThe train leaves at noon.',
  );
  const results = retrieveChunks('When does the train leave?', chunks);
  expect(results).toHaveLength(1);
  expect(results[0].heading).toBe('Travel');
  expect(formatRetrievedContext(results)).toContain(
    '[Source 1: Notes.md · Travel]',
  );
  expect(formatRetrievedContext(results)).toContain('train leaves at noon');
});

test('returns no sources for an empty or unrelated query', () => {
  const chunks = chunkMarkdown(document, 'A short local note.');
  expect(retrieveChunks('', chunks)).toEqual([]);
  expect(retrieveChunks('quantum entanglement', chunks)).toEqual([]);
});

test('PDF chunks retain page provenance and never cross page boundaries', () => {
  const chunks = chunkPdfPages({ ...document, name: 'Biology.pdf' }, [
    { page: 1, text: 'Photosynthesis uses sunlight. '.repeat(90) },
    { page: 2, text: '' },
    { page: 3, text: 'Respiration releases energy.' },
  ]);
  expect(new Set(chunks.map(chunk => chunk.id)).size).toBe(chunks.length);
  expect(chunks.every(chunk => chunk.page === 1 || chunk.page === 3)).toBe(
    true,
  );
  expect(
    chunks
      .filter(chunk => chunk.page === 1)
      .some(chunk => chunk.text.includes('Respiration')),
  ).toBe(false);
  const results = retrieveChunks('Respiration', chunks);
  expect(formatRetrievedContext(results)).toContain(
    '[Source 1: Biology.pdf · page 3]',
  );
});

const filler = (topic: string) =>
  `The ${topic} of the building is described in the section and it is what the team does for the residents of the area. `.repeat(
    8,
  );
const lease = chunkMarkdown(
  { ...document, name: 'Lease.md' },
  `# Lease guide\n\n${['lobby', 'garden', 'garage', 'roof', 'gym', 'pool']
    .map(filler)
    .join(
      '\n\n',
    )}\n\n## Ending the lease\n\nTenants may terminate early by paying a fee of 450 dollars.\n\n## Pets\n\nDogs under 20 kg are allowed.\n\n## Refund window\n\nRequests are accepted for 30 days.`,
);

test.each([
  ['What is the fee for terminating early?', '450 dollars'],
  ['Can I have a dog in the building?', 'Dogs under 20 kg'],
  ['What is the refund window?', '30 days'],
])('common words do not outrank the answer: %s', (question, answer) => {
  expect(retrieveChunks(question, lease)[0].text).toContain(answer);
});

test('matches the separate words of hyphenated terms', () => {
  const chunks = chunkMarkdown(
    document,
    'Password-protected files are rejected.\n\nOther files are accepted.',
  );
  expect(retrieveChunks('password protected', chunks)[0].text).toContain(
    'rejected',
  );
});

test.each([
  [
    'Nepali',
    'राजधानी कुन हो?',
    'नेपालको राजधानी काठमाडौं हो।',
    'सगरमाथा अग्लो हिमाल हो।',
  ],
  ['Russian', 'Где столица?', 'Москва — столица страны.', 'Река течёт на юг.'],
  ['Arabic', 'ما هي العاصمة', 'العاصمة هي القاهرة', 'النهر طويل جدا'],
  ['Chinese', '首都是哪里', '中国的首都是北京。', '长江很长。'],
  ['Thai', 'เมืองหลวง', 'กรุงเทพเป็นเมืองหลวง', 'แม่น้ำยาวมาก'],
])('retrieves %s text', (_language, question, answer, other) => {
  const chunks = chunkMarkdown(document, `${other}\n\n${answer}`);
  expect(retrieveChunks(question, chunks)[0].text).toBe(answer);
});

test('merging favors passages found by both searches and keeps exact matches', () => {
  const chunk = (id: string) => ({ ...lease[0], id, score: 1 });
  const merged = mergeRankings(
    [
      [chunk('exact'), chunk('shared')],
      [chunk('meaning'), chunk('shared'), chunk('far')],
    ],
    3,
  );
  expect(merged.map(item => item.id)).toEqual(['shared', 'exact', 'meaning']);
});
