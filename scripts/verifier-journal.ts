// Vérifie la chaîne du journal d'un pays : chaque événement porte l'empreinte
// du précédent ; une ligne modifiée ou retirée rompt la chaîne.
//   pnpm journal:verifier -- --pays bj

import { baseDuScript } from "@/lib/base";
import { verifierJournal } from "@/lib/journal";
import { PAYS, type CodePays } from "@/lib/pays";

const i = process.argv.indexOf("--pays");
const pays = (i > 0 ? process.argv[i + 1] : "bj") as CodePays;
if (!(pays in PAYS)) {
  console.error(`Pays inconnu : ${pays}. Pays connus : ${Object.keys(PAYS).join(", ")}.`);
  process.exit(2);
}
const sql = baseDuScript(pays);
try {
  const [{ n } = { n: "0" }] = await sql<{ n: string }[]>`select count(*)::text as n from evenement`;
  const anomalies = await verifierJournal(sql);
  if (anomalies.length) {
    console.error(`Journal ${pays.toUpperCase()} : ${anomalies.length} anomalie(s) sur ${n} événements.`);
    for (const a of anomalies) console.error(`  événement ${a.evenementId} : ${a.anomalie}`);
    process.exitCode = 1;
  } else {
    console.log(`Journal ${pays.toUpperCase()} intact : ${n} événements, chaîne vérifiée.`);
  }
} finally {
  await sql.end({ timeout: 5 });
}
