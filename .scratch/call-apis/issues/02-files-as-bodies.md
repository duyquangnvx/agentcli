# 02: Files as request bodies

Status: resolved

**What to build:** `ctx.openFile(path)` returns a lazily read `File` for a `fetch` body or a `FormData` part, failing with a code that names the path before anything is sent. A request with a body gets `timeoutMs` plus its size over `MIN_UPLOAD_BYTES_PER_SECOND` to finish. See "Files as request bodies" in `../spec.md`.

**Blocked by:** 01

- [x] The `File` is named after the path's base name and sent as a `FormData` part with that file name
- [x] Opening does not read the file into memory (measured, not tested: opening a 300 MB file grew RSS and ArrayBuffers by 0 MB)
- [x] A missing path fails as `FILE_NOT_FOUND`, a directory as `NOT_A_FILE`, both exit 2; denied access as `FILE_ACCESS_DENIED`, exit 5; each names the path (denied access is untested: chmod does not deny reads on Windows)
- [x] A `write` command's dry run fails the same way when `plan` opens a bad path
- [x] A body's deadline grows with its size, `Blob` and `FormData` alike, and `Content-Length` is still sent
- [ ] The example gains a command that uploads a file, with an in-process test against a fake `fetch`

## Comments

- The todo example has no natural upload; `test/upload.test.ts` covers the in-process upload against a fake `fetch` instead. `fb-page` will be the real example.
