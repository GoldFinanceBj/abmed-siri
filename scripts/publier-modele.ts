// Publie un modèle de document depuis un fichier HTML (nouvelle version s'il
// existe déjà) : amorçage d'une instance. Ensuite, on passe par l'écran
// Paramétrage → Modèles de documents. Journalisé.
//
//   pnpm modele:publier -- --pays bj --code decision_amm --fonction rs \
//        --libelle "Décision d'AMM" --fichier infra/modeles/decision_amm.html [--interne]

import { readFile } from "node:fs/promises";
import { base } from "@/lib/base";
import { CODES_PAYS, type CodePays } from "@/lib/pays";
import { FONCTIONS, type Fonction } from "@/modules/circuits/definition";
import { publierModele } from "@/modules/documents/documents";

const args = process.argv.slice(2).filter((a) => a !== "--");
const valeur = (nom: string) => {
  const i = args.indexOf(nom);
  return i >= 0 ? args[i + 1] : undefined;
};
const pays = valeur("--pays") as CodePays | undefined;
const code = valeur("--code");
const fonction = valeur("--fonction") as Fonction | undefined;
const libelle = valeur("--libelle");
const fichier = valeur("--fichier");
if (!pays || !CODES_PAYS.includes(pays) || !code || !fonction || !FONCTIONS.includes(fonction) || !libelle || !fichier) {
  console.error(
    'Usage : pnpm modele:publier -- --pays bj --code decision_amm --fonction rs --libelle "Décision d\'AMM" --fichier modele.html [--interne]',
  );
  process.exit(2);
}

const sql = base(pays);
try {
  const r = await publierModele(sql, {
    code,
    libelle,
    fonction,
    visibilite: args.includes("--interne") ? "interne" : "dossier",
    gabarit: await readFile(fichier, "utf8"),
    compteId: null,
  });
  console.log(`Modèle ${code} publié : version ${r.numero}.`);
} finally {
  await sql.end();
}
