import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import http from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { connect } from "node:net";
import { fileURLToPath } from "node:url";

import { expect, test } from "vitest";

import { listening } from "./local-server.ts";
import { testWithProxyFromEnv } from "./platform.ts";

const fixtures = new URL("./fixtures/", import.meta.url);
const fetchCli = fileURLToPath(new URL("./fixtures/fetch-cli.ts", import.meta.url));
const certificate = fileURLToPath(new URL("self-signed.crt", fixtures));
const refusingProxyFromEnv = fileURLToPath(
  new URL("./fixtures/refusing-proxy-from-env.ts", import.meta.url),
);
const withoutProxySupport = fileURLToPath(
  new URL("./fixtures/without-proxy-from-env.ts", import.meta.url),
);

const PROXY_VARIABLES = [
  "HTTPS_PROXY",
  "https_proxy",
  "HTTP_PROXY",
  "http_proxy",
  "NO_PROXY",
  "no_proxy",
  "NODE_USE_ENV_PROXY",
];
const SECRET = "s3cret";

interface Ended {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function runCli(
  argv: readonly string[],
  env: Readonly<Record<string, string>>,
  preload: readonly string[] = [],
): Promise<Ended> {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !PROXY_VARIABLES.includes(name)),
  );
  const child = spawn(process.execPath, [...preload, fetchCli, ...argv], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...inherited, NODE_EXTRA_CA_CERTS: certificate, ...env },
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk;
  });
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (exitCode) => resolve({ exitCode, stdout, stderr }));
  });
}

async function secureServer() {
  return createHttpsServer(
    {
      key: await readFile(new URL("self-signed.key", fixtures)),
      cert: await readFile(certificate),
    },
    (_request, response) => response.end("through"),
  );
}

function connectProxy() {
  const tunnelled: string[] = [];
  const server = http.createServer((_request, response) => response.writeHead(405).end());
  server.on("connect", (request, socket, head) => {
    tunnelled.push(request.url ?? "");
    const [host = "", port = ""] = (request.url ?? "").split(":");
    const upstream = connect(Number(port), host, () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  });
  return { server, tunnelled };
}

testWithProxyFromEnv("a request goes through the proxy HTTPS_PROXY names", async () => {
  const { server: proxy, tunnelled } = connectProxy();
  const r = await listening(await secureServer(), "https", (origin) =>
    listening(proxy, "http", (proxyOrigin) =>
      runCli(["get", origin.replace("127.0.0.1", "localhost")], { HTTPS_PROXY: proxyOrigin }),
    ),
  );
  expect(r.stderr).toBe("");
  expect(JSON.parse(r.stdout)).toEqual({ status: 200, body: "through" });
  expect(tunnelled).toHaveLength(1);
  expect(tunnelled[0]).toMatch(/^localhost:\d+$/);
});

testWithProxyFromEnv(
  "NODE_USE_ENV_PROXY=0, which Node reads as off, leaves the kernel to apply HTTPS_PROXY",
  async () => {
    const { server: proxy, tunnelled } = connectProxy();
    const r = await listening(await secureServer(), "https", (origin) =>
      listening(proxy, "http", (proxyOrigin) =>
        runCli(["get", origin.replace("127.0.0.1", "localhost")], {
          HTTPS_PROXY: proxyOrigin,
          NODE_USE_ENV_PROXY: "0",
        }),
      ),
    );
    expect(JSON.parse(r.stdout)).toEqual({ status: 200, body: "through" });
    expect(tunnelled).toHaveLength(1);
  },
);

const VALID_PROXY = "http://127.0.0.1:9";

const errorLineOf = (r: Ended) => JSON.parse(r.stderr.trim().split("\n").at(-1) ?? "").error;

testWithProxyFromEnv.each([
  [
    "a malformed HTTPS_PROXY beside a valid HTTP_PROXY",
    { HTTPS_PROXY: `http://${SECRET}@[bad`, HTTP_PROXY: VALID_PROXY },
    "HTTPS_PROXY is not a valid proxy URL.",
  ],
  [
    "a malformed HTTP_PROXY beside a valid HTTPS_PROXY",
    { HTTP_PROXY: `http://${SECRET}@[bad`, HTTPS_PROXY: VALID_PROXY },
    "HTTP_PROXY is not a valid proxy URL.",
  ],
  [
    "HTTP_PROXY=invalid beside a valid HTTPS_PROXY",
    { HTTP_PROXY: "invalid", HTTPS_PROXY: VALID_PROXY },
    "HTTP_PROXY is not a valid proxy URL.",
  ],
  [
    "an HTTP_PROXY holding a newline beside a valid HTTPS_PROXY",
    { HTTP_PROXY: `http://me:${SECRET}@proxy\nexample:8080`, HTTPS_PROXY: VALID_PROXY },
    "HTTP_PROXY is not a valid proxy URL.",
  ],
  [
    "an HTTP_PROXY holding a newline beside an HTTPS_PROXY whose user name does not decode",
    {
      HTTP_PROXY: `http://${SECRET}@proxy\nexample:8080`,
      HTTPS_PROXY: `http://%ZZ${SECRET}@127.0.0.1:9`,
    },
    "HTTPS_PROXY and HTTP_PROXY are not valid proxy URLs.",
  ],
  [
    "HTTP_PROXY=invalid beside an ftp: HTTPS_PROXY",
    { HTTP_PROXY: "invalid", HTTPS_PROXY: `ftp://${SECRET}@localhost:9` },
    "HTTPS_PROXY and HTTP_PROXY are not valid proxy URLs.",
  ],
])(
  "%s fails the first request ENV_INVALID naming only the invalid ones, never a value",
  async (_label, env, message) => {
    const r = await runCli(["get", "https://localhost:9/"], env);
    expect(r.exitCode).toBe(2);
    expect(errorLineOf(r)).toMatchObject({ code: "ENV_INVALID", message });
    expect(`${r.stdout}${r.stderr}`).not.toContain(SECRET);
  },
);

testWithProxyFromEnv(
  "proxy variables that pass the checks but that Node still refuses fail ENV_INVALID naming every one set",
  async () => {
    const r = await runCli(
      ["get", "https://localhost:9/"],
      { HTTPS_PROXY: `http://${SECRET}@127.0.0.1:9`, http_proxy: VALID_PROXY },
      ["--import", refusingProxyFromEnv],
    );
    expect(r.exitCode).toBe(2);
    expect(errorLineOf(r)).toMatchObject({
      code: "ENV_INVALID",
      message: "HTTPS_PROXY and http_proxy are not valid proxy URLs.",
    });
    expect(`${r.stdout}${r.stderr}`).not.toContain(SECRET);
  },
);

testWithProxyFromEnv("a host NO_PROXY names is reached directly", async () => {
  const { server: proxy, tunnelled } = connectProxy();
  const r = await listening(await secureServer(), "https", (origin) =>
    listening(proxy, "http", (proxyOrigin) =>
      runCli(["get", origin.replace("127.0.0.1", "localhost")], {
        HTTPS_PROXY: proxyOrigin,
        NO_PROXY: "localhost",
      }),
    ),
  );
  expect(JSON.parse(r.stdout)).toEqual({ status: 200, body: "through" });
  expect(tunnelled).toEqual([]);
});

testWithProxyFromEnv(
  "an invalid HTTPS_PROXY fails the first request ENV_INVALID naming the variable, never its value",
  async () => {
    const r = await runCli(["get", "https://localhost:9/"], {
      HTTPS_PROXY: `http://me:${SECRET}@[not-a-host`,
    });
    expect(r.exitCode).toBe(2);
    const error = JSON.parse(r.stderr.trim().split("\n").at(-1) ?? "").error;
    expect(error).toMatchObject({ code: "ENV_INVALID" });
    expect(error.message).toContain("HTTPS_PROXY");
    expect(`${r.stdout}${r.stderr}`).not.toContain(SECRET);
  },
);

test("an invalid HTTPS_PROXY leaves --help working", async () => {
  const r = await runCli(["get", "--help"], { HTTPS_PROXY: `http://me:${SECRET}@[not-a-host` });
  expect(r.exitCode).toBe(0);
  expect(r.stdout).toContain("GET a URL");
});

test("on a Node without setGlobalProxyFromEnv, a proxy variable logs one warning to set NODE_USE_ENV_PROXY or upgrade", async () => {
  const r = await runCli(
    ["get", "https://127.0.0.1:9/"],
    { HTTPS_PROXY: `http://me:${SECRET}@127.0.0.1:9` },
    ["--import", withoutProxySupport],
  );
  const warnings = r.stderr.split("\n").filter((line) => line.includes("NODE_USE_ENV_PROXY"));
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("HTTPS_PROXY");
  expect(warnings[0]).toMatch(/upgrade Node/i);
  expect(r.stderr).not.toContain(SECRET);
});

test("on a Node without setGlobalProxyFromEnv, NODE_USE_ENV_PROXY set by the caller logs no warning", async () => {
  const r = await runCli(
    ["get", "https://127.0.0.1:9/"],
    { HTTPS_PROXY: "http://127.0.0.1:9", NODE_USE_ENV_PROXY: "1" },
    ["--import", withoutProxySupport],
  );
  expect(r.stderr).not.toContain("NODE_USE_ENV_PROXY");
});
