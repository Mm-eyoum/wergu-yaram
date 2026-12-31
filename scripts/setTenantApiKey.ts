/**
 * Clé d'API d'impact d'un espace partenaire (Admin SDK, via ADC).
 *
 * La clé n'est JAMAIS stockée en clair, et jamais dans `tenants/{slug}` : ce
 * document est public (`allow read: if true`). Seule son empreinte
 * SHA-256(clé + poivre) est écrite, dans `tenantSecrets/{slug}`, une collection
 * sans aucun accès client. La clé en clair n'est affichée qu'UNE fois, ici.
 *
 * Usage :
 *   # Générer (ou remplacer) la clé d'un espace — affiche la clé une seule fois
 *   node --env-file=.env.local --import tsx scripts/setTenantApiKey.ts <slug>
 *
 *   # Migration : sortir les clés encore en clair dans `tenants/*.apiKey`.
 *   # Sans --apply, n'écrit rien et liste seulement ce qui serait fait.
 *   node --env-file=.env.local --import tsx scripts/setTenantApiKey.ts --migrate [--apply]
 *
 * Prérequis : `gcloud auth application-default login`, et IMPACT_KEY_PEPPER
 * identique à celui du Worker (`wrangler secret`) et des Cloud Functions.
 *
 * ⚠️ Les clés migrées restent valides, mais elles ont été lisibles publiquement :
 * les considérer comme compromises et les régénérer (`<slug>`) dès que le
 * bailleur concerné peut mettre à jour son intégration.
 */
import { createHash, randomBytes } from "node:crypto";
import { applicationDefault, getApps, initializeApp } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";

const args = process.argv.slice(2);
const migrate = args.includes("--migrate");
const apply = args.includes("--apply");
const slug = args.find((a) => !a.startsWith("--"));

if (!migrate && !slug) {
  console.error(
    "Usage : tsx scripts/setTenantApiKey.ts <slug>\n" +
      "        tsx scripts/setTenantApiKey.ts --migrate [--apply]",
  );
  process.exit(1);
}

const PEPPER = process.env.IMPACT_KEY_PEPPER ?? "";
if (!PEPPER) {
  console.warn(
    "⚠️  IMPACT_KEY_PEPPER absent : empreintes calculées sans poivre. Le Worker et les\n" +
      "    Cloud Functions doivent alors être configurés SANS poivre eux aussi.",
  );
}

// `applicationDefault()` n'infère pas toujours le projet depuis l'ADC utilisateur.
const projectId = process.env.GOOGLE_CLOUD_PROJECT ?? process.env.GCLOUD_PROJECT ?? "werguyaram";
if (getApps().length === 0) initializeApp({ credential: applicationDefault(), projectId });
const db = getFirestore();

const hashKey = (key: string) => createHash("sha256").update(`${key}${PEPPER}`).digest("hex");

async function writeHash(tenantSlug: string, key: string, origin: string): Promise<void> {
  const batch = db.batch();
  batch.set(db.collection("tenantSecrets").doc(tenantSlug), {
    apiKeyHash: hashKey(key),
    origin,
    updatedAt: FieldValue.serverTimestamp(),
  });
  // Retire toute copie en clair du document public, dans le même lot.
  batch.update(db.collection("tenants").doc(tenantSlug), { apiKey: FieldValue.delete() });
  await batch.commit();
}

async function setOne(tenantSlug: string): Promise<void> {
  const snap = await db.collection("tenants").doc(tenantSlug).get();
  if (!snap.exists) throw new Error(`tenants/${tenantSlug} introuvable.`);
  const key = `wy_${randomBytes(24).toString("base64url")}`;
  await writeHash(tenantSlug, key, "generated");
  console.log(`✓ Clé d'impact de « ${tenantSlug} » régénérée (projet ${projectId}).`);
  console.log("  À transmettre au bailleur par un canal sûr — elle ne sera plus jamais affichée :");
  console.log(`  ${key}`);
  console.log("  Puis resynchroniser D1 (migrate:export / migrate:load) pour le Worker.");
}

async function migrateAll(): Promise<void> {
  const snap = await db.collection("tenants").get();
  const exposed = snap.docs.filter((d) => {
    const k = d.get("apiKey");
    return typeof k === "string" && k.length > 0;
  });
  // Champ présent mais vide : rien à hacher, mais il bloquerait les règles.
  const empty = snap.docs.filter((d) => d.get("apiKey") !== undefined && !exposed.includes(d));

  console.log(`Projet ${projectId} — ${snap.size} espace(s), ${exposed.length} clé(s) en clair.`);
  for (const d of exposed) console.log(`  • ${d.id}`);

  if (!apply) {
    console.log("\nSimulation : rien n'a été écrit. Relancer avec --apply pour migrer.");
    return;
  }
  for (const d of exposed) await writeHash(d.id, d.get("apiKey") as string, "migrated");
  for (const d of empty) await d.ref.update({ apiKey: FieldValue.delete() });
  console.log(`\n✓ ${exposed.length} clé(s) déplacée(s) vers tenantSecrets, champ public supprimé.`);
  console.log("  Ces clés ont été publiques : les régénérer une à une dès que possible.");
}

(migrate ? migrateAll() : setOne(slug as string)).then(
  () => process.exit(0),
  (err) => {
    console.error("✖ Échec :", err?.message ?? err);
    process.exit(1);
  },
);
