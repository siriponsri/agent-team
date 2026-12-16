"""Build and verify the source archive. Run after tests and evidence generation."""
from argparse import ArgumentParser
import datetime as dt
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import stat
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
PREFIX = "agent-team/"
MANIFEST = "PACKAGE_MANIFEST.json"
SUMS = "CHECKSUMS.sha256"
SKIP = {"node_modules", "dist", "coverage", "playwright-report", "test-results", "build-cache",
        "vendor", "out", "__pycache__", "tmp", "cache", "venv", "secrets", "weights", "backups"}
FOLDERS = set("docs site tools contracts acceptance ops runner web control clients config evidence tests templates migrations pi gpu catalog prompts scripts deployment deploy modules packages apps infra fixtures schemas tooling".split())
TEXT = set(".in .ts .js .mjs .tsx .jsx .json .md .yml .yaml .py .sh .ps1 .sql .html .css .txt .csv .toml .example .lock .sha256 .svg .log .jsonl .conf .service .ini .cjs .bat .cmd .mts .cts".split())
DOT = {".gitattributes", ".gitignore", ".dockerignore", ".env.example", ".editorconfig", ".prettierignore"}
SPECIAL = {"Dockerfile", "Makefile", "LICENSE", "NOTICE", "Caddyfile"}
REQUIRED = {"pnpm-lock.yaml", "package.json", "BUILD_REPORT.md", "HANDOFF.md", "docs/LOCAL_RUNBOOK.md",
            "docs/QML_DEPLOYMENT_RUNBOOK.md", "docs/QML_SERVER_HARDWARE_AND_DEPLOYMENT_CONTRACT.md",
            "docs/build/DEPENDENCIES.json", "docs/seed/"+MANIFEST, "docs/seed/"+SUMS}
SECRET = re.compile(rb"-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|hf_|sk-proj-)[A-Za-z0-9_-]{29,}|(?:postgresql?|https?)://[^/\s:@]+:[A-Za-z0-9_%-]{16,}@")

def digest(data):
    return sha256(data).hexdigest()

def payload():
    for directory, dirs, files in os.walk(ROOT):
        base = Path(directory)
        dirs[:] = sorted(d for d in dirs if d not in SKIP and not d.startswith(".")
                         and (base != ROOT or d in FOLDERS) and not (base/d).is_symlink())
        for name in sorted(files):
            p = base/name
            key = p.relative_to(ROOT).as_posix()
            if p.is_symlink() or not p.is_file() or key in (SUMS, MANIFEST):
                continue
            if name.startswith(".") and name not in DOT and not name.endswith(".env.example"):
                continue
            if name not in DOT | SPECIAL and p.suffix not in TEXT and not name.startswith("Dockerfile."):
                if "evidence/" not in key or p.suffix not in {".png", ".jpg", ".webp"}:
                    print("omitted unrecognized format", key)
                    continue
            if re.search(r"(^|/)(credentials|secrets?|tokens?|passwords?|auth-state|storageState|id_rsa)([.]|$)", key, re.I):
                raise ValueError("Review sensitive filename "+key)
            if p.stat().st_size > 10_000_000 or any(c in key for c in "\r\n\\:"):
                raise ValueError("Invalid size/path "+key)
            data = p.read_bytes()
            if SECRET.search(data):
                raise ValueError("Review possible secret "+key)
            if p.suffix == ".json":
                json.loads(data)
            yield key, data

def check(files):
    missing = REQUIRED - set(files)
    if missing:
        raise ValueError("Missing "+str(sorted(missing)))
    if json.loads(files["docs/build/DEPENDENCIES.json"])["lockSHA256"] != digest(files["pnpm-lock.yaml"]):
        raise ValueError("Dependency register stale. Run node ops/dependencies.ts")
    if len({name.casefold() for name in files}) != len(files):
        raise ValueError("Case collision on Windows")

def verify(archive):
    with tempfile.TemporaryDirectory() as directory, zipfile.ZipFile(archive) as z:
        names = z.namelist()
        if z.testzip() is not None or len(set(names)) != len(names) or any(
            not n.startswith(PREFIX) or n.startswith(PREFIX+PREFIX) or ".." in n.split("/")
            or "\\" in n or ":" in n for n in names):
            raise ValueError("Unsafe archive or invalid CRC")
        z.extractall(directory)
        unpacked = Path(directory)/"agent-team"
        entries = json.loads((unpacked/MANIFEST).read_bytes())["files"]
        expected = {item["path"]: item["sha256"] for item in entries}
        expected[MANIFEST] = digest((unpacked/MANIFEST).read_bytes())
        sums = {p:h for h,p in (line.split("  ", 1) for line in (unpacked/SUMS).read_text().splitlines())}
        if expected != sums or set(names) != {PREFIX+k for k in [*expected, SUMS]}:
            raise ValueError("Manifest/ZIP mismatch")
        for item in entries:
            if (unpacked/item["path"]).stat().st_size != item["bytes"]:
                raise ValueError("Size mismatch "+item["path"])
        for k,h in expected.items():
            if h != digest((unpacked/k).read_bytes()):
                raise ValueError("Checksum mismatch "+k)
        check({k:(unpacked/k).read_bytes() for k in expected})
        print("Fresh extraction verified",len(names),"members")

def build(date):
    out = ROOT.parent/("AGENT_TEAM_FULL_SOURCE_"+date.isoformat()+".zip")
    files = dict(sorted(payload()))
    check(files)
    records = [{"path":k, "bytes":len(data), "sha256":digest(data)} for k,data in files.items()]
    manifest = {"archive_root":PREFIX,"build_date":date.isoformat(),"hash_algorithm":"SHA256",
                "payload_file_count":len(records),"excluded_from_manifest":[SUMS,MANIFEST],"files":records}
    files[MANIFEST] = (json.dumps(manifest,indent=2)+"\n").encode()
    files[SUMS] = "".join(digest(data)+"  "+k+"\n" for k,data in files.items()).encode()
    with tempfile.TemporaryDirectory(dir=ROOT.parent) as folder:
        tmp = Path(folder)/out.name
        with zipfile.ZipFile(tmp,"w") as z:
            for k,data in files.items():
                item = zipfile.ZipInfo(PREFIX+k, (date.year,date.month,date.day,0,0,0))
                item.create_system = 3
                item.external_attr = (stat.S_IFREG | (0o755 if k.endswith(".sh") else 0o644)) << 16
                z.writestr(item,data,compress_type=zipfile.ZIP_DEFLATED,compresslevel=9)
        verify(tmp)
        tmp.replace(out)
    for key in (MANIFEST,SUMS):
        (ROOT/key).write_bytes(files[key])
    line = digest(out.read_bytes())+"  "+out.name+"\n"
    out.with_suffix(".zip.sha256").write_text(line,encoding="ascii")
    print(line.strip())

if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("--date",type=dt.date.fromisoformat,default=dt.date(2026,12,15))
    parser.add_argument("--verify",type=Path)
    args = parser.parse_args()
    if args.verify:
        verify(args.verify)
    else:
        build(args.date)
