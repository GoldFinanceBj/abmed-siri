import Link from "next/link";
import { notFound } from "next/navigation";
import {
  coterSignalementAction,
  designerInstructeurAction,
  direRecevabiliteAction,
  rattacherEtablissementAction,
  rattacherMissionAction,
  transmettreResultatsAction,
} from "@/app/actions/signalements";
import { Avatar } from "@/composants/avatar";
import { Coquille } from "@/composants/coquille";
import { Icone } from "@/composants/icones";
import { Geste } from "@/composants/inspection/suites";
import { exigerCompte, peutDesignerSignalement, peutInstruireSignalement } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { aujourdhui, formatDate, formatHorodatage } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { choixInstruction, etablissementsAuChoix, ficheSignalement, type FicheSignalement } from "@/modules/inspection/signalements";
import {
  echeanceDeLigne,
  JALONS_SIGNALEMENT,
  jalonSignalement,
  LIBELLES_CANAL_SIGNALEMENT,
  LIBELLES_ETAT_SIGNALEMENT,
  LIBELLES_ORIGINE,
  LIBELLES_RISQUE,
  NIVEAU_ETAT_SIGNALEMENT,
  NIVEAU_RISQUE,
  RISQUES,
  type Risque,
} from "@/modules/inspection/signalements-regles";

export const metadata = { title: "Signalement · SIRI" };

const FAITS: Record<string, string> = {
  enregistre: "Signalement enregistré et numéroté, inscrit au journal : le directeur de l'inspection et les instructeurs sont prévenus.",
  designation: "Instruction confiée, inscrite au journal : l'inspecteur désigné est prévenu.",
  recevable: "Signalement déclaré recevable, inscrit au journal : cotez maintenant le risque pour ouvrir l'investigation.",
  classe: "Signalement classé (non recevable), avec votre motif, inscrit au journal.",
  etablissement: "Établissement rattaché, inscrit au journal.",
  cote: "Risque coté : l'investigation est ouverte et le délai de transmission des résultats court.",
  mission: "Mission d'investigation rattachée, inscrite au journal.",
  transmis: "Résultats transmis, inscrits au journal : les agents de la direction destinataire sont prévenus.",
};

const i = (k: number) => ({ "--i": k }) as React.CSSProperties;

/** Une ligne d'historique, dite en clair (le journal ne garde ni le texte du signalement ni les coordonnées du signalant). */
function phrase(h: FicheSignalement["historique"][number], f: FicheSignalement): string {
  const d = h.details;
  switch (h.operation) {
    case "recu":
      return f.canal === "formulaire" ? "a déposé le signalement en ligne" : `a enregistré le signalement (${LIBELLES_CANAL_SIGNALEMENT[f.canal].toLowerCase()})`;
    case "designation":
      return `${d.remplace ? "a confié de nouveau" : "a confié"} l'instruction à ${String(d.inspecteur ?? "")}`;
    case "recevabilite":
      return `${d.recevable ? "a déclaré le signalement recevable" : "a classé le signalement (non recevable)"}${d.instruction_prise ? " et pris l'instruction" : ""}`;
    case "etablissement":
      return `a rattaché l'établissement ${String(d.etablissement ?? "")}`;
    case "cotation":
      return `a coté le risque : ${LIBELLES_RISQUE[d.risque as Risque]?.toLowerCase() ?? String(d.risque)}`;
    case "mission":
      return `a rattaché la mission ${String(d.reference ?? "")}`;
    case "transmission":
      return `a transmis les résultats à : ${String(d.direction ?? "")}`;
    case "escalade_recevabilite":
      return "a signalé à la direction de l'inspection le dépassement du délai de recevabilité";
    case "escalade_transmission":
      return "a signalé à la direction de l'inspection le dépassement du délai de transmission";
    default:
      return h.operation;
  }
}

export default async function Signalement({ params, searchParams }: { params: Promise<{ signalement: string }>; searchParams: Promise<{ fait?: string }> }) {
  const compte = await exigerCompte("agents");
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  let f: FicheSignalement;
  try {
    f = await ficheSignalement(sql, compte, (await params).signalement);
  } catch (e) {
    if (e instanceof Introuvable) notFound();
    throw e;
  }
  const fait = (await searchParams).fait;
  const jour = aujourdhui(new Date(), infos.fuseau);
  const ouvert = f.etat !== "classe" && f.etat !== "transmis";
  const instruire = ouvert && peutInstruireSignalement(compte, f.designeId);
  const designer = ouvert && peutDesignerSignalement(compte);
  const choix = instruire || designer ? await choixInstruction(sql, f, jour) : null;
  const etablissements = instruire && f.etat === "investigation" && !f.etablissementId ? await etablissementsAuChoix(sql) : [];
  const ech = echeanceDeLigne(f, new Date());
  const cache = { signalement: f.numero };
  const rang = jalonSignalement(f.etat);
  const quand = (d: Date) => formatHorodatage(d, infos.fuseau);

  return (
    <Coquille compte={compte} pays={infos} actif="/inspection/signalements" groupe="Inspection" titre={f.numero}>
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/inspection/signalements">Signalements</Link> · {f.numero} · {LIBELLES_ORIGINE[f.origine]}
          </div>
          <h1 className="titre">{f.objet}</h1>
          <p className="v-help">
            Reçu le {quand(f.recuLe)} · {LIBELLES_CANAL_SIGNALEMENT[f.canal].toLowerCase()}
            {f.saisiPar ? `, enregistré par ${f.saisiPar}` : ""}
          </p>
        </div>
        <div className="mis-etat">
          <span className={`v-tag ${NIVEAU_ETAT_SIGNALEMENT[f.etat]}`}>{LIBELLES_ETAT_SIGNALEMENT[f.etat]}</span>
          {ech ? <span className={`v-tag ${ech.niveau}`}>{ech.texte}</span> : null}
        </div>
      </div>
      {fait && FAITS[fait] ? (
        <p className="frm-ok par-ok" role="status">
          {FAITS[fait]}
        </p>
      ) : null}

      <ol className="ses-e jal sgn-j" aria-label="Avancement">
        {JALONS_SIGNALEMENT.map((t, k) => {
          const libelle = k === 1 && f.etat === "classe" ? "Non recevable" : t;
          return (
            <li key={t} className={k < rang ? "f" : k === rang ? "c" : ""}>
              <i>{k < rang ? <Icone n="check" s={12} w={3} /> : k + 1}</i>
              {libelle}
            </li>
          );
        })}
      </ol>

      <div className="mis-g">
        <section className="v-card par-s">
          <h2 className="cal-h">Ce qui est signalé</h2>
          <dl className="defs">
            <dt>Visé</dt>
            <dd>
              {f.etablissementId ? <Link href={`/inspection/etablissements/${f.etablissementId}`}>{f.vise}</Link> : f.vise}
              {f.etablissementId ? <div className="v-help">{[f.lieu, f.commune].filter(Boolean).join(", ")}</div> : null}
            </dd>
            {f.produit ? (
              <>
                <dt>Produit</dt>
                <dd>{f.produit}</dd>
              </>
            ) : null}
            <dt>Date des faits</dt>
            <dd>{f.faitsLe ? formatDate(f.faitsLe) : "non précisée"}</dd>
            <dt>Niveau de risque</dt>
            <dd>{f.risque ? <span className={`v-tag ${NIVEAU_RISQUE[f.risque]}`}>{LIBELLES_RISQUE[f.risque]}</span> : "à coter"}</dd>
            <dt>Instruit par</dt>
            <dd>{f.designe ?? "personne encore"}</dd>
          </dl>
          <p className="sgn-d">{f.description}</p>
        </section>
        <section className="v-card par-s">
          <h2 className="cal-h">Signalant</h2>
          {f.signalant ? (
            f.signalant.nom || f.signalant.contact ? (
              <dl className="defs">
                <dt>Nom</dt>
                <dd>{f.signalant.nom ?? "non donné"}</dd>
                <dt>Contact</dt>
                <dd>{f.signalant.contact ?? "non donné"}</dd>
              </dl>
            ) : (
              <p className="v-help">Signalement anonyme : aucune coordonnée laissée.</p>
            )
          ) : (
            <p className="v-help">Les coordonnées du signalant ne sont lues que par qui instruit les signalements.</p>
          )}
          <p className="v-help">Elles n&apos;entrent ni au journal ni dans les notifications.</p>
          {designer && choix ? (
            <Geste
              action={designerInstructeurAction}
              cache={cache}
              resume={f.designeId ? "Confier à un autre inspecteur…" : "Désigner l'inspecteur qui instruit…"}
              aide="L'inspecteur désigné dit la recevabilité, cote le risque et transmet les résultats ; il est prévenu."
              champs={[
                {
                  t: "choix",
                  nom: "inspecteur",
                  libelle: "Inspecteur",
                  requis: true,
                  options: choix.instructeurs.filter((x) => x.id !== f.designeId).map((x) => ({ code: x.id, libelle: x.nom })),
                },
              ]}
              bouton="Désigner"
            />
          ) : null}
        </section>
      </div>

      {f.recevabilite ? (
        <section className={`v-card boite dec fait sgn-s`}>
          <div className="v-kicker">Recevabilité</div>
          <b className="dec-v">{f.recevable ? "Recevable" : "Non recevable"}</b>
          {f.recevabilite.motif ? <p className="dec-c">{f.recevabilite.motif}</p> : null}
          <div className="v-help">
            {f.recevabilite.par} · {quand(f.recevabilite.le)}
          </div>
        </section>
      ) : instruire ? (
        <section className="v-card boite dec sgn-s">
          <div className="v-kicker">Recevabilité</div>
          <b className="dec-v">Recevable ?</b>
          <Geste
            action={direRecevabiliteAction}
            cache={cache}
            aide="Recevable : il entre en instruction et se cote. Non recevable : il est classé, avec un motif ; le signalant le lit sur sa page de suivi, sans le motif."
            champs={[
              {
                t: "choix",
                nom: "decision",
                libelle: "Décision",
                requis: true,
                options: [
                  { code: "recevable", libelle: "Recevable" },
                  { code: "non_recevable", libelle: "Non recevable" },
                ],
              },
              { t: "texte", nom: "motif", libelle: "Motif (obligatoire si non recevable)", lignes: 2 },
            ]}
            bouton="Enregistrer"
          />
        </section>
      ) : null}

      {f.cotation ? (
        <section className="v-card boite dec fait sgn-s">
          <div className="v-kicker">Cotation du risque</div>
          <b className="dec-v">Risque {LIBELLES_RISQUE[f.risque!].toLowerCase()}</b>
          <p className="dec-c">{f.cotation.qualification}</p>
          <div className="v-help">
            {f.cotation.par} · {quand(f.cotation.le)}
          </div>
        </section>
      ) : instruire && f.etat === "a_coter" ? (
        <section className="v-card boite dec sgn-s">
          <div className="v-kicker">Cotation du risque</div>
          <Geste
            action={coterSignalementAction}
            cache={cache}
            aide="La cotation fixe la priorité de l'investigation et fait courir le délai de transmission des résultats."
            champs={[
              { t: "choix", nom: "risque", libelle: "Niveau de risque", requis: true, options: RISQUES.map((r) => ({ code: r, libelle: LIBELLES_RISQUE[r] })) },
              { t: "texte", nom: "qualification", libelle: "Qualification", requis: true, lignes: 3, max: 4000, indication: "Ce qui est en cause, le danger pour les patients, ce qu'il faut vérifier." },
            ]}
            bouton="Investiguer"
          />
        </section>
      ) : null}

      {f.etat === "investigation" && instruire && choix ? (
        <section className="v-card par-s sgn-s">
          <h2 className="cal-h">Investigation</h2>
          <div className="sgn-g">
            {!f.etablissementId ? (
              <Geste
                action={rattacherEtablissementAction}
                cache={cache}
                resume="Rattacher l'établissement visé…"
                aide="Le rattachement relie le signalement à la fiche de l'établissement et permet d'y programmer une inspection."
                champs={[{ t: "choix", nom: "etablissement", libelle: "Établissement", requis: true, options: etablissements }]}
                bouton="Rattacher"
              />
            ) : !f.mission ? (
              <>
                {choix.missions.length ? (
                  <Geste
                    action={rattacherMissionAction}
                    cache={cache}
                    resume="Rattacher la mission d'investigation…"
                    champs={[{ t: "choix", nom: "mission", libelle: "Mission", requis: true, options: choix.missions.map((m) => ({ code: m.reference, libelle: m.libelle })) }]}
                    bouton="Rattacher"
                  />
                ) : null}
                <div className="ses-a">
                  <Link className="v-btn ghost sm" href={`/inspection/missions/programmer?etablissement=${f.etablissementId}&type=INOPINEE`}>
                    Inspection inopinée
                  </Link>
                  <span className="v-help">Programmez-la, puis rattachez-la ici une fois enregistrée.</span>
                </div>
              </>
            ) : null}
            <Geste
              action={transmettreResultatsAction}
              cache={cache}
              resume="Rapport et transmission…"
              aide="Les résultats partent à la direction choisie : ses agents sont prévenus et lisent la fiche du signalement. Le signalant lit seulement que le signalement est traité."
              champs={[
                { t: "choix", nom: "direction", libelle: "Direction destinataire", requis: true, options: choix.directions.map((d) => ({ code: d.id, libelle: d.libelle })) },
                { t: "texte", nom: "resultats", libelle: "Résultats de l'investigation", requis: true, lignes: 4, max: 4000 },
              ]}
              bouton="Transmettre les résultats"
              ouvert={Boolean(f.mission)}
            />
          </div>
        </section>
      ) : null}

      {f.transmission ? (
        <section className="v-card boite dec fait sgn-s">
          <div className="v-kicker">Résultats transmis à : {f.transmission.direction}</div>
          <p className="dec-c">{f.transmission.resultats}</p>
          <div className="v-help">
            {f.transmission.par} · {quand(f.transmission.le)}
          </div>
        </section>
      ) : null}

      {f.mission || f.etablissementId ? (
        <section className="sec sgn-s">
          <div className="sec-h">
            <h2>Liens</h2>
          </div>
          <div className="fl-l">
            {f.mission ? (
              <Link className="fl" style={i(0)} href={`/inspection/missions/${f.mission.slug}`}>
                <span className="fl-t">
                  <b>Mission {f.mission.reference}</b>
                  <small>
                    Investigation sur site · rattachée par {f.mission.par}, le {quand(f.mission.rattacheeLe)}
                  </small>
                </span>
                <i />
                <Icone n="chevron" s={16} />
              </Link>
            ) : null}
            {f.etablissementId ? (
              <Link className="fl" style={i(1)} href={`/inspection/etablissements/${f.etablissementId}`}>
                <span className="fl-t">
                  <b>{f.vise}</b>
                  <small>Fiche d&apos;inspection de l&apos;établissement</small>
                </span>
                <i />
                <Icone n="chevron" s={16} />
              </Link>
            ) : null}
          </div>
        </section>
      ) : null}

      <section className="sec">
        <div className="sec-h">
          <h2>Historique</h2>
        </div>
        <ol className="journal">
          {[...f.historique].reverse().map((h, k) => {
            const qui = h.qui ?? (h.operation === "recu" ? "Signalant" : "SIRI");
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
