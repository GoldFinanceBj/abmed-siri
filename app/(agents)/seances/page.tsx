import Link from "next/link";
import { notFound } from "next/navigation";
import { Agenda } from "@/composants/agenda";
import { NouvelleSeance } from "@/composants/commission/nouvelle";
import { TAG_STATUT } from "@/composants/commission/commun";
import { FicheSeanceVue } from "@/composants/commission/seance";
import { Coquille } from "@/composants/coquille";
import { prm, type Params } from "@/composants/referentiels/commun";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { aujourdhui, dateLongue, estDateIso, formatDate } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { calendrierSeances, ficheSeance, instancesTenues, mesSeances, type CalendrierSeances } from "@/modules/homologation/commission";
import { articles, LIBELLES_STATUT_SEANCE, NIVEAU_STATUT_SEANCE } from "@/modules/homologation/commission-regles";
import { feriesEntre } from "@/modules/inspection/missions";

export const metadata = { title: "Séances des instances · SIRI" };

const CHEMIN = "/seances";
const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

// Séances des instances (CNHPS, comités) : le calendrier du secrétariat, la
// fiche de la séance du jour choisi ; pour un membre, ses convocations.

export default async function Seances({ searchParams }: { searchParams: Promise<Params> }) {
  const compte = await exigerCompte("agents");
  const p = await searchParams;
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const jour = aujourdhui(new Date(), infos.fuseau);
  const [tenues, miennes] = await Promise.all([instancesTenues(sql, compte), mesSeances(sql, compte)]);
  if (!tenues.length && !miennes.length) notFound();

  let cal: CalendrierSeances | null = null;
  if (tenues.length) {
    try {
      cal = await calendrierSeances(sql, compte, prm(p, "i") ?? null);
    } catch (e) {
      if (e instanceof Introuvable) notFound();
      throw e;
    }
  }
  const venir = cal ? cal.seances.filter((s) => s.date >= jour && s.statut !== "annulee" && s.statut !== "close") : [];
  const j = prm(p, "j");
  const sel = j && estDateIso(j) ? j : (venir[0]?.date ?? cal?.seances.at(-1)?.date ?? jour);
  const duJour = cal ? cal.seances.filter((s) => s.date === sel).sort((a, b) => Number(a.statut === "annulee") - Number(b.statut === "annulee")) : [];
  const [fiche, feries] = await Promise.all([
    duJour[0] ? ficheSeance(sql, compte, duJour[0].id, jour) : Promise.resolve(null),
    cal ? feriesEntre(sql, `${Number(jour.slice(0, 4)) - 1}-01-01`, `${Number(jour.slice(0, 4)) + 2}-12-31`) : Promise.resolve(new Map<string, string>()),
  ]);
  const lien = cal ? `${CHEMIN}?${tenues.length > 1 ? `i=${encodeURIComponent(cal.instance.code)}&` : ""}` : CHEMIN;
  const annee = sel.slice(0, 4);
  const rangAnnee = cal ? cal.seances.filter((s) => s.date.startsWith(annee) && s.statut !== "annulee" && s.date < sel).length + 1 : 1;

  return (
    <Coquille compte={compte} pays={infos} actif={CHEMIN} groupe="Mon travail" titre="Séances">
      <div className="ent-p">
        <div>
          <div className="v-kicker">{cal ? cal.instance.libelle : "Instances dont vous êtes membre"}</div>
          <h1 className="titre">{cal ? `Séances ${articles(cal.instance).de}` : "Mes séances"}</h1>
          {cal ? (
            <div className="stats">
              <span>
                <b>{venir.length}</b>
                {venir.length > 1 ? "séances prévues" : "séance prévue"}
              </span>
              <span>
                <b>{cal.prets.length}</b>
                {cal.prets.length > 1 ? "dossiers prêts pour l'instance" : "dossier prêt pour l'instance"}
              </span>
            </div>
          ) : null}
        </div>
      </div>
      {tenues.length > 1 && cal ? (
        <div className="chips ref-f">
          {tenues.map((i) => (
            <Link key={i.code} className="chip" href={`${CHEMIN}?i=${encodeURIComponent(i.code)}`} aria-pressed={i.code === cal.instance.code}>
              {i.sigle}
            </Link>
          ))}
        </div>
      ) : null}
      {cal ? (
        <div className="ses">
          <div className="v-card boite ses-cal">
            <Agenda
              ev={cal.seances.map((s) => ({
                k: s.id,
                d: s.date,
                t: s.extraordinaire ? "Extraordinaire" : cal.instance.sigle,
                niv: s.statut === "annulee" || s.statut === "close" ? "neutre" : s.statut === "preparation" ? "" : s.statut === "ouverte" ? "warn" : "plein",
              }))}
              sel={sel}
              aujourdhui={jour}
              lien={lien}
              feries={[...feries].map(([d, t]) => ({ d, t }))}
            />
            <div className="ag-leg">
              <span>
                <i className="ag-e" />
                en préparation
              </span>
              <span>
                <i className="ag-e plein" />
                convoquée
              </span>
              <span>
                <i className="ag-e neutre" />
                close ou annulée
              </span>
              <span>
                <i className="ag-c-off" />
                non ouvré
              </span>
            </div>
          </div>
          <div className="ses-f" key={sel}>
            {fiche ? (
              <FicheSeanceVue f={fiche} jour={jour} />
            ) : (
              <div className="v-card boite ses-c ses-vide">
                <div>
                  <div className="v-kicker">Aucune séance</div>
                  <h2 className="v-h2">{capital(dateLongue(sel))}</h2>
                  {feries.get(sel) ? (
                    <div style={{ marginTop: 6 }}>
                      <span className="v-tag t-neutre">Férié : {feries.get(sel)}</span>
                    </div>
                  ) : null}
                </div>
                <NouvelleSeance instance={cal.instance.code} date={sel} libelle={`Session ${rangAnnee} de ${annee}`} passe={sel < jour} />
              </div>
            )}
            {duJour.length > 1 ? (
              <p className="v-help">
                Ce jour-là aussi : {duJour.slice(1).map((s) => `${s.libelle} (${LIBELLES_STATUT_SEANCE[s.statut].toLowerCase()})`).join(", ")}.
              </p>
            ) : null}
            {cal.prets.length && fiche?.seance.statut !== "preparation" && fiche?.seance.statut !== "convoquee" ? (
              <div className="v-card boite">
                <div className="v-kicker">Prêts pour l&apos;instance</div>
                <ul className="seance-prets">
                  {cal.prets.map((d) => (
                    <li key={d.numero}>
                      <Link href={`/dossiers/${d.numero}`} className="t-lien">
                        <b>{d.numero}</b>
                      </Link>{" "}
                      · {d.objet}
                      <span className="v-help"> · depuis le {formatDate(d.depuis)}</span>
                    </li>
                  ))}
                </ul>
                <p className="v-help" style={{ margin: 0 }}>
                  Choisissez une séance à venir dans le calendrier pour les inscrire.
                </p>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
      {miennes.length ? (
        <section className="rol-sec">
          <h2 className="cal-h">{cal ? "Séances où vous siégez" : "Vos convocations"}</h2>
          <div className="v-card tab-w">
            <table className="t">
              <thead>
                <tr>
                  <th>Séance</th>
                  <th>Date</th>
                  <th>Déclaration d&apos;intérêts</th>
                  <th>État</th>
                </tr>
              </thead>
              <tbody>
                {miennes.map((s) => (
                  <tr key={s.id} className="clic">
                    <td>
                      <Link href={`${CHEMIN}/${s.id}`} className="t-dos t-lien">
                        <b>{s.instance}</b>
                        <span>{s.libelle}</span>
                      </Link>
                    </td>
                    <td className="nw" data-l="Date">
                      {formatDate(s.date)} · {s.debut}
                    </td>
                    <td data-l="Déclaration">
                      {s.declaration ? (
                        <span className="v-tag t-fait">Signée</span>
                      ) : s.statut === "convoquee" ? (
                        <span className="v-tag t-warn">À signer</span>
                      ) : (
                        <span className="cir-s">—</span>
                      )}
                    </td>
                    <td data-l="État">
                      <span className={`v-tag ${TAG_STATUT[NIVEAU_STATUT_SEANCE[s.statut]]}`}>{LIBELLES_STATUT_SEANCE[s.statut]}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </Coquille>
  );
}
