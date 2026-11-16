# Authoring fixes found while writing the how-tos

## Why

Writing `docs/how-to/` against `src/` turned up three places where the framework tells an author less than it knows, or tells it wrongly. Each is small and independent.

## Decisions

### A List Command's examples may set `limit` and `cursor`

`Example<I>` is typed from the author's own input, so `{ input: { limit: 10 } }` is a type error on a List Command, while `createCli` checks examples against the input with `limit` and `cursor` added and accepts it. The type follows the runtime: a List Command's examples take the author's input plus optional `limit` and `cursor`. Help then renders them, e.g. `todo list --limit 10`.

### A non-safe request from `plan` has its own Error Code

`ctx.fetch` in `plan` refuses a method that is not safe (ADR 0001) by throwing a plain `Error`, which reaches the caller as `INTERNAL`. It becomes the framework code `UNSAFE_METHOD_IN_PLAN`, Exit Class `failure`, in `FRAMEWORK_ERRORS`: its message names the method and the path, its hint says this is a bug in the CLI and the request belongs in `apply`. The behaviour does not change: still refused before sending, in a dry run and a normal run alike.

### A `File` in output prints what it is

A `File` or `Blob` in the data or the changes serializes as `{}`, so `--dry-run` of an upload shows nothing about the file. In stdout, JSON and TTY alike, a `File` prints as `{"name","size","type"}` and a `Blob` as `{"size","type"}`, at any depth. `RunResult.data` still holds the value before serialization. `FormData` is out of scope: `plan` should describe the upload, not return its body.

## Not included

- **Reading a 5xx body.** `ctx.fetch` cancels the body of a 5xx before failing as `UNAVAILABLE` or `UNANSWERED`, so a command cannot read the API's message. Left out until a real CLI needs it: the Exit Class, not the API's text, tells the caller what to do; printing the body would risk echoing secrets, which the how-to review just caught; and exposing it on the error is a new interface with no caller yet.
