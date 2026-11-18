import { stemmer } from "stemmer";

export const stopWords = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "in",
  "into",
  "is",
  "it",
  "its",
  "of",
  "on",
  "or",
  "that",
  "the",
  "this",
  "to",
  "was",
  "were",
  "with"
]);

const quotedPhrasePattern = /("[^"]*")/;
const wordPattern = /[\p{L}\p{N}]+/gu;

/** Drops stop words outside "quoted phrases", unless that would leave nothing to search for */
export function removeStopWords(query: string): { query: string; ignored: string[] } {
  const ignored: string[] = [];
  const kept = query
    .split(quotedPhrasePattern)
    .map((segment) => {
      if (segment.startsWith('"')) return segment;
      return segment
        .split(/\s+/)
        .filter((word) => {
          const isStopWord = stopWords.has(word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""));
          if (isStopWord) ignored.push(word);
          return !isStopWord;
        })
        .join(" ");
    })
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return kept ? { query: kept, ignored } : { query, ignored: [] };
}

/** Quotes every word and phrase, so punctuation in the query can't be read as FTS5 syntax */
export function toFtsQuery(query: string): string {
  const parts: string[] = [];
  for (const [, phrase, word] of query.matchAll(/"([^"]*)"|(\S+)/g)) {
    const tokens = (phrase ?? word).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    if (tokens.length) parts.push(`"${tokens.join(" ")}"`);
  }
  return parts.join(" ");
}

// Mirrors SQLite's porter unicode61 tokenizer: lowercase, strip accents, then Porter-stem
export const stem = (word: string): string =>
  stemmer(word.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, ""));

export function queryStems(query: string): Set<string> {
  const words = [...query.matchAll(wordPattern)].map(([word]) => word.toLowerCase());
  const meaningful = words.filter((word) => !stopWords.has(word));
  return new Set((meaningful.length ? meaningful : words).map(stem));
}

export interface ExcerptPart {
  text: string;
  highlighted: boolean;
}

/** A window of text around the first word matching the query, split into highlighted and plain parts */
export function buildExcerpt(text: string, stems: Set<string>, wordCount = 30): ExcerptPart[] {
  if (!text) return [];
  const tokens = text.split(/\s+/);
  const tokenMatches = (token: string) =>
    [...token.matchAll(wordPattern)].some(([word]) => stems.has(stem(word)));
  const firstMatch = Math.max(0, tokens.findIndex(tokenMatches));
  const start = Math.max(0, firstMatch - Math.floor(wordCount / 3));
  const end = start + wordCount;

  const parts: ExcerptPart[] = [];
  const append = (partText: string, highlighted: boolean) => {
    const last = parts.at(-1);
    if (last && last.highlighted === highlighted) last.text += partText;
    else if (partText) parts.push({ text: partText, highlighted });
  };

  if (start > 0) append("…", false);
  for (const [position, token] of tokens.slice(start, end).entries()) {
    if (position > 0) append(" ", false);
    for (const [index, piece] of token.split(/([\p{L}\p{N}]+)/u).entries()) {
      const isWord = index % 2 === 1;
      append(piece, isWord && stems.has(stem(piece)));
    }
  }
  if (end < tokens.length) append("…", false);
  return parts;
}
