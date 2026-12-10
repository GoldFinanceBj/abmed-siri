# Keycloak d'un pays, avec l'extension SIRI de connexion par lien magique,
# compilée ici (Java 21, Maven) puis intégrée à l'image :
#   docker build -t siri-keycloak infra/keycloak
# Les domaines (realms) ne sont pas dans l'image : le serveur monte ceux de
# son pays (infra/serveur/compose.yaml, infra/keycloak/production/).
FROM maven:3.9.9-eclipse-temurin-21 AS extension
WORKDIR /src
COPY lien-magique/pom.xml lien-magique/pom.xml
COPY lien-magique/src lien-magique/src
RUN mvn -B -q -f lien-magique/pom.xml package

FROM quay.io/keycloak/keycloak:26.4.7 AS construction
COPY --from=extension /src/lien-magique/target/siri-lien-magique.jar /opt/keycloak/providers/
# Options fixées à la construction : base Postgres, sonde de santé (port 9000, jamais publié).
RUN /opt/keycloak/bin/kc.sh build --db=postgres --health-enabled=true

FROM quay.io/keycloak/keycloak:26.4.7
COPY --from=construction /opt/keycloak/ /opt/keycloak/
ENTRYPOINT ["/opt/keycloak/bin/kc.sh"]
