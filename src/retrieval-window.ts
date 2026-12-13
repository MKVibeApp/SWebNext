export interface RetrievalCheckpoint {
  last_article: string;
  initial_since: string | null;
}

export function retrievalWindow(
  low: number,
  high: number,
  initialArticles: number,
  since: string,
  checkpoint?: RetrievalCheckpoint,
) {
  const restarting = Boolean(since && checkpoint?.initial_since !== since);
  const previous = restarting
    ? low - 1
    : checkpoint
      ? Number(checkpoint.last_article)
      : Math.max(low - 1, high - initialArticles);
  if (!Number.isSafeInteger(previous) || previous > high)
    throw new Error(
      "Saved cursor exceeds server bounds; review the retrieval state before resetting it",
    );
  return {
    first: Math.max(low, previous + 1, 1),
    restarting,
    cutoff: since ? Date.parse(`${since}T00:00:00.000Z`) : null,
  };
}

/** Posting dates need not follow article-number order. Scan all retained headers
 * for date-based bootstrap rather than binary-searching and silently missing spots.
 */
export function overviewSince(line: string, cutoff: number | null): boolean {
  if (cutoff === null) return true;
  const date = line.split("\t", 4)[3];
  const stamp = date ? Date.parse(date) : NaN;
  return Number.isFinite(stamp) && stamp >= cutoff;
}
