import { mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import * as fc from "fast-check";
import { expect, test, vi } from "vitest";
import { z } from "zod";

import { replace, type RunResult } from "../../src/index.ts";
import { type NpmRun, npm } from "../../src/setup/index.ts";
import {
  backupRootOf,
  cliOf,
  isGone,
  type Machine,
  machine,
  readJson,
  runOn,
  skillFile,
  skillText,
} from "./machine.ts";

const RUNS = 30;
const MAX_STOP = 90;
const MAX_STOPPED_RUNS = 2;

const stop = vi.hoisted(() => ({ armed: false, left: 0 }));

const STOPPED = "The run stopped here.";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  const stoppable =
    <A extends unknown[], R>(write: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      if (stop.armed) {
        if (stop.left === 0) throw new Error(STOPPED);
        stop.left -= 1;
      }
      return write(...args);
    };
  return {
    ...fs,
    cp: stoppable(fs.cp),
    mkdir: stoppable(fs.mkdir),
    rename: stoppable(fs.rename),
    rm: stoppable(fs.rm),
    symlink: stoppable(fs.symlink),
    writeFile: stoppable(fs.writeFile),
  };
});

const NAMES = ["alpha", "beta", "gamma"] as const;

type Name = (typeof NAMES)[number];

const INSTALLED = "1.0.0";
const LATEST = "2.0.0";
const NEXT = "3.0.0";

const pathOf = (name: Name): string => `skills/${name}`;

const changedByHand = (name: Name): string => `changed by hand: ${name}`;

const earlierText = (name: Name): string => skillFile(name, `an earlier install's ${name}`);

const names = fc.subarray([...NAMES]);
const command = fc.constantFrom("setup", "update");

const scenario = fc.record({
  installed: names,
  declared: names,
  changed: names,
  earlier: names,
  stops: fc.array(fc.record({ command, after: fc.nat({ max: MAX_STOP }) }), {
    minLength: 1,
    maxLength: MAX_STOPPED_RUNS,
  }),
  last: command,
  drop: names,
});

type Scenario = typeof scenario extends fc.Arbitrary<infer T> ? T : never;

const Recorded = z.object({
  version: z.string().nullable(),
  skills: z.record(z.string(), z.looseObject({})),
});

const shipped = (name: string, version: string): string => skillFile(name, `${name} of ${version}`);

const shipNamed = async (dir: string, version: string): Promise<void> => {
  const skills = join(dir, "skills");
  if (await isGone(skills)) return;
  for (const name of await readdir(skills)) {
    await writeFile(join(skills, name, "SKILL.md"), shipped(name, version));
  }
};

const setUpAt = async (version: string, skills: readonly string[]): Promise<Machine> => {
  const m = await machine({ installed: version, latest: version, skills, afterInstall: shipNamed });
  await shipNamed(m.packageDir, version);
  expect((await runOn(m, ["setup"])).error).toBeUndefined();
  return m;
};

const runStoppingAfter = async (
  m: Machine,
  argv: readonly string[],
  writes?: number,
): Promise<RunResult> => {
  const npmRun: NpmRun = async (args) => {
    if (stop.armed && stop.left === 0) throw new Error(STOPPED);
    const armed = stop.armed;
    stop.armed = false;
    try {
      return await m.npm(args);
    } finally {
      stop.armed = armed;
    }
  };
  stop.armed = writes !== undefined;
  stop.left = writes ?? 0;
  try {
    return await cliOf(m).run(argv, { env: m.env, resources: [replace(npm, npmRun)] });
  } finally {
    stop.armed = false;
  }
};

const earlierInstall = async (m: Machine, name: Name): Promise<void> => {
  await mkdir(m.copyOf(name), { recursive: true });
  await writeFile(join(m.copyOf(name), "SKILL.md"), earlierText(name));
  await mkdir(dirname(m.linkOf(name)), { recursive: true });
  await symlink(`../../.agents/skills/${name}`, m.linkOf(name), "dir");
};

const filesUnder = async (dir: string): Promise<string[]> => {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return filesUnder(path);
      return entry.isFile() ? [path] : [];
    }),
  );
  return nested.flat();
};

const textsUnder = async (dir: string): Promise<ReadonlySet<string>> =>
  new Set(await Promise.all((await filesUnder(dir)).map((path) => readFile(path, "utf8"))));

const STAGED = /^\.(?:alpha|beta|gamma)-new-/;

const entriesOf = async (dir: string): Promise<string[]> =>
  (await isGone(dir)) ? [] : (await readdir(dir)).filter((entry) => !STAGED.test(entry)).toSorted();

const handChanged = ({ installed, declared, changed }: Scenario): Name[] =>
  installed.filter((name) => changed.includes(name) && !declared.includes(name));

const adoptable = ({ installed, declared, earlier }: Scenario): Name[] =>
  declared.filter((name) => earlier.includes(name) && !installed.includes(name));

const dropped = ({ declared, drop }: Scenario): Name[] =>
  declared.filter((name) => drop.includes(name));

const finallyDeclared = (s: Scenario): Name[] =>
  s.declared.filter((name) => !dropped(s).includes(name));

const versionOfLast = (s: Scenario): string => (dropped(s).length > 0 ? NEXT : LATEST);

const assertNothingLost = async (
  m: Machine,
  s: Scenario,
  adopted: readonly Name[] = adoptable(s),
): Promise<void> => {
  const texts = await textsUnder(m.home);
  for (const name of handChanged(s)) expect(texts).toContain(changedByHand(name));
  for (const name of adopted) expect(texts).toContain(earlierText(name));
};

test("for any installed and declared Skills and any point a sync stops at, the next setup or update ends with exactly the declared Skills and keeps every copy changed by hand", async () => {
  await fc.assert(
    fc.asyncProperty(scenario, async (s) => {
      const m = await setUpAt(INSTALLED, s.installed.map(pathOf));
      try {
        for (const name of s.installed) {
          if (!s.changed.includes(name)) continue;
          await writeFile(join(m.copyOf(name), "notes.md"), changedByHand(name));
        }
        for (const name of adoptable(s)) await earlierInstall(m, name);
        m.release(LATEST, s.declared.map(pathOf));

        for (const { command: argv, after } of s.stops) {
          await runStoppingAfter(m, [argv], after);
          await assertNothingLost(m, s);
        }
        const final = finallyDeclared(s);
        const version = versionOfLast(s);
        m.release(version, final.map(pathOf));
        const r = await runStoppingAfter(m, [s.last]);
        expect(r.error).toBeUndefined();
        await assertNothingLost(
          m,
          s,
          adoptable(s).filter((name) => final.includes(name)),
        );

        const json = await readJson(m.recordPath);
        expect(json).not.toHaveProperty("pending");
        const record = Recorded.parse(json);
        expect(record.version).toBe(version);
        expect(Object.keys(record.skills).toSorted()).toEqual(final.toSorted());
        for (const entry of Object.values(record.skills)) {
          expect(entry).not.toHaveProperty("backup");
        }
        for (const name of final) {
          expect(await skillText(m.copyOf(name))).toBe(shipped(name, version));
          expect(await skillText(m.linkOf(name))).toBe(shipped(name, version));
        }
        const kept = handChanged(s);
        for (const name of s.installed.filter((n) => !s.declared.includes(n))) {
          expect(await isGone(m.linkOf(name))).toBe(true);
          if (kept.includes(name)) {
            const notes = await readFile(join(m.copyOf(name), "notes.md"), "utf8");
            expect(notes).toBe(changedByHand(name));
          } else {
            expect(await isGone(m.copyOf(name))).toBe(true);
          }
        }
        const untouched = adoptable(s).filter((name) => dropped(s).includes(name));
        for (const name of adoptable(s).filter((n) => !untouched.includes(n))) {
          expect(await textsUnder(backupRootOf(m))).toContain(earlierText(name));
        }
        const keptOrNot = dropped(s).filter(
          (n) => s.installed.includes(n) && s.changed.includes(n),
        );
        for (const name of dropped(s).filter((n) => !untouched.includes(n))) {
          expect(await isGone(m.linkOf(name))).toBe(true);
          if (await isGone(m.copyOf(name))) continue;
          expect(keptOrNot).toContain(name);
          const notes = await readFile(join(m.copyOf(name), "notes.md"), "utf8");
          expect(notes).toBe(changedByHand(name));
        }
        const copies = await entriesOf(dirname(m.copyOf("alpha")));
        expect(copies).toEqual(expect.arrayContaining([...final, ...kept]));
        expect([...final, ...kept, ...untouched, ...keptOrNot]).toEqual(
          expect.arrayContaining(copies),
        );
        const links = await entriesOf(dirname(m.linkOf("alpha")));
        expect(links).toEqual(expect.arrayContaining(final));
        expect([...final, ...untouched]).toEqual(expect.arrayContaining(links));
      } finally {
        await rm(m.root, { recursive: true, force: true });
      }
    }),
    { numRuns: RUNS },
  );
});
