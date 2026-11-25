import http from "node:http";

import { type CliError, errnoOf, frameworkError } from "./errors.ts";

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

const effectiveVariable = (env: Env, names: readonly string[]): string | undefined =>
  names.find((name) => env[name]);

const proxyVariables = (env: Env): readonly string[] =>
  PROXY_VARIABLES_BY_SCHEME.flatMap((names) => effectiveVariable(env, names) ?? []);

function invalidProxy(env: Env): CliError {
  const invalid = proxyVariables(env).filter((name) => !URL.canParse(env[name] ?? ""));
  const named = (invalid.length ? invalid : proxyVariables(env)).join(" and ");
  return frameworkError("ENV_INVALID", `${named} is not a valid proxy URL.`, {
    hint: `Set ${named} to a proxy URL such as http://proxy.example.com:8080, or unset it.`,
  });
}

type ProxySetup =
  | { readonly kind: "ready" }
  | { readonly kind: "invalid"; readonly error: CliError };

let setup: ProxySetup | undefined;

function applyProxy(env: Env, warn: (message: string) => void): ProxySetup {
  const variables = proxyVariables(env);
  if (!variables.length || env.NODE_USE_ENV_PROXY) return { kind: "ready" };
  if (!hasProxyFromEnv(http)) {
    warn(
      `${variables.join(" and ")} is set but ignored: this Node has no http.setGlobalProxyFromEnv. Set NODE_USE_ENV_PROXY=1, or upgrade Node to 24.14 or later.`,
    );
    return { kind: "ready" };
  }
  try {
    http.setGlobalProxyFromEnv(env);
    return { kind: "ready" };
  } catch (error) {
    if (errnoOf(error) !== "ERR_PROXY_INVALID_CONFIG") throw error;
    return { kind: "invalid", error: invalidProxy(env) };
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
