"""Reproduce the canonical PetraPlan engine at a fixed commit; no runtime network."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import tempfile
import urllib.request

LOCK = Path(__file__).with_name("engine-lock.json")
FILES = {
    "backend/ingestion/invoice.py": "backend/ingestion/invoice.py",
    "backend/ingestion/invoice_duplicate_signals.py": "backend/ingestion/invoice_duplicate_signals.py",
    "backend/ingestion/invoice_pdf.py": "backend/ingestion/invoice_pdf.py",
    "backend/ingestion/kosit_contract.py": "backend/ingestion/kosit_contract.py",
    "backend/ingestion/hybrid_pdf.py": "backend/ingestion/hybrid_pdf.py",
    "backend/ingestion/fachchecks.py": "backend/ingestion/fachchecks.py",
    "pruefen.py": "pruefen.py",
    "scripts/invoice-worker/hybrid-requirements.txt": "requirements.txt",
    "tests/invoice-resources.json": "tests/invoice-resources.json",
    "scripts/invoice-worker/shared-capture-protocol.mjs": "scripts/invoice-worker/shared-capture-protocol.mjs",
}
REPO = "schieskejulia-collab/petraplan"
LIMIT = 128 * 1024


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise ValueError("Unexpected source redirect")


def manifest():
    lock = json.loads(LOCK.read_text(encoding="utf-8"))
    if (lock.get("repository") != REPO or not re.fullmatch(r"[a-f0-9]{40}", lock.get("commit", "")) or
            set(lock.get("files", {})) != set(FILES)):
        raise ValueError("Canonical engine lock is incomplete")
    for item in lock["files"].values():
        if not isinstance(item, str) or not re.fullmatch(r"[a-f0-9]{64}", item):
            raise ValueError("Invalid source digest")
    return lock


def verify(data, expected, name):
    if not data or len(data) > LIMIT or hashlib.sha256(data).hexdigest() != expected:
        raise ValueError("Canonical engine digest mismatch: " + name)
    return data


def verify_directory(destination, lock):
    if destination.is_symlink() or not destination.is_dir():
        raise ValueError("Invalid engine directory")
    entries = list(destination.rglob("*"))
    if any(p.is_symlink() or not (p.is_file() or p.is_dir()) for p in entries):
        raise ValueError("Unexpected engine entry")
    if {p.relative_to(destination).as_posix() for p in entries if p.is_file()} != set(FILES.values()):
        raise ValueError("Unexpected or missing engine files")
    for name, target in FILES.items():
        path = destination / target
        with path.open("rb") as stream:
            verify(stream.read(LIMIT+1), lock["files"][name], name)


def materialize(destination, source=None):
    lock = manifest()
    if destination.is_symlink():
        raise ValueError("Invalid engine destination")
    if destination.exists():
        verify_directory(destination, lock)
        return
    destination.parent.mkdir(parents=True, exist_ok=True)
    opener = urllib.request.build_opener(NoRedirect())
    with tempfile.TemporaryDirectory(prefix=".canonical-engine-", dir=destination.parent) as temp:
        stage = Path(temp) / "engine"
        stage.mkdir(mode=0o755)
        for name, target in FILES.items():
            if source is not None:
                file = source / name
                if file.is_symlink() or not file.resolve().is_relative_to(source):
                    raise ValueError("Invalid local canonical source")
                with file.open("rb") as stream:
                    data = stream.read(LIMIT+1)
            else:
                url = f"https://raw.githubusercontent.com/{REPO}/{lock['commit']}/{name}"
                with opener.open(url, timeout=30) as stream:
                    data = stream.read(LIMIT+1)
            file = stage / target
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(verify(data, lock["files"][name], name))
            file.chmod(0o644)
        verify_directory(stage, lock)
        if destination.exists() or destination.is_symlink():
            raise ValueError("Engine destination appeared unexpectedly")
        stage.rename(destination)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--source", type=Path, help="Offline canonical checkout, same digest contract")
    parser.add_argument("--verify-only", action="store_true")
    args = parser.parse_args()
    destination = args.destination.absolute()
    if args.verify_only:
        verify_directory(destination, manifest())
    else:
        materialize(destination, args.source.resolve() if args.source else None)
    print("Canonical PetraPlan engine pinned and verified")


if __name__ == "__main__":
    main()
