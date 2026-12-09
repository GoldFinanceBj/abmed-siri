import Link from "next/link";
import { notFound } from "next/navigation";
import { annulerMissionAction, choisirFormatAction, cocherPreparationAction, renvoyerMissionAction, validerMissionAction } from "@/app/actions/inspection";
import { Coquille } from "@/composants/coquille";
import { BoutonAction } from "@/composants/formulaire";
import { Icone } from "@/composants/icones";
import { AvancementMission, periode } from "@/composants/inspection/commun";
import { ReleveTerrain } from "@/composants/inspection/releve";
import { ChoixFormat, GesteMotif } from "@/composants/inspection/gestes";
import { exigerCompte, peut, peutAnnulerMission, peutPreparerMission, peutReleverMission, peutVoirInspection } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui, formatDate, formatHorodatage, pluriel } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { ficheMission, preparation } from "@/modules/inspection/missions";
import { releveDeMission } from "@/modules/inspection/releve";
import { resumeRapports } from "@/modules/inspection/rapport";
import { LIBELLES_STATUT_RAPPORT } from "@/modules/inspection/rapport-regles";
import { resumeSuites } from "@/modules/inspection/suites";
import { LIBELLES_STATUT_PLAN } from "@/modules/inspection/suites-regles";
import { controlerEquipe, FORMATS, LIBELLES_FORMAT, referenceDeSlug, slugMission } from "@/modules/inspection/programmation";
import { libelle, nomenclatures } from "@/modules/referentiels/referentiels";

export const metadata = { title: "Mission d'inspection · SIRI" };

const FAITS: Record<string, string> = {
  validee: "Mission validée, inscrite au journal : son dossier est ouvert et l'équipe le trouve dans ses tâches.",
  renvoyee: "Mission renvoyée à l'inspection, avec votre motif.",
  annulee: "Mission annulée, inscrite au journal. Elle reste consultable.",
  format: "Format enregistré.",
  preparation: "Point de préparation enregistré, horodaté et inscrit au journal.",
  programmee: "Mission programmée, inscrite au journal.",
  corrigee: "Mission corrigée et soumise de nouveau au directeur de l'inspection.",
};

export default async function Mission({ params, searchParams }: { params: Promise<{ mission: string }>; searchParams: Promise<{ fait?: string }> }) {
  const compte = await exigerCompte("agents");
  if (!peutVoirInspection(compte)) notFound();
  const reference = referenceDeSlug((await params).mission);
  if (!reference) notFound();
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const [m, n] = await Promise.all([ficheMission(sql, reference), nomenclatures(sql, ["categorie_etablissement"])]);
  if (!m) notFound();
  const fait = (await searchParams).fait;
  const prep = preparation(m);
  const regle = controlerEquipe(m.parametre.parametre, m.equipe.length);
  const preparer = m.statut !== "annulee" && peutPreparerMission(compte, m.equipe.map((x) => x.id));
  const cache = { reference: m.reference };
  const slug = slugMission(m.reference);
  const releve = m.statut === "validee" ? await releveDeMission(sql, m.id) : null;
  const relever = m.statut === "validee" && peutReleverMission(compte, m.equipe.map((x) => x.id));
  const [rapports, suites] = m.statut === "validee" ? await Promise.all([resumeRapports(sql, m.id), resumeSuites(sql, m.id)]) : [null, null];
  const jour = aujourdhui(new Date(), infos.fuseau);
  const conclusionDe = (code: string | null) => (code ? m.parametre.parametre.conclusions.find((c) => c.code === code)?.libelle ?? code : null);

  return (
    <Coquille compte={compte} pays={infos} actif="/inspection/missions" groupe="Inspection" titre={m.reference}>
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/inspection/missions">Missions</Link> · {m.type_libelle}
          </div>
          <h1 className="titre">{m.reference}</h1>
          <p className="v-help">
            {periode(m.debut, m.fin)} · {pluriel(m.etablissements.length, "établissement")} · réglages d&apos;inspection, version {m.parametre.numero}
          </p>
        </div>
        <div className="mis-etat">
          <AvancementMission m={m} />
          {m.dossier ? (
            <Link className="v-btn" href={`/dossiers/${m.dossier.numero}`}>
              Ouvrir le dossier {m.dossier.numero}
            </Link>
          ) : null}
        </div>
      </div>
      {fait && FAITS[fait] ? (
        <p className="frm-ok par-ok" role="status">
          {FAITS[fait]}
        </p>
      ) : null}

      {m.statut !== "validee" ? (
        <section className={`v-card par-s mis-val ${m.statut}`}>
          <h2 className="cal-h">{m.statut === "annulee" ? "Mission annulée" : m.statut === "a_revoir" ? "Renvoyée par le directeur de l'inspection" : "Validation du directeur de l'inspection"}</h2>
          <p className="v-help">
            Programmée le {formatHorodatage(m.creeLe, infos.fuseau)}
            {m.creePar ? ` par ${m.creePar}` : ""}.
          </p>
          {m.motif ? <p className="mis-motif">{m.motif}</p> : null}
          {m.statut === "a_valider" ? (
            <p>La mission part dès qu&apos;elle est validée : son dossier s&apos;ouvre et l&apos;équipe la trouve dans ses tâches.</p>
          ) : null}
          {m.statut === "a_revoir" ? <p>Corrigez la mission (établissements, équipe, dates) : elle repart au directeur.</p> : null}
          <div className="cir-p">
            {m.statut === "a_valider" && peut(compte, "inspection.valider") ? (
              <BoutonAction action={validerMissionAction} cache={cache} libelle="Valider la mission" classe="v-btn" />
            ) : null}
            {m.statut === "a_revoir" && peut(compte, "inspection.programmer") ? (
              <Link className="v-btn" href={`/inspection/missions/programmer?mission=${slug}`}>
                Corriger la mission
              </Link>
            ) : null}
          </div>
          {m.statut === "a_valider" && peut(compte, "inspection.valider") ? (
            <GesteMotif action={renvoyerMissionAction} cache={cache} resume="Renvoyer…" aide="La mission revient à l'inspection, qui la corrige puis vous la soumet de nouveau." bouton="Renvoyer la mission" />
          ) : null}
          {(m.statut === "a_valider" || m.statut === "a_revoir") && peutAnnulerMission(compte) ? (
            <GesteMotif action={annulerMissionAction} cache={cache} resume="Annuler la mission…" aide="Une mission annulée reste consultable, avec son motif ; elle ne se rouvre pas." bouton="Annuler la mission" danger />
          ) : null}
        </section>
      ) : (
        <p className="v-help mis-valide">
          Validée le {formatHorodatage(m.valideLe!, infos.fuseau)}
          {m.validePar ? ` par ${m.validePar}` : ""}
          {m.creePar ? ` · programmée par ${m.creePar}` : ""}.
        </p>
      )}

      <div className="mis-g">
        <section className="v-card par-s">
          <h2 className="cal-h">{m.etablissements.length > 1 ? `Établissements (${m.etablissements.length})` : "Établissement"}</h2>
          <ul className="mis-l">
            {m.etablissements.map((e) => {
              const g = m.parametre.parametre.grilles[e.categorie];
              const r = rapports?.get(e.id);
              const su = suites?.get(e.id);
              return (
                <li key={e.id}>
                  <b>{e.nom}</b>
                  <span className="v-help">
                    {libelle(n, "categorie_etablissement", e.categorie)}
                    {e.commune ? ` · ${e.commune}` : ""}
                    {g ? ` · grille de ${pluriel(g.points.length, "point")}, ${g.duree.valeur} ${g.duree.unite === "heures" ? "h" : g.duree.valeur > 1 ? "jours" : "jour"} sur site` : ""}
                  </span>
                  {rapports ? (
                    <span className="mis-r">
                      {r ? (
                        <>
                          <span className={`v-tag ${r.statut === "approuve" || r.statut === "diffuse" ? "t-fait" : r.statut === "redaction" ? "t-cours" : "t-warn"}`}>Rapport : {LIBELLES_STATUT_RAPPORT[r.statut].toLowerCase()}</span>
                          <span className="v-help">
                            {pluriel(r.ecarts, "écart")}
                            {r.critiques ? `, dont ${pluriel(r.critiques, "critique")}` : ""}
                            {r.conclusion ? ` · ${conclusionDe(r.conclusion)}` : ""}
                          </span>
                          {su ? (
                            <span className={`v-tag ${su.statut === "cloture" || su.statut === "accepte" ? "t-fait" : su.echeance && su.echeance < jour ? "t-alerte" : "t-cours"}`}>
                              {LIBELLES_STATUT_PLAN[su.statut]}
                              {su.echeance ? ` · ${su.echeance < jour ? "échue le" : "d'ici le"} ${formatDate(su.echeance)}` : ""}
                            </span>
                          ) : null}
                        </>
                      ) : (
                        <span className="v-tag t-neutre">Rapport à ouvrir</span>
                      )}
                      <Link className="v-btn ghost sm" href={`/inspection/missions/${slug}/rapport?e=${e.id}`}>
                        {r ? "Ouvrir le rapport" : "Voir"} <Icone n="suite" s={14} />
                      </Link>
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
        <section className="v-card par-s">
          <h2 className="cal-h">Équipe</h2>
          <ul className="mis-l">
            {m.equipe.map((x, i) => (
              <li key={x.id}>
                <b>{x.nom}</b>
                <span className="v-help">{i === 0 ? "Inspecteur principal" : "Co-inspecteur"}</span>
              </li>
            ))}
          </ul>
          {regle ? <p className="frm-e">{regle.message}</p> : null}
        </section>
      </div>

      {releve ? <ReleveTerrain etablissements={m.etablissements} grilles={m.parametre.parametre.grilles} releve={releve} fuseau={infos.fuseau} relever={relever} /> : null}

      <section className="v-card par-s">
        <div className="mis-ph">
          <h2 className="cal-h">Préparation</h2>
          <span className={`v-tag ${prep.prete ? "t-fait" : "t-warn"}`}>{prep.prete ? "Prête" : "Départ bloqué"}</span>
          <span className="v-help">
            {prep.faits} sur {prep.total}
          </span>
        </div>
        {!prep.prete ? <p className="v-help">Pas de départ sans : {prep.manquants.join(", ")}.</p> : null}
        <ul className="mis-prep">
          {prep.points.map((x) => (
            <li key={x.code} className={x.fait ? "fait" : ""}>
              <span className="mis-c" aria-hidden="true">
                {x.fait ? <Icone n="check" s={14} w={2.4} /> : null}
              </span>
              <div className="mis-pt">
                <b>
                  {x.libelle}
                  {x.bloquant ? <span className="v-tag t-alerte">bloquant</span> : null}
                </b>
                <span className="v-help">{x.detail}</span>
                {x.faitLe ? (
                  <span className="v-help">
                    Fait le {formatHorodatage(x.faitLe, infos.fuseau)}
                    {x.faitPar ? ` par ${x.faitPar}` : ""}
                  </span>
                ) : null}
              </div>
              {x.code === "format" ? (
                preparer ? (
                  <ChoixFormat action={choisirFormatAction} reference={m.reference} actuel={m.format} formats={FORMATS.map((f) => ({ code: f, libelle: LIBELLES_FORMAT[f] }))} />
                ) : (
                  <span>{m.format ? LIBELLES_FORMAT[m.format] : "—"}</span>
                )
              ) : !x.fait && preparer ? (
                <BoutonAction action={cocherPreparationAction} cache={{ ...cache, point: x.code }} libelle="Fait" titre={`Marquer « ${x.libelle} » comme fait`} />
              ) : null}
            </li>
          ))}
        </ul>
        {!m.parametre.parametre.preparation.some((x) => x.code === "format") ? (
          <div className="mis-fmt">
            {preparer ? (
              <ChoixFormat action={choisirFormatAction} reference={m.reference} actuel={m.format} formats={FORMATS.map((f) => ({ code: f, libelle: LIBELLES_FORMAT[f] }))} />
            ) : (
              <span>Format : {m.format ? LIBELLES_FORMAT[m.format] : "—"}</span>
            )}
          </div>
        ) : null}
        <p className="v-help">Chaque point fait est horodaté, inscrit au journal, et ne se défait pas.</p>
      </section>
    </Coquille>
  );
}
