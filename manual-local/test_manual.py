import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import app

class ManualTests(unittest.TestCase):
    def test_translation_manual_payload(self):
        def fake(port, endpoint, payload, timeout):
            self.assertEqual(port, 12345)
            self.assertEqual(endpoint, "/v1/chat/completions")
            self.assertIn("Please send the invoice.", payload["messages"][0]["content"])
            return {"choices": [{"message": {"content": "请发送发票。"}, "finish_reason": "stop"}]}
        self.assertEqual(app.translate_text(12345, "Please send the invoice.", "English → 中文", request=fake), "请发送发票。")

    def test_blank_and_truncated(self):
        with self.assertRaises(ValueError):
            app.translate_text(1, "", "English → 中文")
        with self.assertRaises(RuntimeError):
            app.translate_text(1, "hello", "English → 中文", request=lambda *a, **k: {"choices": [{"message": {"content": "你"}, "finish_reason": "length"}]})

    def test_model_rejects_wrong_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "bad.gguf"
            p.write_bytes(b"wrong")
            with self.assertRaises(ValueError):
                app.verify_model(p)

    def test_transcribe_manual_file_and_local_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            audio = directory / "sample.wav"
            audio.write_bytes(b"synthetic")
            for f in ("model.bin", "tokenizer.json", "config.json"):
                (directory / f).touch()
            def factory(path, **kw):
                self.assertEqual(Path(path), directory)
                self.assertEqual(kw, {"device":"cpu", "compute_type":"int8", "local_files_only":True})
                class Fake:
                    def transcribe(_fake, path, task):
                        self.assertEqual(Path(path), audio)
                        self.assertEqual(task, "transcribe")
                        return iter([SimpleNamespace(text=" Hello "), SimpleNamespace(text=" world ")]), None
                return Fake()
            with patch.dict("os.environ", {}, clear=False):
                self.assertEqual(app.transcribe_audio(audio, directory, factory=factory), "Hello\nworld")

    def test_local_endpoint_restrictions(self):
        with self.assertRaises(ValueError):
            app.request_local(1, "https://example.com")
        with self.assertRaises(RuntimeError):
            app.NoRedirect().redirect_request(None, None, 302, "redirect", {}, "https://example.com")

if __name__ == "__main__":
    unittest.main()
