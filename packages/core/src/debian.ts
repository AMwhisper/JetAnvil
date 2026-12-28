/** The libapt adapter records comparisons and Provides parsing. Selection stays in Core. */
import type { DebArtifact, PackageSelector } from "@jetanvil/contracts";

export type PackageInfo = Pick<
  DebArtifact,
  "packageName" | "packageVersion" | "architecture" | "multiArch" | "debProvides"
>;

type Offer = { packageName: string; version?: string };

export type DebianFacts = {
  formatVersion: 1;
  snapshotId: string;
  ranks: Record<string, number>;
  provides: Record<string, Offer[]>;
};

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export class DebianFactsError extends Error {}

function invalid(detail: string): never {
  throw new DebianFactsError(
    `Invalid Debian facts (${detail}). Regenerate with tools/debian_facts.py and --device for installed packages.`,
  );
}

/** Immutable lookups for one snapshot, optionally extended with versions from the device. */
export class DebianIndex {
  readonly #ranks = new Map<string, number>();
  readonly #provides = new Map<string, Offer[]>();

  constructor(facts: unknown, snapshotId: string) {
    if (!record(facts) || facts.formatVersion !== 1 || !record(facts.ranks) || !record(facts.provides)) {
      invalid("unsupported format");
    }
    if (facts.snapshotId !== snapshotId) invalid("snapshotId mismatch");
    for (const [version, rank] of Object.entries(facts.ranks)) {
      if (!version || typeof rank !== "number" || !Number.isSafeInteger(rank) || rank < 0) {
        invalid("invalid version rank");
      }
      this.#ranks.set(version, rank);
    }
    for (const [raw, offers] of Object.entries(facts.provides)) {
      if (!raw || !Array.isArray(offers) || offers.length === 0) invalid("empty Provides entry");
      this.#provides.set(
        raw,
        offers.map((offer: unknown): Offer => {
          if (!record(offer) || typeof offer.packageName !== "string" || !offer.packageName) {
            invalid("invalid virtual name");
          }
          if (offer.version === undefined) return { packageName: offer.packageName };
          if (typeof offer.version !== "string" || !this.#ranks.has(offer.version)) {
            invalid("invalid provided version");
          }
          return { packageName: offer.packageName, version: offer.version };
        }),
      );
    }
  }

  compare(a: string, b: string): number {
    if (a === b) return 0;
    const x = this.#ranks.get(a);
    const y = this.#ranks.get(b);
    if (x === undefined || y === undefined) invalid(`missing version ${x === undefined ? a : b}`);
    return Math.sign(x - y);
  }

  #offers(pkg: PackageInfo): Offer[] {
    if (pkg.debProvides === undefined) return [];
    return (
      this.#provides.get(pkg.debProvides) ?? invalid(`missing Provides declaration for ${pkg.packageName}`)
    );
  }

  names(pkg: PackageInfo): string[] {
    return [...new Set([pkg.packageName, ...this.#offers(pkg).map((o) => o.packageName)])];
  }

  matches(pkg: PackageInfo, selector: PackageSelector, architecture: string): boolean {
    if (pkg.architecture !== architecture && pkg.architecture !== "all") return false;
    const qualifier = selector.architecture;
    if (qualifier === "any") {
      if (pkg.multiArch !== "allowed") return false;
    } else if (qualifier !== undefined && qualifier !== "native" && qualifier !== architecture) {
      return false;
    }

    const offers = this.#offers(pkg);
    const accepts = (version?: string): boolean => {
      if (selector.operator === undefined) return selector.version === undefined;
      // An unversioned virtual package cannot satisfy a versioned dependency.
      if (version === undefined || selector.version === undefined) return false;
      const order = this.compare(version, selector.version);
      switch (selector.operator) {
        case "=":
          return order === 0;
        case "<<":
          return order < 0;
        case "<=":
          return order <= 0;
        case ">=":
          return order >= 0;
        case ">>":
          return order > 0;
      }
    };

    if (pkg.packageName === selector.packageName && accepts(pkg.packageVersion)) return true;
    return offers.some((offer) => offer.packageName === selector.packageName && accepts(offer.version));
  }
}
