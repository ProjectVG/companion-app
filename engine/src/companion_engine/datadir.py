"""데이터 폴더 잠금(E4). 두 엔진이 같은 SQLite 파일을 동시에 쓰지 않게 한다.

잠금은 파일 핸들에 걸리므로 프로세스가 죽으면 저절로 풀린다.
"""

import os
from pathlib import Path


class DataDirLocked(Exception):
    pass


def lock_data_dir(data_dir):
    """잠금을 잡고 열린 파일을 돌려준다. 프로세스가 끝날 때까지 참조를 들고 있어야 한다."""
    path = Path(data_dir)
    path.mkdir(parents=True, exist_ok=True)
    handle = open(path / "engine.lock", "a+b")
    try:
        if os.name == "nt":
            import msvcrt
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        handle.close()
        raise DataDirLocked() from None
    return handle
