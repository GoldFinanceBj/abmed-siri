// Premier administrateur d'un pays : rôle « administrateur » (tous les droits)
// et compte agent, rattaché à son identité Keycloak à sa première connexion
// (même adresse). Rejouable sans doublon. Journalisé.
//
// Si le client de service du pays est configuré ({PAYS}_KEYCLOAK_ADMIN_CLIENT,
// _SECRET et {PAYS}_OIDC_AGENTS_EMETTEUR), l'identité Keycloak est créée aussi
// (sans mot de passe : lien magique) ; sinon, elle se crée à la main dans
// Keycloak, à la même adresse. Sans Keycloak du tout (instance connectée par
// un lien envoyé par SIRI), il n'y a rien d'autre à créer.
//
//   pnpm amorcer -- --pays bj --courriel prenom.nom@agence.bj --nom "Nom" --prenom "Prénom"

import postgres from "postgres";
import { TOUS_LES_DROITS } from "../lib/droits.ts";
import { clientIdentites, type EtatIdentite } from "../lib/keycloak-admin.ts";

const args = process.argv.slice(2).filter((a) => a !== "--");
const valeur = (nom: string) => {
  const i = args.indexOf(nom);
  return i >= 0 ? args[i + 1] : undefined;
};
const pays = valeur("--pays");
const courriel = valeur("--courriel")?.trim().toLowerCase();
const nom = valeur("--nom");
const prenom = valeur("--prenom")?.trim() || null;
const url = pays ? process.env[`${pays.toUpperCase()}_BASE_URL`] : undefined;
if (!url || !courriel || !nom) {
  console.error('Usage : pnpm amorcer -- --pays bj --courriel adresse --nom "Nom" [--prenom "Prénom"] (avec BJ_BASE_URL)');
  process.exit(2);
}

const P = pays!.toUpperCase();
const emetteur = process.env[`${P}_OIDC_AGENTS_EMETTEUR`];
const client = process.env[`${P}_KEYCLOAK_ADMIN_CLIENT`];
const secret = process.env[`${P}_KEYCLOAK_ADMIN_SECRET`];
const identite: EtatIdentite =
  emetteur && client && secret
    ? await clientIdentites({ emetteur, client, secret }).assurer({ courriel, prenom, nom })
    : "non_configure";
if (identite === "echec") {
  console.error("Identité Keycloak : création refusée (adresse, client de service ou réseau). Rien n'est enregistré dans SIRI.");
  process.exit(1);
}

const sql = postgres(url, { max: 1, onnotice: () => {} });
try {
  await sql.begin(async (tx) => {
    const [role] = await tx<{ id: string }[]>`
      insert into role (code, libelle, profil, espace, description)
      values ('administrateur', 'Administrateur', 'administration', 'agents', 'Administration de la plateforme')
      on conflict (code) do update set libelle = excluded.libelle
      returning id`;
    for (const d of TOUS_LES_DROITS) {
      await tx`insert into role_droit (role_id, droit) values (${role!.id}, ${d}) on conflict do nothing`;
    }
    const [compte] = await tx<{ id: string }[]>`
      insert into compte (espace, courriel, nom, prenom)
      values ('agents', ${courriel}, ${nom}, ${prenom})
      on conflict (espace, courriel) do update set nom = excluded.nom
      returning id`;
    const [deja] = await tx`
      select 1 from affectation where compte_id = ${compte!.id} and role_id = ${role!.id} and (fin is null or fin >= current_date)`;
    if (!deja) await tx`insert into affectation (compte_id, role_id) values (${compte!.id}, ${role!.id})`;
    await tx`
      insert into evenement (compte_id, action, entite, entite_id, details)
      values (null, 'creation', 'compte', ${compte!.id}, ${tx.json({ amorcage: true, courriel: courriel!, identite })})`;
  });
  console.log(`Administrateur prêt : ${courriel}.`);
  console.log(
    !emetteur
      ? "Connexion par lien : sur la page de connexion, il saisit cette adresse et reçoit un lien par courriel."
      : identite === "non_configure"
        ? "Identité Keycloak : à créer à la main dans le domaine des agents, à la même adresse."
        : `Identité Keycloak : ${identite}. Il se connecte par lien magique, à cette adresse.`,
  );
} finally {
  await sql.end();
}
