/**
 * Messagerie — non-régression de l'écriture croisée entre conversations.
 *
 * Avant correction, `webSocketMessage` prenait `conversationId` dans le message
 * du client et le contrôlait contre une liste de participants mémorisée pour
 * le PREMIER fil demandé : un participant du fil A écrivait dans le fil B.
 */
import { describe, expect, it, vi } from "vitest";
import { ConversationDO } from "../src/do/ConversationDO";
import { fakeD1, writes, type Call } from "./fakeD1";

/** Appartenances : fil → uids. */
const MEMBERS: Record<string, string[]> = { A: ["alice", "bob"], B: ["carol", "dave"] };

const membership = (c: Call) => {
  if (!c.sql.includes("conversation_participants")) return null;
  const [conversationId, uid] = c.args as [string, string];
  return MEMBERS[conversationId]?.includes(uid) ? { ok: 1 } : null;
};

function makeSocket(attachment: unknown) {
  return {
    send: vi.fn(),
    close: vi.fn(),
    deserializeAttachment: () => attachment,
  };
}

function makeDO() {
  const { db, calls } = fakeD1(membership);
  const state = {
    blockConcurrencyWhile: (fn: () => Promise<void>) => void fn(),
    setWebSocketAutoResponse: () => {},
    getWebSockets: () => [],
    storage: { sql: { exec: () => ({ toArray: () => [] }) }, setAlarm: async () => {} },
  };
  vi.stubGlobal(
    "WebSocketRequestResponsePair",
    class {
      constructor(
        public request: string,
        public response: string,
      ) {}
    },
  );
  const object = new ConversationDO(state as never, { DB: db } as never);
  return { object, calls };
}

const send = (object: ConversationDO, socket: unknown, payload: unknown) =>
  object.webSocketMessage(socket as never, JSON.stringify(payload));

describe("ConversationDO — le fil est celui du socket", () => {
  it("écrit dans le fil du socket quand le message n'en nomme aucun", async () => {
    const { object, calls } = makeDO();
    const ws = makeSocket({ uid: "alice", conversationId: "A" });
    await send(object, ws, { t: "send", text: "bonjour" });
    const insert = writes(calls).find((c) => c.sql.includes("INSERT INTO messages"));
    expect(insert?.args[1]).toBe("A");
    expect(insert?.args[2]).toBe("alice");
  });

  it("refuse d'écrire dans un autre fil nommé par le client", async () => {
    const { object, calls } = makeDO();
    const ws = makeSocket({ uid: "alice", conversationId: "A" });
    // Amorce : un message légitime, comme le ferait l'attaquant pour « chauffer » l'objet.
    await send(object, ws, { t: "send", conversationId: "A", text: "ok" });
    const before = writes(calls).length;

    await send(object, ws, { t: "send", conversationId: "B", text: "injecté" });

    expect(writes(calls)).toHaveLength(before);
    expect(calls.some((c) => c.args.includes("B"))).toBe(false);
    expect(ws.send).toHaveBeenLastCalledWith(expect.stringContaining("Conversation invalide"));
  });

  it("revérifie l'appartenance à chaque message et ferme le socket d'un exclu", async () => {
    const { object, calls } = makeDO();
    const ws = makeSocket({ uid: "mallory", conversationId: "A" });
    await send(object, ws, { t: "send", text: "intrus" });
    expect(writes(calls)).toHaveLength(0);
    expect(ws.close).toHaveBeenCalledWith(1008, "Non participant.");
  });

  it("ignore un socket sans rattachement de conversation", async () => {
    const { object, calls } = makeDO();
    await send(object, makeSocket({ uid: "alice" }), { t: "send", conversationId: "A", text: "x" });
    expect(calls).toHaveLength(0);
  });
});
