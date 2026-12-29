import {
  CANCELLABLE_TURN_PHASES,
  type CommandId,
  type ConversationMessage,
  type ConversationSession,
  type InteractionActionKind,
  type InteractionSummary,
  type ObjectId,
  type TalkCommandOutcome,
  TERMINAL_TURN_PHASES,
  type TurnPhase,
  VOICE_DISCLOSURES,
} from "@clockgrove/client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Portrait } from "../portrait.js";
import { refusalText } from "../refusals.js";
import type { ActivationSummary, SceneSession } from "../scene-api.js";
import { useSelectionQuery } from "../scene-queries.js";
import { useEntityRail } from "../scene-state.js";
import { whyOpener } from "../why.js";
import { ConversationOffers } from "./offers.js";
import { settledResult, type TurnResult, turnStateLabel } from "./turn-state.js";

const RAIL_ACTIONS = [
  ["talk", "Talk"],
  ["observe", "Observe"],
  ["remember", "Remember"],
  ["why", "Why?"],
] as const;

const LEAF = "M5 19C5 9 11 5 19 5c0 9-4 14-12 14M5 19l7-7";

function displayName(label: string): string {
  const segment = label.split(".").pop() || label;
  return segment.charAt(0).toUpperCase() + segment.slice(1);
}

function worldTime(createdAt: string): string {
  return new Date(createdAt).toISOString().slice(11, 16);
}

const UNTITLED = "Untitled conversation";

interface Transcript {
  readonly messages: readonly ConversationMessage[];
  readonly next: number | null | undefined;
  readonly pending: readonly ConversationMessage[];
}

// An opening or paginated read may already include some or all of a late receipt.
function reconcile(
  messages: readonly ConversationMessage[],
  next: Transcript["next"],
  pending: readonly ConversationMessage[],
): Transcript {
  if (next !== null || !pending.length) return { messages, next, pending };
  const loaded = new Set(messages.map((message) => message.messageId));
  return {
    messages: [...messages, ...pending.filter((message) => !loaded.has(message.messageId))],
    next,
    pending: [],
  };
}

const opening: Transcript = { messages: [], next: undefined, pending: [] };

interface TrackedTurn {
  readonly sessionId: string;
  readonly messageId?: string;
}

function sessionLabel(session: ConversationSession): string {
  return `${session.title || UNTITLED}${session.state === "archived" ? " (archived)" : ""}`;
}

/** Durable private sessions with one actor; everything shown is read back from the server. */
export function ConversationPanel({
  session,
  actorId,
  summary,
  onAction,
}: {
  readonly session: SceneSession;
  readonly actorId: ObjectId;
  /** When given, the rail's Talk / Observe / Remember / Why? grid is drawn from its actions. */
  readonly summary?: InteractionSummary | undefined;
  readonly onAction?: (kind: InteractionActionKind, opener: HTMLElement) => void;
}) {
  const selected = useSelectionQuery(session).value;
  const name = displayName(
    selected?.objectId === actorId ? selected.entity.presentation.label : actorId,
  );
  const input = useRef<HTMLInputElement>(null);
  const [outcomes, setOutcomes] = useState<Readonly<Record<string, TalkCommandOutcome>>>({});
  const [lastCommand, setLastCommand] = useState<string>();
  const publicAction = selected?.objectId === actorId ? selected.history.actions[0] : undefined;
  const statusLine =
    publicAction === undefined
      ? `${name} has done nothing public lately`
      : `Last public action: ${publicAction.type.replaceAll(/[._]/g, " ")}`;
  const closeRail = useEntityRail((rail) => rail.toggle);
  const [sessions, setSessions] = useState<readonly ConversationSession[]>([]);
  const [selectedId, setSelectedId] = useState<string>();
  // The chosen conversation and a creation in flight, read by a send before the next render.
  const chosen = useRef<string>(undefined);
  const applyToChosen = useCallback((sessionId: string, apply: () => void) => {
    if (chosen.current === sessionId) apply();
  }, []);
  const creating = useRef<Promise<ConversationSession | { readonly refused: string }>>(undefined);
  const [current, setCurrent] = useState<ConversationSession>();
  // Counts the person's successful renames and (un)archives, with the count at each conversation's
  // latest one. A read of that conversation sent before it carries the older title or state, so it
  // never replaces what the change returned.
  const lifecycle = useRef<{ count: number; changed: Map<string, number> }>({
    count: 0,
    changed: new Map(),
  });
  const changedSince = useCallback(
    (seen: number, sessionId: string) => (lifecycle.current.changed.get(sessionId) ?? 0) > seen,
    [],
  );
  // The renames and (un)archives still in flight, and whether any of them overlapped another.
  const changes = useRef({ inFlight: 0, overlapped: false, succeeded: false });
  const [{ messages, next }, setTranscript] = useState(opening);
  const [draft, setDraft] = useState("");
  const [titleDraft, setTitleDraft] = useState<string>();
  const title = titleDraft ?? current?.title ?? "";
  const [refusal, setRefusal] = useState<string>();
  const [provisional, setProvisional] = useState("");
  const [phase, setPhase] = useState<string>();
  // Counts the phases the turn itself reported, so an older status read never replaces a newer one.
  const reported = useRef(0);
  const reportPhase = useCallback((value: string) => {
    reported.current += 1;
    setPhase(value);
  }, []);
  // The one turn this panel tracks, with its own conversation: the person may open another one
  // while it runs, and status and cancel always address the turn's conversation.
  const [turn, setTurn] = useState<TrackedTurn>();
  const turnId = turn?.messageId;
  // A tracked turn has not settled yet; `streaming` while this tab's Talk (or tool wait) is open.
  // Once the stream ends with the turn still running, the status read below settles it.
  const running = useRef(false);
  const streaming = useRef(false);
  // Which stream the panel follows. A cancelled turn's stream is let go at once: it ends only when
  // the turn reaches its next checkpoint, and its late answer must not settle the next turn.
  const followed = useRef(0);
  const [inFlight, setInFlight] = useState(false);
  const [recovered, setRecovered] = useState(false);
  const [result, setResult] = useState<TurnResult>();
  const [deferred, setDeferred] = useState<readonly ActivationSummary[]>([]);
  const turnState = turnStateLabel({
    phase,
    provisional: provisional !== "",
    inFlight,
    recovered,
    result,
  });
  // The actor's own turn in the open conversation (a pending activation): its state is shown from
  // its durable status, read-only, while the panel's one tracked turn stays this tab's own.
  const [actorTurn, setActorTurn] = useState<{ sessionId: string; messageId: string }>();
  const [actorPhase, setActorPhase] = useState<string>();
  const actorTurnState =
    actorTurn && actorPhase ? turnStateLabel({ phase: actorPhase }) : undefined;
  // The turn's state and controls show only under the conversation it belongs to.
  const turnHere = turn === undefined || turn.sessionId === selectedId;
  const shownTurnState = (turnHere && turnState) || actorTurnState;
  const inputIdOf = (messageId: string) =>
    messageId.endsWith(":reply") ? messageId.slice(0, -6) : messageId;
  const cancelTurn = async () => {
    const target = turn;
    if (target?.messageId === undefined) return;
    const status = await session.cancelTurn(target.sessionId, target.messageId);
    if ("refused" in status) return refuse(status);
    if (status.phase === "cancelled") {
      setResult("cancelled");
      setInFlight(false);
      // The cancelled turn settles here, whether or not its stream is still open: a message sent
      // next is a new turn of its own, not one dropped while the old stream waits to end.
      // The let-go stream's own end no longer clears its partial reply, so the cancel clears it.
      followed.current += 1;
      setProvisional("");
      streaming.current = false;
      running.current = false;
      await settled(target.sessionId, "cancelled");
    }
  };

  // The stream carries tokens and tool frames only; the durable status names every other phase.
  const statusOf = turn?.sessionId;
  const settledRef = useRef<(sessionId: string, outcome: TurnResult) => Promise<void>>(
    async () => undefined,
  );
  useEffect(() => {
    if (!inFlight || !turnId || !statusOf) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      const before = reported.current;
      const status = await session.turnStatus(statusOf, turnId);
      if (!live) return;
      if (!("refused" in status) && TERMINAL_TURN_PHASES.includes(status.phase)) {
        // The open stream settles its own turn; a turn left running after it ended settles here.
        if (!streaming.current && running.current) {
          running.current = false;
          setPhase(undefined);
          setInFlight(false);
          void settledRef.current(statusOf, settledResult(status.phase, status.outcomeCode));
          return;
        }
      } else if (before === reported.current && !("refused" in status))
        setPhase((shown) =>
          shown === "tool_using" && status.phase === "tool_waiting" ? shown : status.phase,
        );
      // Same one-second cadence as the turn and approval status reads.
      timer = setTimeout(() => void read(), 1_000);
    };
    void read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [session, inFlight, turnId, statusOf]);

  // The actor's own turn: its durable status names its phase until it settles, then the open
  // conversation is re-read for its reply.
  useEffect(() => {
    if (!actorTurn) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      const status = await session.turnStatus(actorTurn.sessionId, actorTurn.messageId);
      if (!live) return;
      if (!("refused" in status)) {
        if (TERMINAL_TURN_PHASES.includes(status.phase)) {
          setActorTurn(undefined);
          setActorPhase(undefined);
          const page = await session.readConversation(actorTurn.sessionId);
          if (!live || "refused" in page) return;
          applyToChosen(page.session.sessionId, () => {
            setTranscript(({ pending }) =>
              reconcile(page.messages, page.nextAfterSequence, pending),
            );
          });
          return;
        }
        setActorPhase(status.phase);
      }
      timer = setTimeout(() => void read(), 1_000);
    };
    void read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [session, actorTurn, applyToChosen]);

  /**
   * After a refusal, whether the durable turn is still running (an approval wait past the
   * browser's tool wait, an interrupted reply that resumes): it then stays tracked and cancellable.
   */
  const stillRunning = useCallback(
    async (sessionId: string, messageId: string | undefined) => {
      if (messageId === undefined) return undefined;
      const status = await session.turnStatus(sessionId, messageId);
      if ("refused" in status) return undefined;
      if (!TERMINAL_TURN_PHASES.includes(status.phase)) {
        setPhase(status.phase);
        return "running" as const;
      }
      return settledResult(status.phase, status.outcomeCode);
    },
    [session],
  );

  const enabledAction = (kind: InteractionActionKind) =>
    summary?.actions.some((a) => a.kind === kind && a.availability === "enabled") ?? false;
  const openWhy = (commandId: string, opener: HTMLElement) => {
    whyOpener.current = opener;
    session.explainReceipt(commandId as CommandId);
  };
  const railAction = (kind: InteractionActionKind, opener: HTMLElement) => {
    if (kind === "talk") input.current?.focus();
    else if (kind === "why" && whyCommand) openWhy(whyCommand, opener);
    else onAction?.(kind, opener);
  };

  const refuse = (value: { readonly refused: string }) => {
    setRefusal(value.refused);
  };

  const choose = useCallback((id: string | undefined) => {
    if (chosen.current === id) return;
    chosen.current = id;
    setTranscript(opening);
    setCurrent(undefined);
    setTitleDraft(undefined);
    setSelectedId(id);
  }, []);

  const reload = useCallback(async () => {
    const seen = lifecycle.current.count;
    const list = await session.listConversations(actorId);
    if ("refused" in list) return setRefusal(list.refused);
    // A change that succeeded since this read was sent re-reads the list itself.
    if (lifecycle.current.count !== seen) return;
    setSessions(list.sessions);
    // On opening, the conversation whose reply this tab left in progress comes first: a turn's
    // acceptance does not make its conversation the most recently updated.
    const wanted =
      chosen.current ?? list.sessions.find((s) => session.hasPendingTurn(s.sessionId))?.sessionId;
    choose(
      list.sessions.some((s) => s.sessionId === wanted) ? wanted : list.sessions[0]?.sessionId,
    );
  }, [session, actorId, choose]);

  useEffect(() => {
    setRefusal(undefined);
    choose(undefined);
    void reload();
  }, [reload, choose]);

  useEffect(() => {
    // A turn still running (including a send that created this conversation) stays tracked under
    // its own conversation; only a settled one is cleared.
    if (!running.current) {
      setTurn(undefined);
      setInFlight(false);
      setRecovered(false);
      setResult(undefined);
      setPhase(undefined);
    }
    setDeferred([]);
    setActorTurn(undefined);
    setActorPhase(undefined);
    if (!selectedId) return;
    let live = true;
    void session.inspectActivations(actorId).then((found) => {
      if (!live || "refused" in found) return;
      setDeferred(found.filter((a) => a.status === "deferred" && a.sessionId === selectedId));
      // A turn the actor started itself in this conversation (a pending activation, such as queued
      // research waiting for its tool) shows its durable state only: it is not this tab's turn, so
      // it takes neither Send nor Cancel turn.
      const waiting = found.find(
        (a) => a.status === "pending" && a.sessionId === selectedId && a.messageId !== undefined,
      );
      if (waiting?.messageId !== undefined)
        setActorTurn({ sessionId: selectedId, messageId: waiting.messageId });
    });
    const load = () => {
      const seen = lifecycle.current.count;
      return session.readConversation(selectedId).then((page) => {
        if (!live) return undefined;
        if ("refused" in page) {
          return applyToChosen(selectedId, () => {
            setRefusal(page.refused);
            // A failed opening leaves no page to wait for. Preserve any cursor already loaded.
            setTranscript((state) =>
              state.next === undefined ? reconcile(state.messages, null, state.pending) : state,
            );
          });
        }
        applyToChosen(page.session.sessionId, () => {
          if (!changedSince(seen, selectedId)) setCurrent(page.session);
          setTranscript(({ pending }) => reconcile(page.messages, page.nextAfterSequence, pending));
        });
      });
    };
    void load().then(async () => {
      // A turn this browser left in flight is settled from its durable status, then re-read.
      let resumedId: string | undefined;
      let stream: number | undefined;
      const following = () => stream === undefined || followed.current === stream;
      const resumed = await session.resumeTurn(selectedId, {
        onProvisional: (text) => live && following() && setProvisional(text),
        onPhase: (value) => live && following() && reportPhase(value),
        onTurn: (id) => {
          if (!live) return;
          resumedId = id;
          stream = ++followed.current;
          running.current = true;
          streaming.current = true;
          setTurn({ sessionId: selectedId, messageId: id });
          setInFlight(true);
        },
        onRecovered: () => live && following() && setRecovered(true),
      });
      // A resumed turn cancelled while its stream was open was settled by the cancel.
      if (!following()) return;
      if (stream !== undefined) streaming.current = false;
      if (!live || !resumed) return;
      let outcome: TurnResult | "running" | undefined;
      if (!("refused" in resumed)) outcome = await stillRunning(selectedId, resumedId);
      else if (resumed.refused === "turn_cancelled") outcome = "cancelled";
      else {
        setRefusal(resumed.refused);
        outcome = (await stillRunning(selectedId, resumedId)) ?? "failed";
      }
      // The durable turn is still running: it stays tracked, cancellable, and the status read settles it.
      if (!live || outcome === "running") return;
      running.current = false;
      setPhase(undefined);
      setInFlight(false);
      setResult(outcome ?? "completed");
      if (!("refused" in resumed)) await load();
    });
    return () => {
      live = false;
    };
  }, [session, selectedId, actorId, reportPhase, stillRunning, changedSince, applyToChosen]);

  /** Shows how the turn settled, then re-reads its conversation if it is still the open one. */
  const settled = async (sessionId: string, outcome: TurnResult) => {
    setResult(outcome);
    if (chosen.current !== sessionId) return void (await reload());
    const seen = lifecycle.current.count;
    const page = await session.readConversation(sessionId);
    if ("refused" in page) return refuse(page);
    applyToChosen(page.session.sessionId, () => {
      if (!changedSince(seen, sessionId)) setCurrent(page.session);
      setTranscript(({ pending }) => reconcile(page.messages, page.nextAfterSequence, pending));
    });
    await reload();
  };
  settledRef.current = settled;

  const loadMore = async () => {
    if (!selectedId || next == null) return;
    const page = await session.readConversation(selectedId, next);
    if ("refused" in page) return refuse(page);
    applyToChosen(page.session.sessionId, () => {
      setTranscript((state) =>
        state.next === next
          ? reconcile([...state.messages, ...page.messages], page.nextAfterSequence, state.pending)
          : state,
      );
    });
  };
  /** Creates a conversation and chooses it; a send while it is in flight waits for it. */
  const startConversation = async () => {
    const pending = session.createConversation(actorId).then((created) => {
      if (!("refused" in created)) choose(created.sessionId);
      return created;
    });
    creating.current = pending;
    try {
      return await pending;
    } finally {
      if (creating.current === pending) creating.current = undefined;
    }
  };
  const create = async () => {
    setRefusal(undefined);
    const created = await startConversation();
    if ("refused" in created) return refuse(created);
    await reload();
  };
  const update = async (action: Promise<ConversationSession | { readonly refused: string }>) => {
    setRefusal(undefined);
    const batch = changes.current;
    if (batch.inFlight > 0) batch.overlapped = true;
    batch.inFlight += 1;
    const result = await action;
    batch.inFlight -= 1;
    if ("refused" in result) refuse(result);
    else {
      // Only a change that succeeded counts: reads sent before it are older than what it returned.
      lifecycle.current.count += 1;
      lifecycle.current.changed.set(result.sessionId, lifecycle.current.count);
      batch.succeeded = true;
    }
    // While another change is in flight, the last one to answer shows the outcome.
    if (batch.inFlight > 0 || !batch.succeeded) return;
    const { overlapped } = batch;
    changes.current = { inFlight: 0, overlapped: false, succeeded: false };
    // The open conversation wins: one opened while the change was in flight stays open.
    const open = chosen.current;
    if (!overlapped && !("refused" in result)) {
      applyToChosen(result.sessionId, () => setCurrent(result));
      return void (await reload());
    }
    // Overlapping changes may answer in any order, so the server's current state is read again.
    if (open !== undefined && lifecycle.current.changed.has(open)) {
      const seen = lifecycle.current.count;
      const page = await session.readConversation(open);
      if ("refused" in page) return refuse(page);
      if (!changedSince(seen, open))
        applyToChosen(page.session.sessionId, () => setCurrent(page.session));
    }
    await reload();
  };
  const remove = async (sessionId: string) => {
    setRefusal(undefined);
    const result = await session.deleteConversation(sessionId);
    if (result !== true) return refuse(result);
    applyToChosen(sessionId, () => choose(undefined));
    await reload();
  };
  const send = async (retryText?: string) => {
    const text = (retryText ?? draft).trim();
    // The panel tracks one turn; the server would refuse a second one as conversation_busy.
    if (!text || running.current) return;
    setRefusal(undefined);
    setResult(undefined);
    setRecovered(false);
    setTurn(undefined);
    setPhase(undefined);
    setInFlight(true);
    running.current = true;
    streaming.current = true;
    const stream = ++followed.current;
    let still = false;
    try {
      still = (await sendTurn(text, retryText === undefined, stream)) === "running";
    } finally {
      // A stream let go by a cancel no longer owns the panel's turn state.
      if (followed.current === stream) {
        streaming.current = false;
        if (!still) {
          running.current = false;
          setInFlight(false);
        }
      }
    }
  };
  const sendTurn = async (
    text: string,
    fromDraft: boolean,
    stream: number,
  ): Promise<"running" | undefined> => {
    const following = () => followed.current === stream;
    // The message goes to the chosen conversation, or to the one being created, even before it has
    // loaded; only with neither is a conversation created for it.
    const started = await creating.current;
    if (started !== undefined && "refused" in started) return void refuse(started);
    let sessionId = chosen.current;
    if (sessionId === undefined) {
      const created = await startConversation();
      if ("refused" in created) return void refuse(created);
      sessionId = created.sessionId;
    }
    if (fromDraft) setDraft("");
    const target = sessionId;
    setTurn({ sessionId: target });
    let messageId: string | undefined;
    const receipt = await session.talk(target, text, {
      onProvisional: (value: string) => following() && setProvisional(value),
      onPhase: (value: string) => following() && reportPhase(value),
      onTurn: (id: string) => {
        messageId = id;
        if (following()) setTurn({ sessionId: target, messageId: id });
      },
      onRecovered: () => following() && setRecovered(true),
    });
    // Cancelled while it streamed: the cancel settled this turn, and a later one may be running.
    if (!following()) return undefined;
    setPhase(undefined);
    if ("refused" in receipt) {
      if (receipt.refused === "turn_cancelled") return void (await settled(target, "cancelled"));
      refuse(receipt);
      // Only a terminal durable phase is a failure; a turn still running stays cancellable.
      const outcome = await stillRunning(target, messageId);
      if (outcome === "running") return "running";
      if (fromDraft && (outcome === undefined || outcome === "failed")) setDraft(text);
      if (outcome === undefined) return void setResult("failed");
      return void (await settled(target, outcome));
    }
    if ("reloaded" in receipt) {
      const outcome = await stillRunning(target, messageId);
      if (outcome === "running") return "running";
      return void (await settled(target, outcome ?? "completed"));
    }
    setResult(receipt.reply.serviceOutcome ?? "completed");
    const command = receipt.command;
    if (command) {
      if (command.commandId !== null) setLastCommand(command.commandId);
      setOutcomes((all) => ({ ...all, [receipt.reply.messageId]: command }));
    }
    applyToChosen(receipt.session.sessionId, () => {
      setCurrent(receipt.session);
      // Use the reopened transcript's cursor, including when its first read is still pending.
      setTranscript((state) =>
        reconcile(state.messages, state.next, [...state.pending, receipt.message, receipt.reply]),
      );
    });
    setSessions((all) => [
      receipt.session,
      ...all.filter((s) => s.sessionId !== receipt.session.sessionId),
    ]);
    return undefined;
  };

  // A reloaded transcript carries each turn's outcome from run evidence; this session's receipts add to it.
  const outcomeOf = (message: ConversationMessage) =>
    outcomes[message.messageId] ?? message.command;
  const originalText = (reply: ConversationMessage): string | undefined => {
    const inputId = inputIdOf(reply.messageId);
    const byId = messages.find((m) => m.messageId === inputId && m.role === "caretaker");
    if (byId) return byId.text;
    const index = messages.indexOf(reply);
    return messages.slice(0, Math.max(index, 0)).findLast((m) => m.role === "caretaker")?.text;
  };
  const whyCommand =
    lastCommand ?? messages.findLast((m) => m.command?.commandId)?.command?.commandId ?? undefined;
  const shown = RAIL_ACTIONS.filter(([kind]) =>
    kind === "why" ? whyCommand !== undefined || enabledAction(kind) : enabledAction(kind),
  );
  return (
    <section className="rw-actor" aria-label="Private conversation">
      <header className="rw-actor-head">
        <h2>{name}</h2>
        <button type="button" aria-label="Close conversation" onClick={closeRail}>
          ×
        </button>
      </header>
      <div className="rw-actor-portrait">
        <Portrait label={name} className="rw-actor-avatar" />
        <span
          className="rw-voice-badge"
          role="img"
          aria-label={VOICE_DISCLOSURES[current?.voiceMode ?? "cognitive"]}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path d={LEAF} />
          </svg>
        </span>
      </div>
      <p className="rw-actor-status">{statusLine}</p>
      {shown.length > 0 && (
        <div className="rw-actor-actions">
          {shown.map(([kind, text]) => (
            <button
              key={kind}
              type="button"
              data-why-opener={
                kind === "why"
                  ? whyCommand !== undefined
                    ? `rail:receipt:${whyCommand}`
                    : `rail:card:${actorId}`
                  : undefined
              }
              onClick={(event) => railAction(kind, event.currentTarget)}
            >
              {text}
            </button>
          ))}
        </div>
      )}
      {selectedId && (
        <ConversationOffers key={`offers:${selectedId}`} session={session} sessionId={selectedId} />
      )}
      <p className="rw-disclosure">
        {name} is model-backed. This conversation is private to you and never spoken aloud in the
        world.
      </p>
      <label>
        Conversation
        <select
          value={selectedId ?? ""}
          onChange={(event) => choose(event.target.value || undefined)}
        >
          {sessions.length === 0 && <option value="">No conversations yet</option>}
          {sessions.map((s) => (
            <option key={s.sessionId} value={s.sessionId}>
              {sessionLabel(s)}
            </option>
          ))}
        </select>
      </label>
      <button type="button" onClick={() => void create()}>
        New conversation
      </button>
      {selectedId && current && (
        <details>
          <summary>Manage conversation</summary>
          <p className="rw-disclosure">{current.disclosure}</p>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void update(session.titleConversation(selectedId, title.trim()));
            }}
          >
            <label>
              Title
              <input value={title} onChange={(event) => setTitleDraft(event.target.value)} />
            </label>
            <button type="submit">Rename</button>
          </form>
          <button
            type="button"
            onClick={() =>
              void update(session.archiveConversation(selectedId, current.state !== "archived"))
            }
          >
            {current.state === "archived" ? "Unarchive" : "Archive"}
          </button>
          <button type="button" onClick={() => void remove(selectedId)}>
            Delete conversation
          </button>
        </details>
      )}
      <>
        <ol className="rw-chat" aria-label="Conversation history">
          {messages.map((message) => {
            const mine = message.role === "caretaker";
            const service = message.serviceOutcome !== undefined;
            const outcome = outcomeOf(message);
            return (
              <li
                key={message.messageId}
                className="rw-bubble"
                data-from={mine ? "you" : service ? "system" : "actor"}
              >
                {!mine && !service && <Portrait label={name} className="rw-bubble-avatar" />}
                <div>
                  <strong>{mine ? "You" : service ? "Runtime status" : name}</strong>
                  {!service && message.voiceMode && (
                    <em> ({VOICE_DISCLOSURES[message.voiceMode]})</em>
                  )}
                  <p>{message.text}</p>
                  <time dateTime={message.createdAt} data-wall-clock>
                    {worldTime(message.createdAt)}
                  </time>
                  {!mine &&
                    outcome?.status === "refused" &&
                    outcome.code === "revision_conflict" && (
                      <>
                        <p>The world changed while this turn ran, so nothing was changed.</p>
                        <button
                          type="button"
                          onClick={() => {
                            const original = originalText(message);
                            if (original) void send(original);
                          }}
                        >
                          Retry against the current world
                        </button>
                      </>
                    )}
                  {outcome && (
                    <p className="rw-outcome" data-status={outcome.status}>
                      {outcome.status === "committed"
                        ? `${name}'s proposal committed`
                        : `refused: ${outcome.summary}`}{" "}
                      {outcome.commandId !== null && (
                        <button
                          type="button"
                          data-why-opener={`message:${message.messageId}`}
                          onClick={(event) =>
                            openWhy(outcome.commandId as string, event.currentTarget)
                          }
                        >
                          Why?
                        </button>
                      )}
                    </p>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
        {deferred.length > 0 && (
          <div>
            <strong>Runtime status</strong>
            <ul aria-label="Deferred activations">
              {deferred.map((a) => (
                <li key={a.activationId}>Deferred activation: {a.outcome}</li>
              ))}
            </ul>
          </div>
        )}
        <div aria-live="polite">
          {shownTurnState && <p data-turn-state={shownTurnState.key}>{shownTurnState.label}</p>}
          {turnHere && provisional && (
            <p>
              <em>{name} is replying…</em> {provisional}
            </p>
          )}
          {turnHere &&
            inFlight &&
            !result &&
            turnId &&
            (phase === undefined ||
              phase === "tool_using" ||
              CANCELLABLE_TURN_PHASES.includes(phase as TurnPhase)) && (
              <button type="button" onClick={() => void cancelTurn()}>
                Cancel turn
              </button>
            )}
        </div>
        {next != null && (
          <button type="button" onClick={() => void loadMore()}>
            Load more
          </button>
        )}
        {(!current || current.state === "active") && (
          <form
            className="rw-actor-send"
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            <input
              ref={input}
              aria-label={`Message ${name}…`}
              placeholder={`Message ${name}…`}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
            />
            {/* One tracked turn at a time: Send waits until it settles (or is cancelled). */}
            <button type="submit" aria-label="Send" disabled={inFlight}>
              Send
            </button>
          </form>
        )}
      </>
      {refusal && <p role="status">Conversation refused: {refusalText(refusal)}</p>}
    </section>
  );
}
