#!/usr/bin/env bash
# Prépare le serveur d'un pays (une seule fois) :
#   - .env          secrets du serveur (Keycloak, PDF, antivirus, échéancier),
#                   tirés au hasard ici, jamais affichés ni versionnés ;
#   - .env.vercel   variables de SIRI à recopier dans Vercel (Settings →
#                   Environment Variables → coller le contenu du fichier),
#                   après avoir complété les six lignes « Supabase ».
# Rejoué, il ne régénère rien : il redit seulement où en est la préparation.
#
#   cd infra/serveur && ./preparer.sh
set -euo pipefail
cd "$(dirname "$0")"

for outil in docker openssl; do
  command -v "$outil" >/dev/null || { echo "Il manque « $outil » sur ce serveur (voir docs/mise-en-ligne-serveur.md)."; exit 1; }
done

alea() { openssl rand -hex 32; }
encoder() { # pour une adresse : caractères réservés en %XX
  local s="$1" i c out=""
  for ((i = 0; i < ${#s}; i++)); do
    c="${s:i:1}"
    case "$c" in [a-zA-Z0-9.~_-]) out+="$c" ;; *) out+=$(printf '%%%02X' "'$c") ;; esac
  done
  printf '%s' "$out"
}
demander() { # demander VARIABLE "Question" "valeur par défaut"
  local reponse
  read -rp "$2${3:+ [$3]} : " reponse
  printf -v "$1" '%s' "${reponse:-$3}"
}

if [ -f .env ]; then
  echo "La préparation est déjà faite (.env existe) : rien n'est régénéré."
else
  echo "Préparation du serveur SIRI. Entrée = valeur proposée entre crochets."
  demander PAYS "Code du pays" "bj"
  demander DOMAINE_SIRI "Adresse de SIRI" "abmed-siri.amconseil.me"
  demander DOMAINE_CONNEXION "Adresse de la connexion (ce serveur)" "connexion.$DOMAINE_SIRI"
  demander DOMAINE_SERVICES "Adresse des services (ce serveur)" "services.$DOMAINE_SIRI"
  demander COURRIEL_ADMIN "Adresse de l'administrateur (avis des certificats HTTPS)" ""
  echo "Courriel sortant (liens de connexion, notifications) — par exemple Resend :"
  demander SMTP_HOTE "  serveur SMTP" "smtp.resend.com"
  demander SMTP_PORT "  port (SSL)" "465"
  demander SMTP_UTILISATEUR "  utilisateur" "resend"
  read -rsp "  mot de passe (clé d'API ; rien ne s'affiche) : " SMTP_MOT_DE_PASSE; echo
  demander SMTP_EXPEDITEUR "  adresse d'expédition" "siri@amconseil.me"
  demander NOM_AGENCE "Nom de l'agence dans les courriels" "ABMed"
  if [ -z "$COURRIEL_ADMIN" ] || [ -z "$SMTP_MOT_DE_PASSE" ]; then
    echo "L'adresse de l'administrateur et le mot de passe SMTP sont obligatoires. Rien n'est écrit."
    exit 1
  fi

  MDP_BASE_KEYCLOAK=$(alea)
  MDP_ADMIN_KEYCLOAK=$(alea)
  SECRET_CLIENT_AGENTS=$(alea)
  SECRET_CLIENT_USAGERS=$(alea)
  SECRET_CLIENT_COMPTES=$(alea)
  MDP_GOTENBERG=$(alea)
  CLE_ANTIVIRUS=$(alea)
  SECRET_CRON=$(alea)
  SECRET_SESSION=$(openssl rand -base64 48 | tr -d '\n')
  P=$(printf '%s' "$PAYS" | tr '[:lower:]' '[:upper:]')

  umask 077
  cat > .env <<EOF
# Secrets du serveur SIRI ($PAYS) — créé par preparer.sh le $(date +%d/%m/%Y). Ne jamais versionner.
PAYS=$PAYS
DOMAINE_SIRI=$DOMAINE_SIRI
DOMAINE_CONNEXION=$DOMAINE_CONNEXION
DOMAINE_SERVICES=$DOMAINE_SERVICES
COURRIEL_ADMIN=$COURRIEL_ADMIN
MDP_BASE_KEYCLOAK=$MDP_BASE_KEYCLOAK
ADMIN_KEYCLOAK=admin-temporaire
MDP_ADMIN_KEYCLOAK=$MDP_ADMIN_KEYCLOAK
SECRET_CLIENT_AGENTS=$SECRET_CLIENT_AGENTS
SECRET_CLIENT_USAGERS=$SECRET_CLIENT_USAGERS
SECRET_CLIENT_COMPTES=$SECRET_CLIENT_COMPTES
SMTP_HOTE=$SMTP_HOTE
SMTP_PORT=$SMTP_PORT
SMTP_UTILISATEUR=$SMTP_UTILISATEUR
SMTP_MOT_DE_PASSE=$SMTP_MOT_DE_PASSE
SMTP_EXPEDITEUR=$SMTP_EXPEDITEUR
MDP_GOTENBERG=$MDP_GOTENBERG
CLE_ANTIVIRUS=$CLE_ANTIVIRUS
SECRET_CRON=$SECRET_CRON
EOF

  cat > .env.vercel <<EOF
# Variables de SIRI pour Vercel ($PAYS) — créé par preparer.sh le $(date +%d/%m/%Y).
# 1. Compléter les six lignes « Supabase » ci-dessous (docs/mise-en-ligne-serveur.md, étape 2).
# 2. Vercel → projet → Settings → Environment Variables : coller tout le contenu.
# Ne jamais versionner ni envoyer ce fichier.
SIRI_HOTES=https://$DOMAINE_SIRI=$PAYS
${P}_SESSION_SECRET=$SECRET_SESSION
${P}_OIDC_AGENTS_EMETTEUR=https://$DOMAINE_CONNEXION/realms/$PAYS-agents
${P}_OIDC_AGENTS_CLIENT=siri
${P}_OIDC_AGENTS_SECRET=$SECRET_CLIENT_AGENTS
${P}_KEYCLOAK_ADMIN_CLIENT=siri-comptes
${P}_KEYCLOAK_ADMIN_SECRET=$SECRET_CLIENT_COMPTES
${P}_OIDC_USAGERS_EMETTEUR=https://$DOMAINE_CONNEXION/realms/$PAYS-usagers
${P}_OIDC_USAGERS_CLIENT=siri
${P}_OIDC_USAGERS_SECRET=$SECRET_CLIENT_USAGERS
${P}_GOTENBERG=https://siri:$MDP_GOTENBERG@$DOMAINE_SERVICES
${P}_ANTIVIRUS=tls-psk://siri:$CLE_ANTIVIRUS@$DOMAINE_SERVICES:3311
${P}_SMTP_URL=smtps://$(encoder "$SMTP_UTILISATEUR"):$(encoder "$SMTP_MOT_DE_PASSE")@$SMTP_HOTE:$SMTP_PORT
${P}_COURRIEL_EXPEDITEUR=SIRI $NOM_AGENCE <$SMTP_EXPEDITEUR>
${P}_CRON_SECRET=$SECRET_CRON
# Supabase (à compléter) :
${P}_BASE_URL=
${P}_S3_ENDPOINT=
${P}_S3_REGION=
${P}_S3_BUCKET=siri-$PAYS
${P}_S3_CLE=
${P}_S3_SECRET=
EOF
  echo
  echo "Écrits : .env (serveur) et .env.vercel (à compléter puis à coller dans Vercel)."
fi

echo
echo "Suite (docs/mise-en-ligne-serveur.md) :"
echo "  1. compléter les lignes Supabase de .env.vercel :  nano .env.vercel"
echo "  2. coller le contenu dans Vercel :                 cat .env.vercel"
echo "  3. démarrer le serveur :                           docker compose up -d --build"
echo "  4. secrets GitHub de l'environnement « preproduction » : étape 5 du guide."
