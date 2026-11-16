export const kebab = (s: string): string => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
export const camel = (s: string): string =>
  s.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());

export function itemAt<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new RangeError(`No item at index ${index} of ${items.length}.`);
  return item;
}

function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row.push(
        Math.min(
          itemAt(prev, j) + 1,
          itemAt(row, j - 1) + 1,
          itemAt(prev, j - 1) + (a[i - 1] === b[j - 1] ? 0 : 1),
        ),
      );
    }
    prev = row;
  }
  return itemAt(prev, b.length);
}

/** Closest candidate within a small edit distance, for "did you mean" hints. */
export function suggest(input: string, candidates: readonly string[]): string | undefined {
  let best: string | undefined;
  let bestDistance = Math.max(2, Math.floor(input.length / 3)) + 1;
  for (const candidate of candidates) {
    const d = distance(input, candidate);
    if (d < bestDistance) [best, bestDistance] = [candidate, d];
  }
  return best;
}

export function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Keep only the given dot-paths. Arrays are projected element-wise at any depth. */
export function project(data: unknown, fields: readonly string[]): unknown {
  return pick(
    data,
    fields.map((field) => field.split(".")),
  );
}

function pick(data: unknown, paths: readonly (readonly string[])[]): unknown {
  if (Array.isArray(data)) return data.map((item) => pick(item, paths));
  if (data === null || typeof data !== "object") return data;
  const out: Record<string, unknown> = {};
  for (const head of new Set(paths.flatMap((path) => path.slice(0, 1)))) {
    if (!(head in data)) continue;
    const value = (data as Record<string, unknown>)[head];
    const deeper = paths.filter((path) => path[0] === head).map((path) => path.slice(1));
    out[head] = deeper.some((path) => path.length === 0) ? value : pick(value, deeper);
  }
  return out;
}

export const isErrnoException = (error: unknown): error is NodeJS.ErrnoException =>
  error instanceof Error && "code" in error && typeof error.code === "string";
