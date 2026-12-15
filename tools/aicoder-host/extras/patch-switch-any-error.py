"""Auto-continue chats switch accounts on account errors (provider_error) too, not only usage limits.

Same-length edits to the installed server: the limit-recovery candidate query and loop accept
usage_limit or provider_error ([pu][rs]), and the dispatch check that guards a switch accepts them.
"""
import os
import shutil
import sys
from pathlib import Path

A = b'if (summary.lastErrorClass !== "usage_limit") continue;'
B = b"lastErrorClass: summary.lastErrorClass,"
C = b'source.status === "failed" && limited?.class === "usage_limit"'
EDITS = (
    (b"'$.failure.class') = 'usage_limit'", b"'$.failure.class') GLOB'[pu][rs]*'", 2),
    (A, b"if(!/^[pu][rs]/.test(summary.lastErrorClass))continue;".ljust(len(A)), 1),
    (B, b'lastErrorClass: "usage_limit",'.ljust(len(B)), 1),
    (C, b'source.status=="failed"&&/^[pu][rs]/.test(limited?.class)'.ljust(len(C)), 1),
)


def patch(binary):
    data = binary.read_bytes()
    original = data
    for old, new, count in EDITS:
        assert len(old) == len(new)
        if data.count(new) == count:
            continue
        if data.count(old) != count:
            raise RuntimeError(f"switch patch doesn't match {binary}: {old[:40]!r}")
        data = data.replace(old, new)
    if data == original:
        return
    tmp = binary.with_name("t3.switch.tmp")
    try:
        with tmp.open("wb") as output:
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
        shutil.copystat(binary, tmp)
        tmp.replace(binary)
    finally:
        tmp.unlink(missing_ok=True)
    print(f"{binary}: auto-continue chats switch on account errors")


if __name__ == "__main__":
    for arg in sys.argv[1:]:
        patch(Path(arg))
