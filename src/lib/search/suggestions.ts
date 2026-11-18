import { stem, stopWords } from "./query.ts";

export interface WordList {
  /** Sorted by document count, most common first */
  entries: [word: string, documentCount: number][];
  counts: Map<string, number>;
}

export function parseWordList(text: string): WordList {
  const entries = text.split("\n").map((line): [string, number] => {
    const [word, count] = line.split("\t");
    return [word, Number(count)];
  });
  return { entries, counts: new Map(entries) };
}

const minimumWordLength = 3;
// A suggestion must appear in this many times as many documents as the typed word
const frequencyRatio = 50;
const minimumSuggestionDocuments = 10;

/** Counts a swap of two neighboring letters as one edit; stops early once the limit is exceeded */
function editDistance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let beforePrevious: number[] | null = null;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    let rowMinimum = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
      if (beforePrevious && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        value = Math.min(value, beforePrevious[j - 2] + 1);
      }
      current.push(value);
      rowMinimum = Math.min(rowMinimum, value);
    }
    if (rowMinimum > limit) return limit + 1;
    beforePrevious = previous;
    previous = current;
  }
  return previous[b.length];
}

function correctWord(word: string, wordList: WordList): string | null {
  const typedCount = wordList.counts.get(word) ?? 0;
  const limit = word.length <= 4 ? 1 : 2;
  const typedStem = stem(word);
  let best: { word: string; distance: number } | null = null;
  for (const [candidate, count] of wordList.entries) {
    if (count < minimumSuggestionDocuments) break;
    if (count < Math.max(1, typedCount) * frequencyRatio) break;
    if (Math.abs(candidate.length - word.length) > limit) continue;
    const distance = editDistance(word, candidate, limit);
    if (distance > limit || distance === 0) continue;
    // A common word with the same stem means SQLite already finds what the person meant
    if (stem(candidate) === typedStem) return null;
    if (!best || distance < best.distance) best = { word: candidate, distance };
    if (best.distance === 1) break;
  }
  return best?.word ?? null;
}

/** Returns the query with likely misspellings replaced, or null if nothing looks misspelled */
export function suggestCorrection(query: string, wordList: WordList): string | null {
  let changed = false;
  const corrected = query
    .split(/("[^"]*")/)
    .map((segment) => {
      if (segment.startsWith('"')) return segment;
      return segment.replace(/\p{L}+/gu, (typed) => {
        const word = typed.toLowerCase();
        if (word.length < minimumWordLength || stopWords.has(word)) return typed;
        const correction = correctWord(word, wordList);
        if (!correction) return typed;
        changed = true;
        return correction;
      });
    })
    .join("");
  return changed ? corrected : null;
}
