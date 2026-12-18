"""Real CPU smoke checks for the standalone manual tool (synthetic inputs only)."""
import argparse
import hashlib
import os
from pathlib import Path
import subprocess
import tempfile
import urllib.request
import zipfile

import app

ENGINE_URL = "https://github.com/ggml-org/llama.cpp/releases/download/b13075/llama-b13075-bin-win-cpu-x64.zip"
ENGINE_SHA256 = "f4f91398056d28d5259419f683599221972bb3ca5dc062109cccb3e6b003d93b"
MODEL_URL = "https://huggingface.co/42ailab/TranslateGemma-4B-GGUF/resolve/main/translategemma-4b-it-Q4_K_M.gguf?download=true"


def verified_download(url, destination, sha256):
    def valid(path):
        if not path.is_file():
            return False
        with path.open("rb") as stream:
            return hashlib.file_digest(stream, "sha256").hexdigest() == sha256
    if valid(destination):
        return
    partial = destination.with_suffix(destination.suffix + ".part")
    try:
        print("Downloading verified public test runtime:", destination.name, flush=True)
        urllib.request.urlretrieve(url, partial)
        if not valid(partial):
            raise RuntimeError("Downloaded file SHA-256 mismatch.")
        partial.replace(destination)
    finally:
        partial.unlink(missing_ok=True)


def translation():
    cache = Path(os.environ["NEXT_STOP_ASHORE_MODEL_CACHE"])
    cache.mkdir(parents=True, exist_ok=True)
    archive = cache / "llama-b13075-win-cpu-x64.zip"
    model = cache / "translategemma-4b-it-Q4_K_M.gguf"
    verified_download(ENGINE_URL, archive, ENGINE_SHA256)
    verified_download(MODEL_URL, model, app.MODEL_SHA256)
    with tempfile.TemporaryDirectory() as tmp:
        engine = app.Engine()
        try:
            with zipfile.ZipFile(archive) as zipped:
                zipped.extractall(tmp)  # Archive is SHA-256 verified above.
            exe = next(Path(tmp).rglob("llama-server.exe"))
            port = engine.start(exe, model)
            a = app.translate_text(port, "The shop opens at 9 AM.", "English → 中文")
            b = app.translate_text(port, "请在明天上午九点到店。", "中文 → English")
            print("English to Chinese:", a)
            print("Chinese to English:", b)
            assert ("9" in a or "九" in a) and ("店" in a or "商铺" in a) and ("开" in a or "营业" in a), "Chinese translation lost opening time or shop"
            assert "tomorrow" in b.lower() and ("9" in b or "nine" in b.lower()), "English translation lost time"
            print("REAL TRANSLATION PASS")
        finally:
            engine.close()


def speech():
    from faster_whisper.utils import download_model
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        model = folder / "whisper-base"
        # Network is only used for explicit public test-model setup, not speech.
        download_model("base", output_dir=str(model))
        audio = folder / "synthetic.wav"
        env = {**os.environ, "TEST_AUDIO_PATH": str(audio)}
        command = """
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  $synth.Rate = -1
  $synth.SetOutputToWaveFile($env:TEST_AUDIO_PATH)
  $synth.Speak('The blue notebook is on the table.')
} finally { $synth.Dispose() }
"""
        subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", command], env=env, check=True, timeout=90)
        result = app.transcribe_audio(audio, model)
        print("Synthetic speech transcript:", result)
        assert "notebook" in result.lower() and "table" in result.lower(), "Expected spoken words missing"
        print("REAL SPEECH TRANSCRIPTION PASS")


if __name__ == "__main__":
    import sys
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=["translation", "speech"])
    args = parser.parse_args()
    {"translation": translation, "speech": speech}[args.mode]()
