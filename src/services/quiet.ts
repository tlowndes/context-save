/**
 * Quiet Screen's steps: hide everything but the front window, and put it all
 * back. What is about to change is written down first, so a crash part-way
 * can still be undone.
 */
import { keepSet, names, parseRecord, planQuiet, stillHidden, type QuietRecord } from "../core/quiet";
import type { LiveWindow, Rect } from "../core/types";
import type { Ports } from "./ports";

export type QuietResult =
  | { kind: "hidden"; count: number; kept: string[]; missed: string[] }
  | { kind: "nothing"; kept: string[]; missed: string[] }
  | { kind: "back"; count: number; missed: string[] };

/** Some windows take a moment to change, so look a few times before calling one stuck. */
async function settled(ports: Ports, stuck: (live: LiveWindow[]) => LiveWindow[]): Promise<LiveWindow[]> {
  let left = stuck(await ports.desktop.listWindows());
  for (let i = 0; i < 3 && left.length; i++) {
    await ports.clock.sleep(80);
    left = stuck(await ports.desktop.listWindows());
  }
  return left;
}

export async function readQuiet(ports: Ports): Promise<QuietRecord | null> {
  return parseRecord(await ports.quiet.read());
}

/** `extra` is the person's own list of apps to keep showing, as typed in Settings. */
export async function goQuiet(ports: Ports, front: number | null, extra = ""): Promise<QuietResult> {
  const { desktop, quiet } = ports;
  const before = await desktop.listWindows();
  const plan = planQuiet(before, front, keepSet(extra));
  const kept = names(plan.kept);
  if (!plan.hide.length) return { kind: "nothing", kept, missed: [] };

  const hidden = plan.hide.map((w) => w.hwnd);
  // If this fails nothing has been touched yet, and nothing will be.
  await quiet.write(JSON.stringify({ v: 1, before, hidden } satisfies QuietRecord));
  await desktop.minimiseWindows(hidden);

  const missed = await settled(ports, (live) => live.filter((w) => hidden.includes(w.hwnd) && w.state !== "minimised"));
  const count = hidden.length - missed.length;
  if (!count) {
    await quiet.clear();
    return { kind: "nothing", kept, missed: names(missed) };
  }
  return { kind: "hidden", count, kept, missed: names(missed) };
}

const sameRect = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

export interface PutBackOptions {
  /** The window in use now, which stays in front. */
  front?: number | null;
  /** Give the front window the keyboard. Off when one of our own windows is in use. */
  focus?: boolean;
}

/** Puts back what goQuiet hid, and nothing else. Null when the screen wasn't quiet. */
export async function putBack(ports: Ports, opts: PutBackOptions = {}): Promise<QuietResult | null> {
  const { desktop, quiet } = ports;
  const record = await readQuiet(ports);
  if (!record) {
    await quiet.clear(); // A damaged record can't be used, and mustn't leave the app stuck on "quiet".
    return null;
  }
  const back = stillHidden(record, await desktop.listWindows());
  let missed: LiveWindow[] = [];
  let stillWaiting: QuietRecord | null = null;
  if (back.length) {
    await desktop.unminimiseWindows(back.map((w) => ({ hwnd: w.hwnd, maximised: w.state === "maximised" })));
    const waiting = new Set(back.map((w) => w.hwnd));
    missed = await settled(ports, (live) => live.filter((w) => waiting.has(w.hwnd) && w.state === "minimised"));

    // Windows normally returns each one to its place. Correct any it didn't, if that screen is still there.
    const [live, monitors] = await Promise.all([desktop.listWindows(), desktop.listMonitors()]);
    for (const was of back) {
      const now = live.find((w) => w.hwnd === was.hwnd);
      if (!now || now.state === "minimised" || !monitors.some((m) => m.id === was.monitor)) continue;
      const right = now.state === was.state && now.monitor === was.monitor && (was.state === "maximised" || sameRect(now.rect, was.rect));
      if (!right) await desktop.placeWindow(was.hwnd, was.rect, was.state).catch(() => undefined);
    }

    // Same order as before, with whatever is being used now on top.
    const open = new Set(live.filter((w) => w.state !== "minimised").map((w) => w.hwnd));
    const order = record.before.map((w) => w.hwnd).filter((h) => open.has(h) && h !== opts.front);
    if (opts.front && open.has(opts.front)) order.unshift(opts.front);
    await desktop.stackWindows(order, opts.focus ?? false);

    // Windows that wouldn't come back stay on the record, so a later press or a restart can still find them.
    const waitingIds = new Set(missed.map((w) => w.hwnd));
    if (waitingIds.size) {
      stillWaiting = { v: 1, before: record.before.filter((b) => waitingIds.has(b.hwnd)), hidden: record.hidden.filter((h) => waitingIds.has(h)) };
    }
  }
  if (stillWaiting) await quiet.keep(JSON.stringify(stillWaiting satisfies QuietRecord));
  else await quiet.clear();
  return { kind: "back", count: back.length - missed.length, missed: names(missed) };
}

/** One press of the shortcut: go quiet, or put everything back. */
export async function toggleQuiet(ports: Ports, front: number | null, extra = ""): Promise<QuietResult> {
  return (await putBackIfQuiet(ports, front)) ?? goQuiet(ports, front, extra);
}

async function putBackIfQuiet(ports: Ports, front: number | null): Promise<QuietResult | null> {
  if (!(await ports.quiet.read())) return null;
  return putBack(ports, { front, focus: true });
}

/**
 * How many windows a crash left hidden. When there are none, such as after the
 * PC restarted and everything closed, the record is thrown away.
 */
export async function leftHidden(ports: Ports): Promise<number> {
  if (!(await ports.quiet.read())) return 0;
  const record = await readQuiet(ports);
  const count = record ? stillHidden(record, await ports.desktop.listWindows()).length : 0;
  if (!count) await ports.quiet.clear();
  return count;
}
