import { describe, expect, it } from "vitest";
import { planQuiet } from "../../src/core/quiet";
import { goQuiet, leftHidden, putBack, toggleQuiet } from "../../src/services/quiet";
import { restoreSave, undoRestore } from "../../src/services/restore";
import { saveContext, takeSnapshot } from "../../src/services/saves";
import { MAIN, SIDE, fakePorts, win } from "../fakes";

const at = (x: number) => ({ x, y: 40, w: 900, h: 700 });
const settings = { vault: "C:\\Vault", pc: "STUDIO-PC" };

/** Figma in front, Firefox behind it, Obsidian maximised on the side screen, Notepad already minimised. */
function desk(extra: ReturnType<typeof win>[] = []) {
  const figma = win("C:\\Figma.exe", "Hangar – Figma", at(0));
  const firefox = win("C:\\firefox.exe", "Reddit — Mozilla Firefox", at(200));
  const obsidian = win("C:\\Obsidian.exe", "Diary - Obsidian", at(2600), { state: "maximised", monitor: SIDE.id });
  const notepad = win("C:\\notepad.exe", "list.txt - Notepad", at(300), { state: "minimised" });
  const { ports, state } = fakePorts({ monitors: [MAIN, SIDE], windows: [figma, firefox, obsidian, notepad, ...extra] });
  const showing = () => state.windows.filter((w) => w.state !== "minimised").map((w) => w.hwnd);
  return { ports, state, showing, figma, firefox, obsidian, notepad, start: structuredClone(state.windows) };
}

describe("what gets hidden", () => {
  const ids = (l: { hwnd: number }[]) => l.map((w) => w.hwnd);

  it("keeps call apps and browser meetings, but not notes about meetings", () => {
    const front = win("C:\\Figma.exe", "Figma");
    const calls = [
      win("C:\\ms-teams.exe", "Chat | Microsoft Teams"),
      win("C:\\Zoom.exe", "Zoom Meeting"),
      win("C:\\slack.exe", "general - Slack"),
      win("C:\\chrome.exe", "Meet - abc-defg-hij - Google Chrome"),
      win("C:\\msedge.exe", "Standup | Microsoft Teams - Microsoft Edge"),
    ];
    const notes = [win("C:\\chrome.exe", "Meeting notes - Google Docs"), win("C:\\WINWORD.EXE", "Google Meet tips.docx - Word")];
    const plan = planQuiet([front, ...calls, ...notes], front.hwnd);
    expect(ids(plan.kept)).toEqual(ids(calls));
    expect(ids(plan.hide)).toEqual(ids(notes));
  });

  it("hides Store apps and Windows Settings, but not the desktop", () => {
    const front = win("C:\\Figma.exe", "Figma");
    const mail = win("C:\\ApplicationFrameHost.exe", "Mail");
    const sys = win("C:\\SystemSettings.exe", "Settings");
    const plan = planQuiet([front, mail, sys, win("C:\\explorer.exe", "Program Manager")], front.hwnd);
    expect(ids(plan.hide)).toEqual([mail.hwnd, sys.hwnd]);
  });

  it("from the tray, shows the topmost window that isn't a call", () => {
    const zoom = win("C:\\Zoom.exe", "Zoom Meeting");
    const figma = win("C:\\Figma.exe", "Figma");
    expect(planQuiet([zoom, figma, win("C:\\a.exe", "A")], null).front?.hwnd).toBe(figma.hwnd);
  });
});

describe("Quiet Screen", () => {
  it("hides all but the front window on every screen, and puts everything back exactly", async () => {
    const d = desk();
    expect(await toggleQuiet(d.ports, d.figma.hwnd)).toEqual({ kind: "hidden", count: 2, kept: [], missed: [] });
    expect(d.showing()).toEqual([d.figma.hwnd]);

    expect(await toggleQuiet(d.ports, d.figma.hwnd)).toEqual({ kind: "back", count: 2, missed: [] });
    expect(d.state.windows).toEqual(d.start);
    expect(d.state.quiet).toBeNull();
  });

  it("writes down what it will hide before hiding it, and hides nothing if it can't", async () => {
    const d = desk();
    d.ports.quiet.write = async () => {
      expect(d.state.windows).toEqual(d.start);
      throw new Error("disk full");
    };
    await expect(goQuiet(d.ports, d.figma.hwnd)).rejects.toThrow("disk full");
    expect(d.state.windows).toEqual(d.start);
  });

  it("names windows it couldn't hide", async () => {
    const admin = win("C:\\regedit.exe", "Registry Editor");
    const d = desk([admin]);
    d.state.stuck.add(admin.hwnd);
    expect(await goQuiet(d.ports, d.figma.hwnd)).toMatchObject({ kind: "hidden", count: 2, missed: ["Regedit"] });
  });

  it("isn't left quiet when there was nothing it could hide", async () => {
    const only = win("C:\\Figma.exe", "Figma");
    const { ports, state } = fakePorts({ windows: [only] });
    expect(await goQuiet(ports, only.hwnd)).toMatchObject({ kind: "nothing" });
    const admin = win("C:\\regedit.exe", "Registry Editor");
    state.windows.push(admin);
    state.stuck.add(admin.hwnd);
    expect(await goQuiet(ports, only.hwnd)).toMatchObject({ kind: "nothing", missed: ["Regedit"] });
    expect(state.quiet).toBeNull();
  });

  it("leaves alone windows that were closed, or reopened and moved, in the meantime", async () => {
    const d = desk();
    await goQuiet(d.ports, d.figma.hwnd);
    const moved = d.state.windows.find((w) => w.hwnd === d.firefox.hwnd)!;
    Object.assign(moved, { state: "normal", rect: at(700) });
    d.state.windows = d.state.windows.filter((w) => w.hwnd !== d.obsidian.hwnd);
    expect(await putBack(d.ports)).toMatchObject({ count: 0 });
    expect(moved).toMatchObject({ state: "normal", rect: at(700) });
    expect(d.state.windows.find((w) => w.hwnd === d.notepad.hwnd)?.state).toBe("minimised");
  });

  it("keeps the window now in use in front", async () => {
    const d = desk();
    await goQuiet(d.ports, d.figma.hwnd);
    const opened = win("C:\\Spotify.exe", "Spotify");
    d.state.windows.unshift(opened);
    await toggleQuiet(d.ports, opened.hwnd);
    expect(d.showing()).toEqual([opened.hwnd, d.figma.hwnd, d.firefox.hwnd, d.obsidian.hwnd]);
  });

  it("corrects a window that Windows brought back in the wrong place", async () => {
    const d = desk();
    await goQuiet(d.ports, d.figma.hwnd);
    d.state.windows.find((w) => w.hwnd === d.firefox.hwnd)!.rect = at(5);
    await putBack(d.ports);
    expect(d.state.windows.find((w) => w.hwnd === d.firefox.hwnd)?.rect).toEqual(d.firefox.rect);
  });
});

describe("after a crash", () => {
  it("finds what was left hidden, and can put it back", async () => {
    const d = desk();
    await goQuiet(d.ports, d.figma.hwnd);
    expect(await leftHidden(d.ports)).toBe(2);
    await putBack(d.ports);
    expect(d.state.windows).toEqual(d.start);
  });

  it("forgets the record when the PC restarted, even if a handle is reused", async () => {
    const d = desk();
    await goQuiet(d.ports, d.figma.hwnd);
    d.state.windows = [win("C:\\other.exe", "Other", at(0), { hwnd: d.firefox.hwnd, pid: 99, state: "minimised" })];
    expect(await leftHidden(d.ports)).toBe(0);
    expect(d.state.quiet).toBeNull();
  });

  it("clears a damaged record so the shortcut still works", async () => {
    const d = desk();
    d.state.quiet = "{oops";
    expect(await toggleQuiet(d.ports, d.figma.hwnd)).toMatchObject({ kind: "hidden", count: 2 });
  });
});

describe("saving and restoring while quiet", () => {
  it("saves the windows as they were before", async () => {
    const d = desk();
    const normal = await saveContext(d.ports, settings, await takeSnapshot(d.ports), "a");
    await goQuiet(d.ports, d.figma.hwnd);
    const quiet = await saveContext(d.ports, settings, await takeSnapshot(d.ports), "b");
    expect(quiet.save.windows).toEqual(normal.save.windows);
  });

  it("puts everything back before restoring, so undo returns to the real layout", async () => {
    const d = desk();
    const { save } = await saveContext(d.ports, settings, await takeSnapshot(d.ports), "");
    await goQuiet(d.ports, d.figma.hwnd);
    const report = await restoreSave(d.ports, save);
    expect(d.state.quiet).toBeNull();
    await undoRestore(d.ports, report.undo);
    const place = (l: typeof d.start) => l.map(({ hwnd, rect, state }) => ({ hwnd, rect, state })).sort((a, b) => a.hwnd - b.hwnd);
    expect(place(d.state.windows)).toEqual(place(d.start));
  });
});

describe("Quiet Screen settings and retries", () => {
  it("keeps the apps the person listed, as well as the call apps", async () => {
    const d = desk();
    const figma = win("C:\\Notion.exe", "Notion");
    d.state.windows.unshift(figma);
    expect(await goQuiet(d.ports, d.figma.hwnd, "notion.exe")).toMatchObject({ kind: "hidden", kept: ["Notion"] });
    expect(d.state.windows.find((w) => w.hwnd === figma.hwnd)?.state).toBe("normal");
  });

  it("keeps a window on the record when it won't come back, and finds it again later", async () => {
    const d = desk();
    await goQuiet(d.ports, d.figma.hwnd);
    d.state.stuck.add(d.firefox.hwnd);
    expect(await putBack(d.ports)).toMatchObject({ kind: "back", count: 1, missed: ["Firefox"] });
    expect(d.state.quiet).not.toBeNull();
    expect(await leftHidden(d.ports)).toBe(1);

    d.state.stuck.clear();
    expect(await putBack(d.ports)).toMatchObject({ kind: "back", count: 1, missed: [] });
    expect(d.state.quiet).toBeNull();
    expect(d.state.windows.find((w) => w.hwnd === d.firefox.hwnd)?.state).toBe("normal");
  });
});
