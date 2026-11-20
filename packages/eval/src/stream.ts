import { z } from "zod";
import { NO_TOKENS, sumTokens, type Tokens } from "./tokens.ts";

// Claude Code's stream-json events, read only for the fields the eval needs; every other field passes.
const Usage = z.looseObject({
  input_tokens: z.number().int().nonnegative().default(0),
  cache_creation_input_tokens: z.number().int().nonnegative().nullish(),
  cache_read_input_tokens: z.number().int().nonnegative().nullish(),
  output_tokens: z.number().int().nonnegative().default(0),
});
type Usage = z.infer<typeof Usage>;

const Init = z.looseObject({
  type: z.literal("system"),
  subtype: z.literal("init"),
  claude_code_version: z.string().optional(),
  tools: z.array(z.string()),
  mcp_servers: z.array(z.looseObject({ name: z.string() })).default([]),
  skills: z.array(z.string()).default([]),
});

const ContentBlock = z.looseObject({
  type: z.string(),
  id: z.string().optional(),
  name: z.string().optional(),
});

const Assistant = z.looseObject({
  type: z.literal("assistant"),
  error: z.string().optional(),
  message: z.looseObject({
    id: z.string().optional(),
    content: z.array(ContentBlock).default([]),
    usage: Usage.optional(),
  }),
});

const Result = z.looseObject({
  type: z.literal("result"),
  subtype: z.string(),
  is_error: z.boolean().optional(),
  result: z.string().optional(),
  usage: Usage.optional(),
});

const RateLimit = z.looseObject({
  type: z.literal("rate_limit_event"),
  rate_limit_info: z.looseObject({ status: z.string() }),
});

const Event = z.union([Init, Assistant, Result, RateLimit]);
type Init = z.infer<typeof Init>;
type Assistant = z.infer<typeof Assistant>;
type Result = z.infer<typeof Result>;
type RateLimit = z.infer<typeof RateLimit>;

const ALLOWED_TOOLS: ReadonlySet<string> = new Set(["Bash", "Read"]);
const RATE_LIMIT_ERROR = "rate_limit";
const RATE_LIMIT_REJECTED = "rejected";
const ANSWER_LINE = /^ANSWER:[ \t]*(.*?)[ \t]*$/gm;
const VERSION = /^\d+\.\d+\.\d+$/;
const API_ERROR = /^[a-z_]{1,40}$/;
const SUCCESS = "success";
// The example's Skill; Claude Code lists its bundled Skills in `skills` too, so only this one marks a leaked setup.
const EXAMPLE_SKILL = "todo";

export type InitProblem = "no-init" | "init-tools" | "init-mcp" | "init-skill";

export interface Trace {
  readonly version: string | null;
  readonly initProblem: InitProblem | null;
  readonly bash: number;
  readonly read: number;
  readonly tokens: Tokens;
  readonly answer: string | null;
  readonly rateLimited: boolean;
  readonly apiError: string | null;
  readonly resultError: boolean;
  readonly finished: boolean;
}

const tokensOf = (usage: Usage): Tokens => ({
  input: usage.input_tokens,
  cacheWrites: usage.cache_creation_input_tokens ?? 0,
  cacheReads: usage.cache_read_input_tokens ?? 0,
  output: usage.output_tokens,
});

function initProblemOf(init: Init): InitProblem | null {
  if (init.tools.some((tool) => !ALLOWED_TOOLS.has(tool))) return "init-tools";
  if (init.mcp_servers.length > 0) return "init-mcp";
  if (init.skills.includes(EXAMPLE_SKILL)) return "init-skill";
  return null;
}

/** The problem an init event on this line shows, as soon as it arrives; null for any other line. */
export function initProblemOfLine(line: string): InitProblem | null {
  const event = parseEvent(line);
  return event?.type === "system" ? initProblemOf(event) : null;
}

export const validVersion = (version: string | null | undefined): string | null =>
  version !== null && version !== undefined && VERSION.test(version) ? version : null;

const lastAnswer = (text: string): string | null =>
  [...text.matchAll(ANSWER_LINE)].at(-1)?.[1] ?? null;

const ofType =
  <T extends z.infer<typeof Event>>(type: T["type"]) =>
  (event: z.infer<typeof Event>): event is T =>
    event.type === type;

/** Each content block of one message comes as its own event repeating the message's usage, so only the last counts. */
function assistantTokens(messages: readonly Assistant[]): Tokens {
  const byId = new Map(
    messages.flatMap((m, index): [string, Tokens][] =>
      m.message.usage ? [[m.message.id ?? `message-${index}`, tokensOf(m.message.usage)]] : [],
    ),
  );
  return [...byId.values()].reduce(sumTokens, NO_TOKENS);
}

function toolNames(messages: readonly Assistant[]): string[] {
  const byId = new Map(
    messages
      .flatMap((m) => m.message.content)
      .flatMap((block, index): [string, string][] =>
        block.type === "tool_use" && block.name ? [[block.id ?? `tool-${index}`, block.name]] : [],
      ),
  );
  return [...byId.values()];
}

/**
 * Reads a run's stream-json lines. Tokens are the result event's `usage`, which Claude Code sums over the main
 * loop's turns; a run cut off before its result is summed from its assistant messages instead.
 */
export function readStream(lines: readonly string[]): Trace {
  const events = lines.map(parseEvent).filter((event) => event !== null);
  const init = events.find(ofType<Init>("system")) ?? null;
  const messages = events.filter(ofType<Assistant>("assistant"));
  const results = events.filter(ofType<Result>("result"));
  const result = results.at(-1);
  const errors = messages.flatMap((m) => (m.error === undefined ? [] : [m.error]));
  const rejected = events
    .filter(ofType<RateLimit>("rate_limit_event"))
    .some((e) => e.rate_limit_info.status === RATE_LIMIT_REJECTED);
  const names = toolNames(messages);
  return {
    version: validVersion(init?.claude_code_version),
    initProblem: init === null ? "no-init" : initProblemOf(init),
    bash: names.filter((name) => name === "Bash").length,
    read: names.filter((name) => name === "Read").length,
    tokens: result?.usage ? tokensOf(result.usage) : assistantTokens(messages),
    answer: result?.result === undefined ? null : lastAnswer(result.result),
    rateLimited: rejected || errors.includes(RATE_LIMIT_ERROR),
    apiError:
      errors.find((error) => error !== RATE_LIMIT_ERROR && API_ERROR.test(error)) ??
      (errors.some((error) => error !== RATE_LIMIT_ERROR) ? "unknown" : null),
    resultError: result !== undefined && (result.is_error === true || result.subtype !== SUCCESS),
    finished: result !== undefined,
  };
}

function parseEvent(line: string): z.infer<typeof Event> | null {
  let json: unknown;
  try {
    json = JSON.parse(line);
  } catch {
    return null;
  }
  const parsed = Event.safeParse(json);
  return parsed.success ? parsed.data : null;
}
