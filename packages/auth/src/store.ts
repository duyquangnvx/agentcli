import { randomUUID } from "node:crypto";
import { chmod, mkdir, open, readFile, rename, rm, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { CliError, Clock } from "@duyquangnvx/agentcli";
import { z } from "zod";

export const LOCK_STALE_MS = 60_000;
export const LOCK_POLL_MS = 50;
export const LOCK_WAIT_MS = 45_000;

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const TOKENS_FILE = "tokens.json";
const LOCK_FILE = "lock";
const TAKEOVER_FILE = "lock.takeover";

export interface TokenSet {
  readonly accessToken: string;
  readonly expiresAt?: number | undefined;
  readonly refreshToken?: string | undefined;
  readonly afterRejection: boolean;
}

// isolatedDeclarations needs TokenSet spelled out; the annotation keeps the schema in step with it.
const TokenSetSchema: z.ZodType<TokenSet> = z.object({
  accessToken: z.string().min(1),
  expiresAt: z.number().int().optional(),
  refreshToken: z.string().min(1).optional(),
  afterRejection: z.boolean(),
});

const Holder = z.object({ pid: z.number().int().positive(), takenAt: z.number() });
type Holder = z.infer<typeof Holder>;

export interface LockContext {
  readonly clock: Clock;
  readonly signal: AbortSignal;
  readonly busy: () => CliError;
}

const errnoOf = (error: unknown): string | undefined =>
  error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
};

const ensureDir = async (dir: string): Promise<void> => {
  await mkdir(dir, { recursive: true, mode: DIR_MODE });
  await chmod(dir, DIR_MODE);
};

const createExclusive = async (path: string, text: string): Promise<boolean> => {
  let file: Awaited<ReturnType<typeof open>>;
  try {
    file = await open(path, "wx", FILE_MODE);
  } catch (error) {
    if (errnoOf(error) === "EEXIST") return false;
    throw error;
  }
  try {
    await file.writeFile(text);
  } finally {
    await file.close();
  }
  return true;
};

const writeReplacing = async (dir: string, name: string, text: string): Promise<void> => {
  const temporary = join(dir, `.${name}.${randomUUID()}.tmp`);
  try {
    await createExclusive(temporary, text);
    await rename(temporary, join(dir, name));
  } finally {
    await rm(temporary, { force: true });
  }
};

const pidExists = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (errnoOf(error) === "EPERM") return true;
    if (errnoOf(error) === "ESRCH") return false;
    throw error;
  }
};

interface Held {
  readonly kind: "held";
  readonly holder: Holder | null;
  readonly text: string;
  readonly modifiedAt: number;
}

type Seen = { readonly kind: "gone" } | Held;

const look = async (path: string): Promise<Seen> => {
  try {
    const [text, info] = await Promise.all([readFile(path, "utf8"), stat(path)]);
    const parsed = Holder.safeParse(parseJson(text));
    return {
      kind: "held",
      holder: parsed.success ? parsed.data : null,
      text,
      modifiedAt: info.mtimeMs,
    };
  } catch (error) {
    if (errnoOf(error) === "ENOENT") return { kind: "gone" };
    throw error;
  }
};

export async function readTokenSet(
  dir: string,
  unreadable: () => CliError,
): Promise<TokenSet | null> {
  let text: string;
  try {
    text = await readFile(join(dir, TOKENS_FILE), "utf8");
  } catch (error) {
    if (errnoOf(error) === "ENOENT") return null;
    throw unreadable();
  }
  const parsed = TokenSetSchema.safeParse(parseJson(text));
  if (!parsed.success) throw unreadable();
  return parsed.data;
}

/** Call it while holding the lock. */
export async function writeTokenSet(dir: string, set: TokenSet): Promise<void> {
  await ensureDir(dir);
  await writeReplacing(dir, TOKENS_FILE, JSON.stringify(set));
}

export async function withLock<T>(
  dir: string,
  { clock, signal, busy }: LockContext,
  work: () => Promise<T>,
): Promise<T> {
  const lockPath = join(dir, LOCK_FILE);
  const takeoverPath = join(dir, TAKEOVER_FILE);

  // A lock whose body is not yet written, or was cut short by a crash, is judged by when its file last changed.
  const isStale = (seen: Held): boolean => {
    const takenAt = seen.holder?.takenAt ?? seen.modifiedAt;
    if (clock.now() - takenAt > LOCK_STALE_MS) return true;
    return seen.holder !== null && !pidExists(seen.holder.pid);
  };

  const holderText = (): string => JSON.stringify({ pid: process.pid, takenAt: clock.now() });

  // Removing a stale lock under a guard keeps a second taker from removing the lock the first one has just made.
  const takeOver = async (judged: string): Promise<void> => {
    if (!(await createExclusive(takeoverPath, holderText()))) {
      const guard = await look(takeoverPath);
      if (guard.kind === "held" && isStale(guard)) await rm(takeoverPath, { force: true });
      return;
    }
    try {
      const now = await look(lockPath);
      if (now.kind === "held" && now.text === judged) await rm(lockPath, { force: true });
    } finally {
      await rm(takeoverPath, { force: true });
    }
  };

  const attempt = async (): Promise<string | null> => {
    const mine = holderText();
    if (await createExclusive(lockPath, mine)) return mine;
    const seen = await look(lockPath);
    if (seen.kind === "held" && !isStale(seen)) return null;
    if (seen.kind === "held") await takeOver(seen.text);
    const again = holderText();
    return (await createExclusive(lockPath, again)) ? again : null;
  };

  const take = async (): Promise<string> => {
    await ensureDir(dir);
    const deadline = clock.now() + LOCK_WAIT_MS;
    for (;;) {
      if (signal.aborted) throw busy();
      const mine = await attempt();
      if (mine !== null) return mine;
      if (clock.now() >= deadline) throw busy();
      await clock.sleep(LOCK_POLL_MS, signal);
    }
  };

  const mine = await take();
  try {
    return await work();
  } finally {
    const seen = await look(lockPath);
    if (seen.kind === "held" && seen.text === mine) await unlink(lockPath);
  }
}
