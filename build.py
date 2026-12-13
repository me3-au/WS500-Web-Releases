# SPDX-License-Identifier: GPL-3.0-or-later
"""Build the static editor and its matching source archive, using only Python."""
import argparse
import io
import re
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
# Public distribution allowlist. Never walk a checkout or a user's samples folder.
SITE = (
    "index.html", "guide.html", "style.css", "app.js", "checks.js", "command_page.js",
    "review.js", "field_row.js", "summary_page.js", "ui.js", "version.js",
    "ws_config.js", "ws_transfer.js",
)
DATA = ("ws_schema.json", "ws_transfer_map.json", "samples/ALT_APS160v14.txt", "NOTICE.txt")
ARCHIVE = "ws500-source.zip"


def sources(shared, revision):
    if not re.fullmatch(r"[a-f0-9]{12,64}|local", revision):
        raise ValueError("Expected a Git commit ID or local")
    files = {"site/" + name: (ROOT / "site" / name).read_bytes() for name in SITE}
    files.update({"app/" + name: (shared / name).read_bytes() for name in DATA})
    for name in ("build.py", "LICENSE", "SOURCE.md", "README.md"):
        files[name] = (ROOT / name).read_bytes()
    files["REVISION"] = (revision + "\n").encode()
    return files


def archive(files):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for name, data in sorted(files.items()):
            z.writestr(zipfile.ZipInfo(name), data, compress_type=zipfile.ZIP_STORED)
    return buf.getvalue()


def build(shared, revision, output):
    files = sources(shared, revision)
    output.mkdir(parents=True, exist_ok=True)
    if any(output.iterdir()):
        raise ValueError("Use a new or empty output directory")
    (output / "samples").mkdir()
    for name in SITE:
        data = files["site/" + name]
        if name.endswith((".html", ".js")):
            data = re.sub(rb'(\.(?:js|css))"', rb'\1?v=' + revision[:12].encode() + b'"', data)
        (output / name).write_bytes(data)
    for name in DATA:
        (output / name).write_bytes(files["app/" + name])
    (output / "LICENSE.txt").write_bytes(files["LICENSE"])
    (output / ARCHIVE).write_bytes(archive(files))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--shared", type=Path, default=ROOT / "app")
    parser.add_argument("--output", type=Path, default=ROOT / "_site")
    saved = ROOT / "REVISION"
    parser.add_argument("--revision", default=saved.read_text().strip() if saved.exists() else "local")
    args = parser.parse_args()
    build(args.shared, args.revision, args.output)
