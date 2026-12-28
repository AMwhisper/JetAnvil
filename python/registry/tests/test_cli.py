from conftest import BASELINE, FIXTURES
from jetanvil_registry.cli import main


def test_cli(capsys):
    path = str(FIXTURES / "valid/migration.json")
    assert main(["validate", path, "--source", f"source:jetanvil:registry-0.1={BASELINE}"]) == 0
    assert "1 source file" in capsys.readouterr().out
    assert main(["validate", path, "--structure-only"]) == 0
    assert "structure only" in capsys.readouterr().out
    assert main(["validate", str(FIXTURES / "invalid/unknown-version.json")]) == 1
    assert "/schemaVersion" in capsys.readouterr().err
    assert main(["validate", path, "--source", f"source:jetanvil:registry-0.1={path}"]) == 1
    assert "source-digest" in capsys.readouterr().err


def test_invalid_input(tmp_path, capsys):
    path = tmp_path / "input.json"
    for raw in [None, b'{', b'{"id":"a","id":"b"}']:
        if raw:
            path.write_bytes(raw)
        assert main(["validate", str(path)]) == 2
        assert "input:" in capsys.readouterr().err
