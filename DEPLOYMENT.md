# Déploiement — Wergu Yaram

Checklist de mise en production. Projet Firebase par défaut : `werguyaram` (`.firebaserc`).

> **Lancement actuel** : tout SAUF les dons en ligne (CTA neutralisé « Bientôt »,
> `VITE_BICTORYS_ENABLED=false`). Domaine principal : `https://werguyaram.org`
> (servi via Cloudflare → origine Firebase Hosting `werguyaram.web.app`).
> Branche de prod : `main` (= la plateforme React ;
> l'ancien site vitrine Astro est conservé sur la branche `website-astro`).

## 1. Pré-requis
- Node 20+, `npm ci`
- Firebase CLI : `npx -y firebase-tools@latest --version`
- Plan **Blaze** activé (requis pour les Cloud Functions)
- `.env.local` rempli avec les clés `VITE_FIREBASE_*` (jamais commité — voir `.env.example`)
- `VITE_APPCHECK_SITE_KEY` : clé reCAPTCHA v3 (console Firebase > App Check). Sans elle, App Check
  est désactivé côté client — l'app fonctionne mais sans la protection anti-abus.
- `VITE_SITE_URL=https://werguyaram.org` (origine canonique pour OG/sitemap)
- `VITE_PLACES_API_KEY` (import annuaire admin) ; secret serveur `PLACES_API_KEY` côté Functions
- Java 11+ **uniquement pour les tests de règles via l'émulateur** (l'app n'en a pas besoin)

## 2. Vérifications avant build
```bash
npm run lint        # 0 erreur
npm run typecheck   # 0 erreur
npm run test:run    # suite verte
npm run build       # build de prod propre
```

## 3. Déploiement des règles & index Firestore / Storage
```bash
npx firebase deploy --only firestore:rules,firestore:indexes,storage --project werguyaram
```
- `firestore.rules` — rôles (`patient_public`/`admin`/`super_admin`), pages `organizations`
  (création `pending`, validation admin-only), anti-impersonation posts/forum, messagerie par participants.
- `firestore.indexes.json` — index composites : organizations (type+status, status, ownerUid),
  forumThreads (kind+createdAt), conversations (participants array-contains + updatedAt).
- `storage.rules` — avatars `users/{uid}/avatar/*` et assets `organizations/{id}/*` (images ≤ 5 Mo).

## 4. Seed des données
```bash
# Contenu éditorial (médicaments, pathologies, articles, établissements, communautés, événements, partenaires…)
npx -y tsx scripts/seed.ts        # exécuter authentifié comme admin, ou via l'émulateur

# Premier compte élevé — OBLIGATOIRE pour accéder à /admin
npm i -D firebase-admin
export GOOGLE_APPLICATION_CREDENTIALS=/chemin/serviceAccountKey.json
npx -y tsx scripts/seedAdmin.ts   # promeut max.eyoum@eyone.net en super_admin
#   ⚠️ l'utilisateur doit d'abord s'être inscrit (un compte Auth + users/{uid} doivent exister)
#   puis se reconnecter pour rafraîchir son token.
```

## 4 bis. Déploiement des Cloud Functions
Les Functions servent l'import d'annuaire admin (`searchPlaces`/`importPlaces`) ; `createBictorysCharge`/
`bictorysWebhook` restent déployées mais dormantes tant que Bictorys n'est pas câblé.
```bash
# Secret requis pour l'import Places (les secrets Bictorys ne sont pas nécessaires au lancement) :
npx firebase functions:secrets:set PLACES_API_KEY --project werguyaram
npx firebase deploy --only functions --project werguyaram
```

## 5. Déploiement du front
```bash
npm run build
npx firebase deploy --only hosting --project werguyaram
# (ou `npm run build:seo` pour inclure OG images + sitemap + prerender)
```
> ⚠️ **Seed avant `build:seo`.** Le prérendu SEO (`scripts/prerender.mjs`) lit le catalogue via
> `src/services/catalog.ts`, qui retombe sur les **données mock** quand Firestore est vide. Lancer
> `build:seo` sur un Firestore non seedé fige du contenu mock dans le HTML prérendu et le sitemap.
> Toujours exécuter le seed (§4) **avant** un `build:seo` de production.

## 6. Tests de règles Firestore (CI, Java 11+)
Les tests de règles par rôle (un user ne valide pas sa propre page ; un non-super-admin ne peut pas
accorder `admin` ; un compte suspendu ne peut pas contribuer ; messages réservés aux participants ;
audit append-only ; deny par défaut) sont dans [`firestore.rules.test.ts`](firestore.rules.test.ts) et
tournent via l'émulateur :
```bash
npm run test:rules   # = firebase emulators:exec --only firestore "vitest run --config vitest.rules.config.ts"
```
> Non exécutable sur Java 8 — prévoir **Java 11+**. Le job CI `rules` (`.github/workflows/ci.yml`)
> installe Temurin 17 et exécute cette suite à chaque PR/push.

## 6 bis. Déploiement automatisé (optionnel)
Le workflow [`deploy.yml`](.github/workflows/deploy.yml) déploie règles+index+storage et/ou hosting,
en `workflow_dispatch` manuel ou sur tag `v*`, derrière l'environnement GitHub `production` (revue
obligatoire). Renseigner les secrets requis (voir l'en-tête du workflow : `FIREBASE_SERVICE_ACCOUNT`
+ les variables `VITE_*`). Sinon, le déploiement manuel des sections 3 et 5 reste valable.

## 7. Contrôles finaux
- [ ] Règles + index + storage déployés et testés
- [ ] Cloud Functions déployées (`searchPlaces`/`importPlaces` répondent)
- [ ] `super_admin` provisionné (max.eyoum@eyone.net) et `/admin` accessible
- [ ] Un parcours complet testé par rôle : inscription patient → création de page → validation admin → page publique
- [ ] Messagerie : envoi réel persisté (conversation support)
- [ ] **App Check** : enforcement activé en console (Firestore/Storage/Functions) une fois le client déployé et validé
- [ ] CTA de don bien neutralisé (« Bientôt ») — aucun appel paiement
- [ ] Aucune clé secrète exposée côté client ; mode debug désactivé (`VITE_APPCHECK_DEBUG_TOKEN` vide)
- [ ] Dépendances : `npm audit --omit=dev` = **0 vulnérabilité** côté client. Résidus connus = outillage dev
      (vite/vitest, non déployé) + transitives serveur `firebase-admin` (non corrigeables sans bump majeur cassant).

## En attente (hors périmètre actuel)
- **Dons / paiement** : l'intégration Bictorys (Cloud Functions `createBictorysCharge` + `bictorysWebhook`)
  est en place côté code, et la couche données est **durcie** : règles `donations` (écriture serveur
  uniquement ; lecture par le donateur propriétaire ou un admin), index `donations(donorUid, createdAt)`,
  borne de montant (500 – 5 000 000 XOF) et rate-limit par donateur (20 charges/h) sur la création.
  **Reste à fournir** : le compte marchand + les secrets (`BICTORYS_API_KEY`, `BICTORYS_WEBHOOK_SECRET`)
  et la confirmation des noms de champs/événements de l'API Bictorys. D'ici là, le CTA de don reste
  honnête (pas de fausse promesse « 100 % reversé »).

---

## Bascule des lectures vers Cloudflare D1 (2026-09-05)

Les **lectures** de 13 collections (contenu éditorial public, `settings`,
`facilities`, `tenants`) sont servies par l'API Workers depuis D1. **Toutes les
écritures restent sur Firestore**, qui demeure la source de vérité.

```
VITE_API_BASE_URL=https://werguyaram-api.eyone.workers.dev
VITE_DB_ROUTES=settings:d1-read,medications:d1-read,…   (cf. .env.example)
```

### Déploiement

`firebase-tools` s'authentifie avec sa propre session ; sur les postes où elle
appartient à un compte sans accès au projet, utiliser :

```bash
npm run deploy:hosting:adc     # via l'API REST + identifiants ADC gcloud
```

### Retour arrière

| Portée | Action | Délai |
|---|---|---|
| Un poste | `__wyRoutes(null)` en console, puis rechargement | immédiat |
| Toute la production | vider `VITE_DB_ROUTES`, `npm run deploy:hosting:adc` | ~10 min (prerender) |

Le retour arrière est **sans perte** : en mode `d1-read`, aucune écriture n'a été
faite ailleurs que dans Firestore.

### Resynchronisation de D1

Les écritures continuant d'aller dans Firestore, D1 dérive. Resynchroniser après
toute session d'édition dans le CMS :

```bash
npm run migrate:export && npm run migrate:load && npm run migrate:verify
# puis appliquer les fichiers .migration/sql/ sur D1
```

---

## Hébergement sur Cloudflare (2026-09-05)

Firebase Hosting est **hors du chemin de requête**. Le Worker `werguyaram-web`
(`workers/web/`) sert `dist/` sur l'apex, `www` et tous les sous-domaines
partenaires, et route `/api/*` vers `werguyaram-api` par liaison de service — donc
en **même origine**, sans préflight CORS.

Cela retire aussi les Cloud Functions du chemin : les réécritures `/api/*` de
`firebase.json` ne sont plus jamais atteintes.

### Déploiement

```bash
npm run build:seo                      # avec VITE_API_BASE_URL vide, CATALOG_SOURCE=d1
npm --prefix workers/web run deploy    # ~1500 assets, adressés par contenu
```

### Retour arrière

| Portée | Action | Délai |
|---|---|---|
| Tout l'hébergement | retirer les routes de `werguyaram-web` (tableau de bord ou API) | secondes |
| Sous-domaines seuls | repointer `*.werguyaram.org/*` vers `werguyaram-wildcard`, toujours déployé | secondes |

L'enregistrement A de l'apex pointe toujours vers Firebase Hosting, dont le site
reste déployé : retirer une route rend l'hôte à Firebase immédiatement. C'est plus
rapide et plus sûr qu'une bascule DNS, dont la propagation ne s'annule pas.

⚠️ Ne **pas** lancer `wrangler deploy` à la racine du dépôt : cette configuration
appartient au worker retiré. Ses routes ont été retirées du fichier pour que ce
soit sans effet, mais le worker existe toujours côté Cloudflare comme filet.

## Correctifs de sécurité (2026-12-31)

Trois failles corrigées dans le code. **Rien n'est en production tant que les
étapes ci-dessous ne sont pas faites**, dans cet ordre.

| Faille | Correction | Fichiers |
|---|---|---|
| Écriture croisée entre conversations (WebSocket) | Le fil est celui du socket, appartenance revérifiée à chaque message | `workers/api/src/do/ConversationDO.ts` |
| Formulaires anonymes sans contrôle | Turnstile échoue fermé, plafond par IP, e-mails validés, anti-rejeu | `workers/api/src/routes/forms.ts`, `src/lib/turnstile.ts`, `src/lib/rateLimit.ts` |
| Clé d'API d'impact lisible publiquement | Empreinte dans `tenantSecrets/{slug}`, interdite dans `tenants/{slug}` | `firestore.rules`, `functions/src/index.ts`, `scripts/setTenantApiKey.ts` |

### Ordre de mise en production

1. **Poivre commun.** `IMPACT_KEY_PEPPER` doit avoir la MÊME valeur à trois
   endroits, sinon toutes les clés d'impact sont refusées : `.env.local` (scripts),
   le Worker (`wrangler secret put IMPACT_KEY_PEPPER`, dans `workers/api`) et les
   Cloud Functions (`functions/.env.werguyaram`).
2. **Migrer les clés** (avant les règles, sinon toute mise à jour d'un espace
   portant encore `apiKey` sera refusée) :
   ```bash
   node --env-file=.env.local --import tsx scripts/setTenantApiKey.ts --migrate          # simulation
   node --env-file=.env.local --import tsx scripts/setTenantApiKey.ts --migrate --apply
   ```
3. **Cloud Functions** (`impactApi` lit désormais `tenantSecrets`) :
   `firebase deploy --only functions:impactApi`
4. **Règles Firestore** : `npm run deploy:rules`
5. **Worker API** : `npm --prefix workers/api run deploy` — crée les deux limiteurs
   de débit déclarés dans `wrangler.toml`.
6. **Resynchroniser D1** (`migrate:export` puis `migrate:load`) pour que le Worker
   reçoive les empreintes.
7. **Régénérer chaque clé** : elles ont été publiques, donc à tenir pour
   compromises. `scripts/setTenantApiKey.ts <slug>` affiche la nouvelle clé une
   seule fois ; la transmettre au bailleur, puis refaire l'étape 6.

### Turnstile est maintenant obligatoire

Sans `TURNSTILE_SECRET_KEY` sur le Worker, les cinq endpoints `/api/v1/forms/*`
(hors `pageview`) et le don anonyme répondent **503**. C'est sans effet
aujourd'hui : ces écritures passent encore par Firestore (`VITE_DB_ROUTES` ne les
route pas vers D1). **Avant** de basculer `leads`, `memberships`,
`newsletterSignups` ou `supportIntents` vers D1, il faut :

- créer le widget Turnstile et poser `TURNSTILE_SECRET_KEY` (`wrangler secret put`) ;
- intégrer le widget côté client et envoyer `turnstileToken` dans le corps — le
  client n'en envoie aucun à ce jour.

En dev local uniquement : `TURNSTILE_BYPASS=1` dans `workers/api/.dev.vars`.
