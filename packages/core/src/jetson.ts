/** Read-only observations shared by live inspection and imported inventories. */
const text = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value);
export type JetsonProbe = {
  kernel: string;
  ubuntu: string;
  processTracking: "children" | "proc-stat" | "unavailable";
  userRuntime: "session" | "discovered" | "missing";
  tool?: { path: string; version: string; precisionMode: "explicit-fp16" | "fp16-flag"; sha256: string };
};

export function validProbe(input: unknown): input is JetsonProbe {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const d = input as JetsonProbe;
  const t = d.tool;
  return (
    Object.keys(d).every((k) => ["kernel", "ubuntu", "processTracking", "userRuntime", "tool"].includes(k)) &&
    text(d.kernel) &&
    text(d.ubuntu) &&
    ["children", "proc-stat", "unavailable"].includes(d.processTracking) &&
    ["session", "discovered", "missing"].includes(d.userRuntime) &&
    (t === undefined ||
      (!!t &&
        typeof t === "object" &&
        Object.keys(t).length === 4 &&
        text(t.version) &&
        text(t.sha256) &&
        /^[a-f0-9]{64}$/.test(t.sha256) &&
        ((t.path === "/usr/bin/trtexec" &&
          t.precisionMode === "explicit-fp16" &&
          /^(?:[0-9]+:)?11\.[0-9][A-Za-z0-9.+~-]*$/.test(t.version)) ||
          (t.path === "/usr/src/tensorrt/bin/trtexec" &&
            t.precisionMode === "fp16-flag" &&
            /^(?:[0-9]+:)?10\.[0-9][A-Za-z0-9.+~-]*$/.test(t.version)))))
  );
}
