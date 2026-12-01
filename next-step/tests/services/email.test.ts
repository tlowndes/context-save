import { describe, expect, it } from "vitest";
import { clearEmail, readEmail, undoClear } from "../../src/services/email";
import { loadMarks } from "../../src/services/inbox";
import { fakePorts } from "../fakes";

const RAW = "From: \"Sam Patel\" <sam@example.com>\r\nSubject: Saturday?\r\nContent-Type: text/plain\r\n\r\nAre you in or out?\r\n";

describe("readEmail", () => {
  it("fetches the email fresh each time and saves nothing", async () => {
    const ports = fakePorts({ inbox: [], sent: [] });
    const asked: string[] = [];
    ports.mail.message = async (id) => (asked.push(id), RAW);
    ports.mail.move = async () => Promise.reject(new Error("must not move"));
    const first = await readEmail(ports, "<sam@example.com>");
    await readEmail(ports, "<sam@example.com>");
    expect(first).toMatchObject({ fromName: "Sam Patel", subject: "Saturday?", body: "Are you in or out?" });
    expect(asked).toEqual(["<sam@example.com>", "<sam@example.com>"]);
    expect(ports.files.size).toBe(0);
    expect(ports.note.text).toBeNull();
  });

  it("is null when the email has gone", async () => {
    const ports = fakePorts({ inbox: [], sent: [] });
    expect(await readEmail(ports, "<gone@x>")).toBeNull();
  });
});

describe("clearEmail", () => {
  const setup = () => {
    const ports = fakePorts({ inbox: [], sent: [] });
    const calls: string[] = [];
    ports.mail.trash = async (ids, from) => (calls.push(`${from}→Trash:${ids.join()}`), 1);
    ports.mail.restore = async (ids, to) => (calls.push(`Trash→${to}:${ids.join()}`), 1);
    ports.mail.move = async (ids, from, to) => (calls.push(`${from}→${to}:${ids.join()}`), 1);
    ports.files.set("marks.json", JSON.stringify({ "<sam@x>": { kind: "avoiding", at: "2026-11-19T10:00:00Z", from: "Sam", subject: "Saturday?" } }));
    return { ports, calls };
  };

  it("deletes to the bin, finishes the step, and Undo puts both back", async () => {
    const { ports, calls } = setup();
    const c = await clearEmail(ports, "<sam@x>", "bin");
    expect(calls).toEqual(["INBOX→Trash:<sam@x>"]);
    expect((await loadMarks(ports))["<sam@x>"].kind).toBe("snoozed");
    await undoClear(ports, c);
    expect(calls[1]).toBe("Trash→INBOX:<sam@x>");
    expect((await loadMarks(ports))["<sam@x>"].kind).toBe("avoiding");
  });

  it("archives, and Undo brings it back from Archive", async () => {
    const { ports, calls } = setup();
    await undoClear(ports, await clearEmail(ports, "<sam@x>", "archive"));
    expect(calls).toEqual(["INBOX→Archive:<sam@x>", "Archive→INBOX:<sam@x>"]);
  });

  it("changes nothing when the email has already gone", async () => {
    const { ports } = setup();
    ports.mail.trash = async () => 0;
    await expect(clearEmail(ports, "<sam@x>", "bin")).rejects.toThrow(/not in your inbox/);
    expect((await loadMarks(ports))["<sam@x>"].kind).toBe("avoiding");
  });
});
