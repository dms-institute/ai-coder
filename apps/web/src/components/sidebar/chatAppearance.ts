/**
 * AI Coder: per-chat colors in the sidebar, chosen from the chat's right-click menu, and the chat
 * group header style. Colors are saved per browser and painted with one style element, keyed by the
 * row's `data-thread-item` (the scoped thread key).
 */
import type { ContextMenuItem } from "@t3tools/contracts";

const COLOR_STORAGE_KEY = "aicoder:chat-colors:v1";

export const CHAT_COLORS = {
  Red: "#ef4444",
  Orange: "#f97316",
  Yellow: "#eab308",
  Green: "#22c55e",
  Blue: "#3b82f6",
  Purple: "#a855f7",
  Pink: "#ec4899",
} as const;

export type ChatColorName = keyof typeof CHAT_COLORS;
export type ChatColorMenuId = "aic-chat-color" | `aic-chat-color:${string}`;
export const CHAT_COLOR_ACTION_PREFIX = "aic-chat-color:";

const isColorName = (name: unknown): name is ChatColorName =>
  typeof name === "string" && Object.hasOwn(CHAT_COLORS, name);

function readColors(): Map<string, ChatColorName> {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(COLOR_STORAGE_KEY) ?? "[]");
    if (!Array.isArray(saved)) return new Map();
    return new Map(
      saved.filter(
        (entry): entry is [string, ChatColorName] =>
          Array.isArray(entry) && typeof entry[0] === "string" && isColorName(entry[1]),
      ),
    );
  } catch {
    return new Map();
  }
}

let chatColors: Map<string, ChatColorName> | null = null;
let styleElement: HTMLStyleElement | null = null;

function paint(): void {
  if (typeof document === "undefined") return;
  chatColors ??= readColors();
  if (styleElement === null) {
    styleElement = document.createElement("style");
    document.head.appendChild(styleElement);
  }
  let css = "[data-thread-dividers]>li[data-thread-item]+li[data-thread-item]:before{content:none!important}";
  css +=
    '[data-testid="sidebar-chat-group"]{margin-top:.85rem;border-top:2px solid color-mix(in srgb,var(--sidebar-foreground) 45%,transparent)}';
  for (const [key, name] of chatColors) {
    css += `li[data-thread-item="${CSS.escape(key)}"] [data-sidebar-row]{box-shadow:inset 3px 0 ${CHAT_COLORS[name]}}`;
  }
  styleElement.textContent = css;
}

/** Applies saved colors; call once when the sidebar mounts. */
export function initChatAppearance(): void {
  paint();
}

export function chatColorMenu(threadKey: string): ContextMenuItem<ChatColorMenuId>[] {
  chatColors ??= readColors();
  const current = chatColors.get(threadKey);
  return [
    {
      id: "aic-chat-color",
      label: "Chat color",
      children: [
        ...(Object.keys(CHAT_COLORS) as ChatColorName[]).map((name) => ({
          id: `${CHAT_COLOR_ACTION_PREFIX}${name}` as const,
          label: name,
          checked: current === name,
        })),
        {
          id: `${CHAT_COLOR_ACTION_PREFIX}clear` as const,
          label: "Clear color",
          disabled: current === undefined,
        },
      ],
    },
  ];
}

/** `name` is a color name or "clear". */
export function setChatColor(threadKey: string, name: string): void {
  chatColors ??= readColors();
  if (name === "clear") chatColors.delete(threadKey);
  else if (isColorName(name)) chatColors.set(threadKey, name);
  else return;
  try {
    window.localStorage.setItem(COLOR_STORAGE_KEY, JSON.stringify([...chatColors]));
  } catch {
    // Unavailable storage keeps the color for this session only.
  }
  paint();
}
