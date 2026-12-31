/**
 * Build-time catalog loader — fetches the public catalog collections from
 * Firestore using the Admin SDK, so the SEO pipeline (sitemap, prerender, OG
 * images) reflects live content including pages created/edited via the CMS.
 *
 * Returns null when Firestore is unavailable (no credentials, empty project, or
 * a fetch error) so callers can fall back to the bundled mock baseline — the
 * build never breaks.
 *
 * Credentials resolve via Application Default Credentials, exactly like
 * scripts/seedContentAdmin.ts (GOOGLE_APPLICATION_CREDENTIALS or
 * `gcloud auth application-default login`).
 */
import { initializeApp, applicationDefault, getApps } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { loadEnv } from "vite";

const COLLECTIONS = [
  "medications",
  "pathologies",
  "articles",
  "facilities",
  "communities",
  "equipmentNeeds",
  "events",
];

/** A document is public unless explicitly unpublished in the CMS. */
function isPublic(data) {
  return data?.published !== false;
}

/**
 * Chemin D1 — l'API expose le catalogue publié en UNE réponse.
 *
 * ⚠️ C'est le point important : le pipeline SEO lit désormais le MÊME endpoint
 * que l'application. C'était la cause de l'avertissement en gras de
 * DEPLOYMENT.md — deux chemins de lecture différents, donc un prerender qui
 * pouvait figer du contenu fictif dans le HTML de production pendant que l'app
 * servait le vrai. La divergence devient structurellement impossible.
 */
async function loadFromApi(base) {
  try {
    const res = await fetch(`${base.replace(/\/$/, "")}/api/v1/export/catalog`);
    if (!res.ok) {
      console.log(`ℹ SEO: API catalogue HTTP ${res.status} — repli sur le contenu mock.`);
      return null;
    }
    const body = await res.json();
    const c = body.collections ?? {};
    const content = Object.fromEntries(COLLECTIONS.map((n) => [n, c[n] ?? []]));
    const total = Object.values(content).reduce((n, l) => n + l.length, 0);
    if (total === 0) {
      console.log("ℹ SEO: catalogue D1 vide — repli sur le contenu mock.");
      return null;
    }
    console.log(
      "✓ SEO: catalogue D1 chargé (" +
        COLLECTIONS.map((n) => `${n}:${content[n].length}`).join(", ") + ").",
    );
    return content;
  } catch (err) {
    console.log(`ℹ SEO: API catalogue inaccessible (${err?.message ?? err}) — repli sur le contenu mock.`);
    return null;
  }
}

/**
 * @returns {Promise<import("../src/seo/routes").SeoContent | null>}
 */
export async function loadLiveContent() {
  // Source du catalogue : D1 dès qu'une base d'API est configurée, Firestore
  // sinon. Forçable via CATALOG_SOURCE pour comparer les deux sorties.
  const envAll = loadEnv("production", process.cwd(), "");
  const apiBase = process.env.VITE_API_BASE_URL ?? envAll.VITE_API_BASE_URL;
  const forced = process.env.CATALOG_SOURCE;
  if (forced === "d1" || (forced !== "firestore" && apiBase)) {
    if (!apiBase) {
      console.log("ℹ SEO: CATALOG_SOURCE=d1 mais VITE_API_BASE_URL absent — repli sur Firestore.");
    } else {
      const fromApi = await loadFromApi(apiBase);
      if (fromApi) return fromApi;
    }
  }

  // VITE_* vars live in .env files, so resolve them the same way the app does.
  const env = loadEnv("production", process.cwd(), "");
  const projectId =
    process.env.GOOGLE_CLOUD_PROJECT ??
    process.env.VITE_FIREBASE_PROJECT_ID ??
    env.VITE_FIREBASE_PROJECT_ID;
  if (!projectId) {
    console.log("ℹ SEO: aucun projet Firebase configuré — repli sur le contenu mock.");
    return null;
  }

  try {
    if (getApps().length === 0) {
      initializeApp({ credential: applicationDefault(), projectId });
    }
    const db = getFirestore();

    const entries = await Promise.all(
      COLLECTIONS.map(async (name) => {
        const snap = await db.collection(name).get();
        const docs = snap.docs.map((d) => d.data()).filter(isPublic);
        return [name, docs];
      }),
    );

    const content = Object.fromEntries(entries);
    const total = Object.values(content).reduce((n, list) => n + list.length, 0);
    if (total === 0) {
      console.log("ℹ SEO: Firestore vide — repli sur le contenu mock.");
      return null;
    }

    console.log(
      `✓ SEO: contenu Firestore chargé (${COLLECTIONS.map((c) => `${c}:${content[c].length}`).join(", ")}).`,
    );
    return content;
  } catch (err) {
    console.log(`ℹ SEO: Firestore inaccessible (${err?.message ?? err}) — repli sur le contenu mock.`);
    return null;
  }
}
