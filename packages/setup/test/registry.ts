import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface Registry {
  readonly url: string;
  readonly requested: Promise<void>;
  close(): Promise<void>;
}

export interface RegistryOptions {
  readonly name: string;
  readonly latest: string;
  readonly hang?: boolean;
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
  hang = false,
}: RegistryOptions): Promise<Registry> => {
  let onRequest: () => void = () => undefined;
  const requested = new Promise<void>((resolve) => {
    onRequest = resolve;
  });
  const held: ServerResponse[] = [];
  const server = createServer((request, response) => {
    onRequest();
    if (hang) {
      held.push(response);
      return;
    }
    const known = decodeURIComponent(request.url ?? "").slice(1) === name;
    response.writeHead(known ? 200 : 404, { "content-type": "application/json" });
    response.end(known ? packument(name, latest, url) : JSON.stringify({ error: "Not found" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  return {
    url,
    requested,
    close: () =>
      new Promise((resolve) => {
        for (const response of held) response.destroy();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
};
