/**
 * Endpoints anonymes — non-régression de la faille « formulaires ouverts ».
 *
 * Avant correction : sans TURNSTILE_SECRET_KEY, tout passait ; aucune limite
 * de débit ; aucune validation d'adresse ; rejouer une inscription renvoyait
 * un e-mail à chaque fois ; `pageview` acceptait n'importe quel slug et chemin.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/auth/context";
import { ApiError } from "../src/lib/http";
import { fakeD1, writes, type Call } from "./fakeD1";

vi.mock("../src/lib/outbox", () => ({
  outboxInsert: (_env: unknown, kind: string, payload: unknown) => ({
    sql: "INSERT INTO outbox",
    args: [kind, payload],
  }),
  drainOutbox: async () => {},
}));

const { recordPageView, submitLead, submitNewsletter, submitSupportIntent } = await import(
  "../src/routes/forms"
);

const ctx0 = { waitUntil: () => {} };

function post(body: unknown): Request {
  return new Request("https://api.test/x", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.7" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

/** Turnstile : `siteverify` simulé. */
function stubSiteverify(success: boolean) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ success }))),
  );
}

function makeEnv(over: Partial<Env> = {}, first?: (c: Call) => unknown) {
  const { db, calls } = fakeD1(first);
  const env = { DB: db, TURNSTILE_SECRET_KEY: "secret", ...over } as unknown as Env;
  return { env, calls };
}

const tenantExists = (c: Call) => (c.sql.includes("collection = 'tenants'") ? { ok: 1 } : null);

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    if (err instanceof ApiError) return err.code;
    throw err;
  }
  return "ok";
}

afterEach(() => vi.unstubAllGlobals());

describe("Turnstile — échec fermé", () => {
  it("refuse quand le secret n'est pas configuré, sans rien écrire", async () => {
    const { env, calls } = makeEnv({ TURNSTILE_SECRET_KEY: undefined });
    const res = submitNewsletter(env, post({ email: "a@example.org", turnstileToken: "t" }), ctx0);
    expect(await codeOf(res)).toBe("unavailable");
    expect(writes(calls)).toHaveLength(0);
  });

  it("refuse une requête sans jeton", async () => {
    const { env, calls } = makeEnv();
    expect(await codeOf(submitNewsletter(env, post({ email: "a@example.org" }), ctx0))).toBe(
      "permission-denied",
    );
    expect(writes(calls)).toHaveLength(0);
  });

  it("refuse un jeton rejeté par siteverify", async () => {
    stubSiteverify(false);
    const { env } = makeEnv();
    const res = submitNewsletter(env, post({ email: "a@example.org", turnstileToken: "bad" }), ctx0);
    expect(await codeOf(res)).toBe("permission-denied");
  });

  it("refuse si siteverify est injoignable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("réseau");
      }),
    );
    const { env } = makeEnv();
    const res = submitNewsletter(env, post({ email: "a@example.org", turnstileToken: "t" }), ctx0);
    expect(await codeOf(res)).toBe("unavailable");
  });

  it("n'est contourné que par TURNSTILE_BYPASS=1", async () => {
    const { env, calls } = makeEnv({ TURNSTILE_SECRET_KEY: undefined, TURNSTILE_BYPASS: "1" });
    expect(await codeOf(submitNewsletter(env, post({ email: "a@example.org" }), ctx0))).toBe("ok");
    expect(writes(calls).length).toBeGreaterThan(0);
  });
});

describe("limitation de débit", () => {
  it("renvoie 429 avant toute vérification ou écriture", async () => {
    const limit = vi.fn(async () => ({ success: false }));
    const { env, calls } = makeEnv({ FORMS_LIMITER: { limit } });
    const res = submitNewsletter(env, post({ email: "a@example.org", turnstileToken: "t" }), ctx0);
    expect(await codeOf(res)).toBe("resource-exhausted");
    expect(limit).toHaveBeenCalledWith({ key: "forms:203.0.113.7" });
    expect(calls).toHaveLength(0);
  });

  it("borne aussi les vues de page", async () => {
    const { env, calls } = makeEnv({ PAGEVIEW_LIMITER: { limit: async () => ({ success: false }) } });
    expect(await codeOf(recordPageView(env, post({ tenantSlug: "acme", path: "/" })))).toBe(
      "resource-exhausted",
    );
    expect(calls).toHaveLength(0);
  });
});

describe("validation des adresses", () => {
  const bad = [
    "pas-une-adresse",
    "a@b",
    "a@example.org, b@example.org",
    "a@example.org\nBcc: x@example.org",
    "Nom <a@example.org>",
    "a b@example.org",
  ];
  for (const value of bad) {
    it(`refuse ${JSON.stringify(value)}`, async () => {
      stubSiteverify(true);
      const { env, calls } = makeEnv();
      const res = submitNewsletter(env, post({ email: value, turnstileToken: "t" }), ctx0);
      expect(await codeOf(res)).toBe("invalid-argument");
      expect(writes(calls)).toHaveLength(0);
    });
  }

  it("normalise la casse et les espaces", async () => {
    stubSiteverify(true);
    const { env, calls } = makeEnv();
    await submitNewsletter(env, post({ email: "  Awa@Example.ORG ", turnstileToken: "t" }), ctx0);
    const insert = writes(calls).find((c) => c.sql.includes("newsletter_signups"));
    expect(insert?.args[1]).toBe("awa@example.org");
  });

  it("refuse un corps qui n'est pas un objet JSON", async () => {
    const { env } = makeEnv();
    expect(await codeOf(submitNewsletter(env, post("{pas du json"), ctx0))).toBe("invalid-argument");
    expect(await codeOf(submitNewsletter(env, post("[1,2]"), ctx0))).toBe("invalid-argument");
  });
});

describe("newsletter — pas de bombardement par rejeu", () => {
  it("ne renvoie aucun e-mail pour une adresse déjà inscrite", async () => {
    stubSiteverify(true);
    const { env, calls } = makeEnv({}, (c) =>
      c.sql.includes("FROM newsletter_signups") ? { id: "deja" } : null,
    );
    const res = await submitNewsletter(env, post({ email: "a@example.org", turnstileToken: "t" }), ctx0);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: "deja" });
    expect(writes(calls)).toHaveLength(0);
  });
});

describe("intention de soutien — plafond par destinataire", () => {
  it("refuse au-delà de 3 demandes par adresse sur 24 h", async () => {
    stubSiteverify(true);
    const { env, calls } = makeEnv({}, (c) => (c.sql.includes("count(*)") ? { n: 3 } : null));
    const res = submitSupportIntent(
      env,
      post({ email: "a@example.org", monthlyAmount: 1000, turnstileToken: "t" }),
      ctx0,
    );
    expect(await codeOf(res)).toBe("resource-exhausted");
    expect(writes(calls)).toHaveLength(0);
  });

  it("refuse un montant non entier", async () => {
    stubSiteverify(true);
    const { env } = makeEnv();
    const res = submitSupportIntent(
      env,
      post({ email: "a@example.org", monthlyAmount: 999.5, turnstileToken: "t" }),
      ctx0,
    );
    expect(await codeOf(res)).toBe("invalid-argument");
  });
});

describe("espace partenaire obligatoire", () => {
  it("refuse un lead vers un espace inexistant", async () => {
    stubSiteverify(true);
    const { env, calls } = makeEnv();
    const res = submitLead(
      env,
      post({ tenantSlug: "invente", kind: "contact", name: "A", email: "a@example.org", turnstileToken: "t" }),
    );
    expect(await codeOf(res)).toBe("not-found");
    expect(writes(calls)).toHaveLength(0);
  });

  it("refuse une vue de page vers un espace inexistant", async () => {
    const { env, calls } = makeEnv();
    expect(await codeOf(recordPageView(env, post({ tenantSlug: "invente", path: "/" })))).toBe("not-found");
    expect(writes(calls)).toHaveLength(0);
  });
});

describe("vue de page — chemin borné", () => {
  it("retire requête et fragment avant d'écrire", async () => {
    const { env, calls } = makeEnv({}, tenantExists);
    const res = await recordPageView(env, post({ tenantSlug: "acme", path: "/a/b?email=x@y.z#h" }));
    expect(res.status).toBe(204);
    expect(writes(calls)[0]?.args[2]).toBe("/a/b");
  });

  for (const path of ["sans-slash", "//evil.test/<script>", "/a b", "?seulement=requete"]) {
    it(`refuse ${JSON.stringify(path)}`, async () => {
      const { env, calls } = makeEnv({}, tenantExists);
      expect(await codeOf(recordPageView(env, post({ tenantSlug: "acme", path })))).toBe("invalid-argument");
      expect(writes(calls)).toHaveLength(0);
    });
  }
});
