"""시작할 때 여유 VRAM으로 단계를 정한다(R0 결정 5)."""

import subprocess

FULL_MB = 5 * 1024     # 목소리 + 통화
VOICE_MB = 3 * 1024    # 목소리만


def tier(free_mb):
    """full | voice | off. 잴 수 없으면(None) 막지 않고 voice로 본다."""
    if free_mb is None:
        return "voice"
    if free_mb >= FULL_MB:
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
