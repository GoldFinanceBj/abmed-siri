# Mettre SIRI en ligne avec un serveur (Keycloak, Gotenberg, antivirus)

**La préproduction de l'ABMed ne suit pas ce guide** : elle tourne sur
Vercel, Supabase, Resend et GitHub seuls (`docs/mise-en-ligne.md`, décision
du 17/12/2026). Ce guide reste celui de l'architecture complète — connexion
à double facteur (Keycloak), PDF/A (Gotenberg), antivirus (ClamAV) — qui
servira à la production. Il se suit dans l'ordre, une fois ; compter une
heure et demie.

| Partie | Où | Adresse |
|---|---|---|
| Application SIRI | Vercel, fonctions à Paris (`cdg1`, `vercel.json`) | `https://abmed-siri.amconseil.me` |
| Base de données et fichiers | Supabase, Paris (`eu-west-3`) | — |
| Connexion (Keycloak), PDF (Gotenberg), antivirus (ClamAV), échéancier | un serveur loué (VPS) | `connexion.abmed-siri.amconseil.me`, `services.abmed-siri.amconseil.me` |

Trois règles pendant toute la mise en place :

- **aucun secret dans une conversation, un courriel ou le dépôt** : ils sont
  tirés au hasard sur le serveur, puis recopiés de là vers Vercel et GitHub ;
- les comptes d'essai du développement ne vont jamais en ligne (les domaines
  Keycloak importés sont ceux de `infra/keycloak/production/`) ;
- un pays, une base, un stockage, un Keycloak : l'ANMAPS aura les siens.

**Avant de commencer** : la PR qui apporte ce guide doit être fusionnée dans
`main`. Vercel met en ligne `main`, et le workflow « Exploitation »
(étape 6) n'apparaît dans GitHub qu'une fois sur `main`.

## Étape 1 — Supabase (base et fichiers)

1. [supabase.com](https://supabase.com) → organisation « GoldFinanceBj's Org »
   → **New project** :
   - nom : `abmed-siri-preprod` ;
   - région : **Paris (eu-west-3)** ;
   - mot de passe de la base : long, fait de lettres et de chiffres
     seulement (il entre tel quel dans une adresse), rangé dans le
     gestionnaire de mots de passe.

   L'offre gratuite suffit pour la recette, avec deux limites : fichiers de
   50 Mo au plus, et projet mis en pause après une semaine sans activité. SIRI
   accepte des fichiers jusqu'à 1 Go : en offre Pro, régler **Storage →
   Settings → Upload file size limit** sur 1 GB.
2. **Storage → New bucket** : nom `siri-bj`, case **Public bucket décochée**.
3. **Storage → Settings → S3 Connection** :
   - activer **Enable connection via S3 protocol** ;
   - noter **Endpoint** (`https://<ref>.storage.supabase.co/storage/v1/s3`)
     et **Region** ;
   - **New access key** : noter l'identifiant et le secret (le secret ne
     s'affiche qu'une fois).
4. Bouton **Connect** (en haut) → **Connection string** → méthode
   **Session pooler** (port **5432**, hôte en `.pooler.supabase.com`) :
   l'adresse de l'application comme des migrations (étape 5). Remplacer
   `[YOUR-PASSWORD]` par le mot de passe, ajouter `?sslmode=require` à la
   fin. Pas le « Transaction pooler » (port 6543) : les pages qui lancent
   plusieurs lectures à la fois y restent sans réponse (voir
   `docs/mise-en-ligne.md`, étape 1).
5. Rien d'autre à créer : les tables, c'est SIRI qui les crée (étape 6).
   SIRI n'utilise ni l'authentification ni l'API REST de Supabase ; la
   migration 0044 ferme tout accès à leurs rôles (`anon`, `authenticated`,
   `service_role`), et un test le vérifie.

## Étape 2 — Le serveur

1. Louer un VPS en France (OVH par exemple) : **Ubuntu 24.04, 4 vCPU,
   8 Go de mémoire, 80 Go de disque**. L'antivirus et Keycloak sont gourmands
   en mémoire : 4 Go ne suffisent pas. Noter son **adresse IPv4**.
2. S'y connecter et installer Docker :

   ```bash
   ssh ubuntu@ADRESSE_IP
   ```

   ```bash
   curl -fsSL https://get.docker.com | sudo sh && sudo usermod -aG docker $USER
   ```

   Se déconnecter (`exit`) puis se reconnecter, pour que Docker soit
   utilisable sans `sudo`.
3. Ouvrir les ports utiles (SSH, HTTPS et le tunnel de l'antivirus) :

   ```bash
   sudo ufw allow 22,80,443,3311/tcp && sudo ufw --force enable
   ```

4. Récupérer le code (dépôt privé) avec une clé en lecture seule :

   ```bash
   ssh-keygen -t ed25519 -N "" -f ~/.ssh/abmed-siri && cat ~/.ssh/abmed-siri.pub
   ```

   GitHub → dépôt `abmed-siri` → **Settings → Deploy keys → Add deploy key** :
   coller la ligne affichée, **Allow write access décoché**. Puis :

   ```bash
   GIT_SSH_COMMAND="ssh -i ~/.ssh/abmed-siri" git clone git@github.com:GoldFinanceBj/abmed-siri.git
   ```

5. Préparer le serveur :

   ```bash
   cd abmed-siri/infra/serveur && ./preparer.sh
   ```

   Il demande le pays (`bj`), les adresses (Entrée garde celles proposées),
   l'adresse de l'administrateur (avis sur les certificats HTTPS) et le
   courriel sortant. Pour Resend (domaine `amconseil.me` déjà vérifié) :
   serveur `smtp.resend.com`, port `465`, utilisateur `resend`, mot de passe
   = une clé d'API Resend « Sending access » créée pour SIRI ABMed.

   Il écrit deux fichiers, lisibles par vous seul :
   - `.env` : les secrets du serveur, tirés au hasard ; il ne sort jamais du
     serveur ;
   - `.env.vercel` : les variables de l'application, à compléter puis à
     recopier dans Vercel.
6. Compléter les lignes « Supabase » de `.env.vercel` avec l'étape 1 :

   ```bash
   nano .env.vercel
   ```

   | Ligne | Valeur |
   |---|---|
   | `BJ_BASE_URL` | adresse **Session pooler** (port 5432), avec `?sslmode=require` |
   | `BJ_BASE_CONNEXIONS` | `2` |
   | `BJ_S3_ENDPOINT` | Endpoint S3 |
   | `BJ_S3_REGION` | Region S3 |
   | `BJ_S3_BUCKET` | déjà rempli : `siri-bj` |
   | `BJ_S3_CLE`, `BJ_S3_SECRET` | la clé d'accès S3 |

## Étape 3 — Les adresses (GoDaddy, domaine `amconseil.me`)

**DNS → Ajouter un enregistrement**, deux fois :

| Type | Nom | Valeur |
|---|---|---|
| A | `connexion.abmed-siri` | adresse IPv4 du serveur |
| A | `services.abmed-siri` | adresse IPv4 du serveur |

L'adresse de l'application (`abmed-siri`) se pose à l'étape 4 : c'est Vercel
qui donne sa valeur.

Attendre que les adresses répondent (quelques minutes), puis démarrer le
serveur. Les certificats HTTPS ne s'obtiennent qu'une fois les adresses en
place.

```bash
docker compose up -d --build
```

La première fois, compter 5 à 10 minutes (Keycloak est construit avec
l'extension de connexion par lien magique). Vérifier :

```bash
docker compose ps
```

Tous les services doivent être `running` (ou `healthy`). Dans un navigateur,
`https://connexion.abmed-siri.amconseil.me/realms/bj-agents/.well-known/openid-configuration`
doit afficher un texte JSON.

## Étape 4 — Vercel (l'application)

1. Équipe « Gold Finance » → **Add New → Project** → importer
   `GoldFinanceBj/abmed-siri`. S'il n'est pas proposé : **Adjust GitHub App
   Permissions** et lui ouvrir le dépôt.
2. Next.js est reconnu ; ne rien changer aux commandes.
3. **Environment Variables** : sur le serveur, afficher le fichier
   (`cat .env.vercel`), tout copier, le coller dans le premier champ « Key »
   (Vercel le découpe seul). Cocher **Production** seulement et **Sensitive**.
4. **Deploy**.
5. **Settings → Domains → Add** : `abmed-siri.amconseil.me`. Vercel affiche
   un enregistrement (en général un CNAME) : l'ajouter chez GoDaddy, nom
   `abmed-siri`.

L'échéancier (relances, dépassements, analyses antivirus, envois en attente)
est appelé toutes les cinq minutes par le serveur : rien à régler dans Vercel.

## Étape 5 — GitHub (pour initialiser la base sans exposer de secret)

Dépôt `abmed-siri` → **Settings → Environments → New environment** :
`preproduction`. Dans **Deployment branches**, choisir `main` seulement.
Puis :

| Genre | Nom | Valeur |
|---|---|---|
| Secret | `BJ_BASE_URL` | adresse **Session pooler** (port **5432**), avec `?sslmode=require` |
| Secret | `BJ_KEYCLOAK_ADMIN_SECRET` | la valeur de `BJ_KEYCLOAK_ADMIN_SECRET` dans `.env.vercel` |
| Variable | `BJ_OIDC_AGENTS_EMETTEUR` | `https://connexion.abmed-siri.amconseil.me/realms/bj-agents` |

## Étape 6 — Initialiser l'instance

**Actions → Exploitation → Run workflow**, environnement `preproduction`,
pays `bj`, dans cet ordre :

1. **lister les migrations à appliquer** : 44 migrations, de 0001 à 0044 ;
2. **appliquer les migrations** ;
3. **créer le premier administrateur** : son adresse, son nom, son prénom.
   Son identité Keycloak est créée en même temps ; il se connecte par lien
   magique, à cette adresse ;
4. **charger les réglages d'exemple** (facultatif, pour la recette) : adresse
   de l'administrateur ;
5. **vérifier le journal** : « Journal BJ intact ».

Chaque lancement laisse son compte rendu dans l'onglet Actions. Ces étapes
peuvent aussi être lancées par Claude, une fois les secrets posés.

## Étape 7 — Vérifier

1. `https://abmed-siri.amconseil.me` → **Se connecter** → saisir l'adresse de
   l'administrateur → ouvrir le lien reçu → **Confirmer ma connexion**.
2. Déposer une pièce : elle passe de « en attente d'analyse » à « saine » en
   moins de cinq minutes (antivirus).
3. Produire un document : le PDF se télécharge, avec son code de
   vérification.
4. Recevoir une notification par courriel.

## Exploitation courante

- **Console d'administration de Keycloak** : jamais sur Internet. Ouvrir un
  tunnel depuis son poste, puis `http://localhost:8180` :

  ```bash
  ssh -L 8180:127.0.0.1:8180 ubuntu@ADRESSE_IP
  ```

  Identifiant `admin-temporaire`, mot de passe dans `.env` du serveur
  (`grep MDP_ADMIN_KEYCLOAK .env`). À la première visite : créer un
  administrateur nominatif dans le domaine `master`, puis supprimer
  `admin-temporaire`.
- **Mettre à jour le serveur** (nouvelle version des services) :

  ```bash
  cd ~/abmed-siri && GIT_SSH_COMMAND="ssh -i ~/.ssh/abmed-siri" git pull && cd infra/serveur && docker compose up -d --build
  ```

- **Nouvelles migrations** : Actions → Exploitation → « appliquer les
  migrations », après la fusion dans `main`.
- **Sauvegarde de Keycloak** (comptes, double facteur), chaque nuit,
  30 jours gardés : `crontab -e`, puis ajouter la ligne

  ```
  15 2 * * * mkdir -p ~/sauvegardes && cd ~/abmed-siri/infra/serveur && docker compose exec -T keycloak-base pg_dump -U keycloak keycloak | gzip > ~/sauvegardes/keycloak-$(date +\%F).sql.gz && find ~/sauvegardes -name 'keycloak-*' -mtime +30 -delete
  ```

- **Sauvegarde de SIRI** : Supabase sauvegarde la base chaque jour en offre
  Pro, pas en offre gratuite ; ces sauvegardes ne contiennent pas les
  fichiers du stockage. Une copie régulière du bucket est à prévoir avant la
  production.
- Les certificats HTTPS et les signatures de l'antivirus se renouvellent
  seuls.

## Ce qui reste à éprouver en recette

- L'étape de construction de l'extension Keycloak (Maven, dans le
  `Dockerfile`) n'a pas pu être jouée hors du serveur : le reste de la pile
  (Keycloak avec les domaines de production, HTTPS, PDF protégé par mot de
  passe, antivirus par le tunnel, échéancier) a été joué de bout en bout sur
  une machine d'essai.
- Le nom du fichier téléchargé depuis le stockage de Supabase (SIRI le fixe à
  l'enregistrement et dans l'adresse signée).
- Le temps de réponse depuis Cotonou (objectif : moins de 2 s pour 95 % des
  écrans).
