#!/usr/bin/env python3
"""Local speech-to-text HTTP server for AI Coder (faster-whisper int8, CPU).

- Listens on 127.0.0.1:8081
- GET  /health      -> {"ok": true, "available": true, "model": "base.en", "loaded": bool}
- POST /transcribe  -> accepts audio/wav body, returns {"text": "...", "ms": 420}
- Auto-unloads the model from RAM after IDLE_UNLOAD_SEC (default 600s) of inactivity.
"""
import gc
import io
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOST = os.environ.get("LOCAL_VOICE_HOST", "127.0.0.1")
PORT = int(os.environ.get("LOCAL_VOICE_PORT", "8081"))
MODEL_NAME = os.environ.get("LOCAL_VOICE_MODEL", "base.en")
CPU_THREADS = int(os.environ.get("LOCAL_VOICE_THREADS", "4"))
IDLE_UNLOAD_SEC = int(os.environ.get("LOCAL_VOICE_IDLE_SEC", "600"))
MAX_BYTES = 12 * 1024 * 1024

ALLOWED_ORIGINS = {
    "http://localhost:3773",
    "http://127.0.0.1:3773",
    "http://localhost:3781",
    "http://127.0.0.1:3781",
    "https://aicoder.dmsinstitute.org",
}

_lock = threading.Lock()
_model = None
_last_used = 0.0


def _get_model():
    global _model, _last_used
    if _model is None:
        from faster_whisper import WhisperModel
        _model = WhisperModel(MODEL_NAME, device="cpu", compute_type="int8", cpu_threads=CPU_THREADS)
    _last_used = time.monotonic()
    return _model


def _reaper():
    global _model
    while True:
        time.sleep(60)
        with _lock:
            if _model is not None and (time.monotonic() - _last_used) > IDLE_UNLOAD_SEC:
                _model = None
                gc.collect()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def _cors_headers(self):
        origin = self.headers.get("Origin", "")
        if origin in ALLOWED_ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def _send_json(self, code, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self._cors_headers()
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors_headers()
        self.end_headers()

    def do_GET(self):
        if self.path in ("/health", "/transcribe"):
            self._send_json(200, {"ok": True, "available": True, "model": MODEL_NAME, "loaded": _model is not None})
            return
        self._send_json(404, {"error": "not found"})

    def do_POST(self):
        if self.path != "/transcribe":
            self._send_json(404, {"error": "not found"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(400, {"error": "Invalid Content-Length"})
            return
        if length <= 44 or length > MAX_BYTES:
            self._send_json(413 if length > MAX_BYTES else 400, {"error": "Invalid WAV size"})
            return
        raw = self.rfile.read(length)
        if raw[:4] != b"RIFF" or raw[8:12] != b"WAVE":
            self._send_json(400, {"error": "Expected RIFF WAVE audio"})
            return
        t0 = time.monotonic()
        try:
            with _lock:
                model = _get_model()
                segments, _info = model.transcribe(
                    io.BytesIO(raw),
                    language="en",
                    beam_size=1,
                    vad_filter=True,
                    vad_parameters={"min_silence_duration_ms": 300},
                )
                text = " ".join(s.text.strip() for s in segments if s.text.strip()).strip()
            ms = int((time.monotonic() - t0) * 1000)
            self._send_json(200, {"text": text, "ms": ms, "model": MODEL_NAME})
        except Exception as exc:
            self._send_json(500, {"error": f"Transcription failed: {exc}"})


if __name__ == "__main__":
    threading.Thread(target=_reaper, daemon=True).start()
    srv = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"local-voice listening on http://{HOST}:{PORT} (model={MODEL_NAME}, idle_unload={IDLE_UNLOAD_SEC}s)", flush=True)
    srv.serve_forever()
