"""Create a private x64 VST3 compatibility lab. No guest or VST ships in the site.

No downloads unless --fetch is explicit. The guest boots in RAM. It only sees the
one designated plug-in and temporary audio via an empty in-browser filesystem.
"""
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from pathlib import Path
from urllib.request import urlopen
import argparse
import gzip
import json
import os
import re
import shutil
import stat
import struct
import subprocess
import tarfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
OUT = ROOT / "artifacts" / "vocal" / "lab"
INPUTS = json.loads((HERE / "inputs.json").read_text(encoding="utf-8"))
MODULES = {"netfs", "fscache", "9pnet", "9pnet_virtio", "9p"}


def fetch(entry, allow):
    name = entry["name"]
    url = entry["url"]
    if not re.fullmatch(r"[\w.+-]+", name) or not url.startswith((
        "https://github.com/portlandhodl/v86_64/releases/download/",
        "https://raw.githubusercontent.com/portlandhodl/v86_64/",
        "https://raw.githubusercontent.com/steinbergmedia/vst3_c_api/",
        "https://dl-cdn.alpinelinux.org/alpine/v3.19/",
    )):
        raise ValueError("Unexpected dependency")
    target = OUT / "sources" / name
    if not target.is_file():
        if not allow:
            raise RuntimeError(f"Missing {name}. Supply the reviewed inputs or run with --fetch.")
        with urlopen(url, timeout=180) as remote:
            body = remote.read(entry["bytes"] + 1)
    else:
        body = target.read_bytes()
    if len(body) != entry["bytes"] or sha256(body).hexdigest() != entry["sha256"]:
        raise RuntimeError(f"Unrecognized bytes for {name}. Obtain the pinned build in inputs.json.")
    if not target.exists():
        target.write_bytes(body)
    return target


class Guest:
    """Build a deterministic newc image. No package is installed or executed."""
    def __init__(self):
        self.files = set()
        self.data = bytearray()

    def pad(self):
        self.data.extend(bytes(-len(self.data) % 4))

    def add(self, name, body=b"", mode=stat.S_IFREG | 0o755, device=(0, 0)):
        if not name or name in self.files:
            return
        if name.startswith("/") or ".." in name.split("/"):
            raise ValueError(name)
        if "/" in name:
            self.add(name.rsplit("/", 1)[0], mode=stat.S_IFDIR | 0o755)
        self.files.add(name)
        fields = (len(self.files), mode, 0, 0, 2 if stat.S_ISDIR(mode) else 1,
                  1700000000, len(body), 0, 0, *device, len(name.encode()) + 1, 0)
        self.data.extend(("070701" + "".join("%08X" % n for n in fields) + name + "\0").encode())
        self.pad()
        self.data.extend(body)
        self.pad()

    def link(self, name, target):
        self.add(name, target.encode(), stat.S_IFLNK | 0o777)

    def initialize(self, host):
        for p in "proc dev sys tmp var/tmp root etc bin usr/bin usr/lib lib home run app opt".split():
            self.add(p, mode=stat.S_IFDIR | 0o755)
        self.add("dev/console", mode=stat.S_IFCHR | 0o600, device=(5, 1))
        self.add("dev/null", mode=stat.S_IFCHR | 0o666, device=(1, 3))
        self.add("etc/passwd", b"root:x:0:0:root:/root:/bin/sh\n")
        self.add("etc/group", b"root:x:0:\n")
        self.add("etc/hosts", b"127.0.0.1 localhost\n")
        self.add("etc/hostname", b"mixelry-guest\n")
        self.add("init", (HERE / "guest-init.sh").read_bytes().replace(b"\r\n", b"\n"))
        self.add("app/host.exe", host)
        for q in "sh cat cp ls mv sleep mkdir sed awk head chmod test ln grep rm uname basename dirname tr cut readlink touch env".split():
            self.link("bin/" + q, "busybox")
        self.link("usr/bin/env", "/bin/busybox")

    def load(self, file):
        # APK v2 is a concatenation of signed, control and payload archives.
        # Each complete package was already verified against a fixed digest.
        with tarfile.open(file, "r:gz", ignore_zeros=True) as package:
            for rec in package:
                name = rec.name
                if name.startswith(("/", ".")) or ".." in name.split("/"):
                    continue
                if file.name.startswith("linux-"):
                    if name == "boot/vmlinuz-virt":
                        self.kernel = package.extractfile(rec).read()
                    part = name.split("/")[-1]
                    if part.endswith(".ko.gz") and part[:-6] in MODULES:
                        self.add("app/" + part[:-3], gzip.decompress(package.extractfile(rec).read()))
                    continue
                if "i386-windows/" in name:
                    continue
                if name == "bin/busybox.static":
                    name = "bin/busybox"
                if rec.issym():
                    self.link(name, rec.linkname)
                elif rec.isfile():
                    self.add(name, package.extractfile(rec).read())

    def finish(self):
        self.add("TRAILER!!!", mode=0)
        self.data.extend(bytes(-len(self.data) % 512))
        return gzip.compress(self.data, compresslevel=1, mtime=0)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fetch", action="store_true", help="Download only the pinned development dependencies.")
    args = parser.parse_args()
    sources = OUT / "sources"
    sources.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(max_workers=5) as pool:
        files = list(pool.map(lambda e: fetch(e, args.fetch), INPUTS))
    gcc = os.getenv("MX_MINGW_CC") or shutil.which("x86_64-w64-mingw32-gcc")
    if os.name == "nt" and Path("C:/msys64/mingw64/bin/x86_64-w64-mingw32-gcc.exe").exists() and not os.getenv("MX_MINGW_CC"):
        gcc = "C:/msys64/mingw64/bin/x86_64-w64-mingw32-gcc.exe"
    if not gcc:
        raise RuntimeError("Use a MinGW x86_64 cross compiler or set MX_MINGW_CC.")
    env = dict(os.environ)
    env["PATH"] = str(Path(gcc).parent) + os.pathsep + env.get("PATH", "")
    host = OUT / "host.win64"
    subprocess.run([gcc, "-O2", "-static-libgcc", "-Wl,--no-insert-timestamp", "-s", "-I" + str(sources),
                    str(HERE / "host.c"), "-o", str(host)], env=env, check=True)
    image = Guest()
    image.initialize(host.read_bytes())
    for file in files:
        if file.suffix == ".apk":
            image.load(file)
    parts = [(sources / k).read_bytes() for k in ("libv86.mjs", "v86.wasm", "seabios.bin", "vgabios.bin")]
    parts.extend([image.kernel, image.finish()])
    data = b"MXGUEST1" + struct.pack("<6I", *map(len, parts)) + b"".join(parts)
    dest = OUT / "mixelry-x64.mxvm"
    dest.write_bytes(data)
    print("Local-only runtime", dest.name, len(data), sha256(data).hexdigest())
    print("No plug-in, user recording, disk image of a host computer or project is included.")


if __name__ == "__main__":
    main()
