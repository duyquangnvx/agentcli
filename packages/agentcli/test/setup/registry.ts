import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import { tempDir } from "../../../../scripts/temp-dir.ts";

export interface Registry {
  readonly url: string;
  /** Settles once the registry holds a request it will never answer. */
  readonly holding: Promise<void>;
  close(): Promise<void>;
}

export interface RegistryOptions {
  readonly name: string;
  readonly latest: string;
  /** The request the registry never answers, as a registry that hangs there. */
  readonly hang?: "packument" | "tarball";
  /** The gzipped tarball of `latest`, served at its tarball URL. */
  readonly tarball?: Buffer;
  /** The scripts `latest` declares, as its tarball's package.json does. */
  readonly scripts?: Readonly<Record<string, string>>;
  /** The `agentcli` field `latest` declares. */
  readonly agentcli?: { readonly skills: readonly string[] };
}

const packument = (
  name: string,
  latest: string,
  url: string,
  scripts: Readonly<Record<string, string>>,
  agentcli: RegistryOptions["agentcli"],
): string =>
  JSON.stringify({
    name,
    "dist-tags": { latest },
    versions: {
      [latest]: {
        name,
        version: latest,
        scripts,
        ...(agentcli && { agentcli }),
        hasInstallScript: Object.keys(scripts).length > 0,
        dist: { tarball: `${url}${name}/-/tool-${latest}.tgz` },
      },
    },
  });

/** A local npm registry that knows one package, so a test runs the real npm without the network. */
export const startRegistry = async ({
  name,
  latest,
  hang,
  tarball,
  scripts = {},
  agentcli,
}: RegistryOptions): Promise<Registry> => {
  let onHold: () => void = () => undefined;
  const holding = new Promise<void>((resolve) => {
    onHold = resolve;
  });
  const held: ServerResponse[] = [];
  const server = createServer((request, response) => {
    const path = decodeURIComponent(request.url ?? "").slice(1);
    const kind = path.includes("/-/") ? "tarball" : "packument";
    if (kind === hang) {
      held.push(response);
      onHold();
      return;
    }
    if (kind === "tarball" && tarball) {
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.end(tarball);
      return;
    }
    const known = path === name;
    response.writeHead(known ? 200 : 404, { "content-type": "application/json" });
    response.end(
      known
        ? packument(name, latest, url, scripts, agentcli)
        : JSON.stringify({ error: "Not found" }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  return {
    url,
    holding,
    close: () =>
      new Promise((resolve) => {
        for (const response of held) response.destroy();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
};

/** The tarball npm installs: a package.json under `package/`, as `npm pack` lays it out. */
export const tarballOf = async (
  name: string,
  version: string,
  scripts: Readonly<Record<string, string>> = {},
): Promise<Buffer> => {
  const dir = await tempDir("agentcli-tarball-");
  await mkdir(join(dir, "package"));
  await writeFile(join(dir, "package", "package.json"), JSON.stringify({ name, version, scripts }));
  execFileSync("tar", ["-czf", "tool.tgz", "package"], { cwd: dir });
  return readFile(join(dir, "tool.tgz"));
};
