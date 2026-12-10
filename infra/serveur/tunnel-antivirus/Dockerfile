# Tunnel TLS à clé partagée (stunnel, logiciel libre) devant l'antivirus :
# SIRI (hébergé ailleurs) joint clamd par Internet sans que clamd s'expose.
# Seul qui connaît la clé passe ; le fichier analysé est chiffré en transit.
FROM debian:12-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends stunnel4 \
 && rm -rf /var/lib/apt/lists/*
COPY stunnel.conf /etc/stunnel/siri.conf
COPY demarrer.sh /usr/local/bin/demarrer.sh
RUN chmod 755 /usr/local/bin/demarrer.sh
USER stunnel4
EXPOSE 3311
ENTRYPOINT ["/usr/local/bin/demarrer.sh"]
