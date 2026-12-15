"""Hyprland capture for AI Coder's framed Desktop stream."""
import json
import os
import re
import struct
import subprocess
import sys
import threading
import time

settings = {"fps": 3, "maxWidth": 1280, "quality": 65}
done = threading.Event()

def emit(kind, data):
    sys.stdout.buffer.write(struct.pack(">BI", kind, len(data)) + data)
    sys.stdout.buffer.flush()

INPUT = os.path.join(os.path.dirname(__file__), "wdotool")
MODIFIERS = {"Control": "ctrl", "Shift": "shift", "Alt": "alt", "Meta": "super"}
KEY_NAMES = {" ": "space", "Enter": "Return", "ArrowLeft": "Left", "ArrowRight": "Right",
             "ArrowUp": "Up", "ArrowDown": "Down", "PageUp": "Page_Up", "PageDown": "Page_Down",
             "-": "minus", "+": "plus", "=": "equal", "/": "slash", ".": "period",
             ",": "comma", ";": "semicolon", "'": "apostrophe", "[": "bracketleft",
             "]": "bracketright", "\\": "backslash", "`": "grave"}
BUTTONS = {"left": 1, "middle": 2, "right": 3, "back": 8, "forward": 9}

def desktop_input(*args, text=None):
    subprocess.run([INPUT, "--backend", "wlr-protocols", *map(str, args)],
                   input=text, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                   timeout=3, check=True)

def input_message(message, monitor, modifiers):
    kind = message.get("t")
    if kind == "move":
        width, height = monitor["width"], monitor["height"]
        if monitor["transform"] % 2:
            width, height = height, width
        x = monitor["x"] + round(max(0, min(1, float(message["x"]))) * (width / monitor["scale"] - 1))
        y = monitor["y"] + round(max(0, min(1, float(message["y"]))) * (height / monitor["scale"] - 1))
        subprocess.run(["/usr/bin/hyprctl", "dispatch", f"hl.dsp.cursor.move({{x={x},y={y}}})"],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=2, check=True)
    elif kind == "button" and message.get("down") is True and message.get("button") in BUTTONS:
        desktop_input("click", BUTTONS[message["button"]])
    elif kind == "scroll":
        dx, dy = (max(-50, min(50, int(message.get(axis, 0)))) for axis in ("dx", "dy"))
        if dx or dy:
            desktop_input("scroll", "--", dx, dy)
    elif kind == "key":
        key = message.get("key", "")
        down = message.get("down") is True
        if key in MODIFIERS:
            modifiers.add(MODIFIERS[key]) if down else modifiers.discard(MODIFIERS[key])
        elif down:
            name = KEY_NAMES.get(key, key)
            if re.fullmatch(r"[A-Za-z0-9_]{1,32}", name):
                desktop_input("key", "+".join([*sorted(modifiers), name]))
            elif len(key) == 1 and not (modifiers - {"shift"}):
                desktop_input("type", "--file", "-", text=key.encode())
    elif kind == "text" and isinstance(message.get("text"), str):
        desktop_input("type", "--delay", "0", "--file", "-", text=message["text"][:2000].encode())
    elif kind == "release":
        modifiers.clear()

def read_options(monitor):
    modifiers = set()
    try:
        for line in sys.stdin:
            try:
                message = json.loads(line)
                if message.get("t") == "config":
                    for name, low, high in (("fps", 1, 6), ("maxWidth", 320, 3840), ("quality", 10, 95)):
                        if name in message:
                            settings[name] = min(high, max(low, int(message[name])))
                else:
                    input_message(message, monitor, modifiers)
            except (KeyError, TypeError, ValueError, AttributeError, OverflowError, OSError, subprocess.SubprocessError):
                continue
    finally:
        done.set()

VIEWER_TITLE = re.compile(r"(?:^|[-—|]\s*)(?:AI Coder|T3 Code Fork)(?:$|\s*[-—|])", re.I)

def viewer_masks(clients, monitor, dimensions):
    workspaces = {monitor["activeWorkspace"]["id"], monitor["specialWorkspace"]["id"]} - {0}
    logical_width, logical_height = monitor["width"], monitor["height"]
    if monitor["transform"] % 2:
        logical_width, logical_height = logical_height, logical_width
    sx = dimensions[0] * monitor["scale"] / logical_width
    sy = dimensions[1] * monitor["scale"] / logical_height
    for client in clients:
        if (not client["mapped"] or client["hidden"]
                or (client["workspace"]["id"] not in workspaces and not client.get("pinned"))
                or not VIEWER_TITLE.search(client["title"])):
            continue
        x, y = client["at"]
        w, h = client["size"]
        left = max(0, round((x - monitor["x"] - 3) * sx))
        top = max(0, round((y - monitor["y"] - 3) * sy))
        right = min(dimensions[0] - 1, round((x + w - monitor["x"] + 3) * sx))
        bottom = min(dimensions[1] - 1, round((y + h - monitor["y"] + 3) * sy))
        if left < right and top < bottom:
            yield f"rectangle {left},{top} {right},{bottom}"

def capture():
    monitors = json.loads(subprocess.check_output(["/usr/bin/hyprctl", "monitors", "-j"], timeout=3))
    monitor = next((item for item in monitors if item["focused"]), None)
    if monitor is None:
        raise RuntimeError("No active Hyprland monitor")
    width, height = monitor["width"], monitor["height"]
    if monitor["transform"] % 2:
        width, height = height, width
    threading.Thread(target=read_options, args=(monitor,), daemon=True).start()
    previous = None
    while not done.is_set():
        started = time.monotonic()
        scale = min(1, settings["maxWidth"] / width)
        dimensions = (round(width * scale), round(height * scale))
        if dimensions != previous:
            emit(1, json.dumps({"width": dimensions[0], "height": dimensions[1], "viewOnly": False}).encode())
            previous = dimensions
        frame = subprocess.check_output(
            ["/usr/bin/grim", "-o", monitor["name"], "-s", str(scale),
             "-t", "jpeg", "-q", str(settings["quality"]), "-"], timeout=5)
        # grim captures the composited output. Mask the viewer before emitting any pixels.
        state = json.loads(subprocess.check_output(["/usr/bin/hyprctl", "monitors", "-j"], timeout=3))
        monitor = next(item for item in state if item["name"] == monitor["name"])
        clients = json.loads(subprocess.check_output(["/usr/bin/hyprctl", "clients", "-j"], timeout=3))
        masks = list(viewer_masks(clients, monitor, dimensions))
        if masks:
            frame = subprocess.check_output(
                ["/usr/bin/magick", "jpeg:-", "-fill", "#202124", "-draw", " ".join(masks),
                 "-quality", str(settings["quality"]), "jpeg:-"], input=frame, timeout=5)
        emit(2, frame)
        done.wait(max(0, 1 / settings["fps"] - (time.monotonic() - started)))

if __name__ == "__main__":
    try:
        capture()
    except BrokenPipeError:
        os._exit(0)
    except (RuntimeError, OSError, ValueError, StopIteration, subprocess.SubprocessError):
        emit(3, json.dumps({"code": "capture-failed", "message": "Could not capture the Hyprland display."}).encode())
    os._exit(0)
