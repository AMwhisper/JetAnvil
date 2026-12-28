"""The cache fetcher must not contact a server in these tests."""

import hashlib
import importlib.util
from io import BytesIO
from types import SimpleNamespace

import pytest

from conftest import ROOT

spec = importlib.util.spec_from_file_location("fetch_jp621", ROOT / "tools/fetch_jp621.py")
fetcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fetcher)
BODY = b"sample"
ASSET = fetcher.Asset("https://ports.ubuntu.com/test", hashlib.sha256(BODY).hexdigest(), len(BODY))


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    monkeypatch.setattr(fetcher, "build_opener", lambda *_: pytest.fail("unexpected network access"))


def test_pinned_plan_and_rejected_capture(tmp_path):
    assets = fetcher.plan(fetcher.CAPTURE)
    assert len(assets) == 23
    assert sum(name.startswith("debs/") for name in assets) == 15
    assert "jammy-InRelease" in assets and "debs/libnvinfer10.deb" in assets
    modified = tmp_path / "capture.json"
    modified.write_bytes(fetcher.CAPTURE.read_bytes() + b" ")
    with pytest.raises(ValueError, match="capture.json"):
        fetcher.plan(modified)


def test_cache_hit_and_corruption_never_download_or_replace(tmp_path):
    path = tmp_path / "sample"
    path.write_bytes(BODY)
    assert not fetcher.fetch(path, ASSET)
    path.write_bytes(b"wrong!")
    with pytest.raises(ValueError, match="SHA256"):
        fetcher.fetch(path, ASSET)
    assert path.read_bytes() == b"wrong!"


@pytest.mark.parametrize("url", [
    "http://ports.ubuntu.com/file", "https://ports.ubuntu.com.example.org/file",
    "https://user@repo.download.nvidia.com/file", "https://repo.download.nvidia.com/../other",
])
def test_disallowed_url_no_request(url, tmp_path):
    with pytest.raises(ValueError, match="source URL"):
        fetcher.fetch(tmp_path / "file", ASSET._replace(url=url))


@pytest.mark.parametrize("response", [BODY, b"wrong!", b"longer than expected"])
def test_stage_only_verified_files(response, monkeypatch, tmp_path):
    def opener(handler):
        assert handler.redirect_request() is None
        return SimpleNamespace(open=lambda url, timeout: BytesIO(response))

    monkeypatch.setattr(fetcher, "build_opener", opener)
    path = tmp_path / "debs/test.deb"
    if response == BODY:
        assert fetcher.fetch(path, ASSET)
        assert path.read_bytes() == BODY
    else:
        with pytest.raises(ValueError):
            fetcher.fetch(path, ASSET)
        assert not list(path.parent.iterdir())
