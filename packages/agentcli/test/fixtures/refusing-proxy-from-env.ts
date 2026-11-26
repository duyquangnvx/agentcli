import http from "node:http";

Object.defineProperty(http, "setGlobalProxyFromEnv", {
  value: () => {
    throw new URIError("URI malformed");
  },
});
