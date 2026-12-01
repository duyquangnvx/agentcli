---
status: accepted
---

# An embedded schema carries its own `$id`

agentcli converts each command's `input`, `output` and `env` with zod on its own, and zod writes a recursive or shared type as `"$ref": "#"` or `"$ref": "#/$defs/<name>"` against that schema's root. Embedded in `--schema` or `<command> --schema`, those references would resolve against the whole document. So each embedded schema that holds a `$ref` gets an `$id`, `tag:duyquangnvx.github.io,2026:<cli>:<version>:<command words joined by :>:<input|output|env>` with each part percent-encoded, which makes it its own schema resource ([JSON Schema 2020-12 §9.1.2](https://json-schema.org/draft/2020-12/json-schema-core#section-9.1.2)), and its `$defs` stay where zod put them.

It is a [tag URI](https://www.rfc-editor.org/rfc/rfc4151), the scheme for identifiers minted without registering anything, under a domain the Maintainer holds. The version is in the `$id` so that one `$id` always names one schema. A schema with no `$ref` gets no `$id`, since agents read `--schema` and most schemas need none.

## Considered Options

- Rebasing each reference onto the path where the schema is embedded: rejected, because the same schema would print differently in `--schema` and `<command> --schema`, and a schema cut out of the document would stop resolving.
- Hoisting every `$defs` to the document root: rejected, because zod's `__schema0` names collide across commands, and a schema cut out of the document would stop resolving.
- Converting each schema nested in an object, so zod writes `$defs`: rejected, because `#/$defs/<name>` breaks the same way once embedded.
- A `urn:agentcli:` URN: rejected, because [RFC 8141](https://www.rfc-editor.org/rfc/rfc8141) allows only registered namespace identifiers.
- An `https` URL that nothing serves: rejected, because it reads as a link an agent may try to fetch.
