"""Offline InRelease checks with simulated gpgv output and tiny synthetic indexes."""

import hashlib
import subprocess
from pathlib import Path

import pytest

from jetanvil_registry.enrichment import signed

INDEX = b"compressed bytes"
DIGEST = hashlib.sha256(INDEX).hexdigest()
SIGNER = "F6ECB3762474EDA9D21B7022871920D1991BC93C"
STATUS = f"[GNUPG:] VALIDSIG {SIGNER} 2022-04-21 1650561399 0 4 0 1 10 01 {SIGNER}\n".encode()
ENTRY = f" {DIGEST} {len(INDEX)} main/binary-arm64/Packages.xz"
BODY = f"""Origin: Ubuntu
Label: Ubuntu
Suite: jammy
Codename: jammy
Date: Thu, 21 Apr 2022 17:16:08 UTC
Architectures: amd64 arm64
Components: main universe
SHA256:
{ENTRY}
"""


@pytest.fixture
def inputs(tmp_path):
    release = tmp_path / "InRelease"
    packages = tmp_path / "Packages.xz"
    # The raw envelope is deliberately different from gpgv's authenticated body.
    release.write_bytes(b"-----BEGIN PGP SIGNED MESSAGE-----\n\nCodename: forged\n")
    packages.write_bytes(INDEX)
    return dict(release=release, packages=packages, vendor="ubuntu", suite="jammy", component="main")


def simulate_gpgv(monkeypatch, *, body=BODY, status=STATUS):
    def run(command, *, input, check, env, capture_output):
        assert check and capture_output and Path(env["GNUPGHOME"]).is_dir()
        output = Path(command[command.index("--output") + 1])
        assert output.parent == Path(env["GNUPGHOME"])
        if command[0] == "gpg":
            assert input == b"armored key"
            output.write_bytes(b"dearmored key")
            return subprocess.CompletedProcess(command, 0)
        assert command[0] == "gpgv"
        assert command[-1] == "-" and input.startswith(b"-----BEGIN PGP")
        keyring = Path(command[command.index("--keyring") + 1])
        if keyring != signed._UBUNTU_KEYRING:
            assert keyring.read_bytes() == b"dearmored key"
        if status is None:
            raise subprocess.CalledProcessError(1, command)
        output.write_text(body, encoding="utf-8")
        return subprocess.CompletedProcess(command, 0, stdout=status)

    monkeypatch.setattr(signed.subprocess, "run", run)


def test_ubuntu_uses_authenticated_text_only(inputs, monkeypatch):
    simulate_gpgv(monkeypatch)
    assert signed.verify_index(**inputs) == {
        "signerFingerprint": SIGNER,
        "origin": "Ubuntu", "label": "Ubuntu", "suite": "jammy", "codename": "jammy",
        "releaseDate": "2022-04-21T17:16:08Z",
        "indexPath": "main/binary-arm64/Packages.xz",
        "sizeBytes": len(INDEX), "sha256": DIGEST,
        "inReleaseSha256": hashlib.sha256(inputs["release"].read_bytes()).hexdigest(),
    }


def test_jetson_accepts_subkey_only_under_pinned_primary(inputs, monkeypatch, tmp_path):
    primary = "3C6D1FF3100C8C3ABB0869C0E6543461A9996195"
    status = STATUS.replace(SIGNER.encode(), b"13804AEEB181616F3B4964270D296FFB880FB004", 1)
    body = (BODY.replace("Ubuntu", "Nvidia").replace("Suite: jammy", "Suite: stable")
            .replace("Codename: jammy", "Codename: r36.4").replace(".xz", ".gz"))
    simulate_gpgv(monkeypatch, body=body, status=status.replace(SIGNER.encode(), primary.encode()))
    key = tmp_path / "jetson.asc"
    key.write_bytes(b"armored key")
    inputs.update(vendor="nvidia", suite="r36.4", jetson_key=key)
    result = signed.verify_index(**inputs)
    assert result["signerFingerprint"] == primary
    assert result["suite"] == "stable" and result["codename"] == "r36.4"
    assert result["indexPath"] == "main/binary-arm64/Packages.gz"


@pytest.mark.parametrize("status", [None, b"", STATUS + STATUS, STATUS.replace(SIGNER.encode(), b"0" * 40)])
def test_rejects_bad_missing_ambiguous_or_unpinned_signatures(inputs, monkeypatch, status):
    simulate_gpgv(monkeypatch, status=status)
    with pytest.raises(ValueError, match="signature"):
        signed.verify_index(**inputs)


@pytest.mark.parametrize("bad", [
    BODY.replace("arm64", "armhf"),
    BODY.replace("Origin: Ubuntu", "Origin: Other"),
    BODY.replace("Codename: jammy", "Codename: focal"),
    BODY.replace("Suite: jammy", "Suite: jammy-updates"),
    BODY.replace("SHA256:", "SHA1:"),
    BODY.replace(" UTC", ""),
    BODY.replace("Packages.xz", "Packages.gz"),
    BODY + ENTRY + "\n",
    BODY + "Codename: jammy\n",
    BODY + "\n" + BODY,
])
def test_rejects_wrong_or_ambiguous_metadata(inputs, monkeypatch, bad):
    simulate_gpgv(monkeypatch, body=bad)
    with pytest.raises(ValueError):
        signed.verify_index(**inputs)


@pytest.mark.parametrize("bad", [
    BODY.replace(DIGEST, "f" * 64),
    BODY.replace(f" {len(INDEX)} ", " 1 "),
])
def test_checks_digest_and_length_independently(inputs, monkeypatch, bad):
    simulate_gpgv(monkeypatch, body=bad)
    with pytest.raises(ValueError, match="size or SHA256"):
        signed.verify_index(**inputs)


def test_rejects_missing_jetson_key_and_unsigned_input(inputs):
    inputs.update(vendor="nvidia", suite="r36.4")
    with pytest.raises(ValueError, match="public key"):
        signed.verify_index(**inputs)
    inputs["release"].write_text(BODY)
    with pytest.raises(ValueError, match="clearsigned"):
        signed.verify_index(**inputs)
