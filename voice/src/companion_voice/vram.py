"""시작할 때 여유 VRAM으로 단계를 정한다(R0 결정 5)."""

import subprocess
from pathlib import Path

FULL_MB = 5 * 1024     # 목소리 + 통화
LIGHT_FULL_MB = 4 * 1024   # 목소리 + 작은 듣기 모델(turbo). 실측 최대 3.7GB
VOICE_MB = 3 * 1024    # 목소리만
LIGHT_MODEL_BYTES = 2_000_000_000    # model.bin이 이보다 작으면 작은 모델(turbo 1.6GB, large-v3 3.1GB)


def full_mb(model_dir, compute_type):
    """PC에서 듣기까지 할 때 필요한 여유 메모리. 재 본 조합(int8_float16의 작은 모델)만 낮춘다."""
    try:
        size = Path(model_dir, "model.bin").stat().st_size
    except (OSError, TypeError):
        return FULL_MB
    return LIGHT_FULL_MB if size < LIGHT_MODEL_BYTES and compute_type == "int8_float16" else FULL_MB


def tier(free_mb, *, local_stt=True, full=FULL_MB):
    """full | voice | off. 잴 수 없으면(None) 막지 않고 voice로 본다.

    듣기를 이 PC에서 돌리지 않으면(local_stt=False) 목소리를 올릴 메모리만으로 통화할 수 있다.
    """
    if free_mb is None:
        return "voice"
    if free_mb >= (full if local_stt else VOICE_MB):
        return "full"
    return "voice" if free_mb >= VOICE_MB else "off"


def free_mb():
    """첫 번째 GPU의 여유 메모리(MiB). nvidia-smi가 없으면 None. torch를 올리기 전에 잰다."""
    try:
        output = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.free", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=10, check=True,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).stdout
        return int(output.splitlines()[0].strip())
    except (OSError, subprocess.SubprocessError, ValueError, IndexError):
        return None
