import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { TAG_STATUT } from "@/composants/commission/commun";
import { DeclarationDuJour, PointsDuMembre } from "@/composants/commission/membre";
import { Coquille } from "@/composants/coquille";
import { Icone } from "@/composants/icones";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { aujourdhui, formatDate, formatHorodatage } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { ficheSeance, instancesTenues, seanceDuMembre, seanceDuRapporteur, type SeanceLue } from "@/modules/homologation/commission";
import { LIBELLES_FORME, LIBELLES_QUALITE, LIBELLES_STATUT_SEANCE, NIVEAU_STATUT_SEANCE } from "@/modules/homologation/commission-regles";

export const metadata = { title: "Séance · SIRI" };

// Lien des convocations (/seances/<id>) : le secrétariat retrouve la séance
// dans son calendrier ; le membre convoqué y signe sa déclaration et vote ;
// le rapporteur y voit les dossiers qu'il présente. Personne d'autre.

async function ou<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch (e) {
    if (e instanceof Introuvable) return null;
    throw e;
  }
}

function Lieu({ s }: { s: SeanceLue }) {
  return (
    <div className="v-card boite seance-lieu">
      <dl className="seance-dl">
        <dt>Horaire</dt>
        <dd>
          {formatDate(s.date)}, {s.debut} – {s.fin}
        </dd>
        <dt>Forme</dt>
        <dd>{LIBELLES_FORME[s.forme]}</dd>
        {s.salle ? (
          <>
            <dt>Lieu</dt>
            <dd>
              {s.salle}
              {s.adresse ? `, ${s.adresse}` : ""}
            </dd>
          </>
        ) : null}
        {s.visio ? (
          <>
            <dt>Visioconférence</dt>
            <dd>
              <a href={s.visio} rel="noreferrer noopener" target="_blank" className="t-lien">
                Rejoindre la séance en ligne
              </a>
            </dd>
          </>
        ) : null}
        {s.informations ? (
          <>
            <dt>Informations</dt>
            <dd>{s.informations}</dd>
          </>
        ) : null}
      </dl>
    </div>
  );
}

export default async function Seance({ params }: { params: Promise<{ id: string }> }) {
  const compte = await exigerCompte("agents");
  const { id } = await params;
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const jour = aujourdhui(new Date(), infos.fuseau);

  const fiche = await ou(ficheSeance(sql, compte, id, jour));
  if (fiche) {
    const plusieurs = (await instancesTenues(sql, compte)).length > 1;
    redirect(`/seances?${plusieurs ? `i=${encodeURIComponent(fiche.instance.code)}&` : ""}j=${fiche.seance.date}`);
  }

  const v = await ou(seanceDuMembre(sql, compte, id));
  const r = v ? null : await ou(seanceDuRapporteur(sql, compte, id));
  if (!v && !r) notFound();
  const s = (v ?? r)!.seance;
  const instance = (v ?? r)!.instance;
  const pv = s.statut === "ouverte" || s.statut === "close";

  return (
    <Coquille compte={compte} pays={infos} actif="/seances" groupe="Mon travail" titre={`Séance du ${formatDate(s.date)}`}>
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            {instance.sigle} · {s.libelle}
            {s.extraordinaire ? " · extraordinaire" : ""}
          </div>
          <h1 className="titre">Séance du {formatDate(s.date)}</h1>
          <p className="v-muted" style={{ margin: 0 }}>
            {v ? `${LIBELLES_QUALITE[v.qualite]} de la ${instance.sigle}` : `Rapporteur devant la ${instance.sigle}`}
            {v?.present === true ? " · présent" : v?.present === false ? " · absent" : ""}
          </p>
        </div>
        <span className={`v-tag ${TAG_STATUT[NIVEAU_STATUT_SEANCE[s.statut]]}`}>{LIBELLES_STATUT_SEANCE[s.statut]}</span>
      </div>
      <div className="seance-g">
        <div className="seance-m">
          {v ? (
            <>
              {v.declaration ? (
                <p className="v-help" style={{ margin: 0 }}>
                  Déclaration d&apos;intérêts signée le {formatHorodatage(v.declaration.signeeLe, infos.fuseau)}
                  {v.declaration.conflits ? ` · ${v.declaration.conflits} lien${v.declaration.conflits > 1 ? "s" : ""} déclaré${v.declaration.conflits > 1 ? "s" : ""}` : " · aucun lien déclaré"}.
                </p>
              ) : null}
              {v.aDeclarer && (s.statut === "convoquee" || s.statut === "ouverte") ? <DeclarationDuJour v={v} /> : null}
              {s.statut === "convoquee" && !v.aDeclarer ? (
                <p className="v-help" style={{ margin: 0 }}>
                  Les dossiers vous sont ouverts pour préparer la séance. Les votes s&apos;ouvrent quand le secrétariat ouvre la séance et relève votre présence.
                </p>
              ) : null}
              {s.statut === "ouverte" && v.present !== true ? (
                <p className="frm-e" style={{ margin: 0 }}>
                  Votre présence n&apos;a pas été relevée à l&apos;ouverture : vous ne votez pas à cette séance.
                </p>
              ) : null}
              <PointsDuMembre v={v} />
            </>
          ) : (
            <div className="v-card boite">
              <h3 className="v-serif" style={{ margin: "0 0 6px" }}>
                Dossiers que vous présentez
              </h3>
              <ol className="odj">
                {r!.points.map((p) => (
                  <li key={p.numero} className="odj-l">
                    <span className="odj-n">{p.rang}</span>
                    <span className="odj-t">
                      <Link href={`/dossiers/${p.numero}`} className="t-lien">
                        <b>{p.numero}</b>
                      </Link>
                      <span>{p.objet}</span>
                    </span>
                  </li>
                ))}
              </ol>
              <p className="v-help" style={{ marginBottom: 0 }}>
                {s.points} {s.points > 1 ? "dossiers sont inscrits" : "dossier est inscrit"} à cette séance. Préparez la synthèse avec le secrétariat de l&apos;instance.
              </p>
            </div>
          )}
        </div>
        <div className="seance-m">
          <Lieu s={s} />
          {pv && v ? (
            <Link className="v-btn ghost" href={`/seances/${s.id}/pv`}>
              <Icone n="fichier" s={16} />
              {s.statut === "close" ? "Procès-verbal" : "Projet de procès-verbal"}
            </Link>
          ) : null}
        </div>
      </div>
    </Coquille>
  );
}
