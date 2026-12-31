/**
 * D1 de test minimal : enregistre chaque instruction et répond selon des
 * règles fournies par le test. Suffisant pour vérifier QUELLES requêtes
 * partent et avec quels paramètres — pas un moteur SQL.
 */
export interface Call {
  sql: string;
  args: unknown[];
}

type Responder = (call: Call) => unknown;

export function fakeD1(first: Responder = () => null) {
  const calls: Call[] = [];
  const statement = (sql: string, args: unknown[] = []) => ({
    sql,
    args,
    bind: (...next: unknown[]) => statement(sql, next),
    first: async () => {
      calls.push({ sql, args });
      return first({ sql, args });
    },
    all: async () => {
      calls.push({ sql, args });
      return { results: [] };
    },
    run: async () => {
      calls.push({ sql, args });
      return { success: true };
    },
  });
  const db = {
    prepare: (sql: string) => statement(sql),
    batch: async (stmts: Array<{ sql: string; args: unknown[] }>) => {
      for (const s of stmts) calls.push({ sql: s.sql, args: s.args });
      return [];
    },
  };
  return { db: db as unknown as D1Database, calls };
}

export const writes = (calls: Call[]) => calls.filter((c) => /^\s*(INSERT|UPDATE|DELETE)/i.test(c.sql));
