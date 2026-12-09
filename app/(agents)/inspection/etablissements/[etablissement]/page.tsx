import Link from "next/link";
import { notFound } from "next/navigation";
import { Coquille } from "@/composants/coquille";
import { Icone } from "@/composants/icones";
import { exigerCompte, peut } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { aujourdhui, formatDate, formatHorodatage } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { ficheInspection, type FicheInspection, type InspectionPassee } from "@/modules/inspection/etablissement";
import { LIBELLES_DECISION_IMPORT, LIBELLES_ETAT_IMPORT, NIVEAU_DECISION_IMPORT, NIVEAU_ETAT_IMPORT } from "@/modules/inspection/importations-regles";
import { LIBELLES_STATUT_MISSION } from "@/modules/inspection/programmation";
import { LIBELLES_STATUT_RAPPORT } from "@/modules/inspection/rapport-regles";
import { LIBELLES_ETAT_SIGNALEMENT, LIBELLES_RISQUE, NIVEAU_ETAT_SIGNALEMENT } from "@/modules/inspection/signalements-regles";
import { libelle, nomenclatures } from "@/modules/referentiels/referentiels";

// Fiche d'inspection d'un établissement : la note de risque relatif calculée
// (et son détail), l'échéance de réinspection, la conformité et le certificat
// en cours, ce qui reste ouvert, l'historique des inspections, les
// signalements et les contrôles à l'importation qui le visent.

export const metadata = { title: "Fiche d'inspection · SIRI" };

const TEINTE_RISQUE = { faible: "t-neutre", moyen: "t-warn", eleve: "t-alerte" } as const;
const TEINTE_CONCLUSION = { fait: "t-fait", warn: "t-warn", crit: "t-alerte" } as const;
const i = (k: number) => ({ "--i": k }) as React.CSSProperties;
const virgule = (n: number) => String(n).replace(".", ",");
const pluriel = (n: number, un: string, plusieurs: string) => `${n} ${n > 1 ? plusieurs : un}`;

function ecartsEnClair(r: NonNullable<InspectionPassee["rapport"]>): string {
  const l = [
    r.critiques ? pluriel(r.critiques, "critique", "critiques") : "",
    r.majeurs ? pluriel(r.majeurs, "majeur", "majeurs") : "",
    r.mineurs ? pluriel(r.mineurs, "mineur", "mineurs") : "",
  ].filter(Boolean);
  return l.length ? `Écarts : ${l.join(", ")}` : "Aucun écart";
}

function EtatInspection({ x }: { x: InspectionPassee }) {
  if (x.rapport?.conclusion && (x.rapport.statut === "approuve" || x.rapport.statut === "diffuse")) {
    return <span className={`v-tag ${TEINTE_CONCLUSION[x.rapport.conclusion.niveau]}`}>{x.rapport.conclusion.libelle}</span>;
  }
  if (x.rapport) return <span className="v-tag t-cours">Rapport {LIBELLES_STATUT_RAPPORT[x.rapport.statut].toLowerCase()}</span>;
  return <span className={`v-tag ${x.statut === "validee" ? "t-cours" : "t-warn"}`}>{LIBELLES_STATUT_MISSION[x.statut]}</span>;
}

function Ouverts({ f, jour, date }: { f: FicheInspection; jour: string; date: (d: Date) => string }) {
  const o = f.ouverts;
  const n = o.decisions.length + o.plans.length + o.mesures.length + o.controles.length + (o.suivi ? 1 : 0);
  return (
    <section className="v-card par-s">
      <h2 className="cal-h">En cours</h2>
      {n === 0 ? (
        <p className="v-help">Aucune suite ouverte : ni décision à rendre, ni plan d&apos;actions, ni mesure conservatoire en vigueur.</p>
      ) : (
        <ul className="etb-o">
          {o.suivi ? (
            <li>
              <span className={`v-tag ${o.suivi <= jour ? "t-alerte" : "t-warn"}`}>Inspection de suivi</span>
              <span>Décidée, à programmer à partir du {formatDate(o.suivi)}</span>
            </li>
          ) : null}
          {o.mesures.map((m) => (
            <li key={m.numero}>
              <span className="v-tag t-alerte">{m.libelle}</span>
              <span>
                <Link href="/inspection/decisions">{m.numero}</Link> · prise le {date(m.priseLe)}
                {m.leveePrevue ? `, levée prévue le ${formatDate(m.leveePrevue)}` : ""}
              </span>
            </li>
          ))}
          {o.decisions.map((d) => (
            <li key={d.id}>
              <span className="v-tag t-cours">{d.libelle}</span>
              <span>
                <Link href="/inspection/decisions">{d.statut}</Link> · {d.reference}
              </span>
            </li>
          ))}
          {o.plans.map((p, k) => (
            <li key={`${p.reference}-${k}`}>
              <span className="v-tag t-warn">Plan d&apos;actions</span>
              <span>
                <Link href={`/inspection/missions/${p.slug}/rapport?e=${f.etablissement.id}`}>{p.libelle}</Link>
                {p.echeance ? `, échéance le ${formatDate(p.echeance)}` : ""} · {p.reference}
              </span>
            </li>
          ))}
          {o.controles.map((c, k) => (
            <li key={`${c.reference}-${k}`}>
              <span className={`v-tag ${c.echeance <= jour ? "t-alerte" : "t-warn"}`}>Suite à contrôler</span>
              <span>
                <Link href="/inspection/decisions">{c.libelle}</Link> · contrôle dû le {formatDate(c.echeance)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default async function FicheEtablissementInspection({ params }: { params: Promise<{ etablissement: string }> }) {
  const compte = await exigerCompte("agents");
  const { etablissement: id } = await params;
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const jour = aujourdhui(new Date(), infos.fuseau);
  const f = await ficheInspection(sql, compte, id, jour).catch((e) => {
    if (e instanceof Introuvable) notFound();
    throw e;
  });
  const n = await nomenclatures(sql, ["categorie_etablissement", "type_inspection"]);
  const e = f.etablissement;
  const r = f.risque;
  const programmer = peut(compte, "inspection.programmer") && e.statut === "actif" && !f.aVenir;
  const lieu = [e.commune, e.departement].filter(Boolean).join(", ");
  const quand = (d: Date) => formatHorodatage(d, infos.fuseau);
  const date = (d: Date) => formatDate(aujourdhui(d, infos.fuseau));

  return (
    <Coquille compte={compte} pays={infos} actif={peut(compte, "referentiels.lire") ? "/referentiels/etablissements" : "/inspection/programme"} groupe="Inspection" titre={e.nom}>
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            {peut(compte, "referentiels.lire") ? <Link href={`/referentiels/etablissements?id=${e.id}`}>Établissement</Link> : "Établissement"} ·{" "}
            {libelle(n, "categorie_etablissement", e.categorie) ?? e.categorie} · fiche d&apos;inspection
          </div>
          <h1 className="titre">{e.nom}</h1>
          <p className="v-help">{[lieu || "Localisation non renseignée", e.responsable].filter(Boolean).join(" · ")}</p>
        </div>
        <div className="mis-etat">
          {r ? <span className={`v-tag ${TEINTE_RISQUE[r.niveau]}`}>Risque {r.libelle.toLowerCase()}</span> : <span className="v-tag t-neutre">Risque non coté</span>}
          {f.conformite ? (
            <Link className="tag-l" href={`/inspection/missions/${f.conformite.slug}/rapport?e=${e.id}`} title="Voir le rapport qui fonde ce statut">
              <span className={`v-tag ${TEINTE_CONCLUSION[f.conformite.niveau]}`}>{f.conformite.libelle}</span>
            </Link>
          ) : null}
          {f.certificat ? <span className="v-tag t-fait">Certificat valable jusqu&apos;au {formatDate(f.certificat.valideAu)}</span> : null}
          {e.statut !== "actif" ? <span className="v-tag t-warn">{e.statut === "suspendu" ? "Suspendu" : "Fermé"}</span> : null}
        </div>
      </div>

      <div className="mis-g">
        <section className="v-card par-s">
          <h2 className="cal-h">Note de risque relatif</h2>
          {r ? (
            <>
              <div className="etb-n">
                <b className="v-num">{virgule(r.note)}</b>
                <span className="v-help">
                  Calculée par SIRI à partir de l&apos;inspection précédente, jamais saisie. Elle classe les établissements à programmer.
                </span>
              </div>
              <ul className="etb-f" aria-label="Détail du calcul">
                {r.facteurs.map((x) => (
                  <li key={x.libelle}>
                    <span>{x.libelle}</span>
                    <b className="v-num">{virgule(x.points)}</b>
                  </li>
                ))}
              </ul>
              {r.ecartsSansPoids ? (
                <p className="v-help">Les écarts de la dernière inspection ne pèsent pas dans la note : leurs poids sont nuls dans les réglages.</p>
              ) : null}
              <dl className="defs">
                <dt>Issue de</dt>
                <dd>
                  {r.source ? (
                    <>
                      <Link href={`/inspection/missions/${r.source.slug}/rapport?e=${e.id}`}>{r.source.reference}</Link>, rapport approuvé le {quand(r.source.approuveLe)}
                    </>
                  ) : (
                    "Niveau inscrit sans rapport approuvé dans SIRI"
                  )}
                </dd>
                <dt>Dernière inspection</dt>
                <dd>{f.derniere ? formatDate(f.derniere) : "Aucune dans SIRI"}</dd>
                <dt>Réinspection</dt>
                <dd>
                  {r.due ? (
                    <span className={`v-tag ${r.due <= jour ? "t-alerte" : "t-neutre"}`}>
                      {r.due <= jour ? "Due depuis le" : "Due le"} {formatDate(r.due)}
                    </span>
                  ) : (
                    "—"
                  )}{" "}
                  <span className="v-help">tous les {r.periodiciteMois} mois au niveau {r.libelle.toLowerCase()}</span>
                </dd>
              </dl>
            </>
          ) : (
            <p className="v-help">
              {f.reglage
                ? "Pas encore cotée : le niveau de risque est établi par le premier rapport approuvé, et la note se calcule alors."
                : "Aucun réglage d'inspection en vigueur : le barème de la note n'est pas publié (Paramétrage → Inspection)."}
            </p>
          )}
          <div className="etb-a">
            {f.aVenir ? (
              <Link className="v-btn ghost sm" href={`/inspection/missions/${f.aVenir.slug}`}>
                <Icone n="camion" s={16} /> {f.aVenir.reference}, du {formatDate(f.aVenir.debut)} au {formatDate(f.aVenir.fin)}
              </Link>
            ) : programmer ? (
              <Link className="v-btn sm" href={`/inspection/missions/programmer?etablissement=${e.id}`}>
                <Icone n="plus" s={16} /> Programmer une inspection
              </Link>
            ) : null}
          </div>
        </section>
        <Ouverts f={f} jour={jour} date={date} />
      </div>

      <section className="sec">
        <div className="sec-h">
          <h2>Inspections</h2>
          <span className="v-help">{f.inspections.length ? "De la plus récente à la plus ancienne." : ""}</span>
        </div>
        {f.inspections.length ? (
          <div className="hi-l">
            {f.inspections.map((x, k) => (
              <Link
                key={x.reference}
                className="hi"
                style={i(Math.min(k, 10))}
                href={x.rapport ? `/inspection/missions/${x.slug}/rapport?e=${e.id}` : `/inspection/missions/${x.slug}`}
              >
                <span className="hi-d">
                  <b>{formatDate(x.debut)}</b>
                  <small>{libelle(n, "type_inspection", x.type) ?? x.type}</small>
                </span>
                <span className="hi-t insp-t">
                  <EtatInspection x={x} />
                  <small>
                    {x.reference}
                    {x.rapport ? ` · ${ecartsEnClair(x.rapport)}` : ""}
                  </small>
                </span>
                <Icone n="chevron" s={16} />
              </Link>
            ))}
          </div>
        ) : (
          <p className="v-help">Aucune inspection dans SIRI.</p>
        )}
      </section>

      {f.signalements.length ? (
        <section className="sec">
          <div className="sec-h">
            <h2>Signalements</h2>
          </div>
          <div className="v-card tab-w">
            <table className="t">
              <thead>
                <tr>
                  <th>Signalement</th>
                  <th>Reçu</th>
                  <th>Risque</th>
                  <th>État</th>
                </tr>
              </thead>
              <tbody>
                {f.signalements.map((s) => (
                  <tr key={s.numero}>
                    <td>
                      <Link href={`/inspection/signalements/${s.slug}`} className="t-dos t-lien">
                        <b>{s.numero}</b>
                        <small>{s.objet}</small>
                      </Link>
                    </td>
                    <td className="nw" data-l="Reçu">
                      {date(s.recuLe)}
                    </td>
                    <td data-l="Risque">{s.risque ? <span className={`v-tag ${TEINTE_RISQUE[s.risque]}`}>{LIBELLES_RISQUE[s.risque]}</span> : "—"}</td>
                    <td data-l="État">
                      <span className={`v-tag ${NIVEAU_ETAT_SIGNALEMENT[s.etat]}`}>{LIBELLES_ETAT_SIGNALEMENT[s.etat]}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {f.importations.length ? (
        <section className="sec">
          <div className="sec-h">
            <h2>Contrôles à l&apos;importation</h2>
          </div>
          <div className="v-card tab-w">
            <table className="t">
              <thead>
                <tr>
                  <th>Demande</th>
                  <th>Arrivée</th>
                  <th>État</th>
                </tr>
              </thead>
              <tbody>
                {f.importations.map((x) => (
                  <tr key={x.numero}>
                    <td>
                      <Link href={`/inspection/importations/${x.slug}`} className="t-dos t-lien">
                        <b>{x.numero}</b>
                      </Link>
                    </td>
                    <td className="nw" data-l="Arrivée">
                      {date(x.arrivee)}
                    </td>
                    <td data-l="État">
                      {x.decision ? (
                        <span className={`v-tag ${NIVEAU_DECISION_IMPORT[x.decision]}`}>{LIBELLES_DECISION_IMPORT[x.decision]}</span>
                      ) : (
                        <span className={`v-tag ${NIVEAU_ETAT_IMPORT[x.etat]}`}>{LIBELLES_ETAT_IMPORT[x.etat]}</span>
                      )}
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
