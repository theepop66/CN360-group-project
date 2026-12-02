"""Small checked ABI over the upstream ggml pipeline; owns one resident context."""

import ctypes
from contextlib import ExitStack
import io
import json
import os
from pathlib import Path
from typing import Any

from PIL import Image


class NativeModel:
    def __init__(self, library: str, model: str, threads: int = 0) -> None:
        self.max_side = int(os.environ.get("CN360_MODEL_MAX_SIDE", "0"))
        if self.max_side < 0:
            raise ValueError("CN360_MODEL_MAX_SIDE must be nonnegative")
        if not Path(library).is_file() or not Path(model).is_file():
            raise RuntimeError("model_or_library_missing")
        # Python's Windows DLL loader does not search PATH for dependencies.
        # Keep CUDA outside the project and load its runtime from CUDA_PATH.
        with ExitStack() as directories:
            if os.name == "nt" and (cuda := os.environ.get("CUDA_PATH")):
                binary_directory = Path(cuda) / "bin"
                if binary_directory.is_dir():
                    directories.enter_context(os.add_dll_directory(str(binary_directory)))
            self.library = ctypes.CDLL(str(Path(library).resolve()))
        self.library.cn_load.argtypes = [ctypes.c_char_p, ctypes.c_int]
        self.library.cn_load.restype = ctypes.c_void_p
        self.library.cn_predict.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_char_p, ctypes.c_int]
        self.library.cn_predict.restype = ctypes.c_void_p
        self.library.cn_backend.argtypes = [ctypes.c_void_p]
        self.library.cn_backend.restype = ctypes.c_char_p
        self.library.cn_error.argtypes = []
        self.library.cn_error.restype = ctypes.c_char_p
        self.library.cn_free_string.argtypes = [ctypes.c_void_p]
        self.library.cn_free_string.restype = None
        self.library.cn_close.argtypes = [ctypes.c_void_p]
        self.library.cn_close.restype = None
        self.context = self.library.cn_load(str(Path(model).resolve()).encode("utf-8"), threads)
        if not self.context:
            raise RuntimeError(self.library.cn_error().decode("utf-8", errors="replace"))
        self.backend: str = self.library.cn_backend(self.context).decode("utf-8")

    def predict(self, data: bytes, prompt: str, mode: str) -> dict[str, Any]:
        scale_x = scale_y = 1.0
        if self.max_side:
            with Image.open(io.BytesIO(data)) as image:
                original_width, original_height = image.size
                if max(image.size) > self.max_side:
                    image = image.convert("RGB")
                    image.thumbnail((self.max_side, self.max_side), Image.Resampling.LANCZOS)
                    scale_x = original_width / image.width
                    scale_y = original_height / image.height
                    encoded = io.BytesIO()
                    image.save(encoded, format="PNG")
                    data = encoded.getvalue()
        buffer = ctypes.create_string_buffer(data)
        result = self.library.cn_predict(self.context, buffer, len(data), prompt.encode("utf-8"), {"hybrid": 0, "slow": 1, "fast": 2}[mode])
        if not result:
            raise RuntimeError(self.library.cn_error().decode("utf-8", errors="replace"))
        try:
            decoded: dict[str, Any] = json.loads(ctypes.string_at(result))
            if scale_x != 1.0 or scale_y != 1.0:
                for detection in decoded["detections"]:
                    x1, y1, x2, y2 = detection["box"]
                    detection["box"] = [x1 * scale_x, y1 * scale_y, x2 * scale_x, y2 * scale_y]
            return decoded
        finally:
            self.library.cn_free_string(result)

    def close(self) -> None:
        if self.context:
            self.library.cn_close(self.context)
            self.context = None
