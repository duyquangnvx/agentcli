# 01: How a waiting `login` hands back `next`

Status: ready-for-human
Type: grilling

**Question:** A pending `login` returns `next` naming the same call (`../spec.md`, [ADR 0012](../../../docs/adr/0012-next-continues-a-result.md)). Which mechanism carries it?

- `ctx.again(pending)` returned from `apply`: a new, small Context member (already reserved in [resources](../../resources/spec.md)), used by no other command yet.
- A write Job Command ([long-jobs](../../long-jobs/spec.md)): gives `login` `--wait` and the framework's wait loop, but ADR 0012's write job resumes at a separate `read` status command, and the poll that stores tokens writes.

Also: whether the framework's poll interval can follow the provider's `interval` and `slow_down` (RFC 8628 §3.5), which the long-jobs backoff does not.

**Done when:** the answer is appended under `## Answer`, `../spec.md`'s `login` section names the mechanism, and issue 03's **Blocked by** names the ticket that builds it (`../../long-jobs/issues/03-write-job-resumes.md`, or a new `ctx.again` ticket).
