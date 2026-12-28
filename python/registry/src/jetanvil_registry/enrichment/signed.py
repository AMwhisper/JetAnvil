"""Offline authentication of pinned ARM64 Packages indexes via InRelease."""

import hashlib
import os
import re
import subprocess
from datetime import timezone
from email.parser import Parser
from email.utils import parsedate_to_datetime
from pathlib import Path
from tempfile import TemporaryDirectory

# Pin primary keys. Jetson signs individual releases with a signing subkey.
_PRIMARY = {
    "nvidia": "3C6D1FF3100C8C3ABB0869C0E6543461A9996195",
    "ubuntu": "F6ECB3762474EDA9D21B7022871920D1991BC93C",
}
_UBUNTU_KEYRING = Path("/usr/share/keyrings/ubuntu-archive-keyring.gpg")


def _verified_body(raw: bytes, vendor: str, jetson_key: Path | None) -> str:
    if not raw.startswith(b"-----BEGIN PGP SIGNED MESSAGE-----"):
        raise ValueError("Expected a clearsigned InRelease")
    with TemporaryDirectory() as home:
        env = dict(os.environ, GNUPGHOME=home, LC_ALL="C")
        ring = _UBUNTU_KEYRING
        if vendor == "nvidia":
            if jetson_key is None:
                raise ValueError("NVIDIA InRelease requires the Jetson public key")
            ring = Path(home) / "jetson.gpg"
            subprocess.run(
                ["gpg", "--no-options", "--batch", "--dearmor", "--output", str(ring)],
                input=jetson_key.read_bytes(), env=env, capture_output=True, check=True,
            )

        # Parse only the text emitted by gpgv, never unauthenticated outer lines.
        body = Path(home) / "Release"
        process = subprocess.run(
            ["gpgv", "--keyring", str(ring), "--weak-digest", "SHA1", "--status-fd", "1",
             "--output", str(body), "-"],
            input=raw, env=env, capture_output=True, check=True,
        )
        signatures = [line.split() for line in process.stdout.splitlines()
                      if line.startswith(b"[GNUPG:] VALIDSIG ")]
        if (len(signatures) != 1 or len(signatures[0]) != 12
                or signatures[0][-1] != _PRIMARY[vendor].encode()):
            raise ValueError(f"Expected one InRelease signature from the pinned {vendor} key")
        return body.read_text(encoding="utf-8")


def _signed_fields(body: str, vendor: str, suite: str, component: str) -> dict:
    headers = Parser().parsestr(body)
    if headers.defects or headers.get_payload():
        raise ValueError("Malformed signed Release metadata")

    def field(key: str) -> str:
        values = headers.get_all(key, [])
        if len(values) != 1 or not values[0].strip():
            raise ValueError(f"Missing or ambiguous signed {key} field")
        return values[0].strip()

    origin = field("Origin")
    if origin.lower() != vendor or field("Codename") != suite:
        raise ValueError("Signed Origin or Codename does not match the selected repository")
    if component not in field("Components").split() or "arm64" not in field("Architectures").split():
        raise ValueError("Missing requested component or arm64 architecture")
    if vendor == "ubuntu" and field("Suite") != suite:
        raise ValueError("Unexpected Ubuntu suite")
    extension = "gz" if vendor == "nvidia" else "xz"
    path = f"{component}/binary-arm64/Packages.{extension}"
    entries = (row.split() for row in field("SHA256").splitlines())
    matches = [parts for parts in entries if parts and parts[-1] == path]
    if len(matches) != 1 or len(matches[0]) != 3:
        raise ValueError(f"Missing or ambiguous signed SHA256 entry for {path}")
    digest, size, _ = matches[0]
    if not re.fullmatch("[0-9a-f]{64}", digest) or not re.fullmatch("[0-9]+", size):
        raise ValueError(f"Invalid signed digest or size for {path}")
    date = parsedate_to_datetime(field("Date"))
    if date.tzinfo is None:
        raise ValueError("Missing timezone in signed Date")
    return {
        "origin": origin,
        "label": field("Label"),
        "suite": field("Suite"),
        "codename": suite,
        "releaseDate": date.astimezone(timezone.utc).isoformat().replace("+00:00", "Z"),
        "indexPath": path,
        "sha256": digest,
        "sizeBytes": int(size),
    }


def verify_index(release: Path, packages: Path, *, vendor: str, suite: str, component: str,
                 jetson_key: Path | None = None) -> dict:
    """Authenticate a local compressed index. This does not establish freshness."""
    if vendor not in _PRIMARY or component not in {"main", "universe"}:
        raise ValueError("Unexpected APT vendor or component")
    try:
        raw = release.read_bytes()
        body = _verified_body(raw, vendor, jetson_key)
        result = _signed_fields(body, vendor, suite, component)
        index = packages.read_bytes()
    except subprocess.CalledProcessError as exc:
        raise ValueError(f"{release}: {exc.cmd[0]} signature/key verification failed") from exc
    except OSError as exc:
        raise ValueError(f"{release}: {exc}") from exc
    if len(index) != result["sizeBytes"] or hashlib.sha256(index).hexdigest() != result["sha256"]:
        raise ValueError(f"{packages}: size or SHA256 differs from signed InRelease")
    return {
        **result, "signerFingerprint": _PRIMARY[vendor],
        "inReleaseSha256": hashlib.sha256(raw).hexdigest(),
    }
