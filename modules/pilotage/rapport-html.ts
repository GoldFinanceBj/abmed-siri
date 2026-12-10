// Rapports de pilotage (mensuel pour le comité ad hoc, trimestriel pour la
// tutelle) et dossier de preuves GBT, en HTML pour Gotenberg. Pur : les
// chiffres viennent déjà calculés (vue.ts, indicateurs.ts, gbt-regles.ts).
// Le rapport de la tutelle ne nomme ni agent ni dossier.

import { echapper as e } from "@/modules/documents/gabarit";
import type { LigneIndicateur } from "@/modules/pilotage/indicateurs";
import type { Mesure, Periode } from "@/modules/pilotage/regles";

export type Entete = {
  pays: { nom: string; agence: string; nomAgence: string };
  /** « 10/12/2026 à 08:12 » */
  produitLe: string;
  /** Qui l'a produit (null : non nommé, rapport de la tutelle ; le journal le garde). */
  auteur: string | null;
};

export type LigneFonction = { titre: string; mesure: Mesure | null; procedures: { titre: string; mesure: Mesure }[] };

export type ContenuRapport = Entete & {
  nature: "mensuel" | "trimestriel";
  per: Pick<Periode, "libelle" | "vs" | "du" | "au">;
  /** La période n'est pas terminée : les chiffres sont arrêtés à la date de production. */
  enCours: boolean;
  m: Mesure;
  ecarts: { entres: number | null; sortis: number | null; delais: number | null };
  fonctions: LigneFonction[];
  indicateurs: LigneIndicateur[];
  gbt: { code: string; question: string; pret: boolean; manque: string[] }[];
  /** Les dossiers en retard (null pour la tutelle : seulement leur nombre). */
  retards: { numero: string; procedure: string; etape: string; jours: number }[] | null;
  retardsTotal: number;
};

export type PiecePreuve = { libelle: string; version: number; nom: string; deposeeLe: string; par: string; sha256: string };
export type ContenuPreuves = Entete & {
  annee: number;
  indicateurs: { code: string; intitule: string; question: string; pret: boolean; preuves: { titre: string; sous: string }[]; manque: string[]; attendue: string | null; pieces: PiecePreuve[] }[];
};

const nb = (n: number) => n.toLocaleString("fr-FR").replace(/ | /g, " ");
const signe = (n: number | null, unite: string) => (n == null ? "" : n === 0 ? `stable vs ` : `${n > 0 ? "+" : "−"}${nb(Math.abs(n))}${unite} vs `);
const taux = (p: number | null) => (p == null ? "—" : `${p} %`);
const codeGbt = (c: string) => (c === "PERF" ? "Fonctions" : c);

const STYLE = `
@page { size: A4; margin: 16mm 16mm 20mm; }
* { box-sizing: border-box; }
html { font: 10pt/1.45 "Liberation Sans", "DejaVu Sans", sans-serif; color: #15201d; }
body { margin: 0; }
.entete { display: flex; justify-content: space-between; align-items: flex-start; gap: 10mm; border-bottom: .6pt solid #15201d; padding-bottom: 3.5mm; margin-bottom: 7mm; }
.entete .pays { font-weight: 600; font-size: 8pt; letter-spacing: .08em; text-transform: uppercase; }
.entete .agence { font-weight: 600; font-size: 10.5pt; margin-top: 1.2mm; max-width: 115mm; }
.entete .ref { font-size: 8.5pt; text-align: right; color: #44504c; }
h1 { font: 600 19pt/1.15 "Liberation Serif", "DejaVu Serif", serif; margin: 0 0 1.5mm; }
.chapo { color: #44504c; margin: 0 0 6mm; }
h2 { font: 600 12.5pt/1.25 "Liberation Serif", "DejaVu Serif", serif; margin: 8mm 0 2.5mm; break-after: avoid; }
h3 { font-size: 10.5pt; margin: 5mm 0 1.5mm; break-after: avoid; }
.kpis { display: grid; grid-template-columns: repeat(3, 1fr); gap: 2.5mm; margin: 0 0 2mm; }
.kpi { border: .5pt solid #b9c3bf; border-radius: 2mm; padding: 2.5mm 3mm; break-inside: avoid; }
.kpi b { display: block; font-size: 16pt; line-height: 1.1; }
.kpi span { display: block; color: #44504c; font-size: 8.5pt; margin-top: .8mm; }
.kpi.alerte b { color: #9a2d22; }
table { border-collapse: collapse; width: 100%; margin: 1mm 0 2mm; font-size: 9pt; }
th, td { border-bottom: .4pt solid #c9d1ce; padding: 1.4mm 1.8mm; text-align: left; vertical-align: top; }
th { font-size: 8pt; font-weight: 600; color: #44504c; border-bottom: .7pt solid #15201d; }
td.n, th.n { text-align: right; white-space: nowrap; }
tr { break-inside: avoid; }
tr.sous td:first-child { padding-left: 6mm; color: #44504c; }
tr.alerte td.v { color: #9a2d22; font-weight: 600; }
td.v { font-weight: 600; white-space: nowrap; }
.petit { font-size: 8pt; color: #5a6662; }
.tag { display: inline-block; padding: .3mm 2mm; border-radius: 2mm; font-size: 8pt; font-weight: 600; white-space: nowrap; }
.tag.ok { background: #dcefe4; color: #1f6b43; }
.tag.ko { background: #f7e7cf; color: #8a5a12; }
.bloc { border: .5pt solid #b9c3bf; border-radius: 2mm; padding: 3mm 3.5mm; margin: 0 0 3mm; break-inside: avoid; }
.bloc .t { display: flex; justify-content: space-between; gap: 4mm; align-items: baseline; }
.bloc .t b { font-size: 10.5pt; }
.manque { border-left: 1mm solid #c9822b; padding-left: 2.5mm; margin: 2mm 0 0; }
.manque p { margin: .5mm 0; }
ul { margin: 1mm 0 0; padding-left: 4.5mm; }
li { margin: .4mm 0; }
.mono { font-family: "Liberation Mono", "DejaVu Sans Mono", monospace; font-size: 7.5pt; word-break: break-all; }
.note { margin-top: 8mm; padding-top: 2.5mm; border-top: .4pt solid #c9d1ce; font-size: 8pt; color: #5a6662; }
@media screen { html { background: #fff; } body { padding: 14mm 16mm; max-width: 210mm; } }
`;

function entete(c: Entete, ref: string): string {
  return `<header class="entete">
  <div><div class="pays">République du ${e(c.pays.nom)}</div><div class="agence">${e(c.pays.nomAgence)} (${e(c.pays.agence)})</div></div>
  <div class="ref">${ref}<br>Produit par SIRI le ${e(c.produitLe)}${c.auteur ? `<br>par ${e(c.auteur)}` : ""}</div>
</header>`;
}

function page(titre: string, corps: string): string {
  return `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><title>${e(titre)}</title><style>${STYLE}</style></head>
<body>${corps}</body></html>`;
}

function pied(gauche: string): string {
  // Un tableau plutôt qu'une boîte flexible : le pied est rendu à part par Chromium, qui y ignore display:flex.
  return `<html><head><style>html,body{margin:0;padding:0}table{width:100%;border-collapse:collapse;font:7.5pt "Liberation Sans","DejaVu Sans",sans-serif;color:#444}td{padding:0 16mm}td+td{text-align:right;white-space:nowrap}</style></head>
<body><table><tr><td>${e(gauche)}</td><td>Page <span class="pageNumber"></span> / <span class="totalPages"></span></td></tr></table></body></html>`;
}

const cellules = (m: Mesure | null, moyen: boolean) =>
  m
    ? `<td class="n">${nb(m.entres)}</td><td class="n">${nb(m.sortis)}</td><td class="n">${taux(m.delais)}</td><td class="n">${moyen && m.sortis ? `${nb(m.moyen)} j` : "—"}</td><td class="n">${nb(m.cours)}</td><td class="n">${m.retard ? `<b>${nb(m.retard)}</b>` : "0"}</td>`
    : `<td class="n petit" colspan="6">Pas encore de procédure suivie dans SIRI</td>`;

/** Le rapport mensuel (comité ad hoc) ou trimestriel (tutelle). */
export function rapportHtml(c: ContenuRapport): { html: string; pied: string; titre: string } {
  const tutelle = c.nature === "trimestriel";
  const titre = `${tutelle ? "Rapport trimestriel de la tutelle" : "Rapport mensuel de pilotage"} · ${c.per.libelle}`;
  const m = c.m;
  const kpi = (v: string, l: string, alerte = false) => `<div class="kpi${alerte ? " alerte" : ""}"><b>${v}</b><span>${l}</span></div>`;
  const vs = e(c.per.vs);
  const kpis = [
    kpi(nb(m.entres), `dossiers reçus${c.ecarts.entres != null ? ` · ${signe(c.ecarts.entres, " %")}${vs}` : ""}`),
    kpi(nb(m.sortis), `dossiers clos${c.ecarts.sortis != null ? ` · ${signe(c.ecarts.sortis, " %")}${vs}` : ""}`),
    kpi(taux(m.delais), `clos dans les délais${c.ecarts.delais != null ? ` · ${signe(c.ecarts.delais, " pt")}${vs}` : ""}`, m.delais != null && m.delais < 75),
    kpi(nb(m.cours), "dossiers en cours à ce jour"),
    kpi(nb(c.retardsTotal), "en retard à ce jour", c.retardsTotal > 0),
    kpi(`${c.gbt.filter((g) => g.pret).length} / ${c.gbt.length}`, "indicateurs GBT prêts"),
  ].join("");

  const lignes = c.fonctions
    .map(
      (f) =>
        `<tr><td><b>${e(f.titre)}</b></td>${cellules(f.mesure, f.procedures.length === 1)}</tr>` +
        (f.procedures.length > 1 ? f.procedures.map((p) => `<tr class="sous"><td>${e(p.titre)}</td>${cellules(p.mesure, true)}</tr>`).join("") : ""),
    )
    .join("");

  const indicateurs = c.indicateurs
    .map(
      (x) =>
        `<tr${x.alerte ? ' class="alerte"' : ""}><td class="n">${x.n}</td><td><b>${e(x.titre)}</b><div class="petit">${e(x.definition)}</div></td><td class="v n">${e(x.valeur)}</td><td>${e(x.detail)}${x.cible ? `<div class="petit">Cible de l'offre : ${e(x.cible)}</div>` : '<div class="petit">Référence à fixer au cadrage</div>'}</td></tr>`,
    )
    .join("");

  const gbt = c.gbt
    .map(
      (g) =>
        `<tr><td><b>${e(codeGbt(g.code))}</b></td><td>${e(g.question)}${g.manque.length ? `<div class="petit">${g.manque.map(e).join(" ")}</div>` : ""}</td><td class="n"><span class="tag ${g.pret ? "ok" : "ko"}">${g.pret ? "Prêt" : "À compléter"}</span></td></tr>`,
    )
    .join("");

  const retards = c.retards
    ? c.retards.length
      ? `<table><thead><tr><th>Dossier</th><th>Procédure</th><th>Étape</th><th class="n">Retard</th></tr></thead><tbody>${c.retards
          .map((r) => `<tr><td>${e(r.numero)}</td><td>${e(r.procedure)}</td><td>${e(r.etape)}</td><td class="n">${nb(r.jours)} j ouvrés</td></tr>`)
          .join("")}</tbody></table>${c.retardsTotal > c.retards.length ? `<p class="petit">Et ${nb(c.retardsTotal - c.retards.length)} autres : la liste complète est dans SIRI (Pilotage).</p>` : ""}`
      : "<p>Aucun dossier en retard à ce jour.</p>"
    : `<p>${c.retardsTotal ? `${nb(c.retardsTotal)} ${c.retardsTotal > 1 ? "dossiers" : "dossier"} en retard à ce jour.` : "Aucun dossier en retard à ce jour."} Le détail reste à l'agence.</p>`;

  const corps = `${entete(c, tutelle ? "Rapport trimestriel" : "Rapport mensuel")}
<h1>${e(titre)}</h1>
<p class="chapo">Activité de l'${e(c.pays.agence)} ${c.enCours ? "depuis le début de la période, arrêtée au jour de production" : "sur la période"}, telle que l'enregistre SIRI. Délais en jours ouvrés (calendrier national), sans le temps passé chez le demandeur.${tutelle ? " Ce rapport ne nomme ni agent ni dossier." : ""}</p>
<h2>L'essentiel</h2>
<div class="kpis">${kpis}</div>
<h2>Par fonction</h2>
<table><thead><tr><th>Fonction et procédure</th><th class="n">Reçus</th><th class="n">Clos</th><th class="n">Dans les délais</th><th class="n">Délai moyen</th><th class="n">En cours</th><th class="n">En retard</th></tr></thead><tbody>${lignes}</tbody></table>
<p class="petit">« Dans les délais » : part des dossiers clos qui ont tenu leur délai réglementaire. Le délai moyen n'a de sens que pour une procédure.</p>
<h2>Dossiers en retard</h2>
${retards}
<h2>Indicateurs de suivi-évaluation</h2>
<p class="petit">Indicateurs du plan de suivi-évaluation que SIRI calcule seul. Les autres (formation, satisfaction, assistance, disponibilité) ont leur source hors de SIRI.</p>
<table><thead><tr><th class="n">N°</th><th>Indicateur</th><th class="n">Valeur</th><th>Détail</th></tr></thead><tbody>${indicateurs}</tbody></table>
<h2>Preuves pour l'évaluation GBT de l'OMS</h2>
<table><thead><tr><th>Indicateur</th><th>Question</th><th class="n">État</th></tr></thead><tbody>${gbt}</tbody></table>
<p class="note">Chiffres calculés par SIRI à partir des circuits, des dossiers et du journal d'audit chaîné. Chaque production de ce rapport est inscrite au journal avec l'empreinte SHA-256 du fichier.</p>`;
  return { html: page(titre, corps), pied: pied(`${c.pays.agence} — ${titre}`), titre };
}

/** Le dossier de preuves GBT : tous les indicateurs ou un seul. */
export function preuvesHtml(c: ContenuPreuves): { html: string; pied: string; titre: string } {
  const un = c.indicateurs.length === 1 ? c.indicateurs[0]! : null;
  const titre = un ? `Preuves GBT ${codeGbt(un.code)} · ${c.annee}` : `Dossier de preuves GBT · ${c.annee}`;
  const prets = c.indicateurs.filter((g) => g.pret).length;
  const blocs = c.indicateurs
    .map(
      (g) => `<section class="bloc">
  <div class="t"><b>${e(g.code === "PERF" ? "Suivi des performances" : `Indicateur ${g.code}`)} · ${e(g.question)}</b><span class="tag ${g.pret ? "ok" : "ko"}">${g.pret ? "Prêt" : "À compléter"}</span></div>
  <p class="petit">${e(g.intitule)}</p>
  <h3>Preuves produites par SIRI</h3>
  <ul>${g.preuves.map((p) => `<li><b>${e(p.titre)}</b> — ${e(p.sous)}</li>`).join("")}</ul>
  <h3>Pièces versées par l'agence</h3>
  ${
    g.pieces.length
      ? `<table><thead><tr><th>Pièce</th><th>Fichier</th><th>Versée le</th><th>Empreinte SHA-256</th></tr></thead><tbody>${g.pieces
          .map((p) => `<tr><td>${e(p.libelle)}</td><td>v${p.version} · ${e(p.nom)}</td><td>${e(p.deposeeLe)}<div class="petit">par ${e(p.par)}</div></td><td class="mono">${e(p.sha256)}</td></tr>`)
          .join("")}</tbody></table>`
      : `<p class="petit">Aucune pièce versée${g.attendue ? ` (attendue : ${e(g.attendue.toLowerCase())})` : ""}.</p>`
  }
  ${g.manque.length ? `<div class="manque"><b>Ce qui manque</b>${g.manque.map((x) => `<p>${e(x)}</p>`).join("")}</div>` : ""}
</section>`,
    )
    .join("");
  const corps = `${entete(c, "Dossier de preuves GBT")}
<h1>${e(titre)}</h1>
<p class="chapo">Outil mondial de référence de l'OMS (GBT) : preuves issues du travail quotidien de l'${e(c.pays.agence)} en ${c.annee}${un ? "" : ` · ${prets} ${prets > 1 ? "indicateurs prêts" : "indicateur prêt"} sur ${c.indicateurs.length}`}. Les pièces versées se consultent dans SIRI, où chaque téléchargement est journalisé ; leur empreinte permet de vérifier qu'une copie remise est intacte.</p>
${blocs}
<p class="note">Document produit par SIRI. Sa production est inscrite au journal d'audit chaîné avec l'empreinte SHA-256 du fichier.</p>`;
  return { html: page(titre, corps), pied: pied(`${c.pays.agence} — ${titre}`), titre };
}
