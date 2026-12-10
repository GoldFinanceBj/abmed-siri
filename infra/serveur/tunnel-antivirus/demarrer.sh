#!/bin/sh
# La clé vient de l'environnement (fichier .env du serveur), jamais de l'image.
set -eu
: "${CLE_ANTIVIRUS:?CLE_ANTIVIRUS manquante}"
umask 077
printf 'siri:%s\n' "$CLE_ANTIVIRUS" > /tmp/siri-psk.txt
exec stunnel4 /etc/stunnel/siri.conf
