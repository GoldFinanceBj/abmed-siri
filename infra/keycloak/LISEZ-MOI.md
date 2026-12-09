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

1. `pnpm run keycloak:extension`, puis construire l'image : `Dockerfile`.
2. Pour chaque domaine :
   - courriel sortant (Paramètres du domaine → Courriel) : serveur SMTP du pays ;
   - parcours de connexion `siri lien magique` (voir `bj-agents.json`,
     `authenticationFlows`), lié au navigateur (`browserFlow`) ; option de
     création des comptes : non pour les agents, oui pour les usagers ;
   - thème de connexion (Paramètres du domaine → Thèmes) : `siri` ;
   - client `siri` : adresses de retour, `post.logout.redirect.uris`,
     fermeture par canal arrière (`backchannel.logout.url` :
     `https://{hôte SIRI}/api/auth/fermeture/{agents|usagers}`).
   - domaine des agents seulement : client de service `siri-comptes`
     (comptes de service activés, aucun parcours de connexion), rôles
     `manage-users` et `view-users` du client `realm-management`. SIRI s'en
     sert pour créer l'identité d'un agent à l'ouverture de son compte, la
     réactiver, la désactiver et fermer ses sessions
     (`{PAYS}_KEYCLOAK_ADMIN_CLIENT`, `{PAYS}_KEYCLOAK_ADMIN_SECRET`). Sans
     lui, ces gestes se font à la main dans Keycloak, à la même adresse.
3. Les fichiers `bj-*.json` sont ceux du développement (comptes d'essai
   compris) : ne pas les importer tels quels en production.

## Développement

`docker compose -p siri-dev up -d` lance Keycloak avec l'extension (construite
au préalable) et Mailpit, qui reçoit tous les courriels :
http://127.0.0.1:8025. Comptes d'essai : `admin.essai@siri.invalid` (agents),
`usager.essai@siri.invalid` (usagers).
