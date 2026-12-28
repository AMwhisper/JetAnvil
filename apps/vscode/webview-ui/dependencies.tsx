import { useState } from "react";
import type { CapabilityChoice, Explanation, PackageAction } from "@jetanvil/core";
import type { Preview } from "../src/protocol.ts";
import { Chevron, Field, taskName } from "./ui.tsx";

const views = { packages: "Packages", capabilities: "Capabilities", providers: "Providers" };
type Page = keyof typeof views;
type Jump = (view: Page, value: string) => void;
const matches = {
  new: "New",
  coordinate: "Package coordinates",
  digest: "Matching digest",
  inventory: "Device inventory",
};
const fileStates = {
  planned: "Planned installation",
  unmeasured: "Unmeasured",
  present: "Present",
  "digest-match": "Digest verified",
};

function Package({ pkg, why, jump }: { pkg: PackageAction; why?: Explanation; jump: Jump }) {
  const added = pkg.match === "new";
  return (
    <details>
      <summary>
        <Chevron />
        <code>{pkg.packageName}</code>
        <span className="version muted">{pkg.packageVersion}</span>
        <span className={added ? "planned" : "up-to-date"}>{added ? "New" : "Reuse"}</span>
      </summary>
      <dl className="detail">
        <Field label="Version">
          {pkg.packageVersion} · {pkg.architecture}
        </Field>
        <Field label="Match">{matches[pkg.match]}</Field>
        <Field label="Required by">{why && <code>{why.chain.join(" → ")}</code>}</Field>
        {pkg.reasons.map(
          (reason) =>
            reason.kind === "provider" && (
              <Field
                key={reason.phase + reason.capability}
                label={taskName(reason.phase as CapabilityChoice["phase"])}
              >
                <button className="link" onClick={() => jump("providers", reason.providerId)}>
                  {reason.providerId} ↗
                </button>
              </Field>
            ),
        )}
        <Field label="DEB ID">{pkg.artifactRef && <code>{pkg.artifactRef}</code>}</Field>
        {pkg.evidenceRefs.length > 0 && <Field label="Evidence">{pkg.evidenceRefs.join(" · ")}</Field>}
      </dl>
    </details>
  );
}

function Provider({
  choices,
  byCapability,
  jump,
}: {
  choices: CapabilityChoice[];
  byCapability: boolean;
  jump: Jump;
}) {
  const c = choices[0]!;
  return (
    <details>
      <summary>
        <Chevron />
        <code>{byCapability ? c.capability : c.providerId}</code>
        <span className="muted">{choices.map((entry) => taskName(entry.phase)).join(" · ")}</span>
      </summary>
      <dl className="detail">
        {byCapability ? (
          <>
            <Field label="Provider">
              <button className="link" onClick={() => jump("providers", c.providerId)}>
                {c.providerId} ↗
              </button>
            </Field>
            <Field label="Requirement">
              {c.requested
                ? "Project requirement"
                : c.requiredBy.map((parent) => parent.capability).join(" · ")}
            </Field>
          </>
        ) : (
          <Field label="Capabilities">
            {[...new Set(choices.map((entry) => entry.capability))].map((id) => (
              <button className="link" key={id} onClick={() => jump("capabilities", id)}>
                {id} ↗
              </button>
            ))}
          </Field>
        )}
        <Field label="Package">
          <button className="link" onClick={() => jump("packages", c.packageName)}>
            {c.packageName} · {c.packageVersion} ↗
          </button>
        </Field>
        <Field label="Path">
          <code>{c.filePath}</code>
        </Field>
        <Field label="File status">{fileStates[c.fileState]}</Field>
        <Field label="Expected SHA-256">
          <code className="digest">{c.fileSha256}</code>
        </Field>
        <Field label="Evidence">
          {[...new Set(choices.flatMap((entry) => entry.evidenceRefs))].join(" · ")}
        </Field>
      </dl>
    </details>
  );
}

export function Dependencies({ preview }: { preview: Preview }) {
  const [page, setPage] = useState<Page>("packages");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const jump: Jump = (view, value) => {
    setSearch(value);
    setFilter("all");
    setPage(view);
  };
  const plan = preview.plan.resolution;
  if (!plan?.ok)
    return (
      <p className="muted">
        {plan ? "Package resolution is blocked." : "Select Prepare or Deploy to inspect packages."}
      </p>
    );
  const contains = (value: string) => value.toLowerCase().includes(search.trim().toLowerCase());
  const groups =
    page === "capabilities"
      ? plan.capabilities.map((c) => [c])
      : [...Map.groupBy(plan.capabilities, (c) => c.providerId).values()];
  const rows =
    page === "packages"
      ? [...plan.install, ...plan.reuse]
          .filter(
            (p) =>
              (filter === "all" || (p.match === "new") === (filter === "install")) && contains(p.packageName),
          )
          .map((pkg) => (
            <Package
              key={pkg.packageName}
              pkg={pkg}
              why={preview.explanations[pkg.packageName]}
              jump={jump}
            />
          ))
      : groups
          .filter((items) =>
            items.some((c) => contains(page === "capabilities" ? c.capability : c.providerId)),
          )
          .map((items) => (
            <Provider
              key={items[0]!.phase + items[0]!.capability}
              choices={items}
              byCapability={page === "capabilities"}
              jump={jump}
            />
          ));
  return (
    <>
      <div className="row dependency-tools">
        <div role="group" aria-label="Dependency view" className="switch">
          {(Object.keys(views) as Page[]).map((v) => (
            <button key={v} aria-pressed={v === page} onClick={() => jump(v, "")}>
              {views[v]}
            </button>
          ))}
        </div>
        {page === "packages" && (
          <select
            aria-label="Package action"
            value={filter}
            onChange={(e) => setFilter(e.currentTarget.value)}
          >
            <option value="all">All</option>
            <option value="install">New</option>
            <option value="reuse">Reuse</option>
          </select>
        )}
        <input
          type="search"
          aria-label={"Search " + views[page].toLowerCase()}
          placeholder={"Search " + views[page].toLowerCase()}
          value={search}
          onChange={(e) => setSearch(e.currentTarget.value)}
        />
      </div>
      {rows.length ? (
        <div className="box dependency-rows" key={page}>
          {rows}
        </div>
      ) : (
        <p role="status">No matching {views[page].toLowerCase()}.</p>
      )}
      <p className="muted snapshot">
        Registry · <code>{plan.snapshotId}</code>
      </p>
    </>
  );
}
