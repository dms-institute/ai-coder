// Private fork: native remote desktop of the machine hosting this server.
import type { EnvironmentId } from "@t3tools/contracts";
import { withDeviceHubQuery } from "@t3tools/client-runtime/state/deviceHubAccess";
import {
  KeyboardIcon,
  MaximizeIcon,
  MinimizeIcon,
  MonitorIcon,
  MousePointer2Icon,
  HandIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { usePrimarySettings, useUpdatePrimarySettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { usePrimaryEnvironmentId } from "../../state/environments";
import {
  DESKTOP_DISABLED_CLOSE_CODE,
  DESKTOP_UNAVAILABLE_CLOSE_CODE,
  readDesktopStreamAccess,
} from "../../state/desktopStream";
import { AppRouteModal, AppRouteModalClose } from "../AppRouteModal";
import { Button } from "../ui/button";

type InputMode = "direct" | "trackpad";
interface StreamOptions {
  readonly fps: number;
  readonly maxWidth: number;
  readonly quality: number;
  readonly mode: InputMode;
}
type Status =
  | { readonly kind: "connecting" }
  | { readonly kind: "live"; readonly canOperate: boolean }
  | { readonly kind: "disabled" }
  | { readonly kind: "unavailable"; readonly message: string }
  | { readonly kind: "reconnecting" };

const OPTIONS_STORAGE_KEY = "t3code:desktop-stream-options:v1";
const DEFAULT_OPTIONS: StreamOptions = { fps: 10, maxWidth: 1280, quality: 60, mode: "direct" };
const FPS_CHOICES = [5, 10, 15, 20];
const WIDTH_CHOICES: ReadonlyArray<{ readonly value: number; readonly label: string }> = [
  { value: 960, label: "960 px" },
  { value: 1280, label: "1280 px" },
  { value: 1920, label: "1920 px" },
  { value: 0, label: "Full" },
];
const TAP_SLOP_PX = 8;
const LONG_PRESS_MS = 550;
const WHEEL_STEP_PX = 60;
const TRACKPAD_SPEED = 1.6;

function readOptions(): StreamOptions {
  try {
    const raw = window.localStorage.getItem(OPTIONS_STORAGE_KEY);
    if (!raw) return DEFAULT_OPTIONS;
    const parsed = JSON.parse(raw) as Partial<StreamOptions>;
    return {
      fps: FPS_CHOICES.includes(Number(parsed.fps)) ? Number(parsed.fps) : DEFAULT_OPTIONS.fps,
      maxWidth: WIDTH_CHOICES.some((choice) => choice.value === parsed.maxWidth)
        ? Number(parsed.maxWidth)
        : DEFAULT_OPTIONS.maxWidth,
      quality:
        typeof parsed.quality === "number" && parsed.quality >= 20 && parsed.quality <= 95
          ? parsed.quality
          : DEFAULT_OPTIONS.quality,
      mode: parsed.mode === "trackpad" ? "trackpad" : "direct",
    };
  } catch {
    return DEFAULT_OPTIONS;
  }
}

function writeOptions(options: StreamOptions) {
  try {
    window.localStorage.setItem(OPTIONS_STORAGE_KEY, JSON.stringify(options));
  } catch {
    // Storage can be unavailable (private mode); the options still apply for this visit.
  }
}

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

export function DesktopPage() {
  const environmentId = usePrimaryEnvironmentId();
  const enabled = usePrimarySettings((settings) => settings.remoteDesktopEnabled);
  const updateSettings = useUpdatePrimarySettings();

  return (
    <AppRouteModal label="Desktop">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {environmentId === null ? (
          <DesktopMessage title="No server">
            Remote desktop needs a connected T3 server.
            <DesktopHeaderClose />
          </DesktopMessage>
        ) : !enabled ? (
          <>
            <DesktopHeader />
            <DesktopMessage title="Remote desktop is off">
              Turning it on lets anyone signed in to this server with terminal access see and
              control this computer&apos;s screen. You can turn it off again here or in Settings.
              <div className="mt-4">
                <Button onClick={() => updateSettings({ remoteDesktopEnabled: true })}>
                  Turn on remote desktop
                </Button>
              </div>
            </DesktopMessage>
          </>
        ) : (
          <DesktopViewer
            environmentId={environmentId}
            onTurnOff={() => updateSettings({ remoteDesktopEnabled: false })}
          />
        )}
      </div>
    </AppRouteModal>
  );
}

function DesktopHeaderClose() {
  return (
    <div className="mt-4">
      <AppRouteModalClose />
    </div>
  );
}

function DesktopHeader({ children }: { readonly children?: ReactNode }) {
  return (
    <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-1 border-b ps-4 pe-2">
      <MonitorIcon className="size-4 text-muted-foreground" />
      <h1 className="me-auto ps-1 text-sm font-medium">Desktop</h1>
      {children}
      <AppRouteModalClose />
    </header>
  );
}

function DesktopMessage({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <div className="max-w-md text-sm text-muted-foreground">
        <h2 className="mb-2 text-base font-medium text-foreground">{title}</h2>
        {children}
      </div>
    </div>
  );
}

interface TouchPoint {
  readonly x: number;
  readonly y: number;
}

function DesktopViewer({
  environmentId,
  onTurnOff,
}: {
  readonly environmentId: EnvironmentId;
  readonly onTurnOff: () => void;
}) {
  const [options, setOptions] = useState(readOptions);
  const [status, setStatus] = useState<Status>({ kind: "connecting" });
  const [screen, setScreen] = useState<{ width: number; height: number } | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [latched, setLatched] = useState<ReadonlySet<string>>(new Set());
  const [fullscreen, setFullscreen] = useState(false);
  const [zoom, setZoom] = useState({ scale: 1, x: 0, y: 0 });

  const rootRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const keyboardRef = useRef<HTMLInputElement | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const optionsRef = useRef(options);
  const latchedRef = useRef(latched);
  const zoomRef = useRef(zoom);
  const cursorRef = useRef({ x: 0.5, y: 0.5 });
  optionsRef.current = options;
  latchedRef.current = latched;
  zoomRef.current = zoom;

  const send = (message: object) => {
    const socket = socketRef.current;
    if (socket !== null && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  };

  // Connection: binary messages are JPEG frames, text messages are JSON status.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the WebSocket lifecycle for this page
  useEffect(() => {
    let disposed = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let drawing = false;
    let queued: Blob | null = null;

    const draw = async (blob: Blob) => {
      drawing = true;
      try {
        const bitmap = await createImageBitmap(blob);
        const canvas = canvasRef.current;
        if (canvas !== null) {
          if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
          }
          canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
        }
        bitmap.close();
      } catch {
        // A truncated frame is skipped; the next one replaces it.
      }
      drawing = false;
      send({ type: "ack" });
      if (queued !== null) {
        const next = queued;
        queued = null;
        void draw(next);
      }
    };

    const connect = async () => {
      setStatus((current) => (current.kind === "live" ? { kind: "reconnecting" } : current));
      const access = await readDesktopStreamAccess(environmentId);
      if (disposed) return;
      if (access === null) {
        retryTimer = setTimeout(() => void connect(), 3000);
        return;
      }
      const socket = new WebSocket(withDeviceHubQuery(`${access.wsBase}/ws`, access));
      socket.binaryType = "blob";
      socketRef.current = socket;
      socket.onopen = () => {
        const { fps, maxWidth, quality } = optionsRef.current;
        socket.send(JSON.stringify({ t: "config", fps, maxWidth, quality }));
      };
      socket.onmessage = (event) => {
        if (event.data instanceof Blob) {
          if (drawing) queued = event.data;
          else void draw(event.data);
          return;
        }
        try {
          const message = JSON.parse(String(event.data)) as {
            type?: string;
            canOperate?: boolean;
            screen?: { width: number; height: number; viewOnly?: boolean };
            error?: { message?: string };
          };
          if (message.type === "hello") setStatus({ kind: "live", canOperate: message.canOperate === true });
          else if (message.type === "info" && message.screen) {
            setScreen(message.screen);
            // A capture that can't take input (Hyprland screen capture) is shown as view only.
            if (message.screen.viewOnly === true) setStatus({ kind: "live", canOperate: false });
          }
          else if (message.type === "error")
            setStatus({ kind: "unavailable", message: message.error?.message ?? "Remote desktop failed." });
        } catch {
          // Ignore malformed status messages.
        }
      };
      socket.onclose = (event) => {
        if (socketRef.current === socket) socketRef.current = null;
        if (disposed) return;
        if (event.code === DESKTOP_DISABLED_CLOSE_CODE) {
          setStatus({ kind: "disabled" });
          return;
        }
        if (event.code === DESKTOP_UNAVAILABLE_CLOSE_CODE) {
          setStatus((current) =>
            current.kind === "unavailable"
              ? current
              : { kind: "unavailable", message: event.reason || "Remote desktop is unavailable." },
          );
          return;
        }
        setStatus({ kind: "reconnecting" });
        retryTimer = setTimeout(() => void connect(), 2000);
      };
    };

    void connect();
    return () => {
      disposed = true;
      if (retryTimer !== undefined) clearTimeout(retryTimer);
      const socket = socketRef.current;
      socketRef.current = null;
      if (socket !== null) {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ t: "release" }));
        socket.close();
      }
    };
  }, [environmentId]);

  const updateOptions = (patch: Partial<StreamOptions>) => {
    const next = { ...optionsRef.current, ...patch };
    setOptions(next);
    writeOptions(next);
    send({ t: "config", fps: next.fps, maxWidth: next.maxWidth, quality: next.quality });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors the browser's fullscreen state
  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === rootRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void rootRef.current?.requestFullscreen?.();
  };

  const canOperate = status.kind === "live" && status.canOperate;

  // Maps a viewport point onto the frame (0..1); the canvas rect already includes the zoom transform.
  const toScreen = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (canvas === null || canvas.width === 0) return null;
    const rect = canvas.getBoundingClientRect();
    // object-contain letterboxing: work out the drawn image box inside the element.
    const ratio = Math.min(rect.width / canvas.width, rect.height / canvas.height);
    const drawnWidth = canvas.width * ratio;
    const drawnHeight = canvas.height * ratio;
    const left = rect.left + (rect.width - drawnWidth) / 2;
    const top = rect.top + (rect.height - drawnHeight) / 2;
    return { x: clamp01((clientX - left) / drawnWidth), y: clamp01((clientY - top) / drawnHeight) };
  };

  const moveTo = (point: { x: number; y: number }) => {
    cursorRef.current = point;
    send({ t: "move", x: point.x, y: point.y });
  };
  const click = (button: "left" | "right" | "middle") => {
    send({ t: "button", button, down: true });
    send({ t: "button", button, down: false });
  };

  const releaseLatched = () => {
    if (latchedRef.current.size === 0) return;
    for (const key of latchedRef.current) send({ t: "key", key, down: false });
    setLatched(new Set());
  };
  const tapKey = (key: string) => {
    send({ t: "key", key, down: true });
    send({ t: "key", key, down: false });
    releaseLatched();
  };
  const toggleLatch = (key: string) => {
    const next = new Set(latchedRef.current);
    if (next.has(key)) {
      next.delete(key);
      send({ t: "key", key, down: false });
    } else {
      next.add(key);
      send({ t: "key", key, down: true });
    }
    setLatched(next);
  };

  // Mouse and pen: direct pointer mapping.
  const wheelRemainder = useRef({ x: 0, y: 0 });
  const onPointerDown = (event: React.PointerEvent) => {
    if (event.pointerType === "touch" || !canOperate) return;
    canvasRef.current?.focus();
    const point = toScreen(event.clientX, event.clientY);
    if (point === null) return;
    (event.target as Element).setPointerCapture?.(event.pointerId);
    moveTo(point);
    const button = event.button === 2 ? "right" : event.button === 1 ? "middle" : "left";
    send({ t: "button", button, down: true });
    event.preventDefault();
  };
  const onPointerUp = (event: React.PointerEvent) => {
    if (event.pointerType === "touch" || !canOperate) return;
    const button = event.button === 2 ? "right" : event.button === 1 ? "middle" : "left";
    send({ t: "button", button, down: false });
  };
  const moveFrame = useRef<number | null>(null);
  const onPointerMove = (event: React.PointerEvent) => {
    if (event.pointerType === "touch" || !canOperate) return;
    const point = toScreen(event.clientX, event.clientY);
    if (point === null || moveFrame.current !== null) return;
    moveFrame.current = requestAnimationFrame(() => {
      moveFrame.current = null;
      moveTo(point);
    });
  };
  const onWheel = (event: React.WheelEvent) => {
    if (!canOperate) return;
    const unit = event.deltaMode === 1 ? WHEEL_STEP_PX : event.deltaMode === 2 ? WHEEL_STEP_PX * 10 : 1;
    wheelRemainder.current.x += event.deltaX * unit;
    wheelRemainder.current.y += event.deltaY * unit;
    const dx = Math.trunc(wheelRemainder.current.x / WHEEL_STEP_PX);
    const dy = Math.trunc(wheelRemainder.current.y / WHEEL_STEP_PX);
    if (dx === 0 && dy === 0) return;
    wheelRemainder.current.x -= dx * WHEEL_STEP_PX;
    wheelRemainder.current.y -= dy * WHEEL_STEP_PX;
    send({ t: "scroll", dx, dy });
  };

  // Physical keyboard while the canvas has focus.
  const onKey = (event: React.KeyboardEvent, down: boolean) => {
    if (!canOperate || event.target !== canvasRef.current) return;
    event.preventDefault();
    send({ t: "key", key: event.key.length === 1 ? event.key : event.key, down });
  };

  // Touch: tap = click, drag = move or drag, long press = right click, two fingers = scroll or pinch zoom.
  const touchRef = useRef<{
    start: TouchPoint;
    last: TouchPoint;
    moved: boolean;
    dragging: boolean;
    longPress: ReturnType<typeof setTimeout> | null;
    pinch: { distance: number; centroid: TouchPoint; zoom: typeof zoom; scrolled: TouchPoint } | null;
    fingers: number;
  } | null>(null);

  const centroidOf = (touches: React.TouchList): TouchPoint => {
    const a = touches[0]!;
    const b = touches[1]!;
    return { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
  };
  const distanceOf = (touches: React.TouchList) => {
    const a = touches[0]!;
    const b = touches[1]!;
    return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  };

  const onTouchStart = (event: React.TouchEvent) => {
    if (!canOperate) return;
    const touch = event.touches[0]!;
    const current = touchRef.current;
    if (event.touches.length >= 2) {
      if (current?.longPress) clearTimeout(current.longPress);
      if (current?.dragging) send({ t: "button", button: "left", down: false });
      touchRef.current = {
        start: { x: touch.clientX, y: touch.clientY },
        last: { x: touch.clientX, y: touch.clientY },
        moved: false,
        dragging: false,
        longPress: null,
        pinch: {
          distance: distanceOf(event.touches),
          centroid: centroidOf(event.touches),
          zoom: zoomRef.current,
          scrolled: centroidOf(event.touches),
        },
        fingers: event.touches.length,
      };
      return;
    }
    const start = { x: touch.clientX, y: touch.clientY };
    const state = {
      start,
      last: start,
      moved: false,
      dragging: false,
      longPress: null as ReturnType<typeof setTimeout> | null,
      pinch: null,
      fingers: 1,
    };
    state.longPress = setTimeout(() => {
      state.longPress = null;
      if (state.moved) return;
      if (optionsRef.current.mode === "direct") {
        const point = toScreen(start.x, start.y);
        if (point) moveTo(point);
        click("right");
        state.moved = true;
      } else {
        // Trackpad: hold, then move, drags.
        send({ t: "button", button: "left", down: true });
        state.dragging = true;
      }
    }, LONG_PRESS_MS);
    touchRef.current = state;
  };

  const onTouchMove = (event: React.TouchEvent) => {
    const state = touchRef.current;
    if (!canOperate || state === null) return;
    if (state.pinch !== null && event.touches.length >= 2) {
      const centroid = centroidOf(event.touches);
      const scale = Math.min(5, Math.max(1, (state.pinch.zoom.scale * distanceOf(event.touches)) / state.pinch.distance));
      if (Math.abs(scale - state.pinch.zoom.scale) > 0.05 || scale > 1) {
        const stage = stageRef.current?.getBoundingClientRect();
        const originX = stage ? state.pinch.centroid.x - stage.left : 0;
        const originY = stage ? state.pinch.centroid.y - stage.top : 0;
        const ratio = scale / state.pinch.zoom.scale;
        const x = originX - (originX - state.pinch.zoom.x) * ratio + (centroid.x - state.pinch.centroid.x);
        const y = originY - (originY - state.pinch.zoom.y) * ratio + (centroid.y - state.pinch.centroid.y);
        setZoom(scale <= 1.01 ? { scale: 1, x: 0, y: 0 } : { scale, x, y });
        state.moved = true;
        return;
      }
      // Not zooming: two-finger drag scrolls the remote desktop.
      const dy = Math.trunc((state.pinch.scrolled.y - centroid.y) / 40);
      const dx = Math.trunc((state.pinch.scrolled.x - centroid.x) / 40);
      if (dx !== 0 || dy !== 0) {
        send({ t: "scroll", dx, dy });
        state.pinch.scrolled = {
          x: state.pinch.scrolled.x - dx * 40,
          y: state.pinch.scrolled.y - dy * 40,
        };
        state.moved = true;
      }
      return;
    }
    const touch = event.touches[0]!;
    const here = { x: touch.clientX, y: touch.clientY };
    if (!state.moved && Math.hypot(here.x - state.start.x, here.y - state.start.y) > TAP_SLOP_PX) {
      state.moved = true;
      if (state.longPress) {
        clearTimeout(state.longPress);
        state.longPress = null;
      }
      if (optionsRef.current.mode === "direct") {
        const point = toScreen(state.start.x, state.start.y);
        if (point) moveTo(point);
        send({ t: "button", button: "left", down: true });
        state.dragging = true;
      }
    }
    if (state.moved) {
      if (optionsRef.current.mode === "direct") {
        const point = toScreen(here.x, here.y);
        if (point) moveTo(point);
      } else {
        const canvas = canvasRef.current?.getBoundingClientRect();
        if (canvas) {
          moveTo({
            x: clamp01(cursorRef.current.x + ((here.x - state.last.x) * TRACKPAD_SPEED) / canvas.width),
            y: clamp01(cursorRef.current.y + ((here.y - state.last.y) * TRACKPAD_SPEED) / canvas.height),
          });
        }
      }
    }
    state.last = here;
  };

  const onTouchEnd = (event: React.TouchEvent) => {
    const state = touchRef.current;
    if (!canOperate || state === null) return;
    if (event.touches.length > 0) return;
    if (state.longPress) clearTimeout(state.longPress);
    if (state.dragging) send({ t: "button", button: "left", down: false });
    else if (!state.moved) {
      if (state.pinch !== null) click("right");
      else if (optionsRef.current.mode === "direct") {
        const point = toScreen(state.start.x, state.start.y);
        if (point) moveTo(point);
        click("left");
      } else click("left");
    }
    touchRef.current = null;
  };

  // Virtual keyboard: a hidden input collects text from the phone's keyboard.
  const onBeforeInput = (event: React.FormEvent<HTMLInputElement>) => {
    const native = event.nativeEvent as InputEvent;
    event.preventDefault();
    if (native.inputType === "deleteContentBackward") tapKey("Backspace");
    else if (native.inputType === "insertLineBreak" || native.inputType === "insertParagraph") tapKey("Enter");
    else if (native.data) {
      if (latchedRef.current.size > 0 && native.data.length === 1) tapKey(native.data);
      else send({ t: "text", text: native.data });
    }
  };
  const onKeyboardKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (["Backspace", "Enter", "Tab", "Escape", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
      event.preventDefault();
      tapKey(event.key);
    }
  };

  const toggleKeyboard = () => {
    const next = !keyboardOpen;
    setKeyboardOpen(next);
    if (next) requestAnimationFrame(() => keyboardRef.current?.focus());
    else keyboardRef.current?.blur();
  };

  return (
    <div ref={rootRef} className="flex min-h-0 flex-1 flex-col bg-background">
      <DesktopHeader>
        <StatusLabel status={status} screen={screen} />
        <Button
          size="icon-sm"
          variant={options.mode === "trackpad" ? "secondary" : "ghost"}
          aria-label={options.mode === "trackpad" ? "Trackpad mode (tap to switch to direct touch)" : "Direct touch mode (tap to switch to trackpad)"}
          title={options.mode === "trackpad" ? "Trackpad mode" : "Direct touch mode"}
          onClick={() => updateOptions({ mode: options.mode === "trackpad" ? "direct" : "trackpad" })}
        >
          {options.mode === "trackpad" ? <MousePointer2Icon /> : <HandIcon />}
        </Button>
        <Button
          size="icon-sm"
          variant={keyboardOpen ? "secondary" : "ghost"}
          aria-label="Keyboard"
          title="Keyboard"
          onClick={toggleKeyboard}
        >
          <KeyboardIcon />
        </Button>
        <Button
          size="icon-sm"
          variant={showSettings ? "secondary" : "ghost"}
          aria-label="Stream settings"
          title="Stream settings"
          onClick={() => setShowSettings((value) => !value)}
        >
          <SlidersHorizontalIcon />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={fullscreen ? "Exit fullscreen" : "Fullscreen"}
          title={fullscreen ? "Exit fullscreen" : "Fullscreen"}
          onClick={toggleFullscreen}
        >
          {fullscreen ? <MinimizeIcon /> : <MaximizeIcon />}
        </Button>
      </DesktopHeader>

      {showSettings ? (
        <div className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-2 border-b px-4 py-2 text-xs">
          <label className="flex items-center gap-2">
            Frame rate
            <select
              className="rounded border bg-background px-1 py-0.5"
              value={options.fps}
              onChange={(event) => updateOptions({ fps: Number(event.target.value) })}
            >
              {FPS_CHOICES.map((fps) => (
                <option key={fps} value={fps}>
                  {fps} FPS
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2">
            Resolution
            <select
              className="rounded border bg-background px-1 py-0.5"
              value={options.maxWidth}
              onChange={(event) => updateOptions({ maxWidth: Number(event.target.value) })}
            >
              {WIDTH_CHOICES.map((choice) => (
                <option key={choice.value} value={choice.value}>
                  {choice.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2">
            Quality
            <input
              type="range"
              min={20}
              max={95}
              step={5}
              value={options.quality}
              onChange={(event) => updateOptions({ quality: Number(event.target.value) })}
            />
            <span className="w-6 tabular-nums">{options.quality}</span>
          </label>
          {zoom.scale > 1 ? (
            <Button size="xs" variant="outline" onClick={() => setZoom({ scale: 1, x: 0, y: 0 })}>
              Reset zoom
            </Button>
          ) : null}
          <Button size="xs" variant="outline" onClick={() => send({ t: "release" })}>
            Release stuck keys
          </Button>
          <Button size="xs" variant="ghost-destructive" onClick={onTurnOff}>
            Turn off remote desktop
          </Button>
        </div>
      ) : null}

      <div
        ref={stageRef}
        className="relative min-h-0 flex-1 touch-none overflow-hidden bg-black select-none"
      >
        {status.kind === "disabled" || status.kind === "unavailable" ? (
          <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-white/80">
            {status.kind === "disabled" ? "Remote desktop is turned off on this server." : status.message}
          </div>
        ) : null}
        <canvas
          ref={canvasRef}
          tabIndex={0}
          aria-label="Remote desktop"
          className="absolute inset-0 h-full w-full origin-top-left object-contain outline-none"
          style={{ transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})` }}
          onPointerDown={onPointerDown}
          onPointerUp={onPointerUp}
          onPointerMove={onPointerMove}
          onWheel={onWheel}
          onKeyDown={(event) => onKey(event, true)}
          onKeyUp={(event) => onKey(event, false)}
          onContextMenu={(event) => event.preventDefault()}
          onTouchStart={onTouchStart}
          onTouchMove={onTouchMove}
          onTouchEnd={onTouchEnd}
          onTouchCancel={onTouchEnd}
        />
      </div>

      {keyboardOpen ? (
        <div className="flex shrink-0 flex-wrap items-center gap-1 border-t px-2 py-1.5">
          {(["Control", "Alt", "Shift", "Meta"] as const).map((key) => (
            <Button
              key={key}
              size="xs"
              variant={latched.has(key) ? "default" : "outline"}
              onClick={() => toggleLatch(key)}
            >
              {key === "Control" ? "Ctrl" : key === "Meta" ? "Super" : key}
            </Button>
          ))}
          {(
            [
              ["Escape", "Esc"],
              ["Tab", "Tab"],
              ["ArrowLeft", "←"],
              ["ArrowUp", "↑"],
              ["ArrowDown", "↓"],
              ["ArrowRight", "→"],
              ["Enter", "Enter"],
              ["Backspace", "⌫"],
              ["Delete", "Del"],
            ] as const
          ).map(([key, label]) => (
            <Button key={key} size="xs" variant="outline" onClick={() => tapKey(key)}>
              {label}
            </Button>
          ))}
          <input
            ref={keyboardRef}
            aria-label="Type on the remote desktop"
            placeholder="Type here…"
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            className="min-w-24 flex-1 rounded border bg-background px-2 py-1 text-sm"
            value=""
            onChange={() => undefined}
            onBeforeInput={onBeforeInput}
            onKeyDown={onKeyboardKeyDown}
          />
        </div>
      ) : null}
    </div>
  );
}

function StatusLabel({
  status,
  screen,
}: {
  readonly status: Status;
  readonly screen: { width: number; height: number } | null;
}) {
  const label =
    status.kind === "live"
      ? `${status.canOperate ? "Live" : "View only"}${screen ? ` · ${screen.width}×${screen.height}` : ""}`
      : status.kind === "connecting"
        ? "Connecting…"
        : status.kind === "reconnecting"
          ? "Reconnecting…"
          : status.kind === "disabled"
            ? "Off"
            : "Unavailable";
  return (
    <span
      className={cn(
        "me-1 hidden text-xs sm:inline",
        status.kind === "live" ? "text-muted-foreground" : "text-warning",
      )}
    >
      {label}
    </span>
  );
}
