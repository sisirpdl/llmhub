export type DocumentRecord = {
  id: string;
  name: string;
  path: string;
  contentHash: string;
  size: number;
  importedAt: number;
  kind?: 'text' | 'pdf';
  pageCount?: number;
  emptyPages?: number;
};

export type DocumentChunk = {
  id: string;
  documentId: string;
  documentName: string;
  text: string;
  heading?: string;
  page?: number;
  start: number;
  end: number;
};

export type RetrievedChunk = DocumentChunk & { score: number };

const WORD_PATTERN = /[\p{L}\p{M}\p{N}]+/gu;
// Thai, Lao, Myanmar, Khmer, Japanese and Chinese do not put spaces between words.
const UNSPACED_PATTERN =
  /[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff\u3040-\u30ff\u3400-\u9fff]+|[^\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff\u3040-\u30ff\u3400-\u9fff]+/g;
const UNSPACED_START =
  /^[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff\u3040-\u30ff\u3400-\u9fff]/;
export const HEADING_ONLY = /^#{1,6}\s+[^\n]+$/;
const STOP_WORDS = new Set(
  (
    'a about an and any are as at be been but by can could did do does for from ' +
    'had has have how i if in into is it its me my of on or our s should so t ' +
    'tell that the their them then there these they this those to was we were ' +
    'what when where which who whom whose why will with would you your'
  ).split(' '),
);
const DEFAULT_CHUNK_SIZE = 1200;
const DEFAULT_OVERLAP = 160;
const RANK_OFFSET = 60;

/** Fold common English endings so "terminating" and "terminate" match. */
function stem(word: string): string {
  if (word.length < 4 || !/^[a-z]+$/.test(word)) return word;
  let value = word;
  if (/ies$/.test(value) && value.length > 4) value = `${value.slice(0, -3)}y`;
  else if (/[^su]s$/.test(value)) value = value.slice(0, -1);
  const base = value.replace(/(?:ing|ed)$/, '');
  if (base !== value && base.length > 2 && /[aeiouy]/.test(base))
    value = base.replace(/([^aeiouylsz])\1$/, '$1');
  else if (/[ts]ion$/.test(value) && value.length > 7)
    value = value.slice(0, -3);
  return value.length > 3 ? value.replace(/e$/, '') : value;
}

export function tokenize(value: string): string[] {
  const tokens: string[] = [];
  const words = value.normalize('NFKC').toLowerCase().match(WORD_PATTERN) || [];
  for (const word of words) {
    for (const part of word.match(UNSPACED_PATTERN) || []) {
      if (!UNSPACED_START.test(part) || part.length === 1)
        tokens.push(STOP_WORDS.has(part) ? part : stem(part));
      else
        for (let i = 0; i < part.length - 1; i++)
          tokens.push(part.slice(i, i + 2));
    }
  }
  return tokens;
}

export function chunkMarkdown(
  document: DocumentRecord,
  source: string,
  chunkSize = DEFAULT_CHUNK_SIZE,
  overlap = DEFAULT_OVERLAP,
): DocumentChunk[] {
  if (!source.trim()) return [];
  const chunks: DocumentChunk[] = [];
  let heading: string | undefined;
  let cursor = 0;
  const paragraphs = source.split(/\n\s*\n/);

  for (const paragraph of paragraphs) {
    const start = source.indexOf(paragraph, cursor);
    cursor = start + paragraph.length;
    const headingMatch = paragraph.match(/^#{1,6}\s+(.+)$/m);
    if (headingMatch) heading = headingMatch[1].trim();
    const text = paragraph.trim();
    if (!text) continue;

    let offset = 0;
    while (offset < text.length) {
      const end = Math.min(text.length, offset + chunkSize);
      const value = text.slice(offset, end).trim();
      if (value) {
        const chunkStart = start + paragraph.indexOf(value, offset);
        chunks.push({
          id: `${document.id}:${chunks.length}`,
          documentId: document.id,
          documentName: document.name,
          text: value,
          heading,
          start: chunkStart,
          end: chunkStart + value.length,
        });
      }
      if (end === text.length) break;
      offset = Math.max(offset + 1, end - overlap);
    }
  }
  return chunks;
}

export function chunkPdfPages(
  document: DocumentRecord,
  pages: { page: number; text: string }[],
): DocumentChunk[] {
  return pages.flatMap(page =>
    chunkMarkdown(document, page.text).map(chunk => ({
      ...chunk,
      id: `${document.id}:page-${page.page}:${chunk.id.split(':').pop()}`,
      page: page.page,
    })),
  );
}

type ChunkTerms = { counts: Map<string, number>; length: number };
const termCache = new WeakMap<DocumentChunk, ChunkTerms>();

function termsFor(chunk: DocumentChunk): ChunkTerms {
  const cached = termCache.get(chunk);
  if (cached) return cached;
  const { heading, text } = chunk;
  const terms = tokenize(
    heading && !text.includes(heading) ? `${heading}\n${text}` : text,
  );
  const counts = new Map<string, number>();
  terms.forEach(term => counts.set(term, (counts.get(term) || 0) + 1));
  const result = { counts, length: terms.length };
  termCache.set(chunk, result);
  return result;
}

/** Rank with BM25: rare words count more, and long passages get no advantage. */
export function retrieveChunks(
  query: string,
  chunks: DocumentChunk[],
  limit = 5,
): RetrievedChunk[] {
  const terms = [...new Set(tokenize(query))];
  const meaningful = terms.filter(term => !STOP_WORDS.has(term));
  const queryTerms = meaningful.length ? meaningful : terms;
  if (!queryTerms.length || !chunks.length) return [];
  const indexed = chunks.map(chunk => ({ chunk, ...termsFor(chunk) }));
  const averageLength =
    indexed.reduce((total, item) => total + item.length, 0) / indexed.length ||
    1;
  const weights = queryTerms.map(term => {
    const matches = indexed.filter(item => item.counts.has(term)).length;
    return Math.log(1 + (indexed.length - matches + 0.5) / (matches + 0.5));
  });
  const ranked = indexed
    .map(({ chunk, counts, length }) => {
      const saturation = 1.2 * (0.25 + (0.75 * length) / averageLength);
      const score = queryTerms.reduce((total, term, index) => {
        const count = counts.get(term) || 0;
        return total + (weights[index] * count * 2.2) / (count + saturation);
      }, 0);
      return { ...chunk, score };
    })
    .filter(chunk => chunk.score > 0)
    .sort((a, b) => b.score - a.score || a.start - b.start);
  // A bare heading answers nothing; the passages below it carry its words.
  const passages = ranked.filter(chunk => !HEADING_ONLY.test(chunk.text));
  return (passages.length ? passages : ranked).slice(0, limit);
}

/**
 * Merge keyword and meaning rankings by position, because their scores are not
 * comparable. Passages that rank well in both lists come first.
 */
export function mergeRankings(
  rankings: RetrievedChunk[][],
  limit = 5,
): RetrievedChunk[] {
  const merged = new Map<string, RetrievedChunk>();
  for (const ranking of rankings)
    ranking.forEach((chunk, position) => {
      const score =
        (merged.get(chunk.id)?.score || 0) + 1 / (RANK_OFFSET + position);
      merged.set(chunk.id, { ...chunk, score });
    });
  return [...merged.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}

export function formatRetrievedContext(chunks: RetrievedChunk[]): string {
  if (!chunks.length) return '';
  return chunks
    .map(
      (chunk, index) =>
        `[Source ${index + 1}: ${chunk.documentName}${
          chunk.page
            ? ` · page ${chunk.page}`
            : chunk.heading
            ? ` · ${chunk.heading}`
            : ''
        }]\n${chunk.text}`,
    )
    .join('\n\n');
}
