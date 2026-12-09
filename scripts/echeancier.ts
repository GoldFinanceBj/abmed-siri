// Tâches de fond d'un pays, à la main (la cron appelle /api/taches) :
//   pnpm echeancier -- --pays bj

import { base } from "@/lib/base";
import { PAYS, type CodePays } from "@/lib/pays";
import { executerTaches } from "@/modules/echeancier/taches";

const i = process.argv.indexOf("--pays");
const pays = (i > 0 ? process.argv[i + 1] : "bj") as CodePays;
if (!(pays in PAYS)) {
  console.error(`Pays inconnu : ${pays}. Pays connus : ${Object.keys(PAYS).join(", ")}.`);
  process.exit(2);
}
try {
  console.log(JSON.stringify(await executerTaches(pays), null, 2));
} finally {
  await base(pays).end({ timeout: 5 });
}
