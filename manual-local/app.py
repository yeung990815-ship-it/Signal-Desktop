"""Manual, local-only text translation and audio transcription."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import queue
import socket
import subprocess
import threading
import time
import urllib.request

MODEL_SIZE = 2489909312
MODEL_SHA256 = "7f7357c14abd9da4eb200b38b05da502cd6e10d7e1d403fbc9f78c19f3209b72"
DIRECTIONS = {
    "中文 → English": "Translate Chinese into clear, natural English. Preserve names, numbers, meaning, negation, and uncertainty. Return only the translation.",
    "English → 中文": "Translate English into natural Chinese. Preserve names, numbers, meaning, negation, and uncertainty. Return only the translation.",
}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise RuntimeError("Local inference request attempted a redirect.")


def request_local(port, endpoint, payload=None, timeout=5):
    if not 1 <= port <= 65535 or endpoint not in ("/health", "/v1/chat/completions"):
        raise ValueError("Invalid local endpoint.")
    body = None if payload is None else json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        f"http://127.0.0.1:{port}{endpoint}", data=body,
        headers={"Content-Type": "application/json"},
    )
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    with opener.open(req, timeout=timeout) as response:
        return json.loads(response.read(2_000_001))


def verify_model(path):
    path = Path(path)
    if not path.is_file() or path.stat().st_size != MODEL_SIZE:
        raise ValueError("请选择已确认的 TranslateGemma 4B Q4_K_M 模型文件。")
    with path.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    if digest != MODEL_SHA256:
        raise ValueError("模型 SHA-256 不匹配，已拒绝启动。")


def translate_text(port, text, direction, request=request_local):
    text = text.strip()
    if not text:
        raise ValueError("请先输入需要翻译的文字。")
    if len(text) > 1200:
        raise ValueError("单次最多 1200 字符，请分段处理，避免模型上下文截断。")
    if direction not in DIRECTIONS:
        raise ValueError("无效的翻译方向。")
    payload = {
        "model": "translategemma-4b",
        "messages": [{"role": "user", "content": DIRECTIONS[direction] + "\n\nText:\n" + text}],
        "temperature": 0, "max_tokens": 768, "stream": False,
    }
    result = request(port, "/v1/chat/completions", payload, timeout=240)
    choice = result["choices"][0]
    answer = choice["message"]["content"].strip()
    if not answer or choice.get("finish_reason") == "length":
        raise RuntimeError("翻译为空或可能被截断，请缩短原文后重试。")
    return answer


class Engine:
    def __init__(self):
        self.child = None
        self.port = None
        self.paths = None

    def close(self):
        child, self.child = self.child, None
        self.port, self.paths = None, None
        if child is not None and child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait(timeout=5)

    def start(self, exe, model):
        exe, model = str(Path(exe).resolve()), str(Path(model).resolve())
        if self.child and self.child.poll() is None and self.paths == (exe, model):
            return self.port
        self.close()
        if not Path(exe).is_file() or Path(exe).name.lower() not in ("llama-server.exe", "llama-server"):
            raise ValueError("请选择本机 llama-server 程序。")
        verify_model(model)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        args = [exe, "--model", model, "--alias", "translategemma-4b",
                "--host", "127.0.0.1", "--port", str(port), "--ctx-size", "2048",
                "--threads", str(max(2, min(6, (os.cpu_count() or 4) - 1))),
                "--n-gpu-layers", "0", "--parallel", "1", "--no-jinja",
                "--chat-template", "gemma", "--no-webui"]
        self.child = subprocess.Popen(
            args, cwd=str(Path(exe).parent), stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        try:
            deadline = time.monotonic() + 150
            while time.monotonic() < deadline:
                if self.child.poll() is not None:
                    raise RuntimeError("本地翻译程序启动失败。请检查运行库及模型路径。")
                try:
                    status = request_local(port, "/health", timeout=2)
                    if status.get("status") == "ok":
                        self.port, self.paths = port, (exe, model)
                        return port
                except (OSError, ValueError):
                    pass
                time.sleep(0.5)
            raise RuntimeError("模型加载超时。")
        except BaseException:
            self.close()
            raise


def transcribe_audio(audio, model_dir, factory=None):
    path, directory = Path(audio), Path(model_dir)
    if not path.is_file():
        raise ValueError("请选择真实的本地音频文件。")
    if not directory.is_dir() or any(
        not (directory / filename).is_file()
        for filename in ("model.bin", "tokenizer.json", "config.json")
    ):
        raise ValueError("请选择完整的本地 Whisper CTranslate2 模型目录。")
    # Never auto-download a model or upload recording content.
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    if factory is None:
        try:
            from faster_whisper import WhisperModel
        except ImportError as error:
            raise RuntimeError("尚未安装 faster-whisper，请按说明安装。") from error
        factory = WhisperModel
    model = factory(str(directory.resolve()), device="cpu", compute_type="int8", local_files_only=True)
    segments, _ = model.transcribe(str(path.resolve()), task="transcribe")
    result = "\n".join(segment.text.strip() for segment in segments if segment.text.strip())
    if not result:
        raise RuntimeError("没有识别到清晰语音。")
    return result


def main():
    import tkinter as tk
    from tkinter import filedialog, messagebox, ttk
    root = tk.Tk()
    root.title("下一站：上岸 · 本地人工翻译")
    root.geometry("850x720")
    root.minsize(640, 580)
    root.columnconfigure(0, weight=1)
    root.rowconfigure(0, weight=1)
    frame = ttk.Frame(root, padding=18)
    frame.grid(sticky="nsew")
    frame.columnconfigure(1, weight=1)
    frame.rowconfigure(5, weight=1)
    frame.rowconfigure(7, weight=1)
    engine = Engine()
    events = queue.Queue()
    busy = False

    ttk.Label(frame, text="本地人工翻译", font=("Microsoft YaHei", 18, "bold")).grid(row=0, columnspan=3, sticky="w")
    ttk.Label(frame, text="仅处理手动输入的文字和主动选择的音频，不连接聊天账号。").grid(row=1, columnspan=3, sticky="w", pady=(4, 10))
    paths = [tk.StringVar() for _ in range(3)]
    def choose(index):
        path = filedialog.askdirectory() if index == 2 else filedialog.askopenfilename()
        if path:
            paths[index].set(path)
    for row, label in enumerate(("llama-server 程序", "TranslateGemma 模型", "Whisper 模型目录"), 2):
        index = row - 2
        ttk.Label(frame, text=label).grid(row=row, column=0, sticky="w", pady=3)
        ttk.Entry(frame, textvariable=paths[index]).grid(row=row, column=1, sticky="ew", padx=6)
        ttk.Button(frame, text="选择", command=lambda i=index: choose(i)).grid(row=row, column=2)
    original = tk.Text(frame, wrap="word", height=8, undo=True)
    original.grid(row=5, columnspan=3, sticky="nsew", pady=(12, 4))
    bar = ttk.Frame(frame)
    bar.grid(row=6, columnspan=3, sticky="ew", pady=6)
    direction = tk.StringVar(value="English → 中文")
    ttk.Combobox(bar, textvariable=direction, values=list(DIRECTIONS), state="readonly", width=17).pack(side="left")
    output = tk.Text(frame, wrap="word", height=8, undo=True)
    output.grid(row=7, columnspan=3, sticky="nsew", pady=4)
    status = tk.StringVar(value="原文在上方，结果在下方。所有处理仅在本机完成。")
    ttk.Label(frame, textvariable=status, wraplength=600).grid(row=8, columnspan=3, sticky="w", pady=8)
    def start(task, destination, message):
        nonlocal busy
        if busy:
            return
        busy = True
        for button in buttons:
            button.configure(state="disabled")
        status.set(message)
        def run():
            try:
                events.put((True, destination, task()))
            except Exception as error:
                events.put((False, destination, str(error)))
        threading.Thread(target=run, daemon=True).start()
    def translate():
        text, lang = original.get("1.0", "end-1c"), direction.get()
        exe, model = paths[0].get(), paths[1].get()
        start(lambda: translate_text(engine.start(exe, model), text, lang), output, "正在本机翻译…")
    def transcribe():
        if original.get("1.0", "end-1c").strip() and not messagebox.askyesno(
            "替换原文", "转写成功后会替换上方原文，是否继续？"
        ):
            return
        audio = filedialog.askopenfilename(title="选择有权处理的本地音频")
        if audio:
            directory = paths[2].get()
            start(lambda: transcribe_audio(audio, directory), original, "正在本机转写…")
    def poll():
        nonlocal busy
        try:
            ok, destination, value = events.get_nowait()
        except queue.Empty:
            pass
        else:
            busy = False
            for button in buttons:
                button.configure(state="normal")
            if ok:
                destination.delete("1.0", "end")
                destination.insert("1.0", value)
                status.set("完成。请核对识别及翻译内容后再手动使用。")
            else:
                status.set("处理失败；原文及已有结果均保留。")
                messagebox.showerror("处理失败", value)
        root.after(100, poll)
    buttons = [
        ttk.Button(bar, text="翻译文字", command=translate),
        ttk.Button(bar, text="选择音频并转写", command=transcribe),
    ]
    for button in buttons:
        button.pack(side="left", padx=6)
    def close():
        if busy:
            messagebox.showinfo("正在处理", "请等待当前任务结束，再退出。")
            return
        engine.close()
        root.destroy()
    root.protocol("WM_DELETE_WINDOW", close)
    root.after(100, poll)
    try:
        root.mainloop()
    finally:
        engine.close()


if __name__ == "__main__":
    main()
