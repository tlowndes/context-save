/**
 * The view of the original email behind a step, plus Archive and Delete.
 * The view itself is read-only.
 * Fetched from Bridge (BODY.PEEK, so it stays unread) every time it's opened,
 * and only ever held in memory: email bodies are never saved anywhere.
 */
import { readableEmail, type ReadableEmail } from "../core/mime";
import type { Mark } from "../core/marks";
import { ARCHIVE, TRASH } from "../core/sort";
import type { Ports } from "./ports";
import { finishStep, restoreMark } from "./steps";

const INBOX = "INBOX";

export type Clear = "archive" | "bin";

/** What Undo needs to put an archived or deleted email back. */
export interface Cleared {
  messageId: string;
  how: Clear;
  /** Its mark before, so the step and task come back too. */
  before: Mark | undefined;
}

/** The email, or null when it's no longer in the inbox. */
export async function readEmail(ports: Ports, messageId: string): Promise<ReadableEmail | null> {
  const raw = await ports.mail.message(messageId);
  return raw ? readableEmail(raw) : null;
}

/**
 * Archive or Delete (to the bin) from the email view. Either way it's dealt
 * with, so the step is finished too (its task ticked), as with Done.
 */
export async function clearEmail(ports: Ports, messageId: string, how: Clear): Promise<Cleared> {
  const n = how === "bin" ? await ports.mail.trash([messageId], INBOX) : await ports.mail.move([messageId], INBOX, ARCHIVE);
  if (n === 0) throw new Error("It's not in your inbox any more, so nothing changed.");
  return { messageId, how, before: await finishStep(ports, messageId) };
}

/** Undo: back into the inbox, and the step back on your list. */
export async function undoClear(ports: Ports, c: Cleared): Promise<void> {
  if (c.how === "bin") await ports.mail.restore([c.messageId], INBOX);
  else await ports.mail.move([c.messageId], ARCHIVE, INBOX);
  await restoreMark(ports, c.messageId, c.before);
}

/** The folder each lands in, for messages. */
export const clearedTo = (how: Clear): string => (how === "bin" ? TRASH : ARCHIVE);
