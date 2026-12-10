import Link from "next/link";
import { notFound } from "next/navigation";
import {
  abandonnerBrouillonAction,
  enregistrerEtapeAction,
  enregistrerTransitionAction,
  ouvrirBrouillonAction,
  publierBrouillonAction,
  reglerBrouillonAction,
  retirerEtapeAction,
  retirerTransitionAction,
} from "@/app/actions/circuits";
import { Coquille } from "@/composants/coquille";
import { BoutonAction, Formulaire, type Champ, type Option } from "@/composants/formulaire";
import { Icone } from "@/composants/icones";
import { EnteteSaisie, lien, prm, type Params } from "@/composants/referentiels/commun";
import { Tiroir } from "@/composants/tiroir";
import { exigerCompte, peut } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { formatHorodatage, pluriel } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { declencheursDe, libelleDeclencheur } from "@/modules/circuits/declencheurs";
import { LIBELLES_FONCTIONS, type Etape, type Transition } from "@/modules/circuits/definition";
import {
  ecartsDefinition,
  etatBrouillon,
  ficheCircuit,
  libelleBrouillon,
  lireBrouillon,
  modelesActifs,
  ordreParcours,
  rolesAgents,
  type DefinitionBrouillon,
} from "@/modules/parametrage/circuits";

export const metadata = { title: "Circuit · SIRI" };

const ACTEURS: Record<Etape["acteur"], string> = {
  agence: "Un agent de l'agence (selon son rôle)",
  demandeur: "Le demandeur (horloge arrêtée)",
  systeme: "SIRI (étape automatique ou finale)",
};
const UNITES = { ouvres: "jours ouvrés", calendaires: "jours calendaires" } as const;
const MOTIFS: Record<Transition["motif"], string> = {
  interdit: "Pas de motif",
  facultatif: "Motif facultatif",
  obligatoire: "Motif obligatoire",
};
const ISSUES = { clos: "Clos (issue normale, favorable ou non)", abandonne: "Abandonné" } as const;

const FAITS: Record<string, string> = {
  cree: "Circuit créé en brouillon : complétez ses étapes, puis publiez-le.",
  brouillon: "Brouillon ouvert, copie de la version en vigueur. Rien ne change pour les dossiers tant qu'il n'est pas publié.",
  etape: "Étape enregistrée dans le brouillon.",
  etape_retiree: "Étape retirée du brouillon, avec ses suites.",
  suite: "Suite enregistrée dans le brouillon.",
  suite_retiree: "Suite retirée du brouillon.",
  reglages: "Réglages enregistrés dans le brouillon.",
  abandon: "Brouillon abandonné, inscrit au journal. La version en vigueur reste inchangée.",
};

const opts = (o: Record<string, string>): Option[] => Object.entries(o).map(([code, libelle]) => ({ code, libelle }));

export default async function CircuitPage({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<Params> }) {
  const compte = await exigerCompte("agents");
  if (!peut(compte, "parametrage.circuits")) notFound();
  const { code } = await params;
  const p = await searchParams;
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const fiche = await ficheCircuit(sql, decodeURIComponent(code));
  if (!fiche) notFound();

  const chemin = `/parametrage/circuits/${encodeURIComponent(fiche.code)}`;
  const brouillon = fiche.brouillon;
  const voirVigueur = prm(p, "v") === "vigueur" || !brouillon;
  const version = voirVigueur ? fiche.enVigueur : brouillon;
  const edition = !voirVigueur && !!brouillon;
  const vue = prm(p, "vue");
  const etapeCode = prm(p, "etape");
  const suiteCle = prm(p, "suite");
  if ((vue || etapeCode || suiteCle) && !edition) notFound();

  const d: DefinitionBrouillon = lireBrouillon(version?.definition);
  const [roles, modeles, etat] = await Promise.all([
    rolesAgents(sql),
    modelesActifs(sql, fiche.fonction),
    brouillon ? etatBrouillon(sql, brouillon.definition, fiche.fonction) : null,
  ]);
  const nomRole = (r: string) => roles.find((x) => x.code === r)?.libelle ?? `${r} (inconnu)`;
  const nomEtape = (c: string) => d.etapes.find((x) => x.code === c)?.libelle ?? `${c} (inconnue)`;
  const parcours = ordreParcours(d);
  const libelle = brouillon && edition ? libelleBrouillon(brouillon.definition, fiche.libelle) : fiche.libelle;
  const ecarts = brouillon ? ecartsDefinition(fiche.enVigueur ? lireBrouillon(fiche.enVigueur.definition) : null, lireBrouillon(brouillon.definition)) : null;
  const fait = prm(p, "fait");
  const enExergue = prm(p, "e");
  const optionsRoles: Option[] = roles.map((r) => ({ code: r.code, libelle: r.libelle, retire: !r.actif }));
  const optionsEtapes: Option[] = d.etapes.map((e) => ({ code: e.code, libelle: e.libelle }));
  const fermer = chemin;

  // ── Panneaux de saisie (brouillon seulement) ──
  const champsEtape = (nouvelle: boolean): Champ[] => [
    { nom: "libelle", libelle: "Nom de l'étape", requis: true, max: 200, large: !nouvelle, span: nouvelle ? 8 : 12, exemple: "Évaluation technique" },
    ...(nouvelle ? [{ nom: "code", libelle: "Code", max: 41, span: 4, exemple: "Tiré du nom" } satisfies Champ] : []),
    { nom: "acteur", libelle: "Qui agit", type: "choix", options: opts(ACTEURS), requis: true },
    {
      nom: "role",
      libelle: "Rôle",
      type: "choix",
      options: optionsRoles,
      vide: "—",
      aide: "Étape de l'agence : les agents qui ont ce rôle la reçoivent dans leurs tâches.",
    },
    { titre: "Délai, relances, escalade", aide: "Le délai court à partir de l'entrée dans l'étape. Sans délai, ni relance ni escalade." },
    { nom: "delai", libelle: "Délai", type: "decimal", max: 4, span: 4, exemple: "15" },
    { nom: "unite", libelle: "Compté en", type: "choix", options: opts(UNITES), span: 4 },
    { nom: "relances", libelle: "Relances", max: 30, span: 4, exemple: "3, 1", aide: "Jours ouvrés avant l'échéance." },
    { nom: "escalade_apres", libelle: "Escalade après", type: "decimal", max: 3, span: 4, exemple: "2", aide: "Jours ouvrés après l'échéance." },
    { nom: "escalade_role", libelle: "Escalade vers le rôle", type: "choix", options: optionsRoles, vide: "—", span: 8 },
    { titre: "Fin du circuit" },
    { nom: "finale", libelle: "Étape finale", type: "case", aide: "Le dossier s'y arrête : elle n'a pas de suite." },
    { nom: "issue", libelle: "Issue", type: "choix", options: opts(ISSUES), vide: "—" },
  ];
  const valeursEtape = (e: Etape) => ({
    libelle: e.libelle,
    acteur: e.acteur,
    role: e.role ?? "",
    delai: e.delai ? String(e.delai.jours) : "",
    unite: e.delai?.unite ?? "ouvres",
    relances: e.relances.join(", "),
    escalade_apres: e.escalade ? String(e.escalade.apres) : "",
    escalade_role: e.escalade?.role ?? "",
    finale: e.finale ? "on" : "",
    issue: e.issue ?? "",
  });
  const declencheurs = declencheursDe(fiche.fonction);
  const champsSuite = (nouvelle: boolean): Champ[] => [
    ...(nouvelle
      ? [{ nom: "de", libelle: "Depuis l'étape", type: "choix", options: d.etapes.filter((e) => !e.finale).map((e) => ({ code: e.code, libelle: e.libelle })), requis: true } satisfies Champ]
      : []),
    { nom: "libelle", libelle: "Nom de l'action", requis: true, max: 120, span: nouvelle ? 6 : 12, exemple: "Déclarer recevable", aide: "Le bouton que l'agent verra." },
    ...(nouvelle ? [{ nom: "action", libelle: "Code", max: 41, span: 6, exemple: "Tiré du nom" } satisfies Champ] : []),
    { nom: "vers", libelle: "Mène à l'étape", type: "choix", options: optionsEtapes, requis: true },
    { nom: "motif", libelle: "Motif", type: "choix", options: opts(MOTIFS), requis: true, aide: "Obligatoire pour un refus ou une demande de compléments." },
    ...(declencheurs.length
      ? [
          {
            nom: "declencheur",
            libelle: "Qui la fait avancer",
            type: "choix",
            vide: "Un agent, par le bouton",
            options: declencheurs.map((x) => ({ code: x.code, libelle: `D'elle-même : ${x.libelle.charAt(0).toLowerCase()}${x.libelle.slice(1)}` })),
            large: true,
            aide: "D'elle-même : le dossier suit le travail réel, sans bouton ; motif « obligatoire » et documents impossibles.",
          } satisfies Champ,
        ]
      : []),
    modeles.length
      ? { nom: "documents", libelle: "Documents produits", type: "cases", options: modeles.map((m) => ({ code: m.code, libelle: m.libelle })), aide: "Produits en franchissant l'étape (cinq au plus)." }
      : { titre: "Documents produits", aide: "Aucun modèle actif pour cette fonction (Paramétrage → Modèles de documents)." },
  ];

  let tiroir: React.ReactNode = null;
  if (edition && brouillon) {
    const cache = { circuit: fiche.code };
    if (vue === "etape") {
      tiroir = (
        <Tiroir fermer={fermer} kicker={libelle} titre="Ajouter une étape">
          <EnteteSaisie titre="Ajouter une étape" aide="Elle s'ajoute au brouillon ; reliez-la ensuite par une suite depuis l'étape qui la précède." />
          <Formulaire action={enregistrerEtapeAction} champs={champsEtape(true)} valeurs={{ acteur: "agence", unite: "ouvres" }} cache={cache} envoyer="Ajouter l'étape" annuler={fermer} />
        </Tiroir>
      );
    } else if (etapeCode) {
      const e = d.etapes.find((x) => x.code === etapeCode);
      if (!e) notFound();
      tiroir = (
        <Tiroir fermer={fermer} kicker={libelle} titre={e.libelle}>
          <EnteteSaisie titre={e.libelle} aide={`Code ${e.code} : il ne change pas. Pour le changer, ajoutez une autre étape et retirez celle-ci.`} />
          <Formulaire
            action={enregistrerEtapeAction}
            champs={champsEtape(false)}
            valeurs={valeursEtape(e)}
            cache={{ ...cache, ancien: e.code }}
            envoyer="Enregistrer l'étape"
            annuler={fermer}
          />
          <div className="cir-danger">
            <span className="v-help">
              {e.code === d.initiale ? "C'est l'étape initiale : elle ne se retire pas." : "Retirer l'étape retire aussi les suites qui y mènent ou en partent."}
            </span>
            {e.code === d.initiale ? null : (
              <BoutonAction action={retirerEtapeAction} cache={{ ...cache, etape: e.code }} libelle="Retirer l'étape" titre={`Retirer l'étape ${e.libelle} du brouillon`} />
            )}
          </div>
        </Tiroir>
      );
    } else if (vue === "suite") {
      const de = prm(p, "de") ?? "";
      tiroir = (
        <Tiroir fermer={fermer} kicker={libelle} titre="Ajouter une suite">
          <EnteteSaisie titre="Ajouter une suite" aide="Une suite est une action proposée à l'étape : elle mène le dossier à l'étape suivante." />
          <Formulaire action={enregistrerTransitionAction} champs={champsSuite(true)} valeurs={{ de, motif: "facultatif" }} cache={cache} envoyer="Ajouter la suite" annuler={fermer} />
        </Tiroir>
      );
    } else if (suiteCle) {
      const t = d.transitions.find((x) => `${x.de}/${x.action}` === suiteCle);
      if (!t) notFound();
      tiroir = (
        <Tiroir fermer={fermer} kicker={`Depuis « ${nomEtape(t.de)} »`} titre={t.libelle}>
          <EnteteSaisie titre={t.libelle} aide={`Action ${t.action}, depuis l'étape « ${nomEtape(t.de)} ».`} />
          <Formulaire
            action={enregistrerTransitionAction}
            champs={champsSuite(false)}
            valeurs={{ libelle: t.libelle, vers: t.vers, motif: t.motif, documents: t.documents, declencheur: t.declencheur ?? "" }}
            cache={{ ...cache, ancienne: suiteCle, de: t.de }}
            envoyer="Enregistrer la suite"
            annuler={fermer}
          />
          <div className="cir-danger">
            <span className="v-help">L&apos;action disparaîtra de l&apos;étape dans la prochaine version.</span>
            <BoutonAction action={retirerTransitionAction} cache={{ ...cache, cle: suiteCle }} libelle="Retirer la suite" titre={`Retirer la suite ${t.libelle}`} />
          </div>
        </Tiroir>
      );
    } else if (vue === "reglages") {
      tiroir = (
        <Tiroir fermer={fermer} kicker={libelle} titre="Réglages du circuit">
          <EnteteSaisie titre="Réglages du circuit" aide="Pris en compte à la publication du brouillon." />
          <Formulaire
            action={reglerBrouillonAction}
            cache={cache}
            envoyer="Enregistrer les réglages"
            annuler={fermer}
            valeurs={{
              libelle,
              initiale: d.initiale,
              delai_global: d.delai_global ? String(d.delai_global.jours) : "",
              unite: d.delai_global?.unite ?? "ouvres",
            }}
            champs={[
              { nom: "libelle", libelle: "Nom du circuit", requis: true, max: 200, large: true },
              { nom: "initiale", libelle: "Étape initiale", type: "choix", options: d.etapes.filter((e) => !e.finale).map((e) => ({ code: e.code, libelle: e.libelle })), requis: true, large: true },
              {
                nom: "delai_global",
                libelle: "Délai réglementaire global",
                type: "decimal",
                max: 4,
                exemple: "120",
                aide: "Du dépôt à la décision ; prolongé des arrêts d'horloge. Vide : aucun.",
              },
              { nom: "unite", libelle: "Compté en", type: "choix", options: opts(UNITES) },
            ]}
          />
        </Tiroir>
      );
    }
  }

  const n = (x: number) => String(x);
  const banniere =
    fait === "publie"
      ? `Version ${prm(p, "n") ?? ""} publiée, inscrite au journal : elle s'applique aux nouveaux dossiers ; ceux en cours gardent leur version.`
      : fait
        ? FAITS[fait]
        : undefined;

  return (
    <Coquille compte={compte} pays={infos} actif="/parametrage/circuits" groupe="Paramétrage" titre={libelle}>
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/parametrage/circuits">Circuits</Link> · {LIBELLES_FONCTIONS[fiche.fonction]}
          </div>
          <h1 className="titre">{libelle}</h1>
        </div>
        {edition ? (
          <div className="ref-g">
            <Link className="v-btn ghost" href={lien(chemin, { vue: "reglages" })} scroll={false}>
              <Icone n="reglages" s={18} /> Réglages
            </Link>
            <Link className="v-btn" href={lien(chemin, { vue: "etape" })} scroll={false}>
              <Icone n="plus" s={18} /> Ajouter une étape
            </Link>
          </div>
        ) : !brouillon ? (
          <BoutonAction action={ouvrirBrouillonAction} cache={{ circuit: fiche.code }} libelle="Modifier le circuit" classe="v-btn" />
        ) : null}
      </div>
      {brouillon || fiche.enVigueur ? (
        <div className="chips ref-f" aria-label="Version affichée">
          {fiche.enVigueur ? (
            <Link className="chip" href={lien(chemin, { v: "vigueur" })} aria-pressed={voirVigueur} scroll={false}>
              En vigueur · version {fiche.enVigueur.numero}
            </Link>
          ) : null}
          {brouillon ? (
            <Link className="chip" href={chemin} aria-pressed={!voirVigueur} scroll={false}>
              Brouillon · version {brouillon.numero}
            </Link>
          ) : null}
        </div>
      ) : null}
      {banniere ? (
        <p className="frm-ok par-ok" role="status">
          {banniere}
        </p>
      ) : null}
      <div className="cir-g">
        <section aria-label="Parcours du dossier">
          {d.delai_global ? (
            <p className="v-help cir-gl">
              <Icone n="horloge" s={16} /> Délai global : {d.delai_global.jours} {UNITES[d.delai_global.unite]}, du dépôt à la décision, prolongé des arrêts
              d&apos;horloge.
            </p>
          ) : null}
          {parcours.length ? (
            <ol className="cir-r">
              {parcours.map(({ etape: e, horsParcours }, i) => {
                const suites = d.transitions.filter((t) => t.de === e.code);
                return (
                  <li
                    key={e.code}
                    id={`etape-${e.code}`}
                    className={`cir-e${e.finale ? " finale" : ""}${horsParcours ? " hors" : ""}`}
                    aria-current={enExergue === e.code || undefined}
                  >
                    <span className="cir-n" aria-hidden>
                      {e.finale ? <Icone n="drapeau" s={15} /> : i + 1}
                    </span>
                    <div className="cir-c v-card">
                      <div className="cir-h">
                        <span>
                          <b>{e.libelle}</b>
                          <small>
                            {e.code}
                            {e.code === d.initiale ? " · étape initiale" : ""}
                            {horsParcours ? " · jamais atteinte" : ""}
                          </small>
                        </span>
                        {edition ? (
                          <Link className="v-btn ghost sm" href={lien(chemin, { etape: e.code })} scroll={false}>
                            Modifier
                          </Link>
                        ) : null}
                      </div>
                      <div className="cir-m">
                        {e.acteur === "agence" ? (
                          <span className="v-tag t-cours">{e.role ? nomRole(e.role) : "Rôle à choisir"}</span>
                        ) : e.acteur === "demandeur" ? (
                          <span className="v-tag t-reserve">Demandeur · horloge arrêtée</span>
                        ) : (
                          <span className="v-tag t-neutre">SIRI</span>
                        )}
                        {e.delai ? (
                          <span>
                            <Icone n="horloge" s={14} /> {e.delai.jours} {UNITES[e.delai.unite]}
                          </span>
                        ) : null}
                        {e.relances.length ? <span>Relances {e.relances.map((r) => `J-${r}`).join(", ")}</span> : null}
                        {e.escalade ? (
                          <span>
                            Escalade +{e.escalade.apres} j → {nomRole(e.escalade.role)}
                          </span>
                        ) : null}
                        {e.finale ? <span>Issue : {e.issue === "abandonne" ? "abandonné" : "clos"}</span> : null}
                      </div>
                      {suites.length ? (
                        <ul className="cir-t">
                          {suites.map((t) => (
                            <li key={t.action}>
                              <Icone n="suite" s={15} />
                              <span>
                                <b>{t.libelle}</b> → <a href={`#etape-${t.vers}`}>{nomEtape(t.vers)}</a>
                                <small>
                                  {MOTIFS[t.motif]}
                                  {t.declencheur ? ` · d'elle-même : ${libelleDeclencheur(fiche.fonction, t.declencheur).toLowerCase()}` : ""}
                                  {t.documents.length ? ` · produit : ${t.documents.map((x) => modeles.find((m) => m.code === x)?.libelle ?? x).join(", ")}` : ""}
                                </small>
                              </span>
                              {edition ? (
                                <Link className="cir-mod" href={lien(chemin, { suite: `${t.de}/${t.action}` })} scroll={false}>
                                  Modifier
                                </Link>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      {edition && !e.finale ? (
                        <Link className="cir-aj" href={lien(chemin, { vue: "suite", de: e.code })} scroll={false}>
                          <Icone n="plus" s={15} /> Ajouter une suite
                        </Link>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ol>
          ) : (
            <div className="vide-c petit">
              <b>Aucune étape</b>
              <span className="v-help">Ajoutez la première avec « Ajouter une étape ».</span>
            </div>
          )}
        </section>
        <aside className="cir-a">
          {brouillon && etat ? (
            <section className="v-card par-s">
              <h2 className="cal-h">Brouillon · version {brouillon.numero}</h2>
              {ecarts && fiche.enVigueur ? <Ecarts e={ecarts} vigueur={fiche.enVigueur.numero} /> : null}
              {etat.erreurs.length ? (
                <>
                  <p className="frm-e">{pluriel(etat.erreurs.length, "point à corriger", "points à corriger")} avant publication :</p>
                  <ul className="cir-l crit">
                    {etat.erreurs.map((x) => (
                      <li key={x}>{x}</li>
                    ))}
                  </ul>
                </>
              ) : (
                <p className="frm-ok">Le brouillon est complet : il peut être publié.</p>
              )}
              {etat.avertissements.length ? (
                <ul className="cir-l warn">
                  {etat.avertissements.map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ul>
              ) : null}
              <div className="cir-p">
                {etat.erreurs.length ? null : (
                  <BoutonAction
                    action={publierBrouillonAction}
                    cache={{ circuit: fiche.code, numero: n(brouillon.numero) }}
                    libelle={`Publier la version ${brouillon.numero}`}
                    classe="v-btn"
                  />
                )}
                <BoutonAction action={abandonnerBrouillonAction} cache={{ circuit: fiche.code }} libelle="Abandonner le brouillon" />
              </div>
              <p className="v-help">
                Publiée, la version {brouillon.numero} s&apos;applique aux nouveaux dossiers
                {fiche.enVigueur?.en_cours ? ` ; les ${pluriel(fiche.enVigueur.en_cours, "dossier")} en cours gardent la version ${fiche.enVigueur.numero}` : ""}.
              </p>
            </section>
          ) : null}
          <section className="v-card par-s">
            <h2 className="cal-h">Versions</h2>
            <ul className="cir-v">
              {fiche.versions.map((v) => (
                <li key={v.id}>
                  <span>
                    <b>Version {v.numero}</b>
                    <small>
                      {v.statut === "brouillon"
                        ? `Brouillon ouvert le ${formatHorodatage(v.cree_le, infos.fuseau)}${v.auteur ? ` par ${v.auteur}` : ""}`
                        : `Publiée le ${v.publiee_le ? formatHorodatage(v.publiee_le, infos.fuseau) : "—"}${v.publie_par ? ` par ${v.publie_par}` : ""}`}
                    </small>
                    {v.en_cours ? <small>{pluriel(v.en_cours, "dossier en cours", "dossiers en cours")}</small> : null}
                  </span>
                  <span className={`v-tag ${v.statut === "publiee" ? "t-fait" : v.statut === "brouillon" ? "t-cours" : "t-neutre"}`}>
                    {v.statut === "publiee" ? "En vigueur" : v.statut === "brouillon" ? "Brouillon" : "Remplacée"}
                  </span>
                </li>
              ))}
            </ul>
            {!brouillon ? (
              <p className="v-help">Pour changer le circuit, « Modifier le circuit » ouvre un brouillon ; les dossiers en cours ne sont pas touchés.</p>
            ) : null}
          </section>
        </aside>
      </div>
      {tiroir}
    </Coquille>
  );
}

function Ecarts({ e, vigueur }: { e: ReturnType<typeof ecartsDefinition>; vigueur: number }) {
  const l = [
    e.etapes.ajoutees.length ? pluriel(e.etapes.ajoutees.length, "étape ajoutée", "étapes ajoutées") : null,
    e.etapes.modifiees.length ? pluriel(e.etapes.modifiees.length, "étape modifiée", "étapes modifiées") : null,
    e.etapes.retirees.length ? pluriel(e.etapes.retirees.length, "étape retirée", "étapes retirées") : null,
    e.transitions.ajoutees.length ? pluriel(e.transitions.ajoutees.length, "suite ajoutée", "suites ajoutées") : null,
    e.transitions.modifiees.length ? pluriel(e.transitions.modifiees.length, "suite modifiée", "suites modifiées") : null,
    e.transitions.retirees.length ? pluriel(e.transitions.retirees.length, "suite retirée", "suites retirées") : null,
    e.initiale ? "étape initiale changée" : null,
    e.delai_global ? "délai global changé" : null,
  ].filter(Boolean);
  return (
    <p className="v-help cir-ec">
      Par rapport à la version {vigueur} : {l.length ? l.join(", ") : "aucun changement pour l'instant"}.
    </p>
  );
}
