import { spawn } from "node:child_process";

const [file, ...args] = process.argv.slice(2);
if (file === undefined) throw new Error("Expected the command to launch as the arguments.");
const child = spawn(file, args, { stdio: "inherit" });
const forward = () => child.kill("SIGTERM");
process.on("SIGTERM", forward);
child.on("exit", (code, signal) => {
  if (signal === null) process.exit(code ?? 1);
  process.off("SIGTERM", forward);
  process.kill(process.pid, signal);
});
