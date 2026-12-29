/** Keep the exact IDs of the frozen Registry. /etc/nv_tegra_release and
 * nvidia-l4t-core often spell the archive's two-part BSP with a zero patch. */
export function canonicalL4T(version: string): string {
  if (/^(36\.[234]|39\.2)\.0$/.test(version)) return version.slice(0, -2);
  if (/^(35\.[567]|36\.5)$/.test(version)) return version + ".0";
  return version;
}

/** Strip only NVIDIA's build number, not an arbitrary prerelease suffix. */
export function jetPackVersion(value: string): string {
  return value.replace(/^(\d+\.\d+(?:\.\d+)?)[+-]b\d+(?:-[\d.]+)?$/, "$1");
}
