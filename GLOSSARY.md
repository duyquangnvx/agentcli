# agentcli

A framework for command-line tools whose authors and callers are both coding agents.

## Language

**Command**:
One invocable operation of a CLI, defined by its input, optional output, examples and effect.
_Avoid_: subcommand, action, handler

**Command Tree**:
The nested naming of all commands in a CLI; its path is what the caller types.
_Avoid_: router, registry

**Command Line**:
What the caller types for one call, as POSIX sh words: the command's path, then its flags and positionals. Every input has exactly one shortest Command Line, and parsing it gives back that input.
_Avoid_: argv, invocation, flags string

**Effect**:
What a command does to the world: `read` changes nothing, `write` changes state, `destructive` deletes or irreversibly changes state.
_Avoid_: mutating, side effect, dangerous

**Error Code**:
A stable UPPER_SNAKE name for one way a call can fail, published with its Exit Class so a caller knows before calling which failures a re-run can fix.
_Avoid_: error type, error id

**Error Line**:
The one JSON line a failed call writes last on stderr, carrying its code, message, hint and whether a re-run may succeed.
_Avoid_: envelope, error response

**Applied Part**:
What a write or destructive command had already changed when its call failed part-way, as the command last reported it, carried on the Error Line so a caller can finish the rest instead of guessing.
_Avoid_: progress, partial result, report

**Exit Class**:
The category of a call's outcome, encoded as its process exit code so a caller can branch before parsing: ok, failure, usage, not found, retryable, permission.
_Avoid_: status, error type

**Framework Line**:
The one JSON line the framework writes last on stderr, keyed `error`, `next` or `dryRun`. An Error Line is one kind.
_Avoid_: meta, envelope, trailer

**Job Command**:
A command whose work goes on outside the call, such as a deploy. It waits until the work is done or its wait runs out, then continues through `next` at the status command that reports on that work.
_Avoid_: async command, background task

**Contract**:
The behaviour every agentcli CLI promises its callers: its streams, Framework Lines, Exit Classes, global flags and Command Line grammar. It is versioned by semver and checked by the testkit.
_Avoid_: spec, protocol

**Help Topic**:
A page of help about the whole CLI rather than one command, such as its output Contract or its shared Error Codes, opened with `<cli> help <topic>`. The framework provides every Help Topic; a CLI adds none.
_Avoid_: guide, man page

**Summary**:
The one line that says what a command does, shown wherever commands are listed. The command's description says the rest, in its own help.
_Avoid_: short help, about, title

**Cancel Grace**:
The time, counted from SIGINT or SIGTERM, a call has to end with its own outcome, before its Resources are disposed and it exits 130 or 143.
_Avoid_: timeout, shutdown grace

**Usage Error**:
A failure caused by how the command was called; the same call with corrected arguments or environment can succeed.
_Avoid_: validation error, bad request

**Dry Run**:
A call of a `write` or `destructive` command that reports what would change without changing it. It makes every check the call makes before its first change, such as the sign-in and its scope, so it fails where the call would.
_Avoid_: preview, simulation, plan mode

**Target**:
The named thing a `write` or `destructive` command changes, such as a Server or an Account. The caller names it on every call; it never comes from a default, a config file or the env file.
_Avoid_: scope, destination, context

**Resource**:
A value commands share and must release, such as a database connection, an API client or a lock. A command names the Resources it uses; each is made once per call before the command runs and released after it.
_Avoid_: context, service, dependency

**Requirement**:
What a command asks of a Resource it uses, directly or through another Resource, beyond the Resource being made, such as the OAuth scope `auth` must hold. It is published in help and `--schema`, and the Resource checks it before the command runs.
_Avoid_: option, precondition, permission

**Context**:
What a command receives for one call besides its input: its environment, the logger, the cancellation signal, `fetch`, the way to fail with a declared Error Code, and the Resources it uses.
_Avoid_: app context, ctx object

**List Command**:
A command declared to return a bounded page of items by default, with a standard way to ask for more per call and to fetch the rest.
_Avoid_: paginated command, collection command

**Cursor**:
An opaque string a List Command returns when more items remain, and takes back as `--cursor` to continue where it stopped.
_Avoid_: page token, offset, truncation

**Output File**:
A file a command writes on the caller's machine for content an agent should not read from stdout, such as an image or an Export; the command prints its path, size and type instead of the content.
_Avoid_: download, artifact, saved file

**Output Folder**:
Where a call writes its Output Files when the caller names no folder: one inside the working folder, named after the CLI and kept out of git.
_Avoid_: temp dir, cache dir

**Export**:
A List Command run through all of its pages into one Output File, one item per line, which the caller asks for per call. It stops at `--limit` items and continues through `next`.
_Avoid_: dump, all, bulk download

**Passthrough Command**:
A command that sends a request the caller writes, a method, a path on the API the CLI wraps, a query and a JSON body, and returns the response body, for an operation the CLI has no command for. Its Effect follows the method, one command per method.
_Avoid_: raw command, escape hatch, api command

**API Client**:
What a CLI calls the HTTP API it wraps through: it sends a request with the CLI's credentials to a path on that API and returns the parsed body, or fails with a declared Error Code.
_Avoid_: HTTP layer, transport, SDK

**Unanswered Request**:
A request that is not idempotent, such as a POST or PATCH not marked `idempotent`, that may have reached the server although no answer came back: it timed out, lost its connection or got a 5xx other than 503. Re-running it may apply it twice.
_Avoid_: failed request, lost request

**Operator**:
The person who installs, upgrades and configures a CLI on a machine, as opposed to the agent that calls it.
_Avoid_: admin, user

**Env File**:
The file in a CLI's config folder where the Operator writes declared variables once, so they need not be exported into every session. A variable set in the environment wins over the Env File.
_Avoid_: dotenv, config file, .env

**Eval Task**:
A prompt given to a real agent, the store it starts from, and the rule that says whether the agent's result passed, so that a design choice is settled by how agents behave.
_Avoid_: test case, benchmark, scenario

**Variant**:
One version of agentcli, named by a git ref, whose Eval Task results are compared with another's.
_Avoid_: flag, experiment, arm

**Server**:
The sign-in server one call acts on, such as a service's prod or staging, named by its origin, or by its issuer when its Grant discovers its endpoints, and picked by the CLI's Server Variables. A command that changes data on a Server names that Server as its Target.
_Avoid_: environment, stage, profile, deployment

**Server Variable**:
A variable of the CLI that picks the Server one call acts on, such as `ACME_SERVER` or a URL. A variable that only shapes signing in, such as a hostname sent to the provider, is not one.
_Avoid_: server env, config variable

**Token Variable**:
A variable of the CLI that holds a token to send instead of signing in, such as a personal access token in CI. A CLI names one for every Server, or one for each Server it picks, which is read only when that Server is picked; a Server may have none.
_Avoid_: token env, PAT variable

**Token Set**:
What signing in leaves on the machine for one CLI, one Server and, when the CLI signs in as several, one Account: the access token the API takes, and, when the provider gives them, its expiry, the scope it was granted, and the refresh token that gets a new one without signing in again. Its scope is the OAuth scope the provider granted, not a Target.
_Avoid_: credentials, session, auth state

**Signed In**:
The state of a Token Set that can still reach the API without signing in again: its access token has not expired, or it holds a refresh token. A Token Set past its expiry with no refresh token is signed out, though it is still on the machine.
_Avoid_: logged in, authenticated, has a token

**Grant**:
How one provider's sign-in is spoken on the wire: a Device Grant or a Loopback Grant.
_Avoid_: provider, adapter, strategy, flow

**Device Grant**:
How one provider's device sign-in is spoken on the wire: starting a flow, polling it, and, when the provider has them, refreshing and revoking its tokens.
_Avoid_: provider, adapter, strategy

**Loopback Grant**:
How one provider's browser sign-in is spoken on the wire: the authorization URL a person opens, the redirect back to a listener on the person's own machine, the exchange of its code, and, when the provider has them, refreshing and revoking its tokens.
_Avoid_: browser flow, PKCE flow, redirect flow

**Account**:
One identity a CLI signs in as on one server, such as one YouTube Channel, named by its key, what the provider says it signed in as, or by its label, what a person reads. A command that changes an Account's data names that Account as its Target.
_Avoid_: profile, user, identity

**Skill**:
One of the documents a CLI ships and installs into the agent's skill folders, each under its own name; most CLIs ship one. It tells an agent when to reach for the CLI, then points it at the docs of the version installed, where the workflows live.
_Avoid_: manual, prompt, agent docs

**Skill Sync**:
What `setup` or `update` does so that the agent's skill folders hold exactly the Skills the installed version declares: add, Adopt, replace, remove or keep each one, after first finishing whatever an earlier stopped run left half done.
_Avoid_: skill install, skill copy

**Adopt**:
What `setup` or `update` does to a Skill it finds installed but unrecorded, when it is the same Skill: record it as the CLI's own and replace it, keeping the old copy aside.
_Avoid_: take over, claim, import

**Skill Header**:
The part of a Skill that asks the installed CLI for its version and docs folder each time the Skill loads, names the docs file to read first, and gives the Setup Line for when the CLI is missing.
_Avoid_: install check, preamble

**Setup Line**:
The one command, `npx -y <registry flag> <name>@latest setup`, that takes a machine with nothing installed to a working CLI with its skill.
_Avoid_: install command, bootstrap

**Update Check**:
A CLI asking its registry, at most once a day and without making its caller wait, whether a newer version than its global install is out; `--version` reports what the last one found.
_Avoid_: update notifier, version check, Dry Run
