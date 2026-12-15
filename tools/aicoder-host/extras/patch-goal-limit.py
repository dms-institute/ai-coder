"""Keep the installed fork's /goal checks unlimited across installs (same-length edits)."""
import os
import shutil
import sys
from pathlib import Path

TEXT = [b"`(Check ${attempt} of 10.)`", b"`(Check ${attempt} of 50.)`"]
TEXT_NEW = b"`(Check ${attempt}.)`/*  */"
LIMIT = [b"if (goal.checks >= 10) {", b"if (goal.checks >= 50) {"]
LIMIT_NEW = b"if (goal.checks>=1e15) {"


def patch(binary):
    data = binary.read_bytes()
    original = data
    for olds, new in ((TEXT, TEXT_NEW), (LIMIT, LIMIT_NEW)):
        if data.count(new) == 1:
            continue
        old = next((o for o in olds if data.count(o) == 1), None)
        if old is None:
            raise RuntimeError(f"Goal limit patch doesn't match {binary}")
        data = data.replace(old, new)
    if data == original:
        return
    tmp = binary.with_name("t3.goal-limit.tmp")
    try:
        with tmp.open("wb") as output:
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
        shutil.copystat(binary, tmp)
        tmp.replace(binary)
    finally:
        tmp.unlink(missing_ok=True)
    print(f"{binary}: goal checks unlimited")


if __name__ == "__main__":
    for arg in sys.argv[1:]:
        patch(Path(arg))
