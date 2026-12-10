import Link from "next/link";
import { notFound } from "next/navigation";
import { controlerImportAction, deciderImportAction, programmerImportAction } from "@/app/actions/importations";
import { Avatar } from "@/composants/avatar";
import { Coquille } from "@/composants/coquille";
import { Icone } from "@/composants/icones";
import { Geste } from "@/composants/inspection/suites";
import { exigerCompte, peutControlerImport, peutDeciderImport, peutProgrammerImport } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { aujourdhui, formatDate, formatHorodatage } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { ficheImport, inspecteursImport, type FicheImport } from "@/modules/inspection/importations";
import {
  decisionProposee,
  DECISIONS_IMPORT,
  JALONS_IMPORT,
  jalonImport,
  LIBELLES_CANAL_IMPORT,
  LIBELLES_DECISION_IMPORT,
  LIBELLES_ETAT_IMPORT,
  LIBELLES_MOTIF_LOT,
  LIBELLES_POINT_ENTREE,
  LIBELLES_RISQUE_IMPORT,
  moisLisible,
  NIVEAU_DECISION_IMPORT,
  NIVEAU_ETAT_IMPORT,
  NIVEAU_RISQUE_IMPORT,
  RISQUES_IMPORT,
  type DecisionImport,
  type RisqueImport,
} from "@/modules/inspection/importations-regles";

export const metadata = { title: "Contrôle à l'importation · SIRI" };

const FAITS: Record<string, string> = {
  enregistre: "Demande enregistrée et numérotée, inscrite au journal : la direction de l'inspection est prévenue.",
  programme: "Contrôle programmé, inscrit au journal : les inspecteurs désignés et l'importateur sont prévenus.",
  controle: "Contrôle inscrit au journal : la direction de l'inspection est prévenue pour décider.",
  decide: "Décision rendue et inscrite au journal : l'importateur et les inspecteurs sont prévenus. Le code de vérification sert à la douane.",
};

const i = (k: number) => ({ "--i": k }) as React.CSSProperties;

const STATUTS_AMM: Record<string, [string, string]> = {
  valide: ["AMM valide", "t-fait"],
  suspendue: ["AMM suspendue", "t-alerte"],
  retiree: ["AMM retirée", "t-alerte"],
  expiree: ["AMM expirée", "t-alerte"],
};

const ammValable = (l: FicheImport["lotsDetail"][number], arrivee: string) =>
  l.amm !== null && l.amm.statut === "valide" && (!l.amm.expireLe || l.amm.expireLe >= arrivee);

/** Statut de l'AMM à la date d'arrivée : une AMM « valide » au référentiel peut être échue. */
function ammDe(l: FicheImport["lotsDetail"][number], arrivee: string): [string, string] {
  if (l.motif === "a_homologuer") return ["À homologuer", "t-neutre"];
  if (!l.amm) return [l.produitId ? "Sans AMM au référentiel" : "Hors référentiel", "t-warn"];
  if (l.amm.statut === "valide" && l.amm.expireLe && l.amm.expireLe < arrivee) return [`AMM échue le ${formatDate(l.amm.expireLe)}`, "t-alerte"];
  return STATUTS_AMM[l.amm.statut] ?? [`AMM ${l.amm.statut}`, "t-warn"];
}

/** Une ligne d'historique, dite en clair. */
function phrase(h: FicheImport["historique"][number], f: FicheImport): string {
  const d = h.details;
  switch (h.operation) {
    case "depot":
      return f.canal === "portail" ? "a déposé la demande depuis son espace" : `a enregistré la demande (${LIBELLES_CANAL_IMPORT[f.canal].toLowerCase()})`;
    case "programmation":
      return `${d.reprogrammation ? "a reprogrammé" : "a programmé"} le contrôle du ${formatDate(String(d.controle_prevu ?? ""))} (priorité ${LIBELLES_RISQUE_IMPORT[d.priorite as RisqueImport]?.toLowerCase() ?? String(d.priorite)}) : ${String(d.inspecteurs ?? "")}`;
    case "controle": {
      const n = Number(d.lots_non_conformes ?? 0);
      return `a inscrit le contrôle : documentaire ${d.documentaire === "conforme" ? "conforme" : "non conforme"}, physique ${d.physique === "conforme" ? "conforme" : "non conforme"}${n ? `, ${n} lot${n > 1 ? "s" : ""} non conforme${n > 1 ? "s" : ""}` : ""}`;
    }
    case "decision":
      return `a décidé : ${LIBELLES_DECISION_IMPORT[d.decision as DecisionImport]?.toLowerCase() ?? String(d.decision)}`;
    case "escalade_programmation":
      return "a signalé à la direction de l'inspection une arrivée passée sans contrôle programmé";
    default:
      return h.operation;
  }
}

export default async function ControleImport({ params, searchParams }: { params: Promise<{ controle: string }>; searchParams: Promise<{ fait?: string }> }) {
  const compte = await exigerCompte("agents");
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  let f: FicheImport;
  try {
    f = await ficheImport(sql, compte, (await params).controle);
  } catch (e) {
    if (e instanceof Introuvable) notFound();
    throw e;
  }
  const fait = (await searchParams).fait;
  const jour = aujourdhui(new Date(), infos.fuseau);
  const quand = (d: Date) => formatHorodatage(d, infos.fuseau);
  const programmer = !f.controle && !f.decisionRendue && peutProgrammerImport(compte);
  const controler = f.etat === "programme" && peutControlerImport(compte, f.designes);
  const decider = f.etat === "a_decider" && peutDeciderImport(compte);
  const inspecteurs = programmer ? await inspecteursImport(sql, jour) : [];
  const cache = { controle: f.slug };
  const rang = jalonImport(f.etat);
  const nonConformes = f.lotsDetail.filter((l) => l.conforme === false).length;
  const proposee = f.controle
    ? decisionProposee({ documentaire: f.controle.documentaire, physique: f.controle.physique, lotsNonConformes: nonConformes, lots: f.lotsDetail.length })
    : null;
  const jourDe = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: infos.fuseau }).format(d);
  const depot = jourDe(f.deposeLe);
  const arrivee = jourDe(f.arrivee);
  const vie = `${f.reglage.fraction_numerateur}/${f.reglage.fraction_denominateur}`;

  return (
    <Coquille compte={compte} pays={infos} actif="/inspection/importations" groupe="Inspection" titre={f.numero}>
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/inspection/importations">Importations</Link> · {f.numero} · {LIBELLES_CANAL_IMPORT[f.canal]}
          </div>
          <h1 className="titre">{f.importateur}</h1>
          <p className="v-help">
            Demande du {quand(f.deposeLe)}
            {f.demandeur ? `, déposée par ${f.demandeur}` : f.saisiPar ? `, enregistrée par ${f.saisiPar}` : ""} · arrivée prévue le {quand(f.arrivee)}
          </p>
        </div>
        <div className="mis-etat">
          <span className={`v-tag ${NIVEAU_ETAT_IMPORT[f.etat]}`}>{LIBELLES_ETAT_IMPORT[f.etat]}</span>
          {f.decision ? <span className={`v-tag ${NIVEAU_DECISION_IMPORT[f.decision]}`}>{LIBELLES_DECISION_IMPORT[f.decision]}</span> : null}
          <span className={`v-tag ${f.preavis >= f.preavisExige ? "t-fait" : "t-alerte"}`}>
            Préavis {Math.max(f.preavis, 0)} h{f.preavis < f.preavisExige ? ` (${f.preavisExige} h exigées)` : ""}
          </span>
        </div>
      </div>
      {fait && FAITS[fait] ? (
        <p className="frm-ok par-ok" role="status">
          {FAITS[fait]}
        </p>
      ) : null}

      <ol className="ses-e jal sgn-j" aria-label="Avancement">
        {JALONS_IMPORT.map((t, k) => (
          <li key={t} className={k < rang ? "f" : k === rang ? "c" : ""}>
            <i>{k < rang ? <Icone n="check" s={12} w={3} /> : k + 1}</i>
            {t}
          </li>
        ))}
      </ol>

      <div className="mis-g">
        <section className="v-card par-s">
          <h2 className="cal-h">Envoi</h2>
          <dl className="defs">
            <dt>Importateur</dt>
            <dd>
              <Link href={`/inspection/etablissements/${f.etablissementId}`}>{f.importateur}</Link>
            </dd>
            <dt>Autorisation</dt>
            <dd>
              {f.autorisation ? (
                <>
                  {f.autorisation.numero}{" "}
                  {f.autorisation.rattachee ? (
                    <span className={`v-tag ${f.autorisation.statut === "valide" ? "t-fait" : "t-alerte"}`}>
                      {f.autorisation.statut === "valide" ? "valide" : (f.autorisation.statut ?? "")}
                      {f.autorisation.expireLe ? ` jusqu'au ${formatDate(f.autorisation.expireLe)}` : ""}
                    </span>
                  ) : (
                    <span className="v-tag t-warn">introuvable au référentiel</span>
                  )}
                </>
              ) : (
                "non indiquée"
              )}
            </dd>
            {f.produitsAutorises.length > 0 ? (
              <>
                <dt>Produits autorisés</dt>
                <dd>
                  {f.produitsAutorises.map((p, i) => (
                    <div key={i}>
                      {p.designation} · {p.quantite}
                      {p.amm ? <span className="v-muted"> · {p.amm}</span> : null}
                    </div>
                  ))}
                </dd>
              </>
            ) : null}
            <dt>Provenance</dt>
            <dd>{f.provenance}</dd>
            <dt>Point d&apos;entrée</dt>
            <dd>{LIBELLES_POINT_ENTREE[f.pointEntree]}</dd>
            <dt>Lieu du contrôle</dt>
            <dd>{f.lieuControle}</dd>
            <dt>Chaîne du froid</dt>
            <dd>{f.chaineFroid ? `Oui, ${f.temperature ?? ""}` : "Non"}</dd>
            {f.observations ? (
              <>
                <dt>Observations</dt>
                <dd>{f.observations}</dd>
              </>
            ) : null}
          </dl>
        </section>
        <section className="v-card par-s">
          <h2 className="cal-h">Priorité</h2>
          <dl className="defs">
            <dt>Proposée</dt>
            <dd>
              <span className={`v-tag ${NIVEAU_RISQUE_IMPORT[f.risquePropose]}`}>{LIBELLES_RISQUE_IMPORT[f.risquePropose]}</span>
            </dd>
            {f.prioriteConfirmee ? (
              <>
                <dt>Retenue</dt>
                <dd>
                  <span className={`v-tag ${NIVEAU_RISQUE_IMPORT[f.priorite]}`}>{LIBELLES_RISQUE_IMPORT[f.priorite]}</span>
                </dd>
              </>
            ) : null}
            {f.programmation ? (
              <>
                <dt>Contrôle prévu</dt>
                <dd>{f.controlePrevu ? formatDate(f.controlePrevu) : ""}</dd>
                <dt>Inspecteurs</dt>
                <dd>{f.inspecteurs.join(", ")}</dd>
              </>
            ) : null}
          </dl>
          {f.raisons.length ? (
            <ul className="imx-r">
              {f.raisons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          ) : (
            <p className="v-help">Aucun facteur de risque relevé au dépôt.</p>
          )}
          {programmer ? (
            <Geste
              action={programmerImportAction}
              cache={cache}
              resume={f.programmation ? "Reprogrammer le contrôle…" : undefined}
              aide="La priorité proposée vient des facteurs ci-dessus : confirmez-la ou changez-la. Les inspecteurs désignés et l'importateur sont prévenus."
              champs={[
                { t: "choix", nom: "priorite", libelle: "Priorité", requis: true, defaut: f.priorite, options: RISQUES_IMPORT.map((r) => ({ code: r, libelle: LIBELLES_RISQUE_IMPORT[r] })) },
                { t: "date", nom: "controle_prevu", libelle: "Date du contrôle", requis: true, min: depot, defaut: f.controlePrevu ?? undefined },
                {
                  t: "cases",
                  nom: "inspecteurs",
                  libelle: inspecteurs.length ? "Inspecteurs désignés" : "Aucun inspecteur n'est habilité au contrôle à l'importation : donnez ce droit à un rôle dans le paramétrage.",
                  options: inspecteurs.map((x) => ({ code: x.id, libelle: x.nom })),
                  defaut: f.designes,
                },
              ]}
              bouton={f.programmation ? "Reprogrammer" : "Programmer le contrôle"}
              ouvert={!f.programmation}
            />
          ) : null}
        </section>
      </div>

      <section className="sec">
        <div className="sec-h">
          <h2>Lots déclarés</h2>
          <span className="v-help">
            Marge exigée à l&apos;arrivée : {f.reglage.marge_mois} mois (produit homologué), {vie} de la durée de vie (produit à homologuer).
          </span>
        </div>
        <div className="v-card tab-w">
          <table className="t">
            <thead>
              <tr>
                <th>Produit</th>
                <th>Lot</th>
                <th>Quantité</th>
                <th>Péremption</th>
                <th>Marge</th>
                <th>Statut</th>
                {f.controle ? <th>Contrôle</th> : null}
              </tr>
            </thead>
            <tbody>
              {f.lotsDetail.map((l) => {
                const [amm, niveau] = ammDe(l, arrivee);
                return (
                  <tr key={l.id}>
                    <td data-l="Produit">
                      <b>{l.produit}</b>
                      <div className="v-help">{LIBELLES_MOTIF_LOT[l.motif]}</div>
                    </td>
                    <td data-l="Lot">{l.lot}</td>
                    <td data-l="Quantité">{l.quantite}</td>
                    <td data-l="Péremption">{moisLisible(l.peremption)}</td>
                    <td data-l="Marge">
                      <span className={`v-tag ${l.marge.ok ? "t-fait" : "t-alerte"}`}>
                        {l.marge.reste} mois{l.marge.ok ? "" : ` (${l.marge.min} exigés)`}
                      </span>
                    </td>
                    <td data-l="Statut">
                      <span className={`v-tag ${niveau}`}>{amm}</span>
                      {l.amm ? <div className="v-help">{l.amm.numero}</div> : null}
                    </td>
                    {f.controle ? (
                      <td data-l="Contrôle">
                        <span className={`v-tag ${l.conforme ? "t-fait" : "t-alerte"}`}>{l.conforme ? "Conforme" : "Non conforme"}</span>
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {f.controle ? (
        <section className="v-card boite dec fait sgn-s">
          <div className="v-kicker">Contrôle sur site</div>
          <b className="dec-v">
            Documentaire {f.controle.documentaire ? "conforme" : "non conforme"} · physique {f.controle.physique ? "conforme" : "non conforme"}
          </b>
          <p className="dec-c">{f.controle.constats}</p>
          <div className="v-help">
            {f.controle.par} · {quand(f.controle.le)}
          </div>
        </section>
      ) : controler ? (
        <section className="v-card boite dec sgn-s">
          <div className="v-kicker">Contrôle sur site</div>
          <b className="dec-v">Constats</b>
          <Geste
            action={controlerImportAction}
            cache={cache}
            aide="Un lot dont la marge de péremption est insuffisante est non conforme d'office. Cochez en plus les lots non conformes au contrôle (étiquetage, aspect, température, quantité) ; ceux d'un produit dont l'AMM n'est pas valable à l'arrivée sont proposés cochés."
            champs={[
              {
                t: "choix",
                nom: "documentaire",
                libelle: "Contrôle documentaire",
                requis: true,
                options: [
                  { code: "conforme", libelle: "Conforme" },
                  { code: "non_conforme", libelle: "Non conforme" },
                ],
              },
              {
                t: "choix",
                nom: "physique",
                libelle: "Contrôle physique",
                requis: true,
                options: [
                  { code: "conforme", libelle: "Conforme" },
                  { code: "non_conforme", libelle: "Non conforme" },
                ],
              },
              {
                t: "cases",
                nom: "lots_non_conformes",
                libelle: "Lots non conformes",
                options: f.lotsDetail.filter((l) => l.marge.ok).map((l) => ({ code: l.id, libelle: `${l.produit} · lot ${l.lot}` })),
                defaut: f.lotsDetail.filter((l) => l.marge.ok && l.motif === "homologue" && l.produitId && !ammValable(l, arrivee)).map((l) => l.id),
              },
              { t: "texte", nom: "constats", libelle: "Constats", requis: true, lignes: 4, max: 4000, indication: "Documents vus, état des colis, températures relevées, écarts constatés." },
            ]}
            bouton="Inscrire le contrôle"
            ouvert
          />
        </section>
      ) : f.etat === "programme" ? (
        <p className="v-help sgn-s">Le contrôle sur site s&apos;inscrit par l&apos;un des inspecteurs désignés.</p>
      ) : null}

      {f.decisionRendue && f.decision ? (
        <section className="v-card boite dec fait sgn-s">
          <div className="v-kicker">Décision</div>
          <b className="dec-v">{LIBELLES_DECISION_IMPORT[f.decision]}</b>
          {f.decisionRendue.motif ? <p className="dec-c">{f.decisionRendue.motif}</p> : null}
          <dl className="sgn-code">
            <div>
              <dt>Code de vérification</dt>
              <dd>{f.decisionRendue.code}</dd>
            </div>
            <div>
              <dt>Pour la douane</dt>
              <dd className="imx-v">
                <Link href={`/verifier/${f.decisionRendue.code}`}>Page de vérification publique</Link>
              </dd>
            </div>
          </dl>
          <div className="v-help">
            {f.decisionRendue.par} · {quand(f.decisionRendue.le)}
          </div>
        </section>
      ) : decider && proposee ? (
        <section className="v-card boite dec sgn-s">
          <div className="v-kicker">Décision</div>
          <b className="dec-v">Proposée : {LIBELLES_DECISION_IMPORT[proposee].toLowerCase()}</b>
          <Geste
            action={deciderImportAction}
            cache={cache}
            aide="La mainlevée libère tout l'envoi ; la consignation retient les lots non conformes et libère le reste ; le refoulement renvoie l'envoi. L'importateur est prévenu ; la douane vérifie la décision par son code."
            champs={[
              { t: "choix", nom: "decision", libelle: "Décision", requis: true, defaut: proposee, options: DECISIONS_IMPORT.map((d) => ({ code: d, libelle: LIBELLES_DECISION_IMPORT[d] })) },
              { t: "texte", nom: "motif", libelle: "Motif (obligatoire sauf mainlevée)", lignes: 3, max: 2000 },
            ]}
            bouton="Rendre la décision"
            ouvert
          />
        </section>
      ) : f.etat === "a_decider" ? (
        <p className="v-help sgn-s">La décision revient à la direction de l&apos;inspection.</p>
      ) : null}

      <section className="sec">
        <div className="sec-h">
          <h2>Historique</h2>
        </div>
        <ol className="journal">
          {[...f.historique].reverse().map((h, k) => {
            const qui = h.qui ?? "SIRI";
            return (
              <li key={k} style={i(Math.min(k, 14))}>
                <Avatar nom={qui} s={28} />
                <div>
                  <div>
                    <b>{qui}</b> {phrase(h, f)}
                  </div>
                  <div className="v-help">{quand(h.le)}</div>
                </div>
              </li>
            );
          })}
        </ol>
      </section>
    </Coquille>
  );
}
