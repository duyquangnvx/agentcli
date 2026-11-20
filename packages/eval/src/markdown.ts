const PIPE = /\|/g;
const LINE_BREAK = /\r?\n|\r/g;

const cell = (value: string | number): string =>
  String(value).replace(PIPE, "\\|").replace(LINE_BREAK, " ");

export const tableRow = (cells: readonly (string | number)[]): string =>
  `| ${cells.map(cell).join(" | ")} |`;
