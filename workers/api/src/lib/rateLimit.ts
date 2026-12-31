/**
 * Limitation de débit des endpoints anonymes.
 *
 * Turnstile prouve qu'un humain est là ; il ne borne PAS ce que cet humain (ou
 * une ferme de résolution de captchas) peut envoyer. Les deux contrôles se
 * complètent : sans plafond, un seul visiteur pouvait faire partir des e-mails
 * vers des adresses arbitraires, ou remplir D1 de lignes de vues.
 *
 * L'état vit dans le binding Rate Limiting de Workers — pas en KV (plafonné à
 * 1 000 écritures/jour, cf. wrangler.toml) ni en D1 (une écriture par requête
 * refusée serait elle-même un vecteur d'abus). Les compteurs sont approximatifs
 * et par point de présence : c'est un frein, pas un quota comptable.
 */
import { ApiError } from "./http";

/** Sous-ensemble du binding `RateLimit` — évite de dépendre de la version des types. */
export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export function clientIp(request: Request): string {
  return request.headers.get("cf-connecting-ip") ?? "unknown";
}

/**
 * Lève `resource-exhausted` (429) si le plafond est atteint.
 *
 * Binding absent ⇒ contrôle inactif, mais journalisé : cela ne se produit
 * qu'en test ou en dev local, puisque wrangler.toml le déclare pour tout
 * déploiement. Turnstile, lui, échoue fermé (cf. lib/turnstile.ts).
 */
export async function assertRate(
  limiter: RateLimiter | undefined,
  bucket: string,
  request: Request,
): Promise<void> {
  if (!limiter) {
    console.warn(`Limiteur « ${bucket} » non lié : aucune limitation de débit appliquée`);
    return;
  }
  const { success } = await limiter.limit({ key: `${bucket}:${clientIp(request)}` });
  if (!success) {
    throw new ApiError("resource-exhausted", "Trop de requêtes. Réessayez dans une minute.");
  }
}
