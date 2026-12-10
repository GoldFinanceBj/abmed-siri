import Link from "next/link";
import { transmettrePsurAction } from "@/app/actions/vigilance-psur";
import { Geste } from "@/composants/inspection/suites";
import { formatDate, formatHorodatage } from "@/lib/format";
import type { PsurDuDossier } from "@/modules/vigilance/psur";
import { LIBELLES_DECISION_PSUR, LIBELLES_ETAT_PSUR, TAG_ETAT_PSUR } from "@/modules/vigilance/psur-regles";

// Sur un dossier de renouvellement, côté agence : la demande de rapport sur
// le dernier PSUR adressée à la vigilance, tracée avec son échéance
// (EX-RS-P3.2), et la réponse de la vigilance (EX-RS-E3.10).

export function EncartPsur({ e, numero, jour, fuseau, fait }: { e: PsurDuDossier; numero: string; jour: string; fuseau: string; fait: boolean }) {
  if (!e.demandes.length && !e.peutTransmettre && !e.empeche) return null;
  return (
    <section className="v-card boite enc-d" aria-label="Rapport sur le dernier PSUR">
      <div className="enc-d-h">
        <div>
          <div className="v-kicker">Renouvellement · vigilance</div>
          <b>Rapport sur le dernier PSUR</b>
        </div>
        {e.demandes[0] ? (
          <span className={`v-tag ${TAG_ETAT_PSUR[e.demandes[0].etat]}`}>
            {e.demandes[0].etat === "evalue" ? "Réponse reçue" : e.demandes[0].repondreAvant < jour ? "Réponse en retard" : `Réponse attendue le ${formatDate(e.demandes[0].repondreAvant)}`}
          </span>
        ) : (
          <span className="v-tag t-neutre">Pas encore demandé</span>
        )}
      </div>
      {fait ? (
        <p className="frm-ok par-ok" role="status" style={{ margin: 0 }}>
          PSUR transmis à la vigilance, avec son échéance, inscrit au journal : les évaluateurs sont prévenus, et vous le serez de leur réponse.
        </p>
      ) : null}
      {e.demandes.map((d) => (
        <dl className="defs-l" key={d.numero}>
          <dt>Demandé le</dt>
          <dd>
            {formatDate(d.demandeeLe)} · par {d.demandeePar}
            <small>
              {d.lien ? <Link href={d.lien}>{d.numero}</Link> : d.numero} · réponse attendue avant le {formatDate(d.repondreAvant)}
            </small>
          </dd>
          {d.question ? (
            <>
              <dt>Question</dt>
              <dd>{d.question}</dd>
            </>
          ) : null}
          <dt>Réponse</dt>
          <dd>
            {d.decision ? (
              <>
                <b>{LIBELLES_DECISION_PSUR[d.decision]}</b>
                {d.commentaire ? <span>{d.commentaire}</span> : null}
                <small>
                  {d.evaluePar}
                  {d.evalueLe ? ` · ${formatHorodatage(d.evalueLe, fuseau)}` : ""}
                </small>
              </>
            ) : (
              <span>
                <span className={`v-tag ${TAG_ETAT_PSUR[d.etat]}`}>{LIBELLES_ETAT_PSUR[d.etat]}</span>
              </span>
            )}
          </dd>
        </dl>
      ))}
      {e.empeche ? <p className="v-help" style={{ margin: 0 }}>{e.empeche}</p> : null}
      {e.peutTransmettre ? (
        <Geste
          action={transmettrePsurAction}
          cache={{ dossier: numero }}
          resume={e.demandes.length ? "Transmettre un nouveau PSUR à la vigilance…" : "Transmettre le dernier PSUR à la vigilance…"}
          aide="La dernière version de la pièce est remise à la vigilance, qui rend son rapport avant l'échéance ; la demande et la réponse sont tracées au journal du dossier."
          champs={[
            { t: "choix", nom: "piece", libelle: "Pièce du dossier (le PSUR)", requis: true, options: e.pieces.map((p) => ({ code: p.id, libelle: p.libelle })) },
            { t: "date", nom: "periode_debut", libelle: "Début de la période couverte", requis: true, max: jour },
            { t: "date", nom: "periode_fin", libelle: "Fin de la période couverte", requis: true, max: jour },
            { t: "date", nom: "repondre_avant", libelle: "Réponse attendue avant le", requis: true, min: jour, defaut: e.echeanceProposee },
            { t: "texte", nom: "question", libelle: "Question à la vigilance (facultatif)", lignes: 2, max: 2000 },
          ]}
          bouton="Transmettre"
        />
      ) : null}
    </section>
  );
}
