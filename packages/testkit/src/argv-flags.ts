export const DRY_RUN = "--dry-run";
export const CONFIRM = "--confirm";

const END_OF_FLAGS = "--";

const flagWords = (argv: readonly string[]): readonly string[] => {
  const end = argv.indexOf(END_OF_FLAGS);
  return end === -1 ? argv : argv.slice(0, end);
};

export const carriesConfirm = (argv: readonly string[]): boolean =>
  flagWords(argv).some((word) => word === CONFIRM || word.startsWith(`${CONFIRM}=`));

const NO_DRY_RUN = "--no-dry-run";

export const carriesDryRun = (argv: readonly string[]): boolean =>
  flagWords(argv).some((word) =>
    [DRY_RUN, NO_DRY_RUN].some((flag) => word === flag || word.startsWith(`${flag}=`)),
  );

export const confirmsWithValue = (argv: readonly string[]): boolean => {
  const words = flagWords(argv);
  return words.some(
    (word, i) =>
      (word === CONFIRM && i + 1 < words.length) ||
      (word.startsWith(`${CONFIRM}=`) && word.length > CONFIRM.length + 1),
  );
};

export const withFlags = (
  command: { readonly command: string },
  argv: readonly string[],
  flags: readonly string[],
): string[] => {
  const depth = command.command.split(" ").length;
  const replaced = new Set(flags.filter((flag) => VALUED_FLAGS.has(flag)));
  return [...argv.slice(0, depth), ...flags, ...without(replaced, argv.slice(depth))];
};

const VALUED_FLAGS: ReadonlySet<string> = new Set(["--limit", "--wait"]);

function without(names: ReadonlySet<string>, words: readonly string[]): string[] {
  const end = words.indexOf(END_OF_FLAGS);
  const flags = end === -1 ? words : words.slice(0, end);
  const kept: string[] = [];
  for (let i = 0; i < flags.length; i++) {
    const word = flags[i] ?? "";
    if (names.has(word)) i++;
    else if (![...names].some((name) => word.startsWith(`${name}=`))) kept.push(word);
  }
  return [...kept, ...(end === -1 ? [] : words.slice(end))];
}
