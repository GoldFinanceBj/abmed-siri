// Point de départ de l'homologation sur une instance : les rôles génériques
// et les circuits d'exemple (modules/homologation/circuit-exemple.ts) d'une
// demande d'AMM (« homologation-amm ») et d'une mesure sur une AMM
// (« homologation-mesure »), publiés s'ils n'ont pas encore de version. Avec --reglages : une nouvelle version des réglages en
// vigueur (ou du brouillon en cours), où les types sans circuit (AMM,
// renouvellement, variation, prix) le suivent ; ceux sans échantillons en
// sautent les étapes d'eux-mêmes. Les mesures suivent le leur ; sans aucun
// type de mesure, ceux de l'exemple sont ajoutés. L'autorisation d'utilisation d'urgence,
// aux délais bien plus courts, attend un circuit propre. Avec --mettre-a-jour : si la version publiée
// diffère du circuit d'exemple (déclencheurs de l'instruction ajoutés, par
// exemple), une nouvelle version est publiée ; les dossiers en cours restent
// sur la leur.
// Tout se reprend ensuite à l'écran (Paramétrage → Circuits, Rôles,
// Homologation) ; chaque geste est journalisé au nom du compte --par.
//
//   pnpm homologation:exemple -- --pays bj --par admin@abmed.bj [--reglages] [--mettre-a-jour]

import type { Auteur } from "@/modules/referentiels/saisie";
import { baseDuScript } from "@/lib/base";
import { CODES_PAYS, type CodePays } from "@/lib/pays";
import { creerRole } from "@/modules/administration/roles";
import { controlerDefinition } from "@/modules/circuits/definition";
import { publierCircuit } from "@/modules/circuits/moteur";
import { canonique } from "@/modules/parametrage/circuits";
import { CIRCUIT_AMM_EXEMPLE, CIRCUIT_MESURE_EXEMPLE, ROLES_HOMOLOGATION_EXEMPLE } from "@/modules/homologation/circuit-exemple";
import { PARAMETRE_EXEMPLE } from "@/modules/homologation/exemple";
import { enregistrerBrouillon, etatParametrage, ouvrirBrouillon, publierBrouillon } from "@/modules/homologation/parametrage";
import { schemaParametre } from "@/modules/homologation/regles";

const FAMILLES_DU_CIRCUIT: string[] = ["initiale", "renouvellement", "variation", "prix"];
const CODE = "homologation-amm";
const CODE_MESURE = "homologation-mesure";
const CIRCUITS = [
  { code: CODE, libelle: "Homologation : demande d'AMM (exemple)", definition: CIRCUIT_AMM_EXEMPLE },
  { code: CODE_MESURE, libelle: "Homologation : suspension, retrait, levée (exemple)", definition: CIRCUIT_MESURE_EXEMPLE },
];

const args = process.argv.slice(2).filter((a) => a !== "--");
const valeur = (nom: string) => {
  const i = args.indexOf(nom);
  return i >= 0 ? args[i + 1] : undefined;
};
const pays = valeur("--pays") as CodePays | undefined;
const par = valeur("--par")?.toLowerCase();
if (!pays || !CODES_PAYS.includes(pays) || !par) {
  console.error("Usage : pnpm homologation:exemple -- --pays bj --par courriel-d-un-agent [--reglages]");
  process.exit(2);
}

const sql = baseDuScript(pays);
try {
  const [c] = await sql<{ id: string }[]>`select id from compte where espace = 'agents' and courriel = ${par} and actif`;
  if (!c) throw new Error(`Aucun agent actif « ${par} ».`);
  const qui: Auteur = { compteId: c.id, adresseIp: null };

  for (const r of ROLES_HOMOLOGATION_EXEMPLE) {
    const [deja] = await sql`select 1 from role where code = ${r.code}`;
    if (deja) {
      console.log(`Rôle ${r.code} : déjà là.`);
      continue;
    }
    await creerRole(sql, qui, { code: r.code, libelle: r.libelle, profil: r.profil, description: "Rôle d'exemple de l'homologation, à relire avec l'agence." });
    console.log(`Rôle ${r.code} : créé.`);
  }

  for (const ci of CIRCUITS) {
    const [publie] = await sql<{ numero: number; definition: unknown }[]>`
      select v.numero, v.definition from circuit x join circuit_version v on v.circuit_id = x.id where x.code = ${ci.code} and v.statut = 'publiee'`;
    const attendu = controlerDefinition(ci.definition);
    const aJour = publie && attendu.ok && canonique(publie.definition) === canonique(attendu.definition);
    if (publie && (aJour || !args.includes("--mettre-a-jour"))) {
      console.log(`Circuit ${ci.code} : version ${publie.numero} publiée${aJour ? ", à jour" : " ; elle diffère de l'exemple (--mettre-a-jour pour publier la suivante)"}.`);
    } else {
      const v = await publierCircuit(sql, { code: ci.code, fonction: "rs", libelle: ci.libelle, definition: ci.definition, compteId: c.id });
      console.log(`Circuit ${ci.code} : version ${v.numero} publiée.`);
    }
  }

  if (args.includes("--reglages")) {
    // Le brouillon en cours, s'il y en a un, est repris : sa publication passe par les contrôles habituels.
    const numero = await ouvrirBrouillon(sql, qui);
    const lu = schemaParametre.safeParse((await etatParametrage(sql)).brouillon!.contenu);
    if (!lu.success) throw new Error(`Le brouillon ${numero} des réglages n'est pas complet : le terminer à l'écran (Paramétrage → Homologation).`);
    const p = lu.data;
    const suivis: string[] = [];
    // Sans aucun type de mesure, ceux de l'exemple sont ajoutés (à relire à l'écran).
    if (!p.types.some((t) => t.famille === "mesure")) {
      for (const t of PARAMETRE_EXEMPLE.types) if (t.famille === "mesure" && !p.types.some((x) => x.code === t.code)) p.types.push(structuredClone(t));
    }
    for (const t of p.types) {
      if (t.circuit) continue;
      const code = t.famille === "mesure" ? CODE_MESURE : FAMILLES_DU_CIRCUIT.includes(t.famille) ? CODE : null;
      if (!code) continue;
      t.circuit = code;
      suivis.push(`${t.libelle} (${code})`);
    }
    await enregistrerBrouillon(sql, numero, p);
    await publierBrouillon(sql, qui, numero);
    console.log(`Réglages : version ${numero} publiée${suivis.length ? ` ; circuits donnés : ${suivis.join(", ")}` : ""}.`);
  }
} finally {
  await sql.end();
}
