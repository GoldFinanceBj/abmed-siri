import Link from "next/link";
import { notFound } from "next/navigation";
import type { CSSProperties } from "react";
import {
  creerCampagneAction,
  declarerVolumeAction,
  fermerCampagneAction,
  fixerFinPapierAction,
  majTraitementAction,
  reglerEngagementsAction,
} from "@/app/actions/support";
import { Coquille } from "@/composants/coquille";
import { BoutonAction, Formulaire, type Champ } from "@/composants/formulaire";
import { Icone, type NomIcone } from "@/composants/icones";
import { Geste } from "@/composants/inspection/suites";
import { ListeDemandes, lignesEngagements } from "@/composants/support/demandes";
import { Tiroir } from "@/composants/tiroir";
import { exigerCompte, peutGererSupport } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui, formatDate, formatHorodatage, pluriel } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import {
  appreciationSus,
  FONCTIONS_ADOPTION,
  libelleGabarit,
  LIBELLES_ADOPTION,
  LIBELLES_PRIORITE,
  moisDe,
  moisPrecedent,
  PRIORITES,
  SEUIL_ANONYMAT_SUS,
  SEUIL_LENT_MS,
  type Delai,
  type EspaceAudience,
} from "@/modules/support/regles";
import { etatSupport, type Traitement } from "@/modules/support/support";

export const metadata = { title: "Support et usages · SIRI" };

// Administration → Support et usages (droit administration.support) :
// adoption par fonction (STR-01, STR-04), agents actifs, saisie unique,
// satisfaction SUS (OF-11), demandes de support et engagements de service
// (EXP-02, EXP-03, OF-14), mesure d'audience hébergée dans l'instance sans
// cookie ni donnée nominative (TEC-16), registre des traitements (DON-02).

const CHEMIN = "/administration/support";
const css = (v: Record<string, string | number>) => v as CSSProperties;
const pct = (x: number | null) => (x === null ? "—" : `${Math.round(x * 1000) / 10} %`.replace(".", ","));
const virgule = (x: number) => String(x).replace(".", ",");
const NOMS_MOIS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];
const libelleMois = (m: string) => `${NOMS_MOIS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const ESPACES: Record<EspaceAudience, string> = { agents: "Agents", usagers: "Usagers", public: "Public" };
const ANALYSES: Record<Traitement["analyse_impact"], [string, string]> = {
  a_faire: ["À faire", "t-warn"],
  en_cours: ["En cours", "t-warn"],
  faite: ["Faite", "t-fait"],
  sans_objet: ["Sans objet", "t-neutre"],
};
const NATURES_DOUBLONS = { organisations: ["Organisation", "/referentiels/organisations"], etablissements: ["Établissement", "/referentiels/etablissements"], produits: ["Produit", "/referentiels/produits"] } as const;
const UNITES = [
  { code: "heures", libelle: "heures ouvrées" },
  { code: "jours", libelle: "jours ouvrés" },
];

type Params = { vue?: string; t?: string };

export default async function SupportEtUsages({ searchParams }: { searchParams: Promise<Params> }) {
  const compte = await exigerCompte("agents");
  if (!peutGererSupport(compte)) notFound();
  const { pays, infos } = await paysCourant();
  const jour = aujourdhui(new Date(), infos.fuseau);
  const etat = await etatSupport(base(pays), compte, jour);
  const p = await searchParams;
  const h = (d: Date) => formatHorodatage(d, infos.fuseau);

  // Le dernier mois complet fait l'indicateur ; le mois en cours se lit dans le tableau.
  const dernierMois = moisPrecedent(moisDe(jour));
  const partDe = (f: (typeof FONCTIONS_ADOPTION)[number]) => etat.adoption.find((a) => a.fonction === f)?.mois.find((m) => m.mois === dernierMois)?.part ?? null;
  const finPapier = (f: (typeof FONCTIONS_ADOPTION)[number]) => etat.adoption.find((a) => a.fonction === f)?.finPapier ?? null;
  const notePart = (f: (typeof FONCTIONS_ADOPTION)[number], libelle: string) => {
    const fp = finPapier(f);
    return `${libelle} · ${libelleMois(dernierMois)} · cible 100 %${fp ? ` au ${formatDate(fp)}` : ""}`;
  };
  const sus = etat.campagnes.find((c) => c.score !== null) ?? null;
  const enCours = etat.campagnes.find((c) => c.ouverte) ?? null;
  const rapides = etat.audience.chargements ? 1 - etat.audience.lents / etat.audience.chargements : null;
  const ouvertes = etat.demandes.filter((d) => d.statut !== "resolue");
  const enRetard = ouvertes.filter((d) => d.suivi.niveau === "crit").length;
  const r = etat.reglage;
  const garantie = r.garantieJusquAu && r.garantieJusquAu >= jour ? r.garantieJusquAu : null;

  const kpis: [string, string, string, NomIcone, string][] = [
    ["Dossiers dans SIRI", pct(partDe("rs")), notePart("rs", "homologation"), "dossiers", (partDe("rs") ?? 1) < 1 ? "warn" : ""],
    ["Inspections dans SIRI", pct(partDe("ri")), notePart("ri", "inspection"), "camion", (partDe("ri") ?? 1) < 1 ? "warn" : ""],
    ["Agents actifs", `${etat.agents.actifs} / ${etat.agents.total}`, "30 derniers jours", "equipe", ""],
    ["Saisie unique", pct(etat.saisie.part), "données saisies une fois", "copie", etat.saisie.groupes.length ? "warn" : ""],
    [
      "Satisfaction (SUS)",
      sus?.score != null ? virgule(Math.round(sus.score)) : "—",
      sus?.score != null ? `cible ${etat.cibleSus} · ${appreciationSus(sus.score)}` : `cible ${etat.cibleSus} · aucun score encore`,
      "etincelle",
      sus?.score != null && sus.score < etat.cibleSus ? "warn" : "",
    ],
  ];

  const moisChoix = Array.from({ length: 6 }, (_, i) => moisPrecedent(moisDe(jour), i)).map((m) => ({ code: m.slice(0, 7), libelle: libelleMois(m) }));
  const fonctions = FONCTIONS_ADOPTION.map((f) => ({ code: f, libelle: LIBELLES_ADOPTION[f].fonction }));
  const fins = FONCTIONS_ADOPTION.filter((f) => finPapier(f)).map((f) => `${LIBELLES_ADOPTION[f].fonction.toLowerCase()} ${formatDate(finPapier(f)!)}`);
  const traitement = p.t ? etat.registre.find((x) => x.code === p.t) : undefined;

  return (
    <Coquille compte={compte} pays={infos} actif={CHEMIN} groupe="Administration" titre="Support et usages">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Administration · conduite du changement</div>
          <h1 className="titre">Support et usages</h1>
        </div>
      </div>

      <div className="kpis">
        {kpis.map(([t, n, note, ic, niv], i) => (
          <div key={t} className={`v-card kpi ${niv}`} style={css({ "--i": i })}>
            <div className="kpi-h">
              <span className="kpi-ic">
                <Icone n={ic} s={16} />
              </span>
              <span className="v-kicker">{t}</span>
            </div>
            <div className="n">{n}</div>
            <div className="v-help">{note}</div>
          </div>
        ))}
      </div>
      <p className="v-help par-i">
        Mesure d&apos;audience hébergée dans l&apos;instance, sans cookie ni donnée nominative : on compte des écrans, jamais des personnes.
        {fins.length ? ` Fin du papier : ${fins.join(" · ")}.` : " Aucune date de fin du papier fixée."}
      </p>

      <section className="itf-s" aria-labelledby="su-demandes">
        <div className="ent-s">
          <div className="su-h">
            <h2 className="v-h2" id="su-demandes">
              Demandes de support
            </h2>
            <span className="v-help">
              {garantie
                ? `Garantie jusqu'au ${formatDate(garantie)} : ${lignesEngagements(r)
                    .filter((l) => r.resolution[l.priorite])
                    .map((l) => `${LIBELLES_PRIORITE[l.priorite].toLowerCase()} résolu sous ${r.resolution[l.priorite]!.valeur} ${r.resolution[l.priorite]!.unite === "jours" ? "j" : "h"} ouvré${r.resolution[l.priorite]!.valeur > 1 ? "s" : ""}`)
                    .join(", ")}.`
                : "Prise en charge selon les engagements ; garantie de résolution échue."}
              {ouvertes.length ? ` ${pluriel(ouvertes.length, "demande ouverte", "demandes ouvertes")}${enRetard ? `, dont ${enRetard} en retard` : ""}.` : ""}
            </span>
          </div>
          <span className="su-ac">
            <Link className="v-btn sm ghost" href={`${CHEMIN}?vue=engagements`} scroll={false}>
              <Icone n="reglages" s={16} /> Engagements
            </Link>
            <Link className="v-btn sm" href="/support/nouvelle?depuis=/administration/support">
              <Icone n="plus" s={16} /> Nouvelle demande
            </Link>
          </span>
        </div>
        {etat.demandes.length ? (
          <ListeDemandes demandes={etat.demandes} base={CHEMIN} fuseau={infos.fuseau} vueSupport />
        ) : (
          <div className="v-card boite vide-c petit">
            <p className="v-help">Aucune demande reçue. Agents et usagers écrivent depuis « Aide et support » ou l&apos;icône de message en haut de chaque écran.</p>
          </div>
        )}
      </section>

      <section className="itf-s" aria-labelledby="su-adoption">
        <div className="ent-s">
          <div className="su-h">
            <h2 className="v-h2" id="su-adoption">
              Adoption par fonction
            </h2>
            <span className="v-help">
              Part des dossiers tenus dans SIRI, mois par mois : SIRI compte les siens, le service déclare ceux traités hors SIRI (« hors ? » : pas encore déclaré).
              Après la fin du papier, rien ne se tient hors SIRI.
            </span>
          </div>
        </div>
        <div className="v-card tab-w">
          <table className="t su-ad">
            <thead>
              <tr>
                <th>Fonction</th>
                {etat.adoption[0]!.mois.map((m) => (
                  <th key={m.mois} className="nw">
                    {libelleMois(m.mois)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {etat.adoption.map((a) => (
                <tr key={a.fonction}>
                  <td>
                    <b>{LIBELLES_ADOPTION[a.fonction].fonction}</b>
                    <div className="v-help">
                      {LIBELLES_ADOPTION[a.fonction].unite}
                      {a.finPapier ? ` · fin du papier ${formatDate(a.finPapier)}` : ""}
                    </div>
                  </td>
                  {a.mois.map((m) => (
                    <td key={m.mois} data-l={libelleMois(m.mois)}>
                      <b className={m.part !== null && m.part < 1 ? "rp-bas" : undefined}>{pct(m.part)}</b>
                      <div className="v-help" title={m.horsSiri === null && m.part === null ? "Volume hors SIRI non déclaré" : undefined}>
                        {m.siri} SIRI{m.horsSiri !== null ? ` · ${m.horsSiri} hors` : m.part === null ? " · hors ?" : ""}
                      </div>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="su-gestes">
          <Geste
            action={declarerVolumeAction}
            cache={{}}
            resume="Déclarer un volume traité hors SIRI…"
            aide="Le nombre de dossiers du mois traités sur papier ou dans un autre outil ; une nouvelle déclaration remplace la précédente."
            champs={[
              { t: "choix", nom: "fonction", libelle: "Fonction", options: fonctions, requis: true },
              { t: "choix", nom: "mois", libelle: "Mois", options: moisChoix, requis: true, defaut: moisChoix[1]!.code },
              { t: "nombre", nom: "nombre", libelle: "Hors SIRI", min: 0, max: 100000 },
              { t: "texte", nom: "note", libelle: "Source du chiffre (facultatif)", max: 500, indication: "Par exemple : registre papier du service" },
            ]}
            bouton="Enregistrer"
          />
          <Geste
            action={fixerFinPapierAction}
            cache={{}}
            resume="Fixer la fin du papier…"
            aide="À partir du mois qui suit cette date, la fonction ne se tient plus hors SIRI (STR-04). Laissez la date vide pour la retirer."
            champs={[
              { t: "choix", nom: "fonction", libelle: "Fonction", options: fonctions, requis: true },
              { t: "date", nom: "fin_papier_le", libelle: "Fin du papier" },
              { t: "texte", nom: "note", libelle: "Décision (facultatif)", max: 500, indication: "Par exemple : note de service du DG" },
            ]}
            bouton="Enregistrer"
          />
        </div>
      </section>

      <section className="itf-s" aria-labelledby="su-sus">
        <div className="ent-s">
          <div className="su-h">
            <h2 className="v-h2" id="su-sus">
              Satisfaction des agents
            </h2>
            <span className="v-help">
              Questionnaire SUS de dix affirmations, proposé dans « Mes tâches » pendant une campagne. Seuls les totaux sont gardés ; le score s&apos;affiche à partir de{" "}
              {SEUIL_ANONYMAT_SUS} réponses.
            </span>
          </div>
        </div>
        {etat.campagnes.length ? (
          <div className="v-card tab-w">
            <table className="t">
              <thead>
                <tr>
                  <th>Campagne</th>
                  <th>Réponses</th>
                  <th>Score</th>
                  <th>Répartition</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {etat.campagnes.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <b>{c.titre}</b>
                      <div className="v-help">
                        du {formatDate(c.ouverte_le)} au {formatDate(c.fermee_le)}
                        {c.ouverte ? " · ouverte" : ""}
                      </div>
                    </td>
                    <td data-l="Réponses">
                      {c.reponses}
                      <div className="v-help">sur {etat.agents.total} agents</div>
                    </td>
                    <td data-l="Score" className="nw">
                      {c.score !== null ? (
                        <>
                          <b className={c.score < etat.cibleSus ? "rp-bas" : undefined}>{virgule(c.score)}</b>
                          <div className="v-help">{appreciationSus(c.score)}</div>
                        </>
                      ) : (
                        <span className="v-help">moins de {SEUIL_ANONYMAT_SUS} réponses</span>
                      )}
                    </td>
                    <td data-l="Répartition">
                      {c.repartition ? (
                        <span className="su-rep" aria-label="Réponses par tranche de dix points, de 0 à 100">
                          {c.repartition.map((n, k) => (
                            <i key={k} title={`${k * 10} à ${k === 9 ? 100 : k * 10 + 9} : ${n}`} style={css({ "--h": c.reponses ? n / Math.max(...c.repartition!) : 0 })} />
                          ))}
                        </span>
                      ) : (
                        <span className="v-help">—</span>
                      )}
                    </td>
                    <td>{c.ouverte ? <BoutonAction action={fermerCampagneAction} cache={{ id: c.id }} libelle="Fermer" titre={`Fermer la campagne ${c.titre}`} /> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        {enCours ? null : (
          <div className="su-gestes">
            <Geste
              action={creerCampagneAction}
              cache={{}}
              resume="Ouvrir une campagne…"
              aide="Pendant ces dates, chaque agent voit le questionnaire dans « Mes tâches » jusqu'à ce qu'il y réponde. Une campagne à la fois."
              champs={[
                { t: "texte", nom: "titre", libelle: "Titre", requis: true, max: 200, lignes: 1, defaut: `Satisfaction ${libelleMois(moisDe(jour)).replace(".", "")}` },
                { t: "date", nom: "ouverte_le", libelle: "Du", requis: true, min: jour, defaut: jour },
                { t: "date", nom: "fermee_le", libelle: "Au", requis: true, min: jour },
              ]}
              bouton="Ouvrir la campagne"
            />
          </div>
        )}
      </section>

      <section className="itf-s" aria-labelledby="su-saisie">
        <div className="ent-s">
          <div className="su-h">
            <h2 className="v-h2" id="su-saisie">
              Saisie unique
            </h2>
            <span className="v-help">
              Fiches de référentiel probablement saisies deux fois (même nom, même titulaire, même commune) sur {pluriel(etat.saisie.total, "fiche", "fiches")}. Ouvrez-les
              pour fusionner ou corriger.
            </span>
          </div>
        </div>
        {etat.saisie.groupes.length ? (
          <div className="v-card tab-w">
            <table className="t">
              <thead>
                <tr>
                  <th>Référentiel</th>
                  <th>Fiches</th>
                </tr>
              </thead>
              <tbody>
                {etat.saisie.groupes.slice(0, 30).map((g) => (
                  <tr key={`${g.nature}:${g.cle}`}>
                    <td className="nw">{NATURES_DOUBLONS[g.nature][0]}</td>
                    <td data-l="Fiches">
                      <span className="su-fi">
                        {g.fiches.map((f) => (
                          <Link key={f.id} className="t-lien" href={`${NATURES_DOUBLONS[g.nature][1]}?id=${f.id}`}>
                            {f.libelle}
                          </Link>
                        ))}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="v-card boite vide-c petit">
            <p className="v-help">Aucun doublon probable : chaque organisation, établissement et produit n&apos;est saisi qu&apos;une fois.</p>
          </div>
        )}
      </section>

      <section className="itf-s" aria-labelledby="su-audience">
        <div className="ent-s">
          <div className="su-h">
            <h2 className="v-h2" id="su-audience">
              Mesure d&apos;audience (30 jours)
            </h2>
            <span className="v-help">
              Écrans ouverts, par espace ; chargements de plus de {SEUIL_LENT_MS / 1000} s (cible : moins de 2 s pour 95 % des écrans). Ni nom, ni adresse, ni cookie.
            </span>
          </div>
        </div>
        <div className="su-esp">
          {(Object.keys(ESPACES) as EspaceAudience[]).map((e) => (
            <div key={e}>
              <small>{ESPACES[e]}</small>
              <b className="v-num">{etat.audience.parEspace[e].toLocaleString("fr-FR")}</b>
              <span className="v-help">écrans ouverts</span>
            </div>
          ))}
          <div className={rapides !== null && rapides < 0.95 ? "warn" : undefined}>
            <small>Sous 2 s</small>
            <b className="v-num">{pct(rapides)}</b>
            <span className="v-help">{pluriel(etat.audience.chargements, "chargement mesuré", "chargements mesurés")}</span>
          </div>
        </div>
        {etat.audience.lignes.length ? (
          <div className="v-card tab-w">
            <table className="t">
              <thead>
                <tr>
                  <th>Écran</th>
                  <th>Espace</th>
                  <th>Ouvertures</th>
                  <th>Lents</th>
                </tr>
              </thead>
              <tbody>
                {etat.audience.lignes.slice(0, 15).map((l) => (
                  <tr key={`${l.espace}:${l.gabarit}`}>
                    <td>
                      {libelleGabarit(l.gabarit)}
                      <div className="v-help">{l.gabarit}</div>
                    </td>
                    <td data-l="Espace">{ESPACES[l.espace]}</td>
                    <td data-l="Ouvertures">{l.vues.toLocaleString("fr-FR")}</td>
                    <td data-l="Lents">
                      {l.chargements ? <span className={l.lents / l.chargements > 0.05 ? "rp-bas" : undefined}>{pct(l.lents / l.chargements)}</span> : <span className="v-help">—</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="v-card boite vide-c petit">
            <p className="v-help">Aucun écran compté depuis trente jours.</p>
          </div>
        )}
      </section>

      <section className="itf-s" aria-labelledby="su-registre">
        <div className="ent-s">
          <div className="su-h">
            <h2 className="v-h2" id="su-registre">
              Registre des traitements
            </h2>
            <span className="v-help">Données personnelles, par fonction en service : finalité, base légale, conservation, analyse d&apos;impact. Chaque modification est journalisée.</span>
          </div>
        </div>
        <div className="v-card tab-w">
          <table className="t">
            <thead>
              <tr>
                <th>Traitement</th>
                <th>Conservation</th>
                <th>Analyse d&apos;impact</th>
              </tr>
            </thead>
            <tbody>
              {etat.registre.map((t) => (
                <tr key={t.code}>
                  <td>
                    <Link className="t-lien" href={`${CHEMIN}?t=${t.code}`} scroll={false}>
                      <b>{t.libelle}</b>
                    </Link>
                    <div className="v-help">{t.finalite}</div>
                  </td>
                  <td data-l="Conservation">{t.conservation || <span className="v-help">à préciser</span>}</td>
                  <td data-l="Analyse d'impact">
                    <span className={`v-tag ${ANALYSES[t.analyse_impact][1]}`}>{ANALYSES[t.analyse_impact][0]}</span>
                    {t.analyse_le ? <div className="v-help">le {formatDate(t.analyse_le)}</div> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {p.vue === "engagements" ? (
        <Tiroir fermer={CHEMIN} kicker="Support" titre="Engagements de service" large>
          <h2 className="cal-h">Engagements de service</h2>
          <p className="v-help">
            Les délais courent en heures ouvrées, hors week-ends et jours fériés du calendrier. Ils s&apos;appliquent aux demandes écrites après l&apos;enregistrement.
            {r.enregistre ? "" : " Valeurs proposées : celles de l'offre (prise en charge 4 h et 2 j ouvrés ; résolution 1 et 5 j jusqu'au 30/04/2027)."}
          </p>
          <Formulaire action={reglerEngagementsAction} champs={champsEngagements()} valeurs={valeursEngagements(r)} envoyer="Enregistrer" annuler={CHEMIN} />
        </Tiroir>
      ) : null}
      {traitement ? (
        <Tiroir fermer={CHEMIN} kicker="Registre des traitements" titre={traitement.libelle} large>
          <h2 className="cal-h">{traitement.libelle}</h2>
          <p className="v-help">
            Mis à jour le {h(traitement.maj_le)}
            {traitement.maj_par ? ` par ${traitement.maj_par}` : ""}.
          </p>
          <Formulaire
            action={majTraitementAction}
            cache={{ code: traitement.code }}
            champs={CHAMPS_TRAITEMENT}
            valeurs={{ ...traitement, analyse_le: traitement.analyse_le ?? "" } as unknown as Record<string, string>}
            envoyer="Enregistrer"
            annuler={CHEMIN}
          />
        </Tiroir>
      ) : null}
    </Coquille>
  );
}

function champsEngagements(): Champ[] {
  const champs: Champ[] = [
    { titre: "Heures ouvrées" },
    { nom: "debut", libelle: "Début", requis: true, span: 3, exemple: "08:00", max: 5 },
    { nom: "fin", libelle: "Fin", requis: true, span: 3, exemple: "17:00", max: 5 },
    { nom: "garantie", libelle: "Garantie de résolution jusqu'au", type: "date", span: 6, aide: "Vide : sans terme." },
  ];
  for (const p of PRIORITES) {
    champs.push(
      { titre: LIBELLES_PRIORITE[p], aide: p === "mineur" ? "Délais facultatifs : laissez vide pour ne pas en promettre." : undefined },
      { nom: `prise_${p}_valeur`, libelle: "Prise en charge sous", requis: p !== "mineur", span: 3, max: 3 },
      { nom: `prise_${p}_unite`, libelle: "Unité", type: "choix", options: UNITES, span: 3 },
      { nom: `resolution_${p}_valeur`, libelle: "Résolution sous", span: 3, max: 3 },
      { nom: `resolution_${p}_unite`, libelle: "Unité", type: "choix", options: UNITES, span: 3 },
    );
  }
  return champs;
}

function valeursEngagements(r: { horaires: { debut: string; fin: string }; priseEnCharge: Record<string, Delai | null>; resolution: Record<string, Delai | null>; garantieJusquAu: string | null }) {
  const v: Record<string, string> = { debut: r.horaires.debut, fin: r.horaires.fin, garantie: r.garantieJusquAu ?? "" };
  for (const p of PRIORITES) {
    v[`prise_${p}_valeur`] = r.priseEnCharge[p] ? String(r.priseEnCharge[p]!.valeur) : "";
    v[`prise_${p}_unite`] = r.priseEnCharge[p]?.unite ?? "jours";
    v[`resolution_${p}_valeur`] = r.resolution[p] ? String(r.resolution[p]!.valeur) : "";
    v[`resolution_${p}_unite`] = r.resolution[p]?.unite ?? "jours";
  }
  return v;
}

const CHAMPS_TRAITEMENT: Champ[] = [
  { nom: "finalite", libelle: "Finalité", type: "zone", requis: true, max: 1000 },
  { nom: "personnes", libelle: "Personnes concernées", type: "zone", max: 1000 },
  { nom: "donnees", libelle: "Données traitées", type: "zone", max: 2000 },
  { nom: "base_legale", libelle: "Base légale", type: "zone", max: 1000, aide: "Le texte qui fonde le traitement (loi, décret, mission de l'agence)." },
  { nom: "destinataires", libelle: "Destinataires", type: "zone", max: 1000 },
  { nom: "conservation", libelle: "Durée de conservation", max: 500, large: true },
  { nom: "securite", libelle: "Mesures de sécurité", type: "zone", max: 1000 },
  {
    nom: "analyse_impact",
    libelle: "Analyse d'impact",
    type: "choix",
    options: Object.entries(ANALYSES).map(([code, [libelle]]) => ({ code, libelle })),
    span: 6,
  },
  { nom: "analyse_le", libelle: "Faite le", type: "date", span: 6, aide: "Seulement si l'analyse est faite." },
];
