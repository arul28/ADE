/**
 * A list search's words: the query, lowercased and split on spaces. A row
 * matches when its text holds every word, in any order.
 */
export function searchWords(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

/** True when the lowercase `text` holds every one of `words`. */
export function matchesAllWords(text: string, words: readonly string[]): boolean {
  return words.every((word) => text.includes(word));
}
