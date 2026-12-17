# Keycloak de SIRI

Un Keycloak par pays (TEC-05), deux domaines : `{pays}-agents` et
`{pays}-usagers`. SIRI en est le client OpenID Connect (`siri`).

## Connexion par lien magique

Pas de mot de passe : la personne saisit son adresse, reçoit un lien par
courriel, l'ouvre (sur l'appareil de son choix) et clique sur « Confirmer ma
connexion » ; la page où elle a demandé le lien poursuit seule la connexion.

L'extension est écrite pour SIRI (`lien-magique/`, Java, licence Apache 2.0) :
les extensions existantes ne sont pas libres (Phase Two : licence ELv2), ce
qui contredirait l'engagement « briques libres » de l'offre.

- Lien à usage unique, valable 10 minutes, 256 bits ; seule son empreinte
  SHA-256 est gardée, dans la session d'authentification Keycloak.
- Ouvrir le lien n'engage rien (un antivirus de messagerie peut le faire) :
  seul le bouton confirme.
- La page ne dit jamais si l'adresse est connue. Agents : aucun envoi sans
  compte actif. Usagers : le compte naît à la confirmation (option « Créer le
  compte d'une adresse inconnue »), puis Keycloak demande prénom et nom.
- Un nouveau lien annule le précédent ; un envoi par minute au plus.
- Double facteur : après le lien, code à usage unique pour qui l'a configuré
  (sous-parcours « siri double facteur »). L'exiger d'un profil se fait dans
  Keycloak (action requise « Configurer l'OTP ») ; SIRI peut en plus exiger un
  niveau d'authentification (`{PAYS}_OIDC_AGENTS_ACR`).

## Thème des pages de connexion

Thème `siri` (`lien-magique/src/main/resources/theme/siri/login`), livré dans
l'extension : mêmes couleurs, polices et carte que la page de connexion de
SIRI. Il hérite des gabarits de keycloak.v2 ; `template.ftl` (mise en page),
`resources/css/siri.css` (charte), `login-update-profile.ftl` (profil de
première connexion) et `messages/messages_fr.properties` (libellés) sont les
seuls fichiers propres. La page « Confirmer ma connexion » et le courriel du
lien suivent la même charte.

## Mise en place dans un pays

L'image se construit d'un seul geste, extension comprise (Java 21 et Maven
dans une première étape, rien à installer sur le serveur) :
`docker build -t siri-keycloak infra/keycloak`. Le serveur du pays la
construit lui-même (`infra/serveur/compose.yaml`, voir
`docs/mise-en-ligne-serveur.md`).

Les domaines importés en ligne sont ceux de `production/`, tirés de ceux du
développement par `pnpm keycloak:production` (un test vérifie qu'ils sont à
jour) :

- mêmes parcours (lien magique, double facteur), thème `siri`, durées et
  clients ;
- sans les comptes d'essai ni aucune adresse de développement ;
- les valeurs propres à l'instance sont des repères `${NOM}`, que Keycloak
  remplace à l'import par les variables du serveur : `SIRI_ORIGINE` (adresses
  de retour, de fin de session et de fermeture par canal arrière),
  `SECRET_CLIENT_AGENTS`, `SECRET_CLIENT_USAGERS`, `SECRET_CLIENT_COMPTES`,
  `SMTP_HOTE`, `SMTP_PORT`, `SMTP_UTILISATEUR`, `SMTP_MOT_DE_PASSE`,
  `SMTP_EXPEDITEUR`.

L'import ne se fait qu'une fois (un domaine existant n'est pas remplacé) :
ensuite, tout changement se fait dans la console d'administration, joignable
seulement par un tunnel SSH (`http://localhost:8180`). Depuis Internet, seule
l'administration des utilisateurs du domaine des agents répond, pour le client
de service `siri-comptes` (droits `manage-users` et `view-users`).

Les fichiers `bj-*.json` à la racine sont ceux du développement (comptes
d'essai compris) : ne jamais les importer en ligne.

## Développement

`docker compose -p siri-dev up -d` lance Keycloak avec l'extension (construite
au préalable) et Mailpit, qui reçoit tous les courriels :
http://127.0.0.1:8025. Comptes d'essai : `admin.essai@siri.invalid` (agents),
`usager.essai@siri.invalid` (usagers).
