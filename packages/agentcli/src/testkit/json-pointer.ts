export const childPointer = (pointer: string, key: string | number): string =>
  `${pointer}/${String(key).replaceAll("~", "~0").replaceAll("/", "~1")}`;

export const pointerText = (pointer: string): string => (pointer === "" ? "the top" : pointer);
