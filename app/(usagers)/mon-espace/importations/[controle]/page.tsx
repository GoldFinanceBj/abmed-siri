import Link from "next/link";
import { notFound } from "next/navigation";
import { Coquille } from "@/composants/coquille";
import { Icone } from "@/composants/icones";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { formatDate, formatHorodatage } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { ficheImport, type FicheImport } from "@/modules/inspection/importations";
import {
  ETAT_POUR_L_IMPORTATEUR,
  JALONS_IMPORT,
  jalonImport,
  LIBELLES_DECISION_IMPORT,
  LIBELLES_ETAT_IMPORT,
  LIBELLES_MOTIF_LOT,
  LIBELLES_POINT_ENTREE,
  moisLisible,
  NIVEAU_DECISION_IMPORT,
  NIVEAU_ETAT_IMPORT,
} from "@/modules/inspection/importations-regles";

// Ce que l'importateur lit de sa demande : l'état, ses lots et leur marge,
// la décision et son code. Ni la priorité, ni les constats, ni les noms des
// inspecteurs (ficheImport ne les rend pas à un usager).

export const metadata = { title: "Ma demande de contrôle · SIRI" };

export default async function MaDemandeImport({ params, searchParams }: { params: Promise<{ controle: string }>; searchParams: Promise<{ fait?: string }> }) {
  const compte = await exigerCompte("usagers");
  const { pays, infos } = await paysCourant();
  let f: FicheImport;
  try {
    f = await ficheImport(base(pays), compte, (await params).controle);
  } catch (e) {
    if (e instanceof Introuvable) notFound();
    throw e;
  }
  const depose = (await searchParams).fait === "depose";
  const quand = (d: Date) => formatHorodatage(d, infos.fuseau);
  const rang = jalonImport(f.etat);
  const horsDelai = f.preavis < f.preavisExige;
  const horsMarge = f.lotsDetail.filter((l) => !l.marge.ok).length;

  return (
    <Coquille compte={compte} pays={infos} actif="/mon-espace/importations" groupe="Mon espace" titre={f.numero}>
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/mon-espace/importations">Mes importations</Link> · {f.numero}
          </div>
          <h1 className="titre">{f.importateur}</h1>
          <p className="v-help">
            Demande du {quand(f.deposeLe)} · arrivée prévue le {quand(f.arrivee)}
          </p>
        </div>
        <div className="mis-etat">
          {f.decision ? (
            <span className={`v-tag ${NIVEAU_DECISION_IMPORT[f.decision]}`}>{LIBELLES_DECISION_IMPORT[f.decision]}</span>
          ) : (
            <span className={`v-tag ${NIVEAU_ETAT_IMPORT[f.etat]}`}>{LIBELLES_ETAT_IMPORT[f.etat]}</span>
          )}
        </div>
      </div>
      {depose ? (
        <p className={horsDelai ? "frm-e" : "frm-ok par-ok"} role="status">
          Demande {f.numero} reçue : l&apos;inspection est prévenue.
          {horsDelai
            ? ` Le préavis est de ${Math.max(f.preavis, 0)} h, moins des ${f.preavisExige} h exigées : le contrôle pourrait ne pas avoir lieu avant l'arrivée.`
            : ""}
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
          <h2 className="cal-h">Où en est la demande</h2>
          <p>{ETAT_POUR_L_IMPORTATEUR[f.etat]}</p>
          {f.controlePrevu && !f.decision ? (
            <p className="v-help">
              Contrôle prévu le {formatDate(f.controlePrevu)}, au lieu indiqué : {f.lieuControle}.
            </p>
          ) : null}
          {horsMarge && !f.controle ? (
            <p className="v-help">
              {horsMarge > 1
                ? `${horsMarge} lots n'ont pas la marge de péremption exigée à l'arrivée : ils seront déclarés non conformes au contrôle.`
                : "1 lot n'a pas la marge de péremption exigée à l'arrivée : il sera déclaré non conforme au contrôle."}
            </p>
          ) : null}
        </section>
        <section className="v-card par-s">
          <h2 className="cal-h">Envoi</h2>
          <dl className="defs">
            <dt>Autorisation</dt>
            <dd>{f.autorisation?.numero ?? "non indiquée"}</dd>
            <dt>Provenance</dt>
            <dd>{f.provenance}</dd>
            <dt>Point d&apos;entrée</dt>
            <dd>{LIBELLES_POINT_ENTREE[f.pointEntree]}</dd>
            <dt>Lieu du contrôle</dt>
            <dd>{f.lieuControle}</dd>
            <dt>Chaîne du froid</dt>
            <dd>{f.chaineFroid ? `Oui, ${f.temperature ?? ""}` : "Non"}</dd>
          </dl>
        </section>
      </div>

      {f.decisionRendue && f.decision ? (
        <section className="v-card boite dec fait sgn-s">
          <div className="v-kicker">Décision du {quand(f.decisionRendue.le)}</div>
          <b className="dec-v">{LIBELLES_DECISION_IMPORT[f.decision]}</b>
          {f.decisionRendue.motif ? <p className="dec-c">{f.decisionRendue.motif}</p> : null}
          <dl className="sgn-code">
            <div>
              <dt>Code de vérification</dt>
              <dd>{f.decisionRendue.code}</dd>
            </div>
            <div>
              <dt>À présenter à la douane</dt>
              <dd className="imx-v">
                Elle vérifie la décision sur <Link href={`/verifier/${f.decisionRendue.code}`}>la page de vérification</Link>.
              </dd>
            </div>
          </dl>
        </section>
      ) : null}

      <section className="sec">
        <div className="sec-h">
          <h2>Lots déclarés</h2>
        </div>
        <div className="v-card tab-w">
          <table className="t">
            <thead>
              <tr>
                <th>Produit</th>
                <th>Lot</th>
                <th>Quantité</th>
                <th>Péremption</th>
                <th>Marge à l&apos;arrivée</th>
                {f.decision ? <th>Issue</th> : null}
              </tr>
            </thead>
            <tbody>
              {f.lotsDetail.map((l) => (
                <tr key={l.id}>
                  <td data-l="Produit">
                    <b>{l.produit}</b>
                    <div className="v-help">{LIBELLES_MOTIF_LOT[l.motif]}</div>
                  </td>
                  <td data-l="Lot">{l.lot}</td>
                  <td data-l="Quantité">{l.quantite}</td>
                  <td data-l="Péremption">{moisLisible(l.peremption)}</td>
                  <td data-l="Marge à l'arrivée">
                    <span className={`v-tag ${l.marge.ok ? "t-fait" : "t-alerte"}`}>
                      {l.marge.reste} mois{l.marge.ok ? "" : ` (${l.marge.min} exigés)`}
                    </span>
                  </td>
                  {f.decision ? (
                    <td data-l="Issue">
                      {f.decision === "refoulement" ? (
                        <span className="v-tag t-alerte">Refoulé</span>
                      ) : l.conforme ? (
                        <span className="v-tag t-fait">Libéré</span>
                      ) : (
                        <span className="v-tag t-warn">Consigné</span>
                      )}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </Coquille>
  );
}
