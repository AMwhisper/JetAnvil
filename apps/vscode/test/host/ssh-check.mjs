import { strict as assert } from "node:assert";
import { fileURLToPath } from "node:url";
import { SSHConnection } from "@jetanvil/controller";
const configFile = process.env.JETANVIL_SSH_TEST_CONFIG;
assert(configFile, "Run this test through loopback.py.");
const dir = fileURLToPath(new URL("../../dist/runner", import.meta.url));
const reject = new SSHConnection(dir, { host: "ja-untrusted", configFile });
try {
  await assert.rejects(reject.connect(), /host key verification failed/i);
} finally {
  await reject.close();
}
const check = new SSHConnection(dir, { host: "ja-loopback", configFile });
try {
  await check.connect();
  assert.deepEqual(
    (await check.discover()).map((d) => d.id),
    ["local", "orin-sample"],
  );
  const result = await check.inspect("orin-sample");
  assert.equal(result.installed.length, 39);
} finally {
  await check.close();
}
console.log("OpenSSH · unknown host key refused, pinned host accepted, remote Runner available");
if (!process.env.JETANVIL_TRANSPORT_ONLY) await import("./smoke.mjs");
