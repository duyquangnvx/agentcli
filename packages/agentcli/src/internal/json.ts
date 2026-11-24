export type Parsed =
  | { readonly kind: "json"; readonly value: unknown }
  | { readonly kind: "not-json"; readonly error: SyntaxError };

/** `text` read as JSON, or `not-json` with the parser's error. */
export function parseJson(text: string): Parsed {
  try {
    const value: unknown = JSON.parse(text);
    return { kind: "json", value };
  } catch (error) {
    if (error instanceof SyntaxError) return { kind: "not-json", error };
    throw error;
  }
}

/** `text` read as JSON, or undefined when it is not JSON, a value JSON cannot hold. */
export const jsonOrUndefined = (text: string): unknown => {
  const parsed = parseJson(text);
  return parsed.kind === "json" ? parsed.value : undefined;
};
