/**
 * Quiet Screen: which windows to hide before a screen share, and which hidden
 * ones are safe to put back. Pure decisions; src/services/quiet.ts does the work.
 */
import { appName, exeName } from "./apps";
import type { LiveWindow } from "./types";

/** Video call apps, which are never hidden, so a meeting can't vanish. */
export const KEEP_EXES = new Set(["ms-teams.exe", "teams.exe", "zoom.exe", "slack.exe"]);

const BROWSERS = new Set(["firefox.exe", "chrome.exe", "msedge.exe", "brave.exe", "opera.exe", "vivaldi.exe", "arc.exe", "zen.exe"]);

/** Tab titles of web meetings. Not just "meeting": "Meeting notes" is exactly what someone may want hidden. */
const MEETING_TITLE = /\bGoogle Meet\b|(^|[^\w])Meet\s+[-–—]\s|\bMicrosoft Teams\b|\bZoom (Meeting|Webinar|Workplace)\b|\bWebex\b|\bWhereby\b|\bJitsi Meet\b/i;

/** Parts of Windows itself. Unlike a save, Store apps and Windows Settings do count here: they show on a share. */
const SHELL_EXES = new Set([
  "shellexperiencehost.exe",
  "startmenuexperiencehost.exe",
  "searchhost.exe",
  "searchapp.exe",
  "textinputhost.exe",
  "lockapp.exe",
]);

export interface QuietRecord {
  v: 1;
  /** Every window as it was before anything was hidden, front first. */
  before: LiveWindow[];
  /** Handles of the windows Quiet Screen set out to hide. */
  hidden: number[];
}

export interface QuietPlan {
  /** The window being shown, if there is one. */
  front: LiveWindow | null;
  hide: LiveWindow[];
  /** Call apps and meetings left showing. */
  kept: LiveWindow[];
}

const canHide = (w: LiveWindow) => w.title !== "Program Manager" && !SHELL_EXES.has(exeName(w.exe));

/** The built-in call apps plus any the person added in Settings, e.g. "figma.exe, notion.exe". */
export function keepSet(extra: string): Set<string> {
  const more = extra.split(/[,;\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
  return new Set([...KEEP_EXES, ...more]);
}

export function isCallWindow(w: LiveWindow, keep: ReadonlySet<string> = KEEP_EXES): boolean {
  const exe = exeName(w.exe);
  return keep.has(exe) || (BROWSERS.has(exe) && MEETING_TITLE.test(w.title));
}

/**
 * Everything showing gets hidden, except the front window and calls.
 * `front` is null when the tray menu was used or the desktop had focus; then
 * the topmost window that isn't a call is taken as the one to show.
 */
export function planQuiet(live: LiveWindow[], front: number | null, keep: ReadonlySet<string> = KEEP_EXES): QuietPlan {
  const isCall = (w: LiveWindow) => isCallWindow(w, keep);
  const showing = live.filter((w) => w.state !== "minimised" && canHide(w));
  const shown = showing.find((w) => w.hwnd === front) ?? showing.find((w) => !isCall(w)) ?? null;
  const rest = showing.filter((w) => w !== shown);
  return { front: shown, hide: rest.filter((w) => !isCall(w)), kept: rest.filter(isCall) };
}

/** Windows reuses handles, so a handle alone doesn't prove it's the same window. */
const same = (a: LiveWindow, b: LiveWindow) => a.hwnd === b.hwnd && a.pid === b.pid && exeName(a.exe) === exeName(b.exe);

/** Hidden windows still waiting to come back, as they were. Ones closed or reopened since are left alone. */
export function stillHidden(record: QuietRecord, live: LiveWindow[]): LiveWindow[] {
  const hidden = new Set(record.hidden);
  return record.before.filter((b) => hidden.has(b.hwnd) && live.some((l) => same(l, b) && l.state === "minimised"));
}

/** The window list as it would be without Quiet Screen, front first. Used for saves made while quiet. */
export function withoutQuiet(record: QuietRecord, live: LiveWindow[]): LiveWindow[] {
  const back = new Map(stillHidden(record, live).map((b) => [b.hwnd, b]));
  const known = record.before.flatMap((b) => {
    const l = live.find((x) => same(x, b));
    if (!l) return [];
    const was = back.get(b.hwnd);
    return [was ? { ...l, rect: was.rect, state: was.state, monitor: was.monitor } : l];
  });
  const opened = live.filter((l) => !record.before.some((b) => same(l, b)));
  return [...opened, ...known];
}

export function parseRecord(text: string | null): QuietRecord | null {
  if (!text) return null;
  try {
    const r = JSON.parse(text) as QuietRecord;
    return r?.v === 1 && Array.isArray(r.before) && Array.isArray(r.hidden) ? r : null;
  } catch {
    return null;
  }
}

/** App names for the card, each once. Store apps share one host program, so they go by their title. */
export function names(windows: LiveWindow[]): string[] {
  return [...new Set(windows.map((w) => (!w.exe || exeName(w.exe) === "applicationframehost.exe" || exeName(w.exe) === "systemsettings.exe" ? w.title : appName(w.exe))))];
}
