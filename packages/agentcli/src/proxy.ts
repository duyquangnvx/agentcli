import http from "node:http";

import { type CliError, frameworkError } from "./errors.ts";
import { agreeing } from "./internal/sentence.ts";

type Env = Readonly<Record<string, string | undefined>>;

interface ProxyFromEnv {
  readonly setGlobalProxyFromEnv: (env: Env) => () => void;
}

// @types/node 22, matching engines, predates http.setGlobalProxyFromEnv (Node 24.14), so its presence is checked at run time.
const hasProxyFromEnv = (module: object): module is ProxyFromEnv =>
  "setGlobalProxyFromEnv" in module && typeof module.setGlobalProxyFromEnv === "function";

// Node reads the lowercase name first, as curl does (https://nodejs.org/api/http.html#httpsetglobalproxyfromenvproxyenv).
const PROXY_VARIABLES_BY_SCHEME = [
  ["https_proxy", "HTTPS_PROXY"],
  ["http_proxy", "HTTP_PROXY"],
] as const;

const PROXY_SCHEMES = new Set(["http:", "https:"]);
const FIRST_PRINTABLE = 0x20;
const DELETE = 0x7f;

const hasControlCharacter = (value: string): boolean =>
  Array.from(value, (character) => character.charCodeAt(0)).some(
    (code) => code < FIRST_PRINTABLE || code === DELETE,
  );

function decodes(component: string): boolean {
  try {
    decodeURIComponent(component);
    return true;
    // oxlint-disable-next-line eslint/preserve-caught-error -- a URIError only says the component does not decode, and it quotes nothing we report
  } catch {
    return false;
  }
}

function isProxyUrl(value: string): boolean {
  if (hasControlCharacter(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return PROXY_SCHEMES.has(url.protocol) && decodes(url.username) && decodes(url.password);
}

// Windows' process.env finds a variable under any case, so a name it answers to is reported as the key it holds.
function heldName(env: Env, keys: readonly string[], name: string): string | undefined {
  if (!env[name]) return undefined;
  if (keys.includes(name)) return name;
  return keys.find((key) => key.toUpperCase() === name.toUpperCase());
}

const setVariablesByScheme = (env: Env): readonly (readonly string[])[] => {
  const keys = Object.keys(env);
  return PROXY_VARIABLES_BY_SCHEME.map((names) => [
    ...new Set(names.flatMap((name) => heldName(env, keys, name) ?? [])),
  ]);
};

const setProxyVariables = (env: Env): readonly string[] => setVariablesByScheme(env).flat();

const proxyVariables = (env: Env): readonly string[] =>
  setVariablesByScheme(env).flatMap((names) => names.slice(0, 1));

const proxyConfigErrors = new WeakSet<Error>();

export const isProxyConfigError = (error: unknown): error is CliError =>
  error instanceof Error && proxyConfigErrors.has(error);

const NODE_PROXY_ON = "1";

function invalidProxy(named: readonly string[]): ProxySetup {
  const names = named.join(" and ");
  const message =
    named.length === 1
      ? `${names} is not a valid proxy URL.`
      : `${names} are not valid proxy URLs.`;
  const error = frameworkError("ENV_INVALID", message, {
    hint: `Set ${names} to a proxy URL such as http://proxy.example.com:8080, or unset it.`,
  });
  proxyConfigErrors.add(error);
  return { kind: "invalid", error };
}

type ProxySetup =
  | { readonly kind: "ready" }
  | { readonly kind: "invalid"; readonly error: CliError };

let setup: ProxySetup | undefined;

function applyProxy(env: Env, warn: (message: string) => void): ProxySetup {
  const variables = proxyVariables(env);
  if (!variables.length || env.NODE_USE_ENV_PROXY === NODE_PROXY_ON) return { kind: "ready" };
  if (!hasProxyFromEnv(http)) {
    const named = variables.join(" and ");
    warn(
      `${named} ${agreeing(variables, "is", "are")} set but ignored: this Node has no http.setGlobalProxyFromEnv. Set NODE_USE_ENV_PROXY=1, or upgrade Node to 24.14 or later.`,
    );
    return { kind: "ready" };
  }
  const set = setProxyVariables(env);
  const invalid = set.filter((name) => !isProxyUrl(env[name] ?? ""));
  if (invalid.length) return invalidProxy(invalid);
  try {
    http.setGlobalProxyFromEnv(env);
    return { kind: "ready" };
    // oxlint-disable-next-line eslint/preserve-caught-error -- Node's error quotes the proxy URL, which may hold a password, so only the variables are named
  } catch {
    return invalidProxy(set);
  }
}

/** The global `fetch`, sent through the proxy `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY` name, set up once per process at the first request. */
export const fetchThroughEnvProxy =
  (env: Env, warn: (message: string) => void): typeof fetch =>
  (input, init) => {
    setup ??= applyProxy(env, warn);
    if (setup.kind === "invalid") throw setup.error;
    return fetch(input, init);
  };
