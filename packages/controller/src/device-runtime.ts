export type DeviceRuntimeRequest = {
  /** Modules to import on the device. This runs their code. */
  imports: string[];
  /** System packages to look up. */
  packages: string[];
};
export type DeviceRuntime = {
  python: string;
  machine: string;
  glibc?: string;
  l4t?: string;
  freeBytes?: number;
  aptUnavailable?: true;
  /** ROS 2 distributions under /opt/ros, each with its Python modules. */
  ros: Record<string, string[]>;
  imports: { name: string; status: "ready" | "missing" | "failed"; version?: string; error?: string }[];
  packages: { name: string; installed?: string; candidate?: string }[];
};

const text = (value: unknown, limit = 512): value is string =>
  typeof value === "string" && !!value && value.length <= limit && !/[\x00-\x1f\x7f]/.test(value);

/** Names that no distribution or module has are dropped. They must not reach a path or the page. */
function distributions(value: unknown) {
  const result: Record<string, string[]> = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return result;
  for (const [name, modules] of Object.entries(value).slice(0, 16))
    if (/^[a-z]{1,32}$/.test(name) && Array.isArray(modules))
      result[name] = modules
        .slice(0, 2000)
        .filter((module) => typeof module === "string" && /^[A-Za-z_]\w{0,63}$/.test(module));
  return result;
}

export function deviceRuntime(value: unknown, request: DeviceRuntimeRequest): DeviceRuntime {
  const invalid = () => Error("Unexpected SSH Runner answer to the runtime query.");
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  const { python, machine, glibc, l4t, freeBytes, aptUnavailable, ros, imports, packages } = value as Record<
    string,
    unknown
  >;
  if (
    !text(python, 32) ||
    !/^3\.\d+\.\d+$/.test(python) ||
    !text(machine, 32) ||
    !Array.isArray(imports) ||
    !Array.isArray(packages) ||
    imports.length > request.imports.length ||
    packages.length > request.packages.length
  )
    throw invalid();
  const row = <K extends string>(item: unknown, names: readonly string[], keys: readonly K[]) => {
    const fields = (item ?? {}) as Record<string, unknown>;
    if (!text(fields.name) || !names.includes(fields.name)) throw invalid();
    const result = { name: fields.name } as { name: string } & Partial<Record<K, string>>;
    for (const key of keys)
      if (fields[key] !== undefined) {
        if (!text(fields[key])) throw invalid();
        Object.assign(result, { [key]: fields[key] });
      }
    return result;
  };
  return {
    python,
    machine,
    ...(text(glibc, 32) && /^\d+\.\d+$/.test(glibc) && { glibc }),
    ...(text(l4t, 32) && { l4t }),
    ...(typeof freeBytes === "number" && Number.isSafeInteger(freeBytes) && freeBytes >= 0 && { freeBytes }),
    ...(aptUnavailable === true && { aptUnavailable }),
    ros: distributions(ros),
    imports: imports.map((item) => {
      const { status, ...rest } = row(item, request.imports, ["status", "version", "error"]);
      if (status !== "ready" && status !== "missing" && status !== "failed") throw invalid();
      return { ...rest, status };
    }),
    packages: packages.map((item) => row(item, request.packages, ["installed", "candidate"])),
  };
}
