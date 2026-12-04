/** A value found in a JSON document, and the RFC 6901 JSON Pointer to where it is. */
export interface AtPointer<T = unknown> {
  readonly pointer: string;
  readonly value: T;
}

export const childPointer = (pointer: string, key: string | number): string =>
  `${pointer}/${String(key).replaceAll("~", "~0").replaceAll("/", "~1")}`;

/** The key one reference token of a JSON Pointer names, `~1` read as `/` and `~0` as `~`. */
export const tokenKey = (token: string): string =>
  token.replaceAll("~1", "/").replaceAll("~0", "~");

export const pointerText = (pointer: string): string => (pointer === "" ? "the top" : pointer);
