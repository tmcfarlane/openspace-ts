/**
 * skill-ranker.ts — BM25 lexical ranking for skill pre-filtering.
 *
 * TypeScript port of openspace/skill_engine/skill_ranker.py (BM25 stage only).
 * Embedding-based re-ranking is marked BLOCKED — requires API credentials.
 *
 * Used when local skill count exceeds PREFILTER_THRESHOLD (10).
 */

export interface SkillCandidate {
  skill_id: string;
  name: string;
  description: string;
  body?: string;
  source?: string;
}

interface ScoredCandidate extends SkillCandidate {
  bm25Score: number;
}

// BM25 parameters
const K1 = 1.5;
const B = 0.75;

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Pure BM25 search over skill candidates.
 * Returns top-k candidates sorted by BM25 score descending.
 */
export function bm25Search(
  query: string,
  candidates: SkillCandidate[],
  topK: number
): ScoredCandidate[] {
  if (candidates.length === 0) return [];

  const queryTokens = tokenize(query);
  if (queryTokens.length === 0) return candidates.slice(0, topK).map((c) => ({ ...c, bm25Score: 0 }));

  // Build document corpus (name + description + body)
  const docs = candidates.map((c) =>
    tokenize(`${c.name} ${c.description} ${c.body ?? ""}`)
  );

  // Compute IDF for each query token
  const N = docs.length;
  const idf: Record<string, number> = {};
  for (const term of queryTokens) {
    const df = docs.filter((doc) => doc.includes(term)).length;
    idf[term] = Math.log((N - df + 0.5) / (df + 0.5) + 1);
  }

  // Average document length
  const avgLen = docs.reduce((acc, d) => acc + d.length, 0) / N;

  const scored: ScoredCandidate[] = candidates.map((c, i) => {
    const doc = docs[i] ?? [];
    const docLen = doc.length;
    const tf: Record<string, number> = {};
    for (const token of doc) {
      tf[token] = (tf[token] ?? 0) + 1;
    }

    let score = 0;
    for (const term of queryTokens) {
      const termTf = tf[term] ?? 0;
      if (termTf === 0) continue;
      const numerator = termTf * (K1 + 1);
      const denominator = termTf + K1 * (1 - B + B * (docLen / avgLen));
      score += (idf[term] ?? 0) * (numerator / denominator);
    }
    return { ...c, bm25Score: score };
  });

  return scored
    .filter((s) => s.bm25Score > 0)
    .sort((a, b) => b.bm25Score - a.bm25Score)
    .slice(0, topK);
}
