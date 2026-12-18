"""Download only the pinned public CPU runtime and model into a local directory."""
from pathlib import Path
import zipfile
import sys
from real_check import verified_download, ENGINE_URL, ENGINE_SHA256, MODEL_URL
from app import MODEL_SHA256, verify_model

def prepare():
    root = Path(__file__).resolve().parent / "runtime"
    root.mkdir(exist_ok=True)
    archive = root / "llama-b13075-win-cpu-x64.zip"
    model = root / "translategemma-4b-it-Q4_K_M.gguf"
    verified_download(ENGINE_URL, archive, ENGINE_SHA256)
    verified_download(MODEL_URL, model, MODEL_SHA256)
    verify_model(model)
    # Never trust previously extracted binaries: re-extract from verified archive.
    from tempfile import TemporaryDirectory
    import shutil
    with TemporaryDirectory(dir=root) as tmp:
        with zipfile.ZipFile(archive) as zipped:
            zipped.extractall(tmp)
        exe = next(Path(tmp).rglob("llama-server.exe"))
        # Use a fresh directory rather than overwriting any other app data.
        import uuid
        dest = root / ("engine-b13075-" + uuid.uuid4().hex[:8])
        shutil.copytree(Path(tmp), dest)
        exe = dest / exe.relative_to(tmp)
        print("Verified local executable:", exe)
        print("Verified local model:", model)
        print("Open Start.cmd and select these two paths.")
        # The installer is a local setup helper, not a Windows installer.
        (root / "paths.txt").write_text(str(exe) + "\n" + str(model) + "\n", encoding="utf-8")

if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    if sys.platform != "win32":
        raise SystemExit("This preparation helper requires Windows.")
    prepare()
