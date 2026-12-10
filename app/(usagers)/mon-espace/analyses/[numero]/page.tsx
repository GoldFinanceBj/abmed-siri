import Link from "next/link";
import { notFound } from "next/navigation";
import { repondreAnalyseAction } from "@/app/actions/laboratoire";
import { Coquille } from "@/composants/coquille";
import { TAG_RESULTAT } from "@/composants/demarches/laboratoire";
import { PiecesDossier } from "@/composants/dossier/pieces";
import { Geste } from "@/composants/inspection/suites";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { aujourdhui, formatDate, formatHorodatage } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { analyseRecue, type AnalyseRecue } from "@/modules/demarches/laboratoire";
import { LIBELLES_RESULTAT, RESULTATS } from "@/modules/demarches/laboratoire-regles";

export const metadata = { title: "Demande d'analyse · SIRI" };

// Une demande d'analyse vue du laboratoire partenaire : les échantillons et
// les essais demandés, le certificat à joindre, puis la réponse (résultat et
// conclusion). Une fois la réponse transmise, l'agence la valide et la rend.

const FAITS: Record<string, string> = {
  repondu: "Réponse transmise : l'agence la vérifie avant de la rendre. Merci.",
};

export default async function DemandeDAnalyse({ params, searchParams }: { params: Promise<{ numero: string }>; searchParams: Promise<{ fait?: string }> }) {
  const compte = await exigerCompte("usagers");
  const { pays, infos } = await paysCourant();
  let a: AnalyseRecue;
  try {
    a = await analyseRecue(base(pays), compte, (await params).numero, aujourdhui(new Date(), infos.fuseau));
  } catch (e) {
    if (e instanceof Introuvable) notFound();
    throw e;
  }
  const fait = (await searchParams).fait;
  return (
    <Coquille compte={compte} pays={infos} actif="/mon-espace/analyses" groupe="Mon espace" titre={a.numero}>
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/mon-espace/analyses">Analyses demandées</Link> · {a.numero}
          </div>
          <h1 className="titre">{a.designation}</h1>
          <p className="v-help">
            {a.lot ? `Lot ${a.lot} · ` : ""}
            {a.echantillons} échantillon{a.echantillons > 1 ? "s" : ""} · confiée à {a.laboratoire}
            {a.confieeLe ? ` le ${formatDate(a.confieeLe)}` : ""}
          </p>
        </div>
        <div className="mis-etat">
          {a.resultat ? (
            <span className={`v-tag ${TAG_RESULTAT[a.resultat]}`}>{LIBELLES_RESULTAT[a.resultat]}</span>
          ) : a.repondre ? (
            <span className={`v-tag ${a.enRetard ? "t-alerte" : "t-warn"}`}>{a.enRetard ? "Réponse en retard" : "À répondre"}</span>
          ) : (
            <span className="v-tag t-neutre">Close</span>
          )}
        </div>
      </div>
      {fait && FAITS[fait] ? (
        <p className="frm-ok par-ok" role="status">
          {FAITS[fait]}
        </p>
      ) : null}

      {a.resultat ? (
        <section className="v-card boite dec fait sgn-s">
          <div className="v-kicker">Votre réponse</div>
          <b className="dec-v">{LIBELLES_RESULTAT[a.resultat]}</b>
          {a.conclusion ? <div className="vig-motif">{a.conclusion}</div> : null}
          {a.resultatLe ? <div className="v-help">le {formatHorodatage(a.resultatLe, infos.fuseau)}</div> : null}
        </section>
      ) : a.repondre ? (
        <section className="v-card boite dec sgn-s">
          <div className="v-kicker">Réponse attendue{a.reponseAttendue ? ` avant le ${formatDate(a.reponseAttendue)}` : ""}</div>
          <b className="dec-v">{a.certificats ? "Le certificat est joint : vous pouvez répondre." : "Joignez d'abord le certificat d'analyse ci-dessous."}</b>
          <p className="v-help">Sans certificat, seule la réponse « analyse impossible » est acceptée, avec sa raison.</p>
          <div className="sgn-g">
            <Geste
              action={repondreAnalyseAction}
              cache={{ numero: a.numero }}
              resume="Répondre…"
              aide="Votre réponse est inscrite au journal ; l'agence la valide avant de la rendre."
              champs={[
                { t: "choix", nom: "resultat", libelle: "Résultat", requis: true, options: RESULTATS.map((r) => ({ code: r, libelle: LIBELLES_RESULTAT[r] })) },
                { t: "texte", nom: "conclusion", libelle: "Conclusion", requis: true, lignes: 4, max: 4000, indication: "Essais réalisés, valeurs hors spécification, ou raison de l'impossibilité." },
              ]}
              bouton="Transmettre la réponse"
              ouvert={a.certificats > 0}
            />
          </div>
        </section>
      ) : null}

      <div className="mis-g">
        <div className="vig-d">
          <section className="v-card par-s">
            <h2 className="cal-h">Ce qui est demandé</h2>
            <dl className="defs">
              <dt>Produit</dt>
              <dd>{a.designation}</dd>
              {a.lot ? (
                <>
                  <dt>Lot</dt>
                  <dd>{a.lot}</dd>
                </>
              ) : null}
              <dt>Échantillons</dt>
              <dd>{a.echantillons}</dd>
              <dt>Essais</dt>
              <dd>{a.essais}</dd>
            </dl>
          </section>
        </div>
        <div className="vig-d">
          <section className="v-card par-s">
            <h2 className="cal-h">Certificat et pièces</h2>
            <PiecesDossier
              objet="analyse_laboratoire"
              numero={a.numero}
              pieces={a.pieces}
              peutDeposer={a.peutDeposer}
              vue="usager"
              pays={infos}
              partie="le laboratoire partenaire"
              vide={a.peutDeposer ? "Aucun fichier encore : déposez le certificat d'analyse (PDF)." : "Aucun fichier."}
            />
          </section>
        </div>
      </div>
    </Coquille>
  );
}
