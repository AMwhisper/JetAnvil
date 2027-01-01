import { expect, it } from "vitest";
import { libraryIssue } from "../src/process.ts";

it("distinguishes a file advisory from a launch blocker and reports actual ABI requirements", () => {
  const evidence = { missing: ["libjsoncpp.so.25"], versions: [], packages: ["libjsoncpp25"] };
  expect(libraryIssue(null, "launch")).toBeUndefined();
  expect(libraryIssue(evidence, "files")).toMatch(/libjsoncpp.so.25.*may not start.*libjsoncpp25/);
  expect(libraryIssue(evidence, "launch")).toMatch(/Cannot start.*libjsoncpp.so.25/);
  expect(libraryIssue({ missing: [], versions: ["GLIBC_2.38"], packages: [] }, "launch")).toMatch(
    /GLIBC_2.38.*build.location/,
  );
  for (const update of [
    { missing: ["a\nb"] },
    { versions: ["v/2"] },
    { packages: ["unrelated"] },
    { packages: ["libjsoncpp26"] },
    { versions: new Array(17).fill("V") },
    { toolOutput: "private" },
    { versions: ["GLIBC_2.38"] },
  ])
    expect(() => libraryIssue({ ...evidence, ...update }, "files")).toThrow(/Invalid native library/);
});
