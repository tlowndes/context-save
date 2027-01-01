import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { QuietRequest, Shell } from "../platform/desktop";
import { leftHidden, putBack, toggleQuiet, type QuietResult } from "../services/quiet";

type Card = QuietResult | { kind: "offer"; count: number } | { kind: "error"; message: string };

const SHOW_MS = 4000;
const windows = (n: number) => `${n} ${n === 1 ? "window" : "windows"}`;
const list = new Intl.ListFormat("en-GB", { type: "conjunction" });

function words(card: Card): { title: string; lines: string[] } {
  switch (card.kind) {
    case "hidden":
      return {
        title: `Quiet. ${windows(card.count)} hidden.`,
        lines: [
          card.kept.length ? `Still showing: ${list.format(card.kept)}.` : "",
          card.missed.length ? `Couldn't hide ${list.format(card.missed)}.` : "",
          "Notifications can still pop up.",
        ],
      };
    case "nothing":
      return {
        title: card.missed.length ? "Nothing was hidden" : "Nothing to hide",
        lines: [
          card.missed.length ? `Couldn't hide ${list.format(card.missed)}.` : "",
          card.kept.length ? `Still showing: ${list.format(card.kept)}.` : "",
          "Notifications can still pop up.",
        ],
      };
    case "back":
      return {
        title: card.count ? `${windows(card.count)} back` : "Nothing left to put back",
        lines: [card.missed.length ? `Couldn't bring back ${list.format(card.missed)}. Look on the taskbar.` : ""],
      };
    case "offer":
      return { title: `${windows(card.count)} still hidden`, lines: ["Context Save closed while your screen was quiet."] };
    case "error":
      return { title: "Quiet Screen hit a problem", lines: [card.message] };
  }
}

/** Lives in its own hidden window, and does Quiet Screen's work as well as showing the card. */
export function QuietCard({ shell }: { shell: Shell }) {
  const [card, setCard] = useState<Card | null>(null);
  const busy = useRef<Promise<unknown> | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const box = useRef<HTMLElement>(null);

  const hide = useCallback(() => {
    window.clearTimeout(timer.current);
    void shell.hideCard();
  }, [shell]);

  const hideSoon = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(hide, SHOW_MS);
  }, [hide]);

  /** One thing at a time: a second press while windows are moving is ignored. */
  const run = useCallback(async (work: () => Promise<Card | null>) => {
    if (busy.current) return;
    const job = work().catch((e): Card => ({ kind: "error", message: e instanceof Error ? e.message : String(e) }));
    busy.current = job;
    const next = await job;
    busy.current = null;
    if (next) setCard(next);
  }, []);

  useEffect(() => {
    const onRequest = async (req: QuietRequest) => {
      if (req.action === "toggle") {
        const extra = (await shell.getSettings()).quietKeep;
        return run(() => toggleQuiet(shell.ports, req.front, extra));
      }
      await busy.current;
      await putBack(shell.ports).catch(() => undefined);
      await shell.exit();
    };
    const off = shell.onQuiet((req) => void onRequest(req));
    // A record left from last time means the app ended while the screen was quiet.
    void run(async () => {
      const count = await leftHidden(shell.ports);
      return count ? { kind: "offer", count } : null;
    });
    return () => void off.then((f) => f());
  }, [run, shell]);

  // Show the card only once its words are in place, so an old one never flashes up.
  useLayoutEffect(() => {
    if (!card || !box.current) return;
    void shell.showCard(box.current.offsetHeight);
    window.clearTimeout(timer.current);
    if (card.kind !== "offer") hideSoon();
  }, [card, hideSoon, shell]);

  if (!card) return null;
  const { title, lines } = words(card);
  const offer = card.kind === "offer";
  return (
    <main
      className="card"
      ref={box}
      role="status"
      onMouseEnter={() => window.clearTimeout(timer.current)}
      onMouseLeave={() => !offer && hideSoon()}
    >
      <h1>{title}</h1>
      {lines.filter(Boolean).map((l) => (
        <p className="lead" key={l}>{l}</p>
      ))}
      {offer && (
        <div className="actions">
          <span className="spacer" />
          <button className="btn" onClick={() => void shell.ports.quiet.clear().then(hide)}>Leave them</button>
          <button className="btn primary" onClick={() => void run(() => putBack(shell.ports))}>Put them back</button>
        </div>
      )}
    </main>
  );
}
