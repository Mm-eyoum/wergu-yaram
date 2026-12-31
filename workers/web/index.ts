/**
 * Worker web — sert le SPA et route l'API.
 *
 * REMPLACE Firebase Hosting ET le proxy `werguyaram-wildcard`.
 *
 * Le proxy n'existait que pour contourner une limite : Firebase Hosting renvoie
 * 404 sur un `Host` inconnu, il fallait donc « blanchir » l'en-tête. En servant
 * `dist/` nativement, ce problème disparaît — le même bundle répond sur l'apex
 * comme sur n'importe quel `<slug>.werguyaram.org`, et `src/lib/tenantHost.ts`
 * résout le tenant côté client, inchangé.
 *
 * ⚠️ `run_worker_first = ["/api/*"]` : ce `fetch()` ne s'exécute PAS pour les
 * fichiers statiques. Le HTML, le JS et le CSS sont servis par la couche assets,
 * sans invocation de Worker et sans facturation. Seules les routes ci-dessous
 * coûtent quelque chose.
 */

export interface Env {
  ASSETS: Fetcher;
  /** Worker API (D1, R2, messagerie) — appelé en liaison de service. */
  API: Fetcher;
  MEDIA: R2Bucket;
}

const APEX = "werguyaram.org";
const CHATWOOT = "https://app.chatwoot.com";

/**
 * Sous-domaines de service : jamais un espace partenaire.
 * Doublon défensif de RESERVED_SUBS (src/lib/tenantHost.ts) et de la liste
 * réservée par `preprod` côté environnement de validation.
 */
const RESERVED = new Set(["app", "admin", "api", "preprod"]);

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const sub = url.hostname.split(".")[0];

    // --- API : même origine, donc aucun préflight CORS ---------------------
    // À 200 ms de latence depuis Dakar, supprimer l'aller-retour de préflight
    // vaut plus que la plupart des optimisations de requête.
    if (url.pathname.startsWith("/api/")) {
      return env.API.fetch(request);
    }

    // --- `media.` : fichiers servis depuis R2 -------------------------------
    if (sub === "media") {
      const key = decodeURIComponent(url.pathname.replace(/^\//, ""));
      if (!key) return new Response("Clé manquante.", { status: 400 });
      const object = await env.MEDIA.get(key);
      if (!object) return new Response("Introuvable.", { status: 404 });

      const headers = new Headers();
      object.writeHttpMetadata(headers);
      headers.set("etag", object.httpEtag);
      // La clé EST l'identité du fichier : le contenu ne change jamais.
      headers.set("cache-control", "public, max-age=31536000, immutable");
      headers.set("access-control-allow-origin", "*");
      return new Response(object.body, { headers });
    }

    // --- `www` : redirection canonique -------------------------------------
    if (sub === "www") {
      return Response.redirect(`https://${APEX}${url.pathname}${url.search}`, 301);
    }

    // --- `chat` : le support est sur Chatwoot Cloud ------------------------
    // Rien n'a jamais été auto-hébergé ici (cf. docs/chatwoot-repair.md).
    if (sub === "chat") {
      return Response.redirect(CHATWOOT, 302);
    }

    if (RESERVED.has(sub)) {
      return new Response("Reserved subdomain.", { status: 404 });
    }

    // --- Tout le reste : le SPA, sur n'importe quel hôte --------------------
    // Apex, www et espaces partenaires reçoivent le MÊME bundle ; le tenant est
    // résolu côté client à partir de window.location.hostname.
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
