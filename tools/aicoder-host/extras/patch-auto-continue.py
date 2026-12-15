"""Require a chat opt-in in the installed fork's usage-limit worker."""

import os
import re
import shutil
import sys
from pathlib import Path

TAG = b"Auto-continue"


def replace_once(source, old, new):
    if source.count(old) != 1:
        raise RuntimeError(f"Expected one match for {old!r}")
    return source.replace(old, new, 1)


def patch_section(binary, start, end, edits):
    """Keep the embedded JavaScript region the same size and preserve ELF offsets."""
    offset = binary.index(start)
    stop = binary.index(end, offset + len(start))
    original = binary[offset:stop]
    patched = original
    for old, new in edits:
        patched = replace_once(patched, old, new)
    if len(patched) > len(original):
        patched = re.sub(rb"(?m)^\t+", b"", patched)
    if len(patched) > len(original):
        raise RuntimeError(f"Patch exceeds embedded space for {start!r}")
    return binary[:offset] + patched.ljust(len(original)) + binary[stop:]


def patch(binary):
    original = binary.read_bytes()
    marker = b'autoContinue: thread.tags?.includes("' + TAG + b'")'
    if original.count(marker) == 1 and original.count(b"candidates.some((thread) => thread.autoContinue)") == 1:
        return
    section = original.index(b'const getLimitRecoveryCandidates = fn$1("ProjectionStore.getLimitRecoveryCandidates")')
    offset = original.index(b"const candidates = [];", section)
    projection = original[offset:original.index(b"const getLimitRecoveryWakeAt", offset)]
    if projection.count(b"id: thread.id,") != 1:
        raise RuntimeError("Usage-limit candidate projection has changed")
    data = patch_section(
        original,
        projection[:projection.index(b"const item")],
        b"const getLimitRecoveryWakeAt",
        ((b"id: thread.id,", b"id: thread.id,\n\t\t\t\t\t" + marker + b","),),
    )
    data = patch_section(
        data,
        b'return fn$1("UsageLimitRecoveryWorker.sweep")(function* () {',
        b'\n\t});\n\tlayer$150',
        (
            (b"const switchEnabled = preferences.switchLimitedThreadAccounts || fallbackOrder.length > 0;", b""),
            (b"switchAccounts: switchEnabled", b"switchAccounts: true"),
            (b"const providers = switchEnabled ?", b"const providers = candidates.some((thread) => thread.autoContinue) ?"),
            (b"const switchCommand = switchEnabled ?", b"const switchCommand = thread.autoContinue ?"),
            (
                b"limitRecoveryCommand(thread, preferences.autoResumeLimitedThreads, nowMs, preferences.snoozeLimitedThreads);",
                b"limitRecoveryCommand(thread, thread.autoContinue && preferences.autoResumeLimitedThreads, nowMs, preferences.snoozeLimitedThreads);"
                b'\nif (!thread.autoContinue && thread.limitRecovery?.requestId?.startsWith("limit-arm:") && command?.type === "message.dispatch") continue;',
            ),
        ),
    )
    tmp = binary.with_name("t3.auto-continue.tmp")
    try:
        with tmp.open("wb") as output:
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
        shutil.copystat(binary, tmp)
        tmp.replace(binary)
    finally:
        tmp.unlink(missing_ok=True)
    print(f"{binary}: usage-limit automation now requires a chat opt-in")


if __name__ == "__main__":
    for arg in sys.argv[1:]:
        patch(Path(arg))
