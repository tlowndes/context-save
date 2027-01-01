import { useCallback, useEffect, useState } from "react";
import { label, TRUST_AFTER, type Moved, type Rule, type SortGroup, type Suggestion } from "../core/sort";
import type { Shell } from "../platform/desktop";
import { alwaysMove, archiveGroup, binGroup, checkSort, forgetRule, restoreRule, guessFolders, leaveSender, moveGroup, undoMove, unleaveSender, unsubscribeGroup, type SortView } from "../services/sort";

type Status = { kind: "loading" } | { kind: "ready"; view: SortView } | { kind: "error"; message: string };

/** Groups shown at once. */
const MAX = 6;

type Act = "archive" | "bin" | "unsubscribe";

const count = (n: number) => (n === 1 ? "1 email" : `${n} emails`);

/** The confirm line for each action: what happens, and the button that does it. */
function ask(what: Act, g: SortGroup): { question: string; yes: string } {
  const n = g.messageIds.length;
  switch (what) {
    case "archive":
      return { question: `Archive ${count(n)} from ${g.name}?`, yes: "Archive" };
    case "bin":
      return { question: `Delete ${count(n)} from ${g.name}? ${n === 1 ? "It goes" : "They go"} to Proton's bin, so Undo can still bring ${n === 1 ? "it" : "them"} back.`, yes: "Delete" };
    case "unsubscribe":
      return g.unsubscribe?.web
        ? { question: `Open ${g.name}'s unsubscribe page in your browser? You finish it there.`, yes: "Open it" }
        : { question: `Open an unsubscribe email to ${g.name} in your mail app? Nothing sends until you press Send there.`, yes: "Open it" };
  }
}

interface Props {
  shell: Shell;
  /** Tells the panel what can be undone from its footer. */
  onUndoable(text: string, undo: () => Promise<void>): void;
  /** Bumped by the panel to ask for a fresh check (e.g. after an Undo). */
  refreshKey: number;
  onCount(n: number): void;
}

function why(s: Suggestion, streak: number): string {
  switch (s.reason) {
    case "trusted":
      return "Moves by itself";
    case "sender":
      return s.seen > 0 ? `You've filed ${s.seen} of theirs there` : `Your pick last time · ${streak} of ${TRUST_AFTER} to trust`;
    case "domain":
      return `Others from their company are there`;
    case "model":
      return "Built-in model's guess";
  }
}

export function SortScreen({ shell, onUndoable, refreshKey, onCount }: Props) {
  const [status, setStatus] = useState<Status>({ kind: "loading" });
  const [pick, setPick] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  /** The action waiting for a yes, one card at a time. */
  const [confirm, setConfirm] = useState<{ sender: string; what: Act } | null>(null);
  const [unsubbed, setUnsubbed] = useState<Record<string, "web" | "mail">>({});

  const refresh = useCallback(async () => {
    setStatus((s) => (s.kind === "ready" ? s : { kind: "loading" }));
    try {
      const settings = await shell.getSettings();
      let view = await checkSort(shell.ports, settings);
      setStatus({ kind: "ready", view });
      onCount(view.groups.length);
      if (view.autoMoved > 0) {
        const latest = view.moved.find((m) => m.auto)?.at;
        const moved = view.moved.filter((m) => m.auto && m.at === latest);
        onUndoable(`Moved ${view.autoMoved} from trusted senders.`, async () => {
          for (const m of moved) await undoMove(shell.ports, m);
        });
      }
      // Then ask the built-in model about senders with no history, if it's there.
      view = await guessFolders(shell.ports, view);
      setStatus({ kind: "ready", view });
    } catch (e) {
      setStatus({ kind: "error", message: e instanceof Error ? e.message : String(e) });
    }
  }, [shell, onUndoable, onCount]);

  useEffect(() => void refresh(), [refresh, refreshKey]);

  const move = async (g: SortGroup, folder: string) => {
    setBusy(g.sender);
    try {
      const m = await moveGroup(shell.ports, g, folder);
      onUndoable(`Moved ${g.messageIds.length} to ${label(folder)}.`, () => undoMove(shell.ports, m));
      await refresh();
    } catch (e) {
      setStatus({ kind: "error", message: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };

  const always = async (g: SortGroup, folder: string) => {
    setBusy(g.sender);
    try {
      const m = await alwaysMove(shell.ports, g, folder);
      onUndoable(`${g.name} now always moves to ${label(folder)}.`, async () => {
        await undoMove(shell.ports, m);
        await forgetRule(shell.ports, g.sender);
      });
      await refresh();
    } catch (e) {
      setStatus({ kind: "error", message: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };

  const stop = async (r: Rule) => {
    await forgetRule(shell.ports, r.sender);
    onUndoable(`${r.name} won't move by itself any more.`, () => restoreRule(shell.ports, r));
    await refresh();
  };

  /** Runs an action once it's been confirmed. Archive and Delete get an Undo; Unsubscribe happens in your browser. */
  const confirmed = async (g: SortGroup, what: Act) => {
    setConfirm(null);
    setBusy(g.sender);
    try {
      if (what === "unsubscribe") {
        const kind = await unsubscribeGroup(shell.ports, g);
        setUnsubbed((u) => ({ ...u, [g.sender]: kind }));
        return;
      }
      const m = what === "bin" ? await binGroup(shell.ports, g) : await archiveGroup(shell.ports, g);
      onUndoable(`${what === "bin" ? "Deleted" : "Archived"} ${count(g.messageIds.length)} from ${g.name}.`, () => undoMove(shell.ports, m));
      await refresh();
    } catch (e) {
      setStatus({ kind: "error", message: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };

  const leave = async (g: SortGroup) => {
    await leaveSender(shell.ports, g.sender);
    onUndoable(`${g.name} stays in your inbox.`, () => unleaveSender(shell.ports, g.sender));
    await refresh();
  };

  const undo = async (m: Moved) => {
    await undoMove(shell.ports, m);
    await refresh();
  };

  const view = status.kind === "ready" ? status.view : null;
  const groups = view?.groups.slice(0, MAX) ?? [];

  return (
    <div className="list" aria-live="polite">
      {status.kind === "loading" && <div className="notice">Looking through your folders…</div>}
      {status.kind === "error" && (
        <div className="notice warn">
          {status.message} <button className="link" onClick={() => void refresh()}>Try again</button>
        </div>
      )}
      {view && view.folders.length === 0 && <div className="notice">No folders yet. Make some in Proton Mail and they'll show up here.</div>}
      {view && view.folders.length > 0 && groups.length === 0 && <div className="notice">{emptyNote(view.kept)}</div>}

      {view &&
        groups.map((g, i) => {
          const chosen = pick[g.sender] ?? g.suggestion?.folder ?? "";
          return (
            <article key={g.sender} className={`card sort${i === 0 ? " first" : ""}`} aria-busy={busy === g.sender}>
              <div className="row">
                <span className="who">{g.name}</span>
                <span className="meta">{g.messageIds.length === 1 ? "1 EMAIL" : `${g.messageIds.length} EMAILS`}</span>
              </div>
              {g.waiting && <div className="why waiting">Waiting on a reply from you · only moves when you tap Move</div>}
              <div className="subject">
                {g.subjects[0]}
                {g.messageIds.length > 1 && g.subjects.length > 1 ? <span className="muted"> · {g.subjects[1]}</span> : null}
              </div>
              {g.suggestion && !pick[g.sender] && (
                <div className="why">
                  <span className="to">→ {label(g.suggestion.folder)}</span> <span className="muted">{why(g.suggestion, g.streak)}</span>
                </div>
              )}
              <div className="row gap">
                <select className="field plain pick" aria-label={`Folder for ${g.name}`} value={chosen} onChange={(e) => setPick({ ...pick, [g.sender]: e.target.value })}>
                  {!chosen && <option value="">Choose a folder…</option>}
                  {view.folders.map((f) => (
                    <option key={f} value={f}>{label(f)}</option>
                  ))}
                </select>
                <button className={`btn${i === 0 ? " primary" : ""}`} disabled={!chosen || busy !== null} onClick={() => void move(g, chosen)}>
                  Move
                </button>
                {g.suggestion?.reason !== "trusted" && (
                  <button className="btn" title="Move now, and from now on move their mail by itself" disabled={!chosen || busy !== null} onClick={() => void always(g, chosen)}>
                    Always
                  </button>
                )}
                <button className="btn" disabled={busy !== null} onClick={() => void leave(g)}>Leave</button>
              </div>
              {confirm?.sender === g.sender ? (
                <div className="confirm" role="group" aria-label="Are you sure?">
                  <span>{ask(confirm.what, g).question}</span>
                  <div className="row gap">
                    <button className={`btn${confirm.what === "bin" ? " danger" : " primary"}`} autoFocus disabled={busy !== null} onClick={() => void confirmed(g, confirm.what)}>
                      {ask(confirm.what, g).yes}
                    </button>
                    <button className="btn" onClick={() => setConfirm(null)}>Cancel</button>
                  </div>
                </div>
              ) : (
                <div className="row more-actions">
                  <button className="link" disabled={busy !== null} onClick={() => setConfirm({ sender: g.sender, what: "archive" })}>Archive</button>
                  <button className="link" disabled={busy !== null} onClick={() => setConfirm({ sender: g.sender, what: "bin" })}>Delete</button>
                  {g.unsubscribe && (
                    <button className="link" disabled={busy !== null} onClick={() => setConfirm({ sender: g.sender, what: "unsubscribe" })}>Unsubscribe</button>
                  )}
                </div>
              )}
              {unsubbed[g.sender] && (
                <div className="why muted" role="status">
                  {unsubbed[g.sender] === "web" ? "Opened their unsubscribe page in your browser." : "Opened an unsubscribe email in your mail app."} Finish there, then delete or archive what's left.
                </div>
              )}
            </article>
          );
        })}
      {view && view.groups.length > MAX && <div className="meta more">+{view.groups.length - MAX} more senders after these</div>}

      {view && view.rules.length > 0 && (
        <section className="avoiding tear">
          <span className="meta">Moves by itself</span>
          <ul className="moved">
            {view.rules.map((r) => (
              <li key={r.sender}>
                <span>
                  <span className="who" title={r.sender}>{r.name}</span> <span className="muted">→ {label(r.folder)}</span>
                </span>
                <button className="link" onClick={() => void stop(r)}>Stop</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {view && view.moved.length > 0 && (
        <section className="avoiding tear">
          <span className="meta">Moved today</span>
          <ul className="moved">
            {view.moved.map((m) => (
              <li key={`${m.sender}-${m.at}`}>
                <span>
                  <span className="who">{m.name}</span> <span className="muted">→ {label(m.to)}{m.auto ? " · by itself" : ""}</span>
                </span>
                <button className="link" onClick={() => void undo(m)}>Undo</button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** Why the Sort tab is empty when Proton's inbox isn't. */
export function emptyNote(kept: number): string {
  if (kept === 0) return "Nothing to sort.";
  const n = kept === 1 ? "1 conversation stays" : `${kept} conversations stay`;
  return `Nothing to sort. ${n} put because you're avoiding it or the sender is on Never show.`;
}
