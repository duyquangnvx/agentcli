# Validate command definitions in createCli, not an opt-in lint

`createCli` throws one error listing every issue in the command tree, and `examples` is a non-empty tuple in the type. An opt-in `cli.lint()` gave feedback only to authors who remembered to assert it in a test; otherwise a structural defect, such as a positional that is not a field, reached the caller as a usage error blamed on them. Throwing at construction means any run or test surfaces the issue to the author. The cost is that a half-written command cannot run, not even `--help`, until it has descriptions and an example.

## Considered Options

- Throw only for structural defects and keep `lint()` for missing descriptions: rejected, the descriptions are what makes a command usable by an agent, so they get the same guarantee.
- A Biome plugin: rejected, the checks need the evaluated schemas (flag names, global collisions, `safeParse` of examples), which syntax matching cannot see, and every consumer would have to install it.
- A Zod schema over `CommandDef`: rejected, every cross-field check would live in `superRefine`, the same code with an extra layer.
