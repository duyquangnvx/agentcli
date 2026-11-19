// The regular expression semver.org gives for SemVer 2.0.0; npm reads anything else in a spec as a dist-tag.
export const SEMVER: RegExp =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

interface Version {
  readonly release: readonly [number, number, number];
  readonly prerelease: readonly string[];
}

const parse = (text: string): Version => {
  const match = SEMVER.exec(text);
  if (!match) throw new Error(`"${text}" is not a SemVer version.`);
  const [, major, minor, patch, pre] = match;
  return {
    release: [Number(major), Number(minor), Number(patch)],
    prerelease: pre ? pre.split(".") : [],
  };
};

const NUMERIC = /^\d+$/;

const compareIdentifiers = (a: string, b: string): number => {
  const aNumeric = NUMERIC.test(a);
  const bNumeric = NUMERIC.test(b);
  if (aNumeric && bNumeric) return Number(a) - Number(b);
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
export function compareVersions(a: string, b: string): number {
  const left = parse(a);
  const right = parse(b);
  for (let i = 0; i < left.release.length; i++) {
    const order = (left.release[i] ?? 0) - (right.release[i] ?? 0);
    if (order !== 0) return order;
  }
  return comparePrerelease(left.prerelease, right.prerelease);
}
