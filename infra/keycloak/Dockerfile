# Keycloak d'un pays, avec l'extension SIRI de connexion par lien magique.
# Construire d'abord l'extension (Java 21, Maven) : pnpm run keycloak:extension
# puis : docker build -t siri-keycloak infra/keycloak
FROM quay.io/keycloak/keycloak:26.4.7 AS construction
COPY lien-magique/target/siri-lien-magique.jar /opt/keycloak/providers/
RUN /opt/keycloak/bin/kc.sh build

FROM quay.io/keycloak/keycloak:26.4.7
COPY --from=construction /opt/keycloak/ /opt/keycloak/
ENTRYPOINT ["/opt/keycloak/bin/kc.sh"]
