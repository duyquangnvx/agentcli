# 01: How a waiting `login` hands back `next`

Status: resolved
Type: grilling

**Question:** A pending `login` returns `next` naming the same call (`../spec.md`, [ADR 0012](../../../docs/adr/0012-next-continues-a-result.md)). Which mechanism carries it?

- `ctx.again(pending)` returned from `apply`: a new, small Context member (already reserved in [resources](../../resources/spec.md)), used by no other command yet.
- A write Job Command ([long-jobs](../../long-jobs/spec.md)): gives `login` `--wait` and the framework's wait loop, but ADR 0012's write job resumes at a separate `read` status command, and the poll that stores tokens writes.

Also: whether the framework's poll interval can follow the provider's `interval` and `slow_down` (RFC 8628 §3.5), which the long-jobs backoff does not.

**Done when:** the answer is appended under `## Answer`, `../spec.md`'s `login` section names the mechanism, and issue 03's **Blocked by** names the ticket that builds it (`../../long-jobs/issues/03-write-job-resumes.md`, or a new `ctx.again` ticket).

## Answer

`ctx.again(pending)`, returned from `apply`. The [auth package spec](../../auth-package/spec.md) (Kernel change: `ctx.again`, and `login`) settles it:

- `ctx.again(output)` is on the Context of `apply` for a `write` command that is not a Job Command. The kernel checks the data against `output`, exits 0 and ends stderr with a Next Line repeating the call from its own input, without `--dry-run`; on a TTY it reads `waiting: <command>`.
- A write Job Command was rejected: its `next` resumes at a separate read status command, while `login` repeats itself, and the poll that stores tokens writes.
- The framework's backoff does not follow the provider's pace. `login` has no `--wait`: it polls for at most `DEFAULT_WAIT_S` or until the flow expires, sleeping `interval` (plus 5 s per `slow_down`) on `ctx.clock`, which ends at once on a cancel.

Built by [auth package issue 01](../../auth-package/issues/01-kernel-again-clock-run.md) and [03](../../auth-package/issues/03-login.md); [ADR 0013](../../../docs/adr/0013-sign-in-tokens-behind-a-resource.md) records it.
