"""Build the optional x64 WASAPI host using Windows .NET Framework and a pinned NAudio package."""
import hashlib
import io
import os
from pathlib import Path
import shutil
import subprocess
import sys
import urllib.request
import zipfile

root = Path(__file__).resolve().parent
out = root / "bin"
url = "https://api.nuget.org/v3-flatcontainer/naudio/1.10.0/naudio.1.10.0.nupkg"
digest = "e4a80eed41dad794695f9c114432de4667d20bdfa80825aa94d159708cf29217"
cache = Path(sys.argv[1]) if len(sys.argv) > 1 else out / "naudio.1.10.0.nupkg"
if cache.is_file():
    package = cache.read_bytes()
else:
    with urllib.request.urlopen(url, timeout=40) as response:
        package = response.read()
if hashlib.sha256(package).hexdigest() != digest:
    raise SystemExit("Invalid NAudio 1.10.0 package checksum")
out.mkdir(exist_ok=True)
if not cache.exists():
    cache.write_bytes(package)
with zipfile.ZipFile(io.BytesIO(package)) as archive:
    (out / "NAudio.dll").write_bytes(archive.read("lib/net35/NAudio.dll"))
shutil.copyfile(root / "NAudio-LICENSE.txt", out / "NAudio-LICENSE.txt")
csc = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
subprocess.run([str(csc), "/nologo", "/codepage:65001", "/nowarn:0649", "/platform:x64", "/optimize+",
                "/out:" + str(out / "RhineWasapi.exe"), "/r:" + str(out / "NAudio.dll"),
                "/r:System.Web.Extensions.dll", str(root / "RhineWasapi.cs")], check=True)
