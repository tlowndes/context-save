import { describe, expect, it } from "vitest";
import type { RawMessage } from "../../src/core/headers";
import type { Ports } from "../../src/services/ports";
import { alwaysMove, forgetRule, archiveGroup, binGroup, checkSort, guessFolders, leaveSender, moveGroup, undoMove, unsubscribeGroup } from "../../src/services/sort";
import { daysAgo, fakePorts, fromSam, ME, raw, settings } from "../fakes";

const news = (n: number, days = 1) =>
  raw({ From: "Design Weekly <hello@designweekly.com>", To: ME, Subject: `Issue ${n}`, "Message-ID": `<dw${n}@x>`, "List-Unsubscribe": "<mailto:u@x>" }, daysAgo(days));
const figma = () => raw({ From: "Figma <updates@figma.com>", To: ME, Subject: "Config", "Message-ID": "<fig@x>" }, daysAgo(1));

/** Fake Bridge with real folders that moves actually change. */
function setup(inbox: RawMessage[], filed: Record<string, RawMessage[]> = {}, opts: { generate?: string; sent?: RawMessage[] } = {}) {
  const boxes: Record<string, RawMessage[]> = { INBOX: inbox, "Folders/Newsletters": [], Archive: [], ...filed };
  const idOf = (r: RawMessage) => /Message-ID: (.*)/.exec(r.headers)?.[1]?.trim() ?? "";
  const ports = fakePorts({ inbox: [], sent: [] });
  const calls: string[] = [];
  const shift = (ids: string[], from: string, to: string) => {
    calls.push(`${from}→${to}:${ids.length}`);
    let n = 0;
    for (const id of ids) {
      const i = (boxes[from] ??= []).findIndex((r) => idOf(r) === id);
      if (i >= 0) ((boxes[to] ??= []).push(...boxes[from].splice(i, 1)), n++);
    }
    return n;
  };
  ports.mail = {
    fetch: async () => ({ inbox: [...boxes.INBOX], sent: opts.sent ?? [] }),
    message: async () => null,
    folders: async () => ["INBOX", "Sent", "Trash", ...Object.keys(boxes).filter((b) => b !== "INBOX"), "Labels/Work"],
    fetchFolder: async (f) => [...(boxes[f] ?? [])],
    move: async (ids, from, to) => shift(ids, from, to),
    trash: async (ids, from) => shift(ids, from, "Trash"),
    restore: async (ids, to) => shift(ids, "Trash", to),
  };
  ports.model = { status: async () => ({ state: "ready" }), download: async () => undefined, generate: async () => (calls.push("model"), opts.generate ?? "none") };
  return { ports: ports as Ports, boxes, calls };
}

describe("checkSort", () => {
  it("suggests from where you've filed them before, and marks people waiting on you", async () => {
    const { ports } = setup([news(3), news(4), fromSam(2), figma()], { "Folders/Newsletters": [news(1, 20)] });
    const v = await checkSort(ports, settings());
    expect(v.folders).toEqual(["Folders/Newsletters", "Archive"]);
    expect(v.groups.map((g) => [g.sender, g.waiting])).toEqual([["hello@designweekly.com", false], ["updates@figma.com", false], ["sam@example.com", true]]);
    expect(v.groups[0].suggestion).toMatchObject({ folder: "Folders/Newsletters", reason: "sender" });
  });

  it("leaves out folders on Never sort into", async () => {
    const { ports } = setup([news(3), news(4)], { "Folders/Newsletters": [news(1, 20)] });
    const v = await checkSort(ports, settings({ skipFolders: "Newsletters" }));
    expect(v.folders).toEqual(["Archive"]);
    expect(v.groups[0].suggestion).toBeNull();
  });

  it("does nothing when there are no folders to sort into", async () => {
    const { ports } = setup([news(3)]);
    ports.mail.folders = async () => ["INBOX", "Sent"];
    expect((await checkSort(ports, settings())).groups).toEqual([]);
  });

  it("moves a whole conversation together, marked when someone's waiting on you", async () => {
    // Amy wrote, you replied, then she wrote again. Moving only her first email
    // would leave the conversation in Proton's inbox, so both go on one card.
    const amy = (n: number, days: number, extra: Record<string, string> = {}) =>
      raw({ From: "Amy <amy@gist.co.uk>", To: ME, Subject: "Re: Content Creator", "Message-ID": `<amy${n}@x>`, ...extra }, daysAgo(days));
    const first = amy(1, 3);
    const reply = raw({ From: ME, To: "amy@gist.co.uk", Subject: "Re: Content Creator", "Message-ID": "<me1@x>", "In-Reply-To": "<amy1@x>", References: "<amy1@x>" }, daysAgo(2));
    const again = amy(2, 1, { "In-Reply-To": "<me1@x>", References: "<amy1@x> <me1@x>" });
    const { ports, boxes } = setup([first, again, news(3)], {}, { sent: [reply] });
    const v = await checkSort(ports, settings());
    const amyCard = v.groups.find((g) => g.sender === "amy@gist.co.uk")!;
    expect(amyCard).toMatchObject({ waiting: true, messageIds: ["<amy2@x>", "<amy1@x>"] });
    expect(v.kept).toBe(0);
    await moveGroup(ports, amyCard, "Archive");
    expect(boxes.INBOX).toHaveLength(1);
  });

  it("goes under whoever wrote last when a conversation has several people", async () => {
    const a = raw({ From: "Jane <jane@ws.co.uk>", To: ME, Subject: "Carl", "Message-ID": "<j1@x>" }, daysAgo(2));
    const b = raw({ From: "Marketing <marketing@ws.co.uk>", To: ME, Subject: "Re: Carl", "Message-ID": "<k1@x>", References: "<j1@x>" }, daysAgo(1));
    const { ports } = setup([a, b]);
    const v = await checkSort(ports, settings());
    expect(v.groups.map((g) => [g.sender, g.messageIds])).toEqual([["marketing@ws.co.uk", ["<k1@x>", "<j1@x>"]]]);
  });

  it("never moves someone waiting on you by itself, even once trusted", async () => {
    const { ports, boxes } = setup([fromSam(2)]);
    for (const n of [1, 2, 3]) {
      const v = await checkSort(ports, settings());
      await moveGroup(ports, v.groups[0], "Archive");
      boxes.INBOX.push(fromSam(2 + n));
    }
    const v = await checkSort(ports, settings());
    expect(v.autoMoved).toBe(0);
    expect(v.groups[0]).toMatchObject({ sender: "sam@example.com", waiting: true, streak: 3 });
  });

  it("leaves out conversations you said you're avoiding", async () => {
    const { ports } = setup([fromSam(5), news(3)]);
    await ports.store.write("marks.json", JSON.stringify({ "<sam-5@example.com>": { kind: "avoiding", at: daysAgo(1).toISOString(), from: "Sam", subject: "x" } }));
    const v = await checkSort(ports, settings());
    expect(v.groups.map((g) => g.sender)).toEqual(["hello@designweekly.com"]);
    expect(v.kept).toBe(1);
  });

  it("still offers a conversation you've fully answered", async () => {
    const first = raw({ From: "Amy <amy@gist.co.uk>", To: ME, Subject: "Hi", "Message-ID": "<amy1@x>" }, daysAgo(3));
    const reply = raw({ From: ME, To: "amy@gist.co.uk", Subject: "Re: Hi", "Message-ID": "<me1@x>", "In-Reply-To": "<amy1@x>", References: "<amy1@x>" }, daysAgo(2));
    const { ports } = setup([first], {}, { sent: [reply] });
    const v = await checkSort(ports, settings());
    expect(v.groups.map((g) => g.sender)).toEqual(["amy@gist.co.uk"]);
    expect(v.kept).toBe(0);
  });

  it("leaves out Never show senders", async () => {
    const { ports } = setup([news(3), figma()]);
    expect((await checkSort(ports, settings({ skip: "figma.com" }))).groups.map((g) => g.sender)).toEqual(["hello@designweekly.com"]);
  });
});

describe("moving", () => {
  it("moves with one tap, undoes, and moves by itself after 3 in a row", async () => {
    const { ports, boxes } = setup([news(1)]);
    const go = async (n: number) => {
      boxes.INBOX.push(news(n));
      const v = await checkSort(ports, settings());
      return v;
    };
    let v = await checkSort(ports, settings());
    const m = await moveGroup(ports, v.groups[0], "Folders/Newsletters");
    expect(boxes["Folders/Newsletters"]).toHaveLength(1);

    await undoMove(ports, m);
    expect(boxes.INBOX).toHaveLength(1);
    expect((await checkSort(ports, settings())).moved).toHaveLength(0);

    for (const n of [2, 3, 4]) {
      v = await go(n);
      expect(v.autoMoved).toBe(0);
      await moveGroup(ports, v.groups[0], "Folders/Newsletters");
    }
    v = await go(5);
    expect(v.autoMoved).toBe(1);
    expect(v.groups).toHaveLength(0);
    expect(v.moved[0]).toMatchObject({ sender: "hello@designweekly.com", to: "Folders/Newsletters", auto: true });
    expect(boxes.INBOX).toHaveLength(0);

    // Not when auto-move is off.
    boxes.INBOX.push(news(6));
    expect((await checkSort(ports, settings({ autoSort: false }))).groups).toHaveLength(1);
  });

  it("Leave in inbox hides a sender", async () => {
    const { ports } = setup([news(1), figma()]);
    await leaveSender(ports, "updates@figma.com");
    expect((await checkSort(ports, settings())).groups.map((g) => g.sender)).toEqual(["hello@designweekly.com"]);
  });
});

describe("archive, delete and unsubscribe", () => {
  it("archives a sender without counting towards trusting them, with Undo", async () => {
    const { ports, boxes } = setup([news(1), news(2)]);
    const v = await checkSort(ports, settings());
    const m = await archiveGroup(ports, v.groups[0]);
    expect(boxes.Archive).toHaveLength(2);
    expect(boxes.INBOX).toHaveLength(0);
    const after = await checkSort(ports, settings());
    expect(after.moved[0]).toMatchObject({ to: "Archive", auto: false });
    await undoMove(ports, m);
    expect(boxes.INBOX).toHaveLength(2);
    // Three archives never make a sender trusted.
    for (const n of [3, 4, 5]) {
      boxes.INBOX.push(news(n));
      await archiveGroup(ports, (await checkSort(ports, settings())).groups[0]);
    }
    boxes.INBOX.push(news(6));
    expect((await checkSort(ports, settings())).autoMoved).toBe(0);
  });

  it("deletes to the bin, never for good, and Undo takes it back out", async () => {
    const { ports, boxes, calls } = setup([news(1), figma()]);
    const v = await checkSort(ports, settings());
    const m = await binGroup(ports, v.groups.find((g) => g.sender === "updates@figma.com")!);
    expect(calls).toContain("INBOX→Trash:1");
    expect(boxes.Trash).toHaveLength(1);
    expect((await checkSort(ports, settings())).moved[0]).toMatchObject({ to: "Trash", name: "Figma" });
    await undoMove(ports, m);
    expect(calls).toContain("Trash→INBOX:1");
    expect(boxes.INBOX).toHaveLength(2);
  });

  it("says so when there's nothing left to delete", async () => {
    const { ports, boxes } = setup([figma()]);
    const v = await checkSort(ports, settings());
    boxes.INBOX.length = 0;
    await expect(binGroup(ports, v.groups[0])).rejects.toThrow(/Nothing deleted/);
  });

  it("opens the sender's own unsubscribe link, web first", async () => {
    const web = raw({ From: "Design Weekly <hello@designweekly.com>", To: ME, Subject: "Issue 9", "Message-ID": "<dw9@x>", "List-Unsubscribe": "<mailto:u@x>, <https://designweekly.com/u?t=1>" }, daysAgo(1));
    const { ports } = setup([news(1, 3), web, figma()]);
    const v = await checkSort(ports, settings());
    const dw = v.groups.find((g) => g.sender === "hello@designweekly.com")!;
    expect(dw.unsubscribe).toEqual({ web: "https://designweekly.com/u?t=1", mail: "mailto:u@x" });
    expect(await unsubscribeGroup(ports, dw)).toBe("web");
    expect((ports as unknown as { links: { opened: string[] } }).links.opened).toEqual(["https://designweekly.com/u?t=1"]);

    const fig = v.groups.find((g) => g.sender === "updates@figma.com")!;
    expect(fig.unsubscribe).toBeNull();
    await expect(unsubscribeGroup(ports, fig)).rejects.toThrow(/doesn't give an unsubscribe link/);
  });
});

describe("guessFolders", () => {
  it("asks the built-in model once per sender with no history", async () => {
    const { ports, calls } = setup([figma()], {}, { generate: "Newsletters" });
    let v = await guessFolders(ports, await checkSort(ports, settings()));
    expect(v.groups[0].suggestion).toMatchObject({ folder: "Folders/Newsletters", reason: "model" });
    v = await guessFolders(ports, await checkSort(ports, settings()));
    expect(v.groups[0].suggestion?.reason).toBe("model");
    expect(calls.filter((c) => c === "model")).toHaveLength(1);
  });
});

describe("rules", () => {
  it("Always moves now, lists the rule, moves the next one by itself, and Stop takes it away", async () => {
    const { ports, boxes } = setup([news(1)]);
    let v = await checkSort(ports, settings());
    expect(v.rules).toEqual([]);
    await alwaysMove(ports, v.groups[0], "Folders/Newsletters");
    expect(boxes["Folders/Newsletters"]).toHaveLength(1);

    boxes.INBOX.push(news(2));
    v = await checkSort(ports, settings());
    expect(v.autoMoved).toBe(1);
    expect(v.rules).toEqual([{ sender: "hello@designweekly.com", name: "Design Weekly", folder: "Folders/Newsletters" }]);

    await forgetRule(ports, "hello@designweekly.com");
    boxes.INBOX.push(news(3));
    v = await checkSort(ports, settings());
    expect(v.autoMoved).toBe(0);
    expect(v.rules).toEqual([]);
    expect(v.groups).toHaveLength(1);
  });

  it("lists senders trusted the slow way too", async () => {
    const { ports, boxes } = setup([news(1)]);
    for (const n of [2, 3, 4]) {
      const v = await checkSort(ports, settings());
      await moveGroup(ports, v.groups[0], "Folders/Newsletters");
      boxes.INBOX.push(news(n));
    }
    const v = await checkSort(ports, settings());
    expect(v.rules.map((r) => r.folder)).toEqual(["Folders/Newsletters"]);
  });
});
