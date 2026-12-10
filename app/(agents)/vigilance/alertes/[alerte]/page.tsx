import Link from "next/link";
import { notFound } from "next/navigation";
import {
  abandonnerAlerteAction,
  completerAlerteAction,
  diffuserAlerteAction,
  inscrireAccuseAction,
  leverAlerteAction,
  relancerAlerteAction,
  transmettreAlerteAction,
} from "@/app/actions/vigilance-alertes";
import { Avatar } from "@/composants/avatar";
import { Coquille } from "@/composants/coquille";
import { Icone } from "@/composants/icones";
import { Geste } from "@/composants/inspection/suites";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { aujourdhui, formatDate, formatHorodatage, pluriel } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { ficheAlerte, optionsDiffusion, type FicheAlerte, type GesteAlerteLu } from "@/modules/vigilance/alertes";
import {
  CANAUX_HORS_PLATEFORME,
  DETENTIONS,
  LIBELLES_CANAL_ALERTE,
  LIBELLES_DETENTION,
  LIBELLES_ETAT_ALERTE,
  LIBELLES_NATURE_ALERTE,
  LIBELLES_ORIGINE_ALERTE,
  lienAlerte,
  lienAlertePublique,
  TAG_ETAT_ALERTE,
  type CanalAlerte,
} from "@/modules/vigilance/alertes-regles";
import { lienCas } from "@/modules/vigilance/cas";
import { lienSignal } from "@/modules/vigilance/signaux-regles";

// Fiche d'une alerte qualité (VIG-06, SUR-02) : ce que voit le public, la
// diffusion (répertoire public, établissements visés, partenaires) et les
// accusés de réception, avec la détention des lots déclarée par chacun ; les
// gestes : diffuser le brouillon, relancer, inscrire un accusé reçu hors
// plateforme, transmettre à un partenaire, compléter, lever.

export const metadata = { title: "Alerte qualité · SIRI" };

const FAITS: Record<string, string> = {
  redigee: "Brouillon enregistré et numéroté, inscrit au journal. Rien n'est sorti : relisez-le, puis diffusez-le.",
  modifiee: "Brouillon modifié, inscrit au journal.",
  abandonnee: "Brouillon abandonné, inscrit au journal. Il n'a jamais été diffusé.",
  diffusee: "Alerte diffusée, inscrite au journal : les établissements qui ont un compte au portail sont prévenus. Elle ne se modifie plus.",
  transmise: "Transmission inscrite, avec son canal et sa date.",
  accuse: "Accusé de réception inscrit, avec sa date et son canal.",
  relancee: "Relance envoyée aux établissements sans accusé qui ont un compte au portail, inscrite au journal.",
  completee: "Complément publié avec l'alerte, inscrit au journal : les établissements sont prévenus.",
  levee: "Alerte levée, inscrite au journal : la page publique l'affiche comme levée, avec son motif.",
};

const i = (k: number) => ({ "--i": k }) as React.CSSProperties;
const canal = (c: unknown) => (LIBELLES_CANAL_ALERTE[c as CanalAlerte] ?? String(c)).toLowerCase();

function phrase(g: GesteAlerteLu, f: FicheAlerte): string {
  const d = g.details;
  switch (g.nature) {
    case "redaction":
      return "a rédigé l'alerte";
    case "modification":
      return "a modifié le brouillon";
    case "abandon":
      return "a abandonné le brouillon";
    case "diffusion": {
      const n = Number(d.etablissements ?? 0);
      const a = n ? `${pluriel(n, "établissement", "établissements")} (${Number(d.joignables ?? 0)} au portail)` : "";
      return `a diffusé l'alerte ${d.publique ? (n ? `au public et à ${a}` : "au public") : `à ${a}, sans la publier`}`;
    }
    case "transmission":
      return `a transmis l'alerte à ${String(d.partenaire)} (${canal(d.canal)}, le ${formatDate(String(d.transmis_le))})`;
    case "accuse": {
      const x = f.destinatairesLus.find((y) => y.id === d.destinataire);
      if (d.canal === "plateforme") return `a accusé réception pour ${x?.nom ?? "un établissement"}${d.detention && d.detention !== "aucun" ? " : lots détenus" : ""}`;
      return `a inscrit l'accusé de ${x?.nom ?? "un destinataire"}, reçu le ${formatDate(String(d.recu_le))} (${canal(d.canal)})`;
    }
    case "relance":
      return `a relancé ${pluriel(Number(d.etablissements ?? 0), "établissement", "établissements")} sans accusé`;
    case "relance_auto":
      return `a relancé ${pluriel(Number(d.etablissements ?? 0), "établissement", "établissements")} : délai d'accusé dépassé${Number(d.a_joindre ?? 0) ? ` (${d.a_joindre} à joindre hors plateforme)` : ""}`;
    case "complement":
      return "a publié un complément";
    case "levee":
      return "a levé l'alerte";
    default:
      return g.nature;
  }
}

export default async function AlerteQualite({ params, searchParams }: { params: Promise<{ alerte: string }>; searchParams: Promise<{ fait?: string }> }) {
  const compte = await exigerCompte("agents");
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const jour = aujourdhui(new Date(), infos.fuseau);
  let f: FicheAlerte;
  try {
    f = await ficheAlerte(sql, compte, (await params).alerte);
  } catch (e) {
    if (e instanceof Introuvable) notFound();
    throw e;
  }
  const fait = (await searchParams).fait;
  const quand = (d: Date) => formatHorodatage(d, infos.fuseau);
  const p = f.permis;
  const cache = { alerte: f.numero };
  const options = p.diffuser || p.transmettre ? await optionsDiffusion(sql) : null;
  const b = f.bilan;
  const enAttente = f.destinatairesLus.filter((d) => !d.accuseLe);
  const joignables = enAttente.filter((d) => d.etablissementId && d.comptesPrevenus > 0).length;
  const partenairesPris = new Set(f.destinatairesLus.filter((d) => !d.etablissementId).map((d) => d.nom.toLowerCase()));
  const etabs = f.destinatairesLus.filter((d) => d.etablissementId);
  const etabsAccuses = etabs.filter((d) => d.accuseLe).length;
  const retard = f.etat === "diffusee" && f.accusesAvant !== null && f.accusesAvant < jour && enAttente.length > 0;
  const gestes = p.diffuser || p.abandonner || p.modifier || p.relancer || p.accuser || p.transmettre || p.completer || p.lever;
  const complements = f.gestes.filter((g) => g.nature === "complement");

  return (
    <Coquille compte={compte} pays={infos} actif="/vigilance/alertes" groupe="Vigilance" titre={f.numero}>
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/vigilance/alertes">Alertes qualité</Link> · {f.numero} · {LIBELLES_NATURE_ALERTE[f.nature]}
          </div>
          <h1 className="titre">{f.titre}</h1>
          <p className="v-help">
            Rédigée le {quand(f.redigeeLe)} par {f.redigeePar}
            {f.diffuseeLe ? ` · diffusée le ${quand(f.diffuseeLe)}${f.diffuseePar ? ` par ${f.diffuseePar}` : ""}` : ""}
          </p>
        </div>
        <div className="mis-etat">
          <span className={`v-tag ${TAG_ETAT_ALERTE[f.etat]}`}>{LIBELLES_ETAT_ALERTE[f.etat]}</span>
          <span className="v-tag t-alerte">{f.mesure}</span>
          {f.publique !== null ? <span className={`v-tag ${f.publique ? "t-cours" : "t-neutre"}`}>{f.publique ? "Publiée" : "Interne"}</span> : null}
        </div>
      </div>
      {fait && FAITS[fait] ? (
        <p className="frm-ok par-ok" role="status">
          {FAITS[fait]}
        </p>
      ) : null}

      <div className="mis-g">
        <div className="vig-d">
          <section className="v-card par-s">
            <h2 className="cal-h">{f.etat === "brouillon" ? "Ce que verra le public" : f.publique ? "Ce que voit le public" : "Ce que lisent les établissements"}</h2>
            <dl className="defs">
              <dt>Produit</dt>
              <dd>
                {f.designation}
                {f.produit ? <div className="v-help">Au référentiel : {f.produit}</div> : null}
              </dd>
              <dt>Lots</dt>
              <dd>
                {f.lots.length ? (
                  <span className="chips alq-lots">
                    {f.lots.map((l) => (
                      <code key={l} className="chip">
                        {l}
                      </code>
                    ))}
                  </span>
                ) : (
                  <span className="v-help">non précisés</span>
                )}
              </dd>
              {f.fabricant ? (
                <>
                  <dt>Fabricant déclaré</dt>
                  <dd>{f.fabricant}</dd>
                </>
              ) : null}
              <dt>Constat</dt>
              <dd className="vig-motif">{f.description}</dd>
              <dt>Conduite à tenir</dt>
              <dd className="vig-motif">{f.conseil}</dd>
            </dl>
            {complements.length ? (
              <>
                <h3 className="cal-h">Compléments publiés</h3>
                <ul className="vig-pr">
                  {complements.map((c, k) => (
                    <li key={k}>
                      <div className="vig-motif">{c.motif}</div>
                      <div className="v-help">{quand(c.le)}</div>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
            {f.etat === "levee" && f.motifLevee ? (
              <div className="alq-levee">
                <b>Alerte levée{f.leveeLe ? ` le ${quand(f.leveeLe)}` : ""}</b>
                <div className="vig-motif">{f.motifLevee}</div>
              </div>
            ) : null}
            {f.etat === "abandonnee" && f.motifAbandon ? (
              <div className="alq-levee">
                <b>Brouillon abandonné</b>
                <div className="vig-motif">{f.motifAbandon}</div>
              </div>
            ) : null}
          </section>

          {f.noteInterne ? (
            <section className="v-card par-s">
              <h2 className="cal-h">Note interne</h2>
              <div className="vig-motif">{f.noteInterne}</div>
              <p className="v-help">Jamais publiée ni transmise.</p>
            </section>
          ) : null}
        </div>

        <div className="vig-d">
          <section className="v-card par-s">
            <h2 className="cal-h">Diffusion</h2>
            {f.etat === "brouillon" || f.etat === "abandonnee" ? (
              <p className="v-help">{f.etat === "brouillon" ? "Pas encore diffusée : rien n'est sorti de l'agence." : "Jamais diffusée."}</p>
            ) : (
              <dl className="defs">
                <dt>Page publique</dt>
                <dd>
                  {f.publique ? (
                    <>
                      <Link href={lienAlertePublique(f.numero)}>{f.etat === "levee" ? "Affichée comme levée" : "En ligne"}</Link>
                      <div className="v-help">visible sans compte</div>
                    </>
                  ) : (
                    <span className="v-help">non publiée (alerte interne)</span>
                  )}
                </dd>
                <dt>Établissements</dt>
                <dd>
                  {etabs.length ? (
                    <>
                      <b>
                        {etabsAccuses} sur {etabs.length}
                      </b>{" "}
                      ont accusé réception
                      <div className="alq-barre" aria-hidden="true">
                        <span style={{ width: `${Math.round((etabsAccuses / etabs.length) * 100)}%` }} />
                      </div>
                      {f.accusesAvant && f.etat === "diffusee" ? (
                        <div className={`v-help${retard ? " vig-retard" : ""}`}>Attendus avant le {formatDate(f.accusesAvant)}</div>
                      ) : null}
                      {b.aJoindre ? <div className="v-help">{pluriel(b.aJoindre, "établissement sans compte au portail", "établissements sans compte au portail")} : à joindre par téléphone ou courrier</div> : null}
                    </>
                  ) : (
                    <span className="v-help">aucun visé</span>
                  )}
                </dd>
                <dt>Lots détenus</dt>
                <dd>
                  {b.detenteurs ? (
                    <>
                      {pluriel(b.detenteurs, "établissement", "établissements")}
                      {b.unites ? ` · ${b.unites} unités en quarantaine ou retournées` : ""}
                    </>
                  ) : (
                    <span className="v-help">aucun déclaré</span>
                  )}
                </dd>
                <dt>Partenaires</dt>
                <dd>
                  {f.destinatairesLus.filter((d) => !d.etablissementId).length ? (
                    f.destinatairesLus
                      .filter((d) => !d.etablissementId)
                      .map((d) => (
                        <div key={d.id}>
                          {d.nom} <span className="v-help">· {d.accuseLe ? "accusé reçu" : "transmise"}</span>
                        </div>
                      ))
                  ) : (
                    <span className="v-help">aucun encore</span>
                  )}
                </dd>
              </dl>
            )}
          </section>

          <section className="v-card par-s">
            <h2 className="cal-h">Origine</h2>
            <dl className="defs">
              <dt>D&apos;où vient-elle</dt>
              <dd>
                {LIBELLES_ORIGINE_ALERTE[f.origine]}
                {f.signal ? (
                  <div>
                    <Link href={lienSignal(f.signal)}>{f.signal}</Link>
                  </div>
                ) : null}
                {f.cas ? (
                  <div>
                    <Link href={lienCas(f.cas)}>{f.cas}</Link>
                  </div>
                ) : null}
                {f.precision ? <div className="v-help">{f.precision}</div> : null}
              </dd>
            </dl>
          </section>
        </div>
      </div>

      {gestes ? (
        <section className="v-card boite dec sgn-s">
          <div className="v-kicker">{f.etat === "brouillon" ? "Brouillon" : "Suivi de l'alerte"}</div>
          <b className="dec-v">{f.etat === "brouillon" ? "Relire et diffuser" : retard ? "Des accusés manquent" : "Que faire ?"}</b>
          {p.modifier ? (
            <p>
              <Link className="v-btn ghost sm" href={`${lienAlerte(f.numero)}/modifier`}>
                <Icone n="ajuster" s={15} /> Modifier le brouillon
              </Link>
            </p>
          ) : null}
          <div className="sgn-g">
            {p.diffuser && options ? (
              <Geste
                action={diffuserAlerteAction}
                cache={cache}
                resume="Diffuser l'alerte…"
                aide={`Les établissements actifs des catégories cochées reçoivent l'alerte ; ceux qui ont un compte au portail sont prévenus et accusent réception avant le délai des réglages. Une alerte diffusée ne se modifie plus : elle se complète ou se lève.`}
                champs={[
                  { t: "case", nom: "publique", libelle: "Publier sur la page publique « Alertes » (visible sans compte)", defaut: true },
                  {
                    t: "cases",
                    nom: "categories",
                    libelle: "Établissements visés",
                    options: options.categories.map((c) => ({
                      code: c.code,
                      libelle: `${c.libelle} · ${pluriel(c.etablissements, "établissement", "établissements")}${c.etablissements ? `, ${c.joignables} au portail` : ""}`,
                    })),
                    defaut: options.parDefaut,
                  },
                  ...(options.departements.length > 1
                    ? [{ t: "cases" as const, nom: "departements", libelle: "Départements (aucun coché : tous)", options: options.departements.map((d) => ({ code: d, libelle: d })) }]
                    : []),
                ]}
                bouton="Diffuser maintenant"
              />
            ) : null}
            {f.etat === "brouillon" && !p.diffuser ? <p className="v-help">Un agent qui tient le droit de diffuser les alertes la relira et la diffusera ; il est prévenu.</p> : null}
            {p.abandonner ? (
              <Geste
                action={abandonnerAlerteAction}
                cache={cache}
                resume="Abandonner le brouillon…"
                aide="Le brouillon reste dans l'historique, sans jamais avoir été diffusé."
                champs={[{ t: "texte", nom: "motif", libelle: "Motif", requis: true, lignes: 2, max: 500 }]}
                bouton="Abandonner"
              />
            ) : null}
            {p.relancer && joignables ? (
              <Geste
                action={relancerAlerteAction}
                cache={cache}
                resume={`Relancer ${pluriel(joignables, "établissement sans accusé", "établissements sans accusé")}…`}
                aide="Les comptes du portail qui représentent ces établissements reçoivent une notification et un courriel. Les établissements sans compte se joignent par téléphone ou courrier, puis leur accusé s'inscrit ici."
                champs={[{ t: "texte", nom: "message", libelle: "Note pour l'historique (facultatif)", lignes: 2, max: 500 }]}
                bouton="Relancer"
              />
            ) : null}
            {p.accuser ? (
              <Geste
                action={inscrireAccuseAction}
                cache={cache}
                resume="Inscrire un accusé reçu hors plateforme…"
                aide="Pour un établissement joint par téléphone, courrier ou visite, ou pour un partenaire : la date et le canal sont gardés."
                champs={[
                  {
                    t: "choix",
                    nom: "destinataire",
                    libelle: "Destinataire",
                    requis: true,
                    options: enAttente.map((d) => ({ code: d.id, libelle: d.etablissementId ? `${d.nom}${d.lieu ? ` (${d.lieu})` : ""}` : `${d.nom} · partenaire` })),
                  },
                  { t: "date", nom: "recu_le", libelle: "Reçu le", requis: true, max: jour, defaut: jour },
                  { t: "choix", nom: "canal", libelle: "Canal", requis: true, options: CANAUX_HORS_PLATEFORME.map((c) => ({ code: c, libelle: LIBELLES_CANAL_ALERTE[c] })) },
                  { t: "choix", nom: "detention", libelle: "Lots détenus (établissement)", options: DETENTIONS.map((x) => ({ code: x, libelle: LIBELLES_DETENTION[x] })) },
                  { t: "nombre", nom: "quantite", libelle: "Unités détenues (facultatif)", min: 0, max: 100000000, requis: false },
                  { t: "texte", nom: "observation", libelle: "Observation (facultatif)", lignes: 2, max: 1000 },
                ]}
                bouton="Inscrire l'accusé"
              />
            ) : null}
            {p.transmettre && options ? (
              <Geste
                action={transmettreAlerteAction}
                cache={cache}
                resume="Transmettre à un partenaire…"
                aide="Douanes, OMS, autre autorité : inscrivez comment et quand l'alerte leur a été transmise ; leur accusé s'inscrira ensuite."
                champs={[
                  {
                    t: "choix",
                    nom: "partenaire",
                    libelle: "Partenaire",
                    requis: true,
                    options: [
                      ...options.partenaires.filter((x) => !partenairesPris.has(x.toLowerCase())).map((x) => ({ code: x, libelle: x })),
                      { code: "$autre", libelle: "Autre (à préciser)" },
                    ],
                  },
                  { t: "choix", nom: "canal", libelle: "Canal", requis: true, options: CANAUX_HORS_PLATEFORME.map((c) => ({ code: c, libelle: LIBELLES_CANAL_ALERTE[c] })) },
                  { t: "date", nom: "transmis_le", libelle: "Transmise le", requis: true, max: jour, defaut: jour },
                  { t: "texte", nom: "autre", libelle: "Autre partenaire (si « Autre »)", lignes: 1, max: 200 },
                ]}
                bouton="Inscrire la transmission"
              />
            ) : null}
            {p.completer ? (
              <Geste
                action={completerAlerteAction}
                cache={cache}
                resume="Publier un complément…"
                aide="Nouveaux lots, résultats d'analyse, précision sur la conduite à tenir : le complément est daté et publié avec l'alerte ; les établissements sont prévenus."
                champs={[{ t: "texte", nom: "texte", libelle: "Complément", requis: true, lignes: 3, max: 4000 }]}
                bouton="Publier le complément"
              />
            ) : null}
            {p.lever ? (
              <Geste
                action={leverAlerteAction}
                cache={cache}
                resume="Lever l'alerte…"
                aide="La page publique affichera l'alerte comme levée, avec ce motif ; les accusés ne s'inscrivent plus."
                champs={[{ t: "texte", nom: "motif", libelle: "Motif (publié avec l'alerte)", requis: true, lignes: 2, max: 2000, indication: "Lots retirés du marché ; analyses complémentaires conformes…" }]}
                bouton="Lever l'alerte"
              />
            ) : null}
          </div>
        </section>
      ) : null}

      {f.destinatairesLus.length ? (
        <section className="sec">
          <div className="sec-h">
            <div>
              <h2>Destinataires</h2>
              <div className="v-help">
                {b.accuses} sur {b.destinataires} ont accusé réception ({b.taux} %)
              </div>
            </div>
          </div>
          <div className="v-card tab-w">
            <table className="t">
              <thead>
                <tr>
                  <th>Destinataire</th>
                  <th>Transmise</th>
                  <th>Accusé de réception</th>
                  <th>Lots</th>
                </tr>
              </thead>
              <tbody>
                {f.destinatairesLus.map((d, k) => (
                  <tr key={d.id} style={i(Math.min(k, 14))}>
                    <td>
                      <b>{d.nom}</b>
                      <div className="v-help">{d.etablissementId ? [d.categorie, d.lieu].filter(Boolean).join(" · ") : "Partenaire"}</div>
                    </td>
                    <td className="nw" data-l="Transmise">
                      {d.etablissementId ? formatHorodatage(d.transmisLe, infos.fuseau) : formatDate(d.transmisLe.toISOString().slice(0, 10))}
                      <div className="v-help">
                        {d.canal === "plateforme"
                          ? d.comptesPrevenus
                            ? `SIRI · ${pluriel(d.comptesPrevenus, "compte prévenu", "comptes prévenus")}`
                            : "aucun compte au portail"
                          : LIBELLES_CANAL_ALERTE[d.canal]}
                      </div>
                    </td>
                    <td data-l="Accusé">
                      {d.accuseLe ? (
                        <>
                          <span className="v-tag t-fait">Reçu le {d.accuseRecuLe ? formatDate(d.accuseRecuLe) : quand(d.accuseLe)}</span>
                          <div className="v-help">
                            {d.accuseCanal ? LIBELLES_CANAL_ALERTE[d.accuseCanal] : ""}
                            {d.accusePar ? ` · ${d.accusePar}` : ""}
                          </div>
                        </>
                      ) : (
                        <>
                          <span className={`v-tag ${retard ? "t-alerte" : "t-warn"}`}>En attente</span>
                          {d.relances ? <div className="v-help">{pluriel(d.relances, "relance", "relances")}, la dernière le {d.relanceLe ? quand(d.relanceLe) : "—"}</div> : null}
                        </>
                      )}
                    </td>
                    <td data-l="Lots">
                      {d.detention ? (
                        <>
                          {LIBELLES_DETENTION[d.detention]}
                          {d.quantite !== null ? <div className="v-help">{d.quantite} unités</div> : null}
                        </>
                      ) : (
                        <span className="v-help">—</span>
                      )}
                      {d.observation ? <div className="vig-motif">{d.observation}</div> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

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
                    <b>{qui}</b> {phrase(g, f)}
                  </div>
                  {g.motif ? <div className="vig-motif">{g.motif}</div> : null}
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
