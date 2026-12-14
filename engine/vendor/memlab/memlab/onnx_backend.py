"""ONNX Runtime backend for the two local search models (companion-app patch, see ../PATCHES.md).

A converted model folder holds `model.onnx` (with any external data files) and `tokenizer.json`.
`engine/scripts/convert_search_models.py` creates the folders. This module never imports torch.
"""
from __future__ import annotations

from pathlib import Path

import numpy as np

EMBEDDER = "bge-m3"
RERANKER = "bge-reranker-v2-m3"
PAD_ID = 1            # XLM-R: <pad>
PAD_TOKEN = "<pad>"


def model_dir(root: str | Path, model: str, precision: str) -> Path:
    return Path(root) / f"{model}-{precision}"


class OnnxModel:
    """One ONNX session plus its tokenizer. `run` returns the first model output."""

    def __init__(self, folder: str | Path, max_length: int, threads: int = 0, cpu_mem_arena: bool = True):
        import onnxruntime as ort
        from tokenizers import Tokenizer

        folder = Path(folder)
        for name in ("model.onnx", "tokenizer.json"):
            if not (folder / name).is_file():
                raise FileNotFoundError(f"missing {name} (run engine/scripts/convert_search_models.py)")
        self.tokenizer = Tokenizer.from_file(str(folder / "tokenizer.json"))
        self.tokenizer.enable_truncation(max_length)
        self.tokenizer.enable_padding(pad_id=PAD_ID, pad_token=PAD_TOKEN)
        options = ort.SessionOptions()
        options.enable_cpu_mem_arena = cpu_mem_arena
        if threads:
            options.intra_op_num_threads = threads
        # 일이 없을 때 스레드가 CPU를 돌며 기다리지 않게 한다(계속 켜 두는 데스크톱 앱).
        options.add_session_config_entry("session.intra_op.allow_spinning", "0")
        self.session = ort.InferenceSession(str(folder / "model.onnx"), options,
                                            providers=["CPUExecutionProvider"])

    def run(self, inputs: list) -> np.ndarray:
        """inputs: texts, or (query, document) pairs."""
        encoded = self.tokenizer.encode_batch(inputs)
        return self.session.run(None, {
            "input_ids": np.array([e.ids for e in encoded], np.int64),
            "attention_mask": np.array([e.attention_mask for e in encoded], np.int64),
        })[0]
