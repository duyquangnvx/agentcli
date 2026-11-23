import { release } from "@duyquangnvx/release";

process.exitCode = await release({
  packages: [
    { path: "packages/agentcli" },
    { path: "packages/setup" },
    { path: "packages/auth" },
    { path: "packages/testkit" },
  ],
});
