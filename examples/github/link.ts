type NextLink = { readonly ok: true; readonly next?: string } | { readonly ok: false };

const splitOutside = (text: string, separator: string): readonly string[] => {
  const parts: string[] = [];
  let start = 0;
  let inUri = false;
  let inQuote = false;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (inQuote) {
      if (char === "\\") at += 1;
      else if (char === '"') inQuote = false;
    } else if (inUri) {
      if (char === ">") inUri = false;
    } else if (char === "<") inUri = true;
    else if (char === '"') inQuote = true;
    else if (char === separator) {
      parts.push(text.slice(start, at));
      start = at + 1;
    }
  }
  return [...parts, text.slice(start)];
};

const unquoted = (value: string): string =>
  value.length >= 2 && value.startsWith('"') && value.endsWith('"')
    ? value.slice(1, -1).replaceAll(/\\(.)/g, "$1")
    : value;

const relationsOf = (params: readonly string[]): readonly string[] => {
  const rel = params.find((param) => param.split("=", 1)[0]?.trim().toLowerCase() === "rel");
  if (rel === undefined || !rel.includes("=")) return [];
  return unquoted(rel.slice(rel.indexOf("=") + 1).trim())
    .toLowerCase()
    .split(/\s+/);
};

/** The target of the RFC 8288 `Link` header's `rel="next"` link, as written; `ok: false` when the header is not a list of `<target>; params` links. */
export const nextLink = (header: string): NextLink => {
  if (header.trim() === "") return { ok: true };
  const values = splitOutside(header, ",")
    .filter((value) => value.trim() !== "")
    .map((value) => splitOutside(value, ";").map((part) => part.trim()));
  if (values.some(([target = ""]) => !(target.startsWith("<") && target.endsWith(">")))) {
    return { ok: false };
  }
  const next = values.find(([, ...params]) => relationsOf(params).includes("next"))?.[0];
  return next === undefined ? { ok: true } : { ok: true, next: next.slice(1, -1) };
};
