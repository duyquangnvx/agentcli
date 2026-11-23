const WORD = /(?:[^\s'\\]|'[^']*'|\\[\s\S])+/g;
const QUOTED_OR_ESCAPED = /'([^']*)'|\\([\s\S])/g;

/** The words of a Command Line as the kernel renders it: bare words, single-quoted runs and `\'`; `undefined` when a quote or escape is left open. */
export function shellWords(line: string): string[] | undefined {
  if (line.replace(WORD, "").trim() !== "") return undefined;
  return [...line.matchAll(WORD)].map(([word]) =>
    word.replace(
      QUOTED_OR_ESCAPED,
      (_, quoted?: string, escaped?: string) => quoted ?? escaped ?? "",
    ),
  );
}
