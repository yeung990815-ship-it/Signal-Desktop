"""Exercise real Windows Tk controls and actual CPU model, using synthetic text."""
import os
from pathlib import Path
import tempfile
import zipfile
import tkinter as tk
from tkinter import ttk, messagebox
import app
from real_check import verified_download, ENGINE_URL, ENGINE_SHA256, MODEL_URL

def check():
    cache = Path(os.environ["NEXT_STOP_ASHORE_MODEL_CACHE"])
    cache.mkdir(parents=True, exist_ok=True)
    archive = cache / "llama-b13075-win-cpu-x64.zip"
    model = cache / "translategemma-4b-it-Q4_K_M.gguf"
    verified_download(ENGINE_URL, archive, ENGINE_SHA256)
    verified_download(MODEL_URL, model, app.MODEL_SHA256)
    with tempfile.TemporaryDirectory() as tmp:
        with zipfile.ZipFile(archive) as z:
            z.extractall(tmp)
        exe = next(Path(tmp).rglob("llama-server.exe"))
        real_tk = tk.Tk
        errors = []
        passed = []
        def all_widgets(w):
            for child in w.winfo_children():
                yield child
                yield from all_widgets(child)
        def create():
            root = real_tk()
            def begin():
                try:
                    widgets = list(all_widgets(root))
                    entries = [w for w in widgets if type(w) is ttk.Entry]
                    texts = [w for w in widgets if isinstance(w, tk.Text)]
                    buttons = [w for w in widgets if isinstance(w, ttk.Button)
                               and w.cget("text") == "翻译文字"]
                    assert len(entries) == 2 and len(texts) == 2 and len(buttons) == 1
                    for entry, value in zip(entries, [exe, model]):
                        entry.delete(0, "end")
                        entry.insert(0, str(value))
                    texts[0].insert("1.0", "The shop opens at 9 AM.")
                    buttons[0].invoke()
                    def monitor():
                        value = texts[1].get("1.0", "end-1c").strip()
                        if errors:
                            root.destroy()
                        elif value:
                            if ("9" in value or "九" in value) and ("店" in value or "商铺" in value):
                                passed.append(value)
                            else:
                                errors.append("Unexpected GUI translation output: " + value)
                            root.destroy()
                        else:
                            root.after(250, monitor)
                    root.after(250, monitor)
                except Exception as error:
                    errors.append(repr(error))
                    root.destroy()
            root.after(250, begin)
            def timeout():
                errors.append("GUI test timed out")
                root.destroy()
            root.after(360000, timeout)
            return root
        tk.Tk = create
        original_error = messagebox.showerror
        messagebox.showerror = lambda title, message: errors.append(str(message))
        try:
            app.main()
        finally:
            tk.Tk = real_tk
            messagebox.showerror = original_error
        if errors or not passed:
            raise RuntimeError("GUI failed: " + "; ".join(errors))
        print("REAL WINDOWS TK INTERACTION PASS:", passed[0])

if __name__ == "__main__":
    check()
