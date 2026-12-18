"""Pack a local HH theme without installing it or including unrelated files."""

import argparse
import json
import re
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile


def images(theme):
    if "preview" in theme:
        yield theme["preview"]
    if "decorations" in theme:
        yield theme["decorations"]["chatBottomRight"]["image"]
    for mode in ("light", "dark"):
        for layer in theme.get(mode, {}).get("backgrounds", {}).values():
            if layer is not None:
                yield layer["image"]


def pack(root):
    root = Path(root).resolve()
    manifest = root / "theme.json"
    if manifest.is_symlink() or not manifest.is_file() or manifest.stat().st_size > 65536:
        raise ValueError("Expected a regular theme.json up to 64 KiB")
    data = manifest.read_bytes()
    theme = json.loads(data.decode("utf-8"))
    contract_version = theme.get("contractVersion")
    if (
        theme.get("kind", "theme") != "theme"
        or type(contract_version) is not int
        or contract_version != 1
    ):
        raise ValueError("Expected an HH theme with contractVersion 1")
    if not re.fullmatch("[a-z][a-z0-9-]{0,63}", theme["id"]):
        raise ValueError("Invalid theme ID")
    name = theme["name"].strip()
    if not 1 <= len(name) <= 64 or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", theme["version"]):
        raise ValueError("Expected a name (1-64 chars) and numeric x.y.z version")

    paths = sorted(set(images(theme)))
    if len(paths) > 8:
        raise ValueError("At most eight distinct images are supported")
    out = BytesIO()
    with ZipFile(out, "w") as archive:
        archive.writestr("theme.json", data)
        for name in paths:
            if not re.fullmatch(r"assets/[a-zA-Z0-9_-]{1,80}\.(png|webp|jpe?g|gif)", name):
                raise ValueError(f"Invalid theme image path: {name}")
            path = root / name
            if path.is_symlink() or not path.is_file() or path.resolve().parent != root / "assets":
                raise ValueError(f"Expected a regular local image: {name}")
            if not 0 < path.stat().st_size <= 16 * 1024 * 1024 - out.tell():
                raise ValueError(f"Empty image or package too large: {name}")
            archive.write(path, name)
    if out.tell() > 16 * 1024 * 1024:
        raise ValueError("Theme archive exceeds 16 MiB")
    return out.getvalue()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    try:
        package = pack(args.directory.resolve())
        with args.output.open("xb") as target:
            target.write(package)
        print(args.output)
    except (ValueError, TypeError, AttributeError, KeyError, OSError) as error:
        parser.error(str(error))
