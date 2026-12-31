/**
 * Cloudflare Turnstile — remplaçant d'App Check.
 *
 * App Check (reCAPTCHA v3) protégeait les écritures anonymes vers Firestore. Il
 * disparaît avec Firestore, et cinq endpoints acceptent des écritures sans
 * authentification (leads, adhésions, newsletter, intentions de soutien, vues).
 * Sans remplacement dans la MÊME livraison, la migration rendrait l'abus plus
 * facile qu'avant — d'où ce contrôle, posé en même temps que les endpoints.
 */
import { ApiError } from "./http";

const VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export async function assertHuman(
  token: string | undefined,
  secret: string | undefined,
  ip: string | null,
  bypass = false,
): Promise<void> {
  // Non configuré ⇒ REFUS. L'ancienne version laissait passer « pour ne pas
  // bloquer la plateforme avant que la clé ne soit posée » : en pratique les
  // endpoints anonymes restaient ouverts sans aucun contrôle, et rien ne
  // signalait l'oubli. Un contrôle de sécurité absent doit se voir.
  //
  // `bypass` (variable TURNSTILE_BYPASS=1) n'existe que pour le dev local, dans
  // .dev.vars. Ne JAMAIS la poser sur un Worker déployé.
  if (bypass) {
    console.warn("Turnstile contourné (TURNSTILE_BYPASS) : à ne jamais activer en production");
    return;
  }
  if (!secret) {
    console.error("Turnstile non configuré : écriture anonyme refusée (TURNSTILE_SECRET_KEY manquant)");
    throw new ApiError("unavailable", "Formulaire momentanément indisponible.");
  }
  if (!token) throw new ApiError("permission-denied", "Vérification anti-robot manquante.");

  const form = new FormData();
  form.append("secret", secret);
  form.append("response", token);
  if (ip) form.append("remoteip", ip);

  let body: { success?: boolean };
  try {
    const res = await fetch(VERIFY_URL, { method: "POST", body: form });
    body = (await res.json()) as { success?: boolean };
  } catch {
    // Panne de siteverify : refus franc plutôt qu'acceptation silencieuse.
    throw new ApiError("unavailable", "Vérification anti-robot indisponible.");
  }
  if (!body.success) throw new ApiError("permission-denied", "Vérification anti-robot échouée.");
}
