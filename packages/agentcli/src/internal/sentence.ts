/** `names` as a sentence lists them: `A`, `A and B`, `A, B and C`. */
export const joinedNames = (names: readonly string[]): string =>
  names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** `one` when `items` holds one, else `many`, so a word agrees with the list it speaks of: `it` or `them`, `is` or `are`. */
export const agreeing = (items: readonly unknown[], one: string, many: string): string =>
  items.length === 1 ? one : many;
