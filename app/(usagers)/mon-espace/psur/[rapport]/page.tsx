import Link from "next/link";
import { notFound } from "next/navigation";
import { repondrePsurAction } from "@/app/actions/vigilance-psur";
import { Avatar } from "@/composants/avatar";
import { Coquille } from "@/composants/coquille";
import { PiecesDossier } from "@/composants/dossier/pieces";
import { Geste } from "@/composants/inspection/suites";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { aujourdhui, formatDate, formatHorodatage } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { fichePsurPortail, type FichePsur, type GestePsurLu } from "@/modules/vigilance/psur";
import { LIBELLES_DECISION_PSUR, LIBELLES_ETAT_PSUR_PORTAIL, SUITE_DECISION_PSUR, TAG_ETAT_PSUR } from "@/modules/vigilance/psur-regles";

export const metadata = { title: "Rapport périodique · SIRI" };

// Un rapport périodique vu du titulaire : ce qu'il a transmis, le fichier,
// la demande de compléments s'il y en a une (et sa réponse), puis la
// conclusion de l'agence et ce qu'elle attend de lui.

const FAITS: Record<string, string> = {
  depose: "Rapport reçu et numéroté. Déposez maintenant son fichier (PDF) : l'agence l'évalue une fois le fichier reçu.",
  reponse: "Réponse transmise : l'évaluation reprend. Joignez les documents utiles ci-dessous.",
};

const i = (k: number) => ({ "--i": k }) as React.CSSProperties;

function phrase(g: GestePsurLu): string {
  switch (g.nature) {
    case "reception":
      return g.parEspace === "usagers" ? "a déposé le rapport" : "a enregistré le rapport";
    case "complements":
      return "demande des compléments";
    case "reponse":
      return g.parEspace === "usagers" ? "a répondu" : "a enregistré votre réponse";
    case "evaluation":
      return "a conclu l'évaluation";
    case "relance":
      return "vous relance : les compléments sont attendus";
    default:
      return g.nature;
  }
}

export default async function RapportDuTitulaire({ params, searchParams }: { params: Promise<{ rapport: string }>; searchParams: Promise<{ fait?: string }> }) {
  const compte = await exigerCompte("usagers");
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  let f: FichePsur;
  try {
    f = await fichePsurPortail(sql, compte, (await params).rapport, aujourdhui(new Date(), infos.fuseau));
  } catch (e) {
    if (e instanceof Introuvable) notFound();
    throw e;
  }
  const fait = (await searchParams).fait;
  const quand = (d: Date) => formatHorodatage(d, infos.fuseau);
  const sansFichier = !f.pieces.length && f.etat !== "evalue";

  return (
    <Coquille compte={compte} pays={infos} actif="/mon-espace/psur" groupe="Mon espace" titre={f.numero}>
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/mon-espace/psur">Rapports périodiques</Link> · {f.numero}
          </div>
          <h1 className="titre">{f.produit}</h1>
          <p className="v-help">
            AMM {f.amm} · période du {formatDate(f.periodeDebut)} au {formatDate(f.periodeFin)} · reçu le {formatDate(f.recuLe)}
          </p>
        </div>
        <div className="mis-etat">
          <span className={`v-tag ${TAG_ETAT_PSUR[f.etat]}`}>{LIBELLES_ETAT_PSUR_PORTAIL[f.etat]}</span>
        </div>
      </div>
      {fait && FAITS[fait] ? (
        <p className="frm-ok par-ok" role="status">
          {FAITS[fait]}
        </p>
      ) : null}

      {f.etat === "evalue" && f.decision ? (
        <section className="v-card boite dec fait sgn-s">
          <div className="v-kicker">Conclusion de l&apos;agence</div>
          <b className="dec-v">{LIBELLES_DECISION_PSUR[f.decision]}</b>
          <p>{SUITE_DECISION_PSUR[f.decision]}</p>
          {f.commentaire ? <div className="vig-motif">{f.commentaire}</div> : null}
          {f.evalueLe ? <div className="v-help">le {quand(f.evalueLe)}</div> : null}
        </section>
      ) : f.etat === "complements" ? (
        <section className="v-card boite dec sgn-s">
          <div className="v-kicker">Compléments demandés</div>
          <b className="dec-v">L&apos;agence attend votre réponse{f.complementAvant ? ` avant le ${formatDate(f.complementAvant)}` : ""}</b>
          {f.demandeComplements ? <div className="vig-motif">{f.demandeComplements}</div> : null}
          <p className="v-help">Répondez ici, puis joignez les documents utiles dans « Le rapport et ses pièces ».</p>
          <div className="sgn-g">
            <Geste
              action={repondrePsurAction}
              cache={{ rapport: f.numero }}
              resume="Répondre…"
              aide="Votre réponse est inscrite au journal ; l'évaluation reprend."
              champs={[{ t: "texte", nom: "reponse", libelle: "Votre réponse", requis: true, lignes: 4, max: 4000 }]}
              bouton="Transmettre la réponse"
            />
          </div>
        </section>
      ) : (
        <section className="v-card par-s sgn-s">
          <h2 className="cal-h">État</h2>
          <p className="vig-et">
            {sansFichier ? "Le rapport n'a pas encore de fichier : déposez-le ci-dessous pour que l'agence l'évalue." : "L'agence évalue votre rapport. Vous serez prévenu de sa conclusion."}
          </p>
        </section>
      )}

      <div className="mis-g">
        <div className="vig-d">
          <section className="v-card par-s">
            <h2 className="cal-h">Le rapport et ses pièces</h2>
            <PiecesDossier
              objet="rapport_periodique"
              numero={f.numero}
              pieces={f.pieces}
              peutDeposer={f.peutDeposer}
              vue="usager"
              pays={infos}
              partie="le titulaire"
              vide={f.peutDeposer ? "Aucun fichier encore : déposez le rapport (PDF)." : "Aucun fichier."}
            />
          </section>
        </div>
        <div className="vig-d">
          <section className="v-card par-s">
            <h2 className="cal-h">Ce que vous avez transmis</h2>
            {f.exposition || f.securite || f.conclusionTitulaire ? (
              <dl className="defs">
                {f.exposition ? (
                  <>
                    <dt>Exposition</dt>
                    <dd>{f.exposition}</dd>
                  </>
                ) : null}
                {f.securite ? (
                  <>
                    <dt>Sécurité</dt>
                    <dd>{f.securite}</dd>
                  </>
                ) : null}
                {f.conclusionTitulaire ? (
                  <>
                    <dt>Conclusion</dt>
                    <dd>{f.conclusionTitulaire}</dd>
                  </>
                ) : null}
              </dl>
            ) : (
              <p className="v-help">{f.source === "renouvellement" ? `Rapport joint à votre demande de renouvellement ${f.dossier ?? ""}.` : "Rapport reçu par l'agence hors de la plateforme."}</p>
            )}
          </section>
        </div>
      </div>

      <section className="sec">
        <div className="sec-h">
          <h2>Historique</h2>
        </div>
        <ol className="journal">
          {[...f.gestes].reverse().map((g, k) => {
            const qui = g.par ?? "SIRI";
            return (
              <li key={k} style={i(Math.min(k, 14))}>
                <Avatar nom={qui} s={28} />
                <div>
                  <div>
                    <b>{qui}</b> {phrase(g)}
                  </div>
                  {g.motif && g.nature !== "evaluation" ? <div className="vig-motif">{g.motif}</div> : null}
                  <div className="v-help">{quand(g.le)}</div>
                </div>
              </li>
            );
          })}
        </ol>
      </section>
    </Coquille>
  );
}
