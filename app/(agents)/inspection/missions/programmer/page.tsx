import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Coquille } from "@/composants/coquille";
import { Icone } from "@/composants/icones";
import { Programmer, type DonneesProgrammation } from "@/composants/inspection/programmer";
import { exigerCompte, peut } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { ajouterJours } from "@/modules/circuits/jours-ouvres";
import { anneesSignees, candidats, feriesEntre, ficheMission, inspecteurs, occupations } from "@/modules/inspection/missions";
import { parametreEnVigueur } from "@/modules/inspection/parametrage";
import { aProgrammer, referenceDeSlug, slugMission } from "@/modules/inspection/programmation";
import { noteRisque } from "@/modules/inspection/regles";
import { libelle, nomenclatures } from "@/modules/referentiels/referentiels";

export const metadata = { title: "Programmer une mission · SIRI" };

// Programmation d'une mission en trois étapes (établissements, équipe, dates),
// ou correction d'une mission à valider ou à revoir (?mission=2027-T1-04).
// Les contrôles sont refaits par le serveur à l'enregistrement.

export default async function ProgrammerMission({ searchParams }: { searchParams: Promise<{ mission?: string; etablissement?: string; type?: string }> }) {
  const compte = await exigerCompte("agents");
  if (!peut(compte, "inspection.programmer")) notFound();
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const q = await searchParams;
  const jour = aujourdhui(new Date(), infos.fuseau);

  const reference = q.mission ? referenceDeSlug(q.mission) : null;
  if (q.mission && !reference) notFound();
  const m = reference ? await ficheMission(sql, reference) : null;
  if (reference && !m) notFound();
  if (m && m.statut !== "a_valider" && m.statut !== "a_revoir") redirect(`/inspection/missions/${slugMission(m.reference)}`);

  const p = await parametreEnVigueur(sql);
  if (!p) {
    return (
      <Coquille compte={compte} pays={infos} actif="/inspection/missions" groupe="Inspection" titre="Programmer une mission">
        <div className="vide-c">
          <Icone n="reglages" s={28} w={2} />
          <b>Aucun réglage d&apos;inspection en vigueur</b>
          <span className="v-help">
            Les grilles, l&apos;équipe et le circuit des missions se règlent dans <Link href="/parametrage/inspection">Paramétrage → Inspection</Link>.
          </span>
        </div>
      </Coquille>
    );
  }
  const r = p.parametre;
  const [liste, agents, pris, n, feries, signees] = await Promise.all([
    candidats(sql, jour),
    inspecteurs(sql, jour),
    occupations(sql, jour, m?.id ?? null),
    nomenclatures(sql, ["type_inspection", "categorie_etablissement"]),
    feriesEntre(sql, jour, ajouterJours(jour, 400)),
    anneesSignees(sql),
  ]);
  const prioritaires = new Map(aProgrammer(r, liste, jour).map((x, i) => [x.id, { rang: i, raison: x.raison }]));
  const niveaux = new Map(r.risque.niveaux.map((x) => [x.code, x.libelle]));
  const choisis = new Set(m?.etablissements.map((e) => e.id) ?? (q.etablissement ? [q.etablissement] : []));
  const etablissements = liste
    .filter((e) => r.grilles[e.categorie] || choisis.has(e.id))
    .map((e) => {
      const g = r.grilles[e.categorie];
      const prio = prioritaires.get(e.id);
      return {
        id: e.id,
        nom: e.nom,
        categorie: libelle(n, "categorie_etablissement", e.categorie) ?? e.categorie,
        commune: e.commune,
        niveau: e.niveau ? (niveaux.get(e.niveau) ?? e.niveau) : null,
        niveauCode: e.niveau,
        note: e.niveau ? noteRisque(r, e.niveau) : null,
        derniere: e.derniere,
        raison: prio?.raison ?? (e.aVenir ? "Mission déjà prévue" : ""),
        rang: prio ? prio.rang : null,
        aVenir: e.aVenir,
        duree: g ? `${g.duree.valeur} ${g.duree.unite === "heures" ? "h" : g.duree.valeur > 1 ? "jours" : "jour"}` : null,
        jours: g ? (g.duree.unite === "jours" ? g.duree.valeur : 1) : 1,
      };
    })
    .sort((a, b) => (a.rang ?? 1e9) - (b.rang ?? 1e9) || a.nom.localeCompare(b.nom, "fr"));

  const donnees: DonneesProgrammation = {
    jour,
    etablissements,
    types: (n.type_inspection ?? []).filter((t) => t.actif || t.code === m?.type).map((t) => ({ code: t.code, libelle: t.libelle })),
    inspecteurs: agents.map((a) => ({ id: a.id, nom: a.nom, occupations: pris.get(a.id) ?? [] })),
    feries: [...feries],
    equipe: r.equipe,
    typesSansValidation: r.types_sans_validation,
    anneesSignees: signees,
    initiale: m
      ? { etablissements: m.etablissements.map((e) => e.id), type: m.type, equipe: m.equipe.map((x) => x.id), debut: m.debut < jour ? jour : m.debut, fin: m.fin < jour ? jour : m.fin }
      : choisis.size
        ? {
            etablissements: [...choisis].filter((id) => etablissements.some((e) => e.id === id)),
            // « Programmer le suivi » (Décisions et suites) arrive avec le type SUIVI.
            type: q.type && (n.type_inspection ?? []).some((t) => t.actif && t.code === q.type) ? q.type : "",
            equipe: [],
            debut: "",
            fin: "",
          }
        : null,
    reference: m?.reference ?? null,
    motif: m?.statut === "a_revoir" ? m.motif : null,
  };

  return (
    <Coquille compte={compte} pays={infos} actif="/inspection/missions" groupe="Inspection" titre={m ? `Corriger ${m.reference}` : "Programmer une mission"}>
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/inspection/missions">Missions</Link>
            {m ? (
              <>
                {" · "}
                <Link href={`/inspection/missions/${slugMission(m.reference)}`}>{m.reference}</Link>
              </>
            ) : null}
          </div>
          <h1 className="titre">{m ? "Corriger la mission" : "Programmer une mission"}</h1>
          <p className="v-help">
            Une mission couvre un ou plusieurs établissements, avec un rapport par établissement. Réglages d&apos;inspection en vigueur : version {p.numero}.
          </p>
        </div>
      </div>
      <Programmer d={donnees} />
    </Coquille>
  );
}
