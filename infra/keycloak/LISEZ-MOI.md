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

## Mise en place dans un pays

1. `pnpm run keycloak:extension`, puis construire l'image : `Dockerfile`.
2. Pour chaque domaine :
   - courriel sortant (Paramètres du domaine → Courriel) : serveur SMTP du pays ;
   - parcours de connexion `siri lien magique` (voir `bj-agents.json`,
     `authenticationFlows`), lié au navigateur (`browserFlow`) ; option de
     création des comptes : non pour les agents, oui pour les usagers ;
   - client `siri` : adresses de retour, `post.logout.redirect.uris`,
     fermeture par canal arrière (`backchannel.logout.url` :
     `https://{hôte SIRI}/api/auth/fermeture/{agents|usagers}`).
3. Les fichiers `bj-*.json` sont ceux du développement (comptes d'essai
   compris) : ne pas les importer tels quels en production.

## Développement

`docker compose -p siri-dev up -d` lance Keycloak avec l'extension (construite
au préalable) et Mailpit, qui reçoit tous les courriels :
http://127.0.0.1:8025. Comptes d'essai : `admin.essai@siri.invalid` (agents),
`usager.essai@siri.invalid` (usagers).
