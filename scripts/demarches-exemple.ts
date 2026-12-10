// Point de départ des six autres fonctions (lot 6) sur une instance : les
// rôles génériques des fonctions (chacun avec la consultation et
// l'ouverture des démarches de sa fonction, s'il est créé ici) et les
// circuits d'exemple (modules/demarches/circuit-exemple.ts), publiés s'ils
// n'ont pas encore de version. Avec --reglages : une nouvelle version des
// types de démarches, où les types de l'exemple absents sont ajoutés (à
// relire à l'écran). Avec --mettre-a-jour : un circuit dont la version
// publiée diffère de l'exemple en reçoit une nouvelle ; les dossiers en
// cours restent sur la leur.
// Tout se reprend ensuite à l'écran (Paramétrage → Circuits, Rôles,
// Démarches des autres fonctions) ; chaque geste est journalisé au nom du
// compte --par.
//
//   pnpm demarches:exemple -- --pays bj --par admin@abmed.bj [--reglages] [--mettre-a-jour]

import type { Auteur } from "@/modules/referentiels/saisie";
import { baseDuScript } from "@/lib/base";
import { aujourdhui } from "@/lib/format";
import { CODES_PAYS, PAYS, type CodePays } from "@/lib/pays";
import { creerRole, definirDroits } from "@/modules/administration/roles";
import { controlerDefinition } from "@/modules/circuits/definition";
import { publierCircuit } from "@/modules/circuits/moteur";
import { canonique } from "@/modules/parametrage/circuits";
import { CIRCUITS_DEMARCHES_EXEMPLE, ROLES_DEMARCHES_EXEMPLE } from "@/modules/demarches/circuit-exemple";
import { PARAMETRE_EXEMPLE } from "@/modules/demarches/exemple";
import { enregistrerBrouillon, etatParametrage, ouvrirBrouillon, publierBrouillon } from "@/modules/demarches/parametrage";
import { schemaParametre } from "@/modules/demarches/regles";

/** Droits donnés à un rôle d'exemple créé ici : la consultation et l'ouverture des démarches de sa fonction. */
const DROITS_DU_ROLE: Record<string, string[]> = {
  agent_licences: ["licences.lire", "licences.ouvrir"],
  agent_marche: ["marche.lire", "marche.ouvrir"],
  agent_laboratoire: ["laboratoire.lire", "laboratoire.ouvrir"],
  agent_essais: ["essais.lire", "essais.ouvrir"],
  agent_lots: ["liberation.lire", "liberation.ouvrir"],
  agent_reglementation: ["systeme.lire", "systeme.ouvrir"],
};

const args = process.argv.slice(2).filter((a) => a !== "--");
const valeur = (nom: string) => {
  const i = args.indexOf(nom);
  return i >= 0 ? args[i + 1] : undefined;
};
const pays = valeur("--pays") as CodePays | undefined;
const par = valeur("--par")?.toLowerCase();
if (!pays || !CODES_PAYS.includes(pays) || !par) {
  console.error("Usage : pnpm demarches:exemple -- --pays bj --par courriel-d-un-agent [--reglages] [--mettre-a-jour]");
  process.exit(2);
}

const sql = baseDuScript(pays);
try {
  const [c] = await sql<{ id: string }[]>`select id from compte where espace = 'agents' and courriel = ${par} and actif`;
  if (!c) throw new Error(`Aucun agent actif « ${par} ».`);
  const qui: Auteur = { compteId: c.id, adresseIp: null };
  const jour = aujourdhui(new Date(), PAYS[pays].fuseau);

  for (const r of ROLES_DEMARCHES_EXEMPLE) {
    const [deja] = await sql`select 1 from role where code = ${r.code}`;
    if (deja) {
      console.log(`Rôle ${r.code} : déjà là.`);
      continue;
    }
    await creerRole(sql, qui, { code: r.code, libelle: r.libelle, profil: r.profil, description: "Rôle d'exemple des autres fonctions, à relire avec l'agence." });
    const droits = DROITS_DU_ROLE[r.code];
    if (droits) await definirDroits(sql, qui, r.code, droits, jour);
    console.log(`Rôle ${r.code} : créé${droits ? ` (${droits.join(", ")})` : ""}.`);
  }

  for (const ci of CIRCUITS_DEMARCHES_EXEMPLE) {
    const [publie] = await sql<{ numero: number; definition: unknown }[]>`
      select v.numero, v.definition from circuit x join circuit_version v on v.circuit_id = x.id where x.code = ${ci.code} and v.statut = 'publiee'`;
    const attendu = controlerDefinition(ci.definition);
    const aJour = publie && attendu.ok && canonique(publie.definition) === canonique(attendu.definition);
    if (publie && (aJour || !args.includes("--mettre-a-jour"))) {
      console.log(`Circuit ${ci.code} : version ${publie.numero} publiée${aJour ? ", à jour" : " ; elle diffère de l'exemple (--mettre-a-jour pour publier la suivante)"}.`);
    } else {
      const v = await publierCircuit(sql, { code: ci.code, fonction: ci.fonction, libelle: ci.libelle, definition: ci.definition, compteId: c.id });
      console.log(`Circuit ${ci.code} : version ${v.numero} publiée.`);
    }
  }

  if (args.includes("--reglages")) {
    // Le brouillon en cours, s'il y en a un, est repris : sa publication passe par les contrôles habituels.
    const numero = await ouvrirBrouillon(sql, qui);
    const lu = schemaParametre.safeParse((await etatParametrage(sql)).brouillon!.contenu ?? { types: [] });
    if (!lu.success) throw new Error(`Le brouillon ${numero} des démarches n'est pas complet : le terminer à l'écran (Paramétrage → Démarches des autres fonctions).`);
    const p = lu.data;
    const ajoutes: string[] = [];
    for (const t of PARAMETRE_EXEMPLE.types) {
      if (p.types.some((x) => x.code === t.code)) continue;
      p.types.push(structuredClone(t));
      ajoutes.push(t.libelle);
    }
    await enregistrerBrouillon(sql, numero, p);
    await publierBrouillon(sql, qui, numero);
    console.log(`Types de démarches : version ${numero} publiée${ajoutes.length ? ` ; ajoutés : ${ajoutes.join(", ")}` : ""}.`);
  }
} finally {
  await sql.end();
}
