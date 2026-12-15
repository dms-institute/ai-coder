"""Switching a chat to another account/provider shouldn't make the agent re-read old messages one by one.

The handoff note told the new agent how to fetch every omitted item, so ChatGPT fetched 20+ of them
before starting, which showed up as a long run of old-chat tool cards. Same-length edit to that note.
"""
import os
import shutil
import sys
from pathlib import Path

OLD = (b'Recover an omitted item only when the request needs it, with t3_thread_read({threadId:"${input.threadId}",'
       b'view:"activity",itemId:"<omitted item ID>",maxCharsPerItem:4000}); continue long text with '
       b'textOffset=nextTextOffset until null. Items included below need no read. Run/item IDs identify '
       b'historical activity; no foreign tool calls are replayed.')
NEW_TEXT = (b'Do not read omitted items up front; start on the request right away. Only if a later step truly '
            b'needs one exact older detail, fetch that single item with t3_thread_read({threadId:"${input.threadId}",'
            b'view:"activity",itemId:"<omitted item ID>"}). Never page through old items one by one. '
            b'IDs are history only; no foreign tool calls are replayed.')
OLD2 = (b'Recover an omitted item only when the request needs it, with t3_thread_read({threadId:"${input.providerThread.appThreadId ?? pending[0].threadId}",'
        b'view:"activity",itemId:"<omitted item ID>",maxCharsPerItem:4000}); continue long text with '
        b'textOffset=nextTextOffset until null. Follow fork/handoff source references in activity. Items included below need no read.')
NEW2_TEXT = (b'Do not read omitted items up front; start on the request right away. Only if a later step truly '
             b'needs one exact older detail, fetch that single item with t3_thread_read({threadId:"${input.providerThread.appThreadId ?? pending[0].threadId}",'
             b'view:"activity",itemId:"<omitted item ID>"}). Never page through old items one by one.')
EDITS = [(OLD, NEW_TEXT), (OLD2, NEW2_TEXT)]
for old, new in EDITS:
    assert len(new) <= len(old), (len(new), len(old))
EDITS = [(old, new.ljust(len(old))) for old, new in EDITS]


def patch(binary):
    data = original = binary.read_bytes()
    for old, new in EDITS:
        if data.count(old) == 1:
            data = data.replace(old, new)
        elif data.count(new) != 1:
            raise RuntimeError(f"handoff patch doesn't match {binary}: {old[:50]!r}")
    if data == original:
        return
    tmp = binary.with_name("t3.handoff.tmp")
    try:
        with tmp.open("wb") as output:
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
        shutil.copystat(binary, tmp)
        tmp.replace(binary)
    finally:
        tmp.unlink(missing_ok=True)
    print(f"{binary}: handoff no longer asks agents to re-read old items")


if __name__ == "__main__":
    for arg in sys.argv[1:]:
        patch(Path(arg))
