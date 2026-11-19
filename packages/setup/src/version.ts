// The regular expression semver.org gives for SemVer 2.0.0; npm reads anything else in a spec as a dist-tag.
export const SEMVER: RegExp =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

export interface Version {
  readonly release: readonly [string, string, string];
  readonly prerelease: readonly string[];
}

export const parseVersion = (text: string): Version => {
  const match = SEMVER.exec(text);
  if (!match) throw new Error(`"${text}" is not a SemVer version.`);
  const [, major, minor, patch, pre] = match;
  return {
    release: [major ?? "0", minor ?? "0", patch ?? "0"],
    prerelease: pre ? pre.split(".") : [],
  };
};

const NUMERIC = /^\d+$/;

const compareNumbers = (a: string, b: string): number => {
  const left = BigInt(a);
  const right = BigInt(b);
  return left < right ? -1 : Number(left > right);
};

const compareIdentifiers = (a: string, b: string): number => {
  const aNumeric = NUMERIC.test(a);
  const bNumeric = NUMERIC.test(b);
  if (aNumeric && bNumeric) return compareNumbers(a, b);
  if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
  return a < b ? -1 : Number(a > b);
};

const comparePrerelease = (a: readonly string[], b: readonly string[]): number => {
  if (a.length === 0 || b.length === 0) return b.length - a.length;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const order = compareIdentifiers(a[i] ?? "", b[i] ?? "");
    if (order !== 0) return order;
  }
  return a.length - b.length;
};

/** SemVer precedence: negative when `a` comes before `b`, zero when equal, positive after. */
export function compareVersions(left: Version, right: Version): number {
  for (let i = 0; i < left.release.length; i++) {
    const order = compareNumbers(left.release[i] ?? "0", right.release[i] ?? "0");
    if (order !== 0) return order;
  }
  return comparePrerelease(left.prerelease, right.prerelease);
}
