# Mettre SIRI ABMed en ligne (préproduction)

Ce guide met en ligne l'instance béninoise de SIRI pour la recette, avec
quatre services seulement — pas de serveur à louer. Il se suit dans l'ordre,
une fois ; compter quarante minutes.

| Partie | Service | Adresse |
|---|---|---|
| Application SIRI | Vercel, fonctions à Paris (`cdg1`, `vercel.json`) | `https://abmed-siri.amconseil.me` |
| Base de données et fichiers | Supabase, Paris (`eu-west-3`) | — |
| Courriels (liens de connexion, notifications) | Resend, domaine `amconseil.me` (déjà vérifié) | — |
| Échéancier, initialisation de la base | GitHub Actions, environnement `preproduction` | — |

Ce que cette préproduction fait autrement que la production (décision du
17/12/2026, données fictives seulement) :

- **connexion** : SIRI envoie lui-même un lien de connexion par courriel
  (quinze minutes, une fois) ; pas de Keycloak, **pas de double facteur** ;
- **antivirus** : aucun ; les pièces déposées sont marquées « non analysée »
  et restent téléchargeables ;
- **PDF** : produits par un Chromium dans Vercel ; PDF ordinaires, pas PDF/A.

La production dans le pays garde l'architecture complète
(`docs/mise-en-ligne-serveur.md`).

Trois règles pendant toute la mise en place :

- **aucun secret dans une conversation, un courriel ou le dépôt** : on les
  colle directement dans Vercel et dans GitHub ;
- aucune donnée réelle d'une agence dans cette instance ;
- un pays, une base, un stockage, un secret : l'ANMAPS aura les siens.

**Avant de commencer** : la PR qui apporte ce guide doit être fusionnée dans
`main`. Vercel met en ligne `main`, et les workflows « Exploitation » et
« Échéancier » n'agissent qu'une fois sur `main`.

## Étape 1 — Supabase (base et fichiers)

1. [supabase.com](https://supabase.com) → organisation « GoldFinanceBj's Org »
   → **New project** :
   - nom : `abmed-siri-preprod` ;
   - région : **Paris (eu-west-3)** ;
   - mot de passe de la base : long, fait de lettres et de chiffres
     seulement (il entre tel quel dans une adresse), rangé dans le
     gestionnaire de mots de passe.

   L'offre gratuite suffit pour la recette : fichiers de 50 Mo au plus (SIRI
   en accepte jusqu'à 1 Go : en offre Pro, régler **Storage → Settings →
   Upload file size limit** sur 1 GB). L'échéancier interroge la base toutes
   les cinq minutes : le projet n'est pas mis en pause.
2. **Storage → New bucket** : nom `siri-bj`, case **Public bucket décochée**.
3. **Storage → Settings → S3 Connection** :
   - activer **Enable connection via S3 protocol** ;
   - noter **Endpoint** (`https://<ref>.storage.supabase.co/storage/v1/s3`)
     et **Region** ;
   - **New access key** : noter l'identifiant et le secret (le secret ne
     s'affiche qu'une fois).
4. Bouton **Connect** (en haut) → **Connection string** → méthode
   **Session pooler** (port **5432**). Remplacer `[YOUR-PASSWORD]` par le mot
   de passe, ajouter `?sslmode=require` à la fin. C'est l'adresse de
   l'application (étape 3) comme des migrations (étape 4).

   **Pas le « Transaction pooler » (port 6543)** : derrière lui, une page qui
   lance plusieurs lectures à la fois reste sans réponse jusqu'au délai de
   Vercel (constaté le 17/12/2026 : le pilote Postgres envoie des requêtes à
   la suite sur une même connexion, ce que ce pooler ne suit pas). Le mode
   session plafonne en revanche le nombre de clients (15 par défaut) : d'où
   `BJ_BASE_CONNEXIONS=2` à l'étape 3. Si l'erreur `EMAXCONNSESSION`
   apparaît malgré tout, relever **Pool Size** dans **Database → Settings →
   Connection pooling**.

   **Vérifier l'adresse** : l'hôte se termine par
   `.pooler.supabase.com` et l'utilisateur s'écrit `postgres.<ref>`. Une
   adresse en `db.<ref>.supabase.co` (connexion directe, ou pooler dédié sur
   le port 6543) ne répond qu'en IPv6 : ni Vercel ni GitHub Actions ne
   l'atteignent (erreur `ENETUNREACH`). Si Supabase la propose, cocher
   **Use IPv4 connection (Shared Pooler)** ou choisir le pooler partagé.
5. Rien d'autre à créer : les tables, c'est SIRI qui les crée (étape 5).
   SIRI n'utilise ni l'authentification ni l'API REST de Supabase ; la
   migration 0044 ferme tout accès à leurs rôles (`anon`, `authenticated`,
   `service_role`), et un test le vérifie.

## Étape 2 — Resend (courriels)

[resend.com](https://resend.com) → **API Keys → Create API Key** :

- nom : `SIRI ABMed préproduction` ;
- permission : **Sending access**, domaine `amconseil.me`.

La clé (`re_…`) ne s'affiche qu'une fois : la coller directement à l'étape 3,
dans la ligne `BJ_SMTP_URL`.

## Étape 3 — Vercel (l'application)

1. Préparer les variables dans un bloc-notes, **sans l'enregistrer** :

   ```
   SIRI_HOTES=https://abmed-siri.amconseil.me=bj,https://abmed-siri.vercel.app=bj
   BJ_BASE_URL=adresse Session pooler (port 5432), avec ?sslmode=require
   BJ_BASE_CONNEXIONS=2
   BJ_S3_ENDPOINT=Endpoint S3
   BJ_S3_REGION=Region S3
   BJ_S3_BUCKET=siri-bj
   BJ_S3_CLE=identifiant de la clé S3
   BJ_S3_SECRET=secret de la clé S3
   BJ_SESSION_SECRET=secret tiré au hasard (ci-dessous)
   BJ_CRON_SECRET=autre secret tiré au hasard (ci-dessous)
   BJ_SMTP_URL=smtps://resend:CLÉ_RESEND@smtp.resend.com:465
   BJ_COURRIEL_EXPEDITEUR=SIRI ABMed <siri@amconseil.me>
   BJ_ANTIVIRUS=aucun
   BJ_PDF=chromium
   ```

   Les deux secrets se tirent au hasard, chacun par une commande, dans un
   terminal (Mac ou Linux) :

   ```bash
   openssl rand -hex 32
   ```

   Sous Windows, dans PowerShell :

   ```powershell
   $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); -join ($b | % { $_.ToString('x2') })
   ```

   `BJ_CRON_SECRET` servira aussi à l'étape 4 : le garder dans le bloc-notes
   jusque-là, puis fermer le bloc-notes sans l'enregistrer.
2. Équipe « Gold Finance » → **Add New → Project** → importer
   `GoldFinanceBj/abmed-siri`. S'il n'est pas proposé : **Adjust GitHub App
   Permissions** et lui ouvrir le dépôt. Nom du projet : `abmed-siri` (sinon,
   corriger la seconde adresse de `SIRI_HOTES`).
3. Next.js est reconnu ; ne rien changer aux commandes.
4. **Environment Variables** : coller tout le bloc dans le premier champ
   « Key » (Vercel le découpe seul). Cocher **Production** seulement et
   **Sensitive**.
5. **Deploy**.
6. **Settings → Domains → Add** : `abmed-siri.amconseil.me`. Vercel affiche
   un enregistrement (en général un CNAME vers `cname.vercel-dns.com`) :
   GoDaddy → `amconseil.me` → **DNS → Ajouter un enregistrement**, type
   **CNAME**, nom `abmed-siri`, la valeur donnée par Vercel.

## Étape 4 — GitHub (environnement `preproduction`)

Dépôt `abmed-siri` → **Settings → Environments → New environment** :
`preproduction`. Dans **Deployment branches**, choisir `main` seulement.
Puis :

| Genre | Nom | Valeur |
|---|---|---|
| Secret | `BJ_BASE_URL` | adresse **Session pooler** (port **5432**), avec `?sslmode=require` |
| Secret | `BJ_CRON_SECRET` | la même valeur que dans Vercel |
| Variable | `BJ_ADRESSE` | `https://abmed-siri.amconseil.me` |

Dès que `BJ_ADRESSE` et `BJ_CRON_SECRET` sont posés, le workflow
**Échéancier** appelle SIRI toutes les cinq minutes (relances, dépassements
de délais, documents en préparation, courriels des notifications, purges).

## Étape 5 — Initialiser l'instance

**Actions → Exploitation → Run workflow**, environnement `preproduction`,
pays `bj`, dans cet ordre :

1. **lister les migrations à appliquer** : 45 migrations, de 0001 à 0045 ;
2. **appliquer les migrations** ;
3. **créer le premier administrateur** : son adresse, son nom, son prénom ;
4. **charger les réglages d'exemple** (facultatif, pour la recette) : adresse
   de l'administrateur ;
5. **vérifier le journal** : « Journal BJ intact ».

Chaque lancement laisse son compte rendu dans l'onglet Actions. Ces étapes
peuvent aussi être lancées par Claude, une fois les secrets posés.

## Étape 6 — Vérifier

1. `https://abmed-siri.amconseil.me` → saisir l'adresse de l'administrateur
   → **Agent de l'ABMed** → ouvrir le lien reçu par courriel → **Confirmer ma
   connexion**.
2. Ouvrir un compte d'agent (Administration → Comptes) : l'agent se connecte
   de la même façon, avec son adresse. Un usager crée son espace lui-même
   (bouton **Usager**, puis son nom).
3. Déposer une pièce : elle passe à « non analysée » et se télécharge.
4. Produire un document : le PDF se télécharge (il peut rester « en
   préparation » une minute), avec son code de vérification.
5. Actions → **Échéancier** : les passages sont verts.

## Exploitation courante

- **Nouvelles migrations** : Actions → Exploitation → « appliquer les
  migrations », après la fusion dans `main`.
- **Échéancier** : GitHub ne garantit pas l'heure exacte (quelques minutes
  de retard sont courantes) et le suspend après 60 jours sans activité sur le
  dépôt ; Actions → Échéancier → **Enable workflow** le relance. Il se lance
  aussi à la main (**Run workflow**).
- **Sauvegarde** : Supabase sauvegarde la base chaque jour en offre Pro, pas
  en offre gratuite ; ces sauvegardes ne contiennent pas les fichiers du
  stockage.
- **Changer un secret** : Vercel → Settings → Environment Variables, puis
  **Redeploy** ; `BJ_CRON_SECRET` se change aussi dans GitHub.

## Ce qui reste à éprouver en recette

- Le Chromium de Vercel (première production d'un PDF après un temps
  d'inactivité : quelques secondes de plus) ; il a été éprouvé ici avec un
  Chromium installé, pas sur Vercel.
- Le nom du fichier téléchargé depuis le stockage de Supabase.
- Le temps de réponse depuis Cotonou (objectif : moins de 2 s pour 95 % des
  écrans).
