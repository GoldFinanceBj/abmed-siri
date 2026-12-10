import Link from "next/link";
import { notFound } from "next/navigation";
import { accuserReceptionAction } from "@/app/actions/vigilance-alertes";
import { Coquille } from "@/composants/coquille";
import { Geste } from "@/composants/inspection/suites";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { formatDate, formatHorodatage } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { alertePortail, type AlertePortail } from "@/modules/vigilance/alertes";
import { DETENTIONS, LIBELLES_DETENTION, LIBELLES_NATURE_ALERTE } from "@/modules/vigilance/alertes-regles";

export const metadata = { title: "Alerte qualité · SIRI" };

// Une alerte qualité vue d'un établissement : ce qu'il faut faire, les lots,
// les compléments de l'agence, et l'accusé de réception de chaque
// établissement que le compte représente, avec la détention des lots.

const FAITS: Record<string, string> = {
  accuse: "Accusé de réception transmis à l'agence, avec ce que vous avez déclaré sur les lots.",
};

export default async function AlerteDeLEtablissement({ params, searchParams }: { params: Promise<{ alerte: string }>; searchParams: Promise<{ fait?: string }> }) {
  const compte = await exigerCompte("usagers");
  const { pays, infos } = await paysCourant();
  let a: AlertePortail;
  try {
    a = await alertePortail(base(pays), compte, (await params).alerte);
  } catch (e) {
    if (e instanceof Introuvable) notFound();
    throw e;
  }
  const fait = (await searchParams).fait;
  const quand = (d: Date) => formatHorodatage(d, infos.fuseau);
  return (
    <Coquille compte={compte} pays={infos} actif="/mon-espace/alertes" groupe="Mon espace" titre={a.numero}>
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/mon-espace/alertes">Alertes qualité</Link> · {a.numero} · {LIBELLES_NATURE_ALERTE[a.nature]}
          </div>
          <h1 className="titre">{a.titre}</h1>
          <p className="v-help">Diffusée par l&apos;{infos.agence} le {quand(a.diffuseeLe)}</p>
        </div>
        <div className="mis-etat">
          <span className={`v-tag ${a.etat === "levee" ? "t-fait" : "t-alerte"}`}>{a.etat === "levee" ? "Levée" : "En cours"}</span>
          <span className="v-tag t-alerte">{a.mesure}</span>
        </div>
      </div>
      {fait && FAITS[fait] ? (
        <p className="frm-ok par-ok" role="status">
          {FAITS[fait]}
        </p>
      ) : null}

      {a.etat === "levee" ? (
        <section className="v-card par-s alq-levee">
          <b>Alerte levée{a.leveeLe ? ` le ${quand(a.leveeLe)}` : ""}</b>
          {a.motifLevee ? <div className="vig-motif">{a.motifLevee}</div> : null}
        </section>
      ) : null}

      <div className="mis-g">
        <div className="vig-d">
          <section className="v-card par-s alq-conduite">
            <h2 className="cal-h">Conduite à tenir</h2>
            <div className="vig-motif">{a.conseil}</div>
          </section>
          <section className="v-card par-s">
            <h2 className="cal-h">Produit concerné</h2>
            <dl className="defs">
              <dt>Produit</dt>
              <dd>{a.designation}</dd>
              <dt>Lots</dt>
              <dd>{a.lots.length ? a.lots.join(", ") : <span className="v-help">non précisés : tous les lots sont concernés</span>}</dd>
              {a.fabricant ? (
                <>
                  <dt>Fabricant déclaré</dt>
                  <dd>{a.fabricant}</dd>
                </>
              ) : null}
              <dt>Constat</dt>
              <dd className="vig-motif">{a.description}</dd>
            </dl>
            {a.complements.length ? (
              <>
                <h3 className="cal-h">Compléments de l&apos;agence</h3>
                <ul className="vig-pr">
                  {a.complements.map((c, k) => (
                    <li key={k}>
                      <div className="vig-motif">{c.texte}</div>
                      <div className="v-help">{quand(c.le)}</div>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </section>
        </div>

        <div className="vig-d">
          <section className="v-card par-s">
            <h2 className="cal-h">Accusé de réception</h2>
            {a.etat === "diffusee" ? <p className="v-help">Attendu avant le {formatDate(a.accusesAvant)}, pour chaque établissement.</p> : null}
            {a.etablissements.map((e) => (
              <div key={e.id} className="alq-et">
                <b>{e.nom}</b>
                {e.lieu ? <div className="v-help">{e.lieu}</div> : null}
                {e.accuseLe ? (
                  <dl className="defs">
                    <dt>Reçu le</dt>
                    <dd>
                      {e.accuseRecuLe ? formatDate(e.accuseRecuLe) : quand(e.accuseLe)}
                      {e.accusePar ? <div className="v-help">{e.accusePar}</div> : null}
                    </dd>
                    {e.detention ? (
                      <>
                        <dt>Lots</dt>
                        <dd>
                          {LIBELLES_DETENTION[e.detention]}
                          {e.quantite !== null ? <div className="v-help">{e.quantite} unités</div> : null}
                        </dd>
                      </>
                    ) : null}
                    {e.observation ? (
                      <>
                        <dt>Observation</dt>
                        <dd className="vig-motif">{e.observation}</dd>
                      </>
                    ) : null}
                  </dl>
                ) : a.etat === "diffusee" ? (
                  <Geste
                    action={accuserReceptionAction}
                    cache={{ alerte: a.numero, etablissement: e.id }}
                    champs={[
                      {
                        t: "choix",
                        nom: "detention",
                        libelle: "Détenez-vous les lots ?",
                        requis: true,
                        options: DETENTIONS.map((x) => ({ code: x, libelle: LIBELLES_DETENTION[x] })),
                      },
                      { t: "nombre", nom: "quantite", libelle: "Unités détenues (facultatif)", min: 0, max: 100000000, requis: false },
                      { t: "texte", nom: "observation", libelle: "Observation (facultatif)", lignes: 2, max: 1000 },
                    ]}
                    bouton="Accuser réception"
                  />
                ) : (
                  <p className="v-help">Pas d&apos;accusé : l&apos;alerte est levée.</p>
                )}
              </div>
            ))}
          </section>
        </div>
      </div>
    </Coquille>
  );
}
