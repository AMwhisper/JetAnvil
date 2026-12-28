"""Include the shared contract in both source and binary distributions."""

from pathlib import Path

from hatchling.builders.hooks.plugin.interface import BuildHookInterface


class RegistryContract(BuildHookInterface):
    def initialize(self, version, build_data):
        root = Path(self.root)
        target = "jetanvil_registry/v2.schema.json"
        # Force the same archive order for a checkout and an unpacked sdist.
        schema = root / "src" / target
        if not schema.is_file():
            schema = root.parent.parent / "contracts/registry/v2.schema.json"
        destination = "src/" + target if self.target_name == "sdist" else target
        build_data["force_include"][str(schema)] = destination
