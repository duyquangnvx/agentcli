type Style = "bold" | "dim";

interface Span {
  readonly text: string;
  readonly style?: Style;
}

export type Text = string | readonly Span[];

export type Block =
  | { readonly kind: "text"; readonly text: Text }
  | { readonly kind: "heading"; readonly text: string }
  | { readonly kind: "rows"; readonly rows: readonly (readonly [Text, Text])[] }
  | { readonly kind: "notes"; readonly notes: readonly Text[] }
  | { readonly kind: "lines"; readonly lines: readonly Text[] };

export type Section = readonly Block[];

/** How help is laid out: `columns` to wrap at, none to keep each line whole, and whether to style it with ANSI escapes. */
export interface Layout {
  readonly columns: number | undefined;
  readonly color: boolean;
}

const INDENT = 2;
const GAP = 2;
const NOTE_HANG = 4;
const MIN_RIGHT_COLUMN = 24;
const NEXT_LINE_INDENT = 6;

const ESCAPES: Readonly<Record<Style, readonly [string, string]>> = {
  bold: ["\u001b[1m", "\u001b[22m"],
  dim: ["\u001b[2m", "\u001b[22m"],
};

const spansOf = (text: Text): readonly Span[] => (typeof text === "string" ? [{ text }] : text);

const plainOf = (text: Text): string =>
  spansOf(text)
    .map((span) => span.text)
    .join("");

function breaks(plain: string, width: number | undefined): (readonly [number, number])[] {
  if (width === undefined || plain.length <= width) return [[0, plain.length]];
  const lines: (readonly [number, number])[] = [];
  let start = 0;
  while (plain.length - start > width) {
    const cut = plain.lastIndexOf(" ", start + width);
    if (cut <= start) {
      const next = plain.indexOf(" ", start + width);
      if (next === -1) break;
      lines.push([start, next]);
      start = next + 1;
    } else {
      lines.push([start, cut]);
      start = cut + 1;
    }
  }
  return [...lines, [start, plain.length]];
}

function styled(
  spans: readonly Span[],
  [from, to]: readonly [number, number],
  color: boolean,
): string {
  let at = 0;
  let out = "";
  for (const span of spans) {
    const start = Math.max(from, at);
    const end = Math.min(to, at + span.text.length);
    if (start < end) {
      const piece = span.text.slice(start - at, end - at);
      const escapes = color && span.style ? ESCAPES[span.style] : undefined;
      out += escapes ? `${escapes[0]}${piece}${escapes[1]}` : piece;
    }
    at += span.text.length;
  }
  return out;
}

function wrapped(
  text: Text,
  width: number | undefined,
  color: boolean,
  first = 0,
  hang = first,
): string[] {
  const spans = spansOf(text);
  const fits = width === undefined ? undefined : Math.max(width - hang, 1);
  return breaks(plainOf(text), fits).map(
    (range, i) => `${" ".repeat(i === 0 ? first : hang)}${styled(spans, range, color)}`,
  );
}

function rowLines(rows: readonly (readonly [Text, Text])[], how: Layout): string[] {
  const width = Math.max(...rows.map(([left]) => plainOf(left).length));
  const column = INDENT + width + GAP;
  const nextLine = how.columns !== undefined && how.columns - column < MIN_RIGHT_COLUMN;
  return rows.flatMap(([left, right]) => {
    const name = `${" ".repeat(INDENT)}${styled(spansOf(left), [0, plainOf(left).length], how.color)}`;
    if (!plainOf(right)) return [name];
    if (nextLine) return [name, ...wrapped(right, how.columns, how.color, NEXT_LINE_INDENT)];
    const [head = "", ...rest] = wrapped(right, how.columns, how.color, 0, column);
    const pad = " ".repeat(width - plainOf(left).length + GAP);
    return [`${name}${pad}${head}`, ...rest];
  });
}

function blockLines(block: Block, how: Layout): string[] {
  switch (block.kind) {
    case "text":
      return typeof block.text === "string"
        ? block.text.split("\n").flatMap((line) => wrapped(line, how.columns, how.color))
        : wrapped(block.text, how.columns, how.color);
    case "heading":
      return [styled([{ text: block.text, style: "bold" }], [0, block.text.length], how.color)];
    case "rows":
      return rowLines(block.rows, how);
    case "notes":
      return block.notes.flatMap((note) =>
        wrapped(note, how.columns, how.color, INDENT, NOTE_HANG),
      );
    case "lines":
      return block.lines.map((line) => wrapped(line, undefined, how.color, INDENT).join(""));
  }
}

/** Lays out help as text: sections apart by a blank line, each block of a section on its own lines. */
export function layout(sections: readonly Section[], how: Layout): string {
  return sections
    .filter((section) => section.length > 0)
    .map((section) => section.flatMap((block) => blockLines(block, how)).join("\n"))
    .join("\n\n");
}
