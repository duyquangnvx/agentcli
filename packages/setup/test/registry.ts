import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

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
}

const packument = (name: string, latest: string, url: string): string =>
  JSON.stringify({
    name,
    "dist-tags": { latest },
    versions: {
      [latest]: { name, version: latest, dist: { tarball: `${url}${name}/-/tool-${latest}.tgz` } },
    },
  });

/** A local npm registry that knows one package, so a test runs the real npm without the network. */
export const startRegistry = async ({
  name,
  latest,
  hang,
  tarball,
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
    response.end(known ? packument(name, latest, url) : JSON.stringify({ error: "Not found" }));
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
