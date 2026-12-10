"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { programmerMissionAction } from "@/app/actions/inspection";
import { Icone } from "@/composants/icones";
import { formatDate, pluriel } from "@/lib/format";
import { ajouterJours, ajouterJoursOuvres, estOuvre, joursOuvresEntre } from "@/modules/circuits/jours-ouvres";
import { chevauche, slugMission, trimestreDe, validationRequise } from "@/modules/inspection/programmation";

// Programmer (ou corriger) une mission en trois étapes : établissements,
// type et équipe, dates. L'écran aide (priorités, disponibilités, jours
// ouvrés, validation attendue) ; le serveur refait tous les contrôles.

type Occupation = { reference: string; debut: string; fin: string };

export type DonneesProgrammation = {
  jour: string;
  etablissements: {
    id: string;
    nom: string;
    categorie: string;
    commune: string | null;
    niveau: string | null;
    niveauCode: "faible" | "moyen" | "eleve" | null;
    note: number | null;
    derniere: string | null;
    raison: string;
    rang: number | null;
    aVenir: boolean;
    duree: string | null;
    jours: number;
  }[];
  types: { code: string; libelle: string }[];
  inspecteurs: { id: string; nom: string; occupations: Occupation[] }[];
  feries: [string, string][];
  equipe: { min: number; max: number; bloquant: boolean };
  typesSansValidation: string[];
  anneesSignees: number[];
  initiale: { etablissements: string[]; type: string; equipe: string[]; debut: string; fin: string } | null;
  reference: string | null;
  motif: string | null;
};

const ETAPES = ["Établissements", "Type et équipe", "Dates"] as const;

export function Programmer({ d }: { d: DonneesProgrammation }) {
  const router = useRouter();
  const [etape, setEtape] = useState(0);
  const [etabs, setEtabs] = useState<string[]>(d.initiale?.etablissements ?? []);
  const [type, setType] = useState(d.initiale?.type ?? "");
  const [equipe, setEquipe] = useState<string[]>(d.initiale?.equipe ?? []);
  const [debut, setDebut] = useState(d.initiale?.debut ?? "");
  const [fin, setFin] = useState(d.initiale?.fin ?? "");
  const [soumettre, setSoumettre] = useState(false);
  const [filtre, setFiltre] = useState("");
  const [erreur, setErreur] = useState<string | null>(null);
  const [enCours, demarrer] = useTransition();

  const feries = useMemo(() => new Map(d.feries), [d.feries]);
  const ferieSet = useMemo(() => new Set(feries.keys()), [feries]);
  const parId = useMemo(() => new Map(d.etablissements.map((e) => [e.id, e])), [d.etablissements]);
  const nomAgent = useMemo(() => new Map(d.inspecteurs.map((a) => [a.id, a.nom])), [d.inspecteurs]);
  const correction = d.reference !== null;
  const trimestreFixe = correction && d.initiale ? { annee: d.initiale.debut.slice(0, 4), t: trimestreDe(d.initiale.debut) } : null;

  const joursSurSite = etabs.reduce((n, id) => n + (parId.get(id)?.jours ?? 1), 0);
  const datesOk = Boolean(debut && fin && fin >= debut && debut >= d.jour);
  const conflits = datesOk
    ? equipe.flatMap((c) => {
        const o = d.inspecteurs.find((a) => a.id === c)?.occupations.find((x) => chevauche(x, { debut, fin }));
        return o ? [{ nom: nomAgent.get(c) ?? "", o }] : [];
      })
    : [];
  const horsRegle = equipe.length < d.equipe.min || equipe.length > d.equipe.max;
  const borne = d.equipe.min === d.equipe.max ? `${d.equipe.min}` : `${d.equipe.min} à ${d.equipe.max}`;
  const annee = debut ? Number(debut.slice(0, 4)) : null;
  const signe = annee !== null && d.anneesSignees.includes(annee);
  const avecValidation = correction || validationRequise({ types_sans_validation: d.typesSansValidation }, type, signe, soumettre);
  const dispense = d.typesSansValidation.includes(type);
  const horsTrimestre = trimestreFixe && debut ? debut.slice(0, 4) !== trimestreFixe.annee || trimestreDe(debut) !== trimestreFixe.t : false;
  const nonOuvres = datesOk ? joursNonOuvres(debut, fin, feries) : [];

  const pret = [etabs.length > 0, Boolean(type) && equipe.length > 0 && !(horsRegle && d.equipe.bloquant), datesOk && !conflits.length && !horsTrimestre];
  const peutEnvoyer = pret.every(Boolean);

  const basculer = (l: string[], id: string) => (l.includes(id) ? l.filter((x) => x !== id) : [...l, id]);
  const visibles = d.etablissements.filter((e) => {
    const f = filtre.trim().toLowerCase();
    return !f || `${e.nom} ${e.categorie} ${e.commune ?? ""}`.toLowerCase().includes(f);
  });

  function choisirDebut(j: string) {
    setDebut(j);
    if (j && (!fin || fin < j)) setFin(proposerFin(j, joursSurSite, ferieSet));
  }

  function envoyer() {
    setErreur(null);
    demarrer(async () => {
      const r = await programmerMissionAction({ etablissements: etabs, type, equipe, debut, fin, soumettre: correction ? true : soumettre }, d.reference);
      if (r.erreur || !r.reference) {
        setErreur(r.erreur ?? "La mission n'a pas pu être enregistrée : rechargez la page et réessayez.");
        return;
      }
      router.push(`/inspection/missions/${slugMission(r.reference)}?fait=${correction ? "corrigee" : r.statut === "validee" ? "validee" : "programmee"}`);
    });
  }

  return (
    <div className="pm">
      {d.motif ? (
        <p className="pm-motif">
          <Icone n="message" s={16} w={2} />
          <span>
            <b>Renvoyée par le directeur de l&apos;inspection :</b> {d.motif}
          </span>
        </p>
      ) : null}
      <ol className="pm-etapes">
        {ETAPES.map((x, i) => (
          <li key={x}>
            <button type="button" aria-current={etape === i ? "step" : undefined} onClick={() => setEtape(i)} className={pret[i] ? "ok" : ""}>
              <span className="pm-n">{pret[i] && etape !== i ? <Icone n="check" s={13} w={2.6} /> : i + 1}</span>
              <span>{x}</span>
            </button>
          </li>
        ))}
      </ol>

      <div className="pm-g">
        <section className="v-card pm-c">
          {etape === 0 ? (
            <>
              <div className="pm-h">
                <h2 className="cal-h">Établissements à inspecter</h2>
                <span className="v-help">Les établissements à programmer en priorité viennent d&apos;abord, par note de risque.</span>
              </div>
              <label className="pm-recherche">
                <Icone n="recherche" s={16} w={2} />
                <input className="v-input" type="search" placeholder="Nom, catégorie, commune…" value={filtre} onChange={(e) => setFiltre(e.target.value)} aria-label="Filtrer les établissements" />
              </label>
              {visibles.length ? (
                <ul className="pm-l">
                  {visibles.map((e) => {
                    const pris = etabs.includes(e.id);
                    return (
                      <li key={e.id}>
                        <label className={`pm-r${pris ? " on" : ""}`}>
                          <input type="checkbox" checked={pris} onChange={() => setEtabs((l) => basculer(l, e.id))} disabled={!pris && (etabs.length >= 20 || !e.duree)} />
                          <span className="pm-t">
                            <b>{e.nom}</b>
                            <span className="v-help">
                              {e.categorie}
                              {e.commune ? ` · ${e.commune}` : ""}
                              {e.duree ? ` · ${e.duree} sur site` : " · pas de grille pour sa catégorie"}
                              {` · dernière inspection : ${e.derniere ? formatDate(e.derniere) : "aucune dans SIRI"}`}
                            </span>
                          </span>
                          <span className="pm-m">
                            {e.niveau ? <span className={`v-tag ${e.niveauCode === "eleve" ? "t-alerte" : e.niveauCode === "moyen" ? "t-warn" : "t-neutre"}`}>Risque {e.niveau.toLowerCase()}</span> : <span className="v-tag t-neutre">Risque non coté</span>}
                            {e.raison ? <span className={`pm-raison${e.aVenir ? "" : " prio"}`}>{e.raison}</span> : null}
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="v-help">Aucun établissement ne correspond.</p>
              )}
            </>
          ) : null}

          {etape === 1 ? (
            <>
              <div className="pm-h">
                <h2 className="cal-h">Type d&apos;inspection</h2>
              </div>
              <div className="chips" role="group" aria-label="Type d'inspection">
                {d.types.map((t) => (
                  <button key={t.code} type="button" className="chip" aria-pressed={type === t.code} onClick={() => setType(t.code)}>
                    {t.libelle}
                  </button>
                ))}
              </div>
              <div className="pm-h">
                <h2 className="cal-h">Équipe</h2>
                <span className="v-help">
                  La règle en demande {borne}
                  {d.equipe.bloquant ? " (obligatoire)" : ""}. Le premier choisi est l&apos;inspecteur principal.
                </span>
              </div>
              {d.inspecteurs.length ? (
                <ul className="pm-l">
                  {d.inspecteurs.map((a) => {
                    const i = equipe.indexOf(a.id);
                    const prochaine = a.occupations[0];
                    const occupe = datesOk ? a.occupations.find((x) => chevauche(x, { debut, fin })) : undefined;
                    return (
                      <li key={a.id}>
                        <div className={`pm-r${i >= 0 ? " on" : ""}`}>
                          <input type="checkbox" id={`eq-${a.id}`} checked={i >= 0} onChange={() => setEquipe((l) => basculer(l, a.id))} />
                          <label className="pm-t" htmlFor={`eq-${a.id}`}>
                            <b>{a.nom}</b>
                            <span className="v-help">
                              {occupe
                                ? `Indisponible : en mission ${occupe.reference} du ${formatDate(occupe.debut)} au ${formatDate(occupe.fin)}`
                                : prochaine
                                  ? `Prochaine mission : ${prochaine.reference}, ${formatDate(prochaine.debut)} → ${formatDate(prochaine.fin)}`
                                  : "Aucune mission prévue"}
                            </span>
                          </label>
                          <span className="pm-m">
                            {i === 0 ? <span className="v-tag t-cours">Principal</span> : null}
                            {i > 0 ? (
                              <button type="button" className="v-btn ghost sm" onClick={() => setEquipe((l) => [a.id, ...l.filter((x) => x !== a.id)])}>
                                Rendre principal
                              </button>
                            ) : null}
                            {occupe ? <span className="v-tag t-alerte">Occupé</span> : null}
                          </span>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="v-help">Aucun agent ne peut être désigné : le droit « Être désigné dans l&apos;équipe d&apos;une mission d&apos;inspection » se donne dans Administration → Rôles et droits.</p>
              )}
              {equipe.length && horsRegle ? <p className={d.equipe.bloquant ? "frm-e" : "pm-avert"}>{`${equipe.length === 1 ? "Un seul inspecteur" : `${equipe.length} inspecteurs`} : la règle en demande ${borne}.`}</p> : null}
            </>
          ) : null}

          {etape === 2 ? (
            <>
              <div className="pm-h">
                <h2 className="cal-h">Dates de la mission</h2>
                <span className="v-help">
                  {etabs.length
                    ? `Temps sur site prévu par les grilles : ${pluriel(joursSurSite, "jour")} pour ${pluriel(etabs.length, "établissement")}. La fin est proposée en jours ouvrés.`
                    : "Choisissez d'abord les établissements."}
                </span>
              </div>
              <div className="pm-dates">
                <label className="v-field">
                  <span>Début</span>
                  <input className="v-input" type="date" min={d.jour} value={debut} onChange={(e) => choisirDebut(e.target.value)} />
                </label>
                <label className="v-field">
                  <span>Fin</span>
                  <input className="v-input" type="date" min={debut || d.jour} max={debut ? ajouterJours(debut, 60) : undefined} value={fin} onChange={(e) => setFin(e.target.value)} />
                </label>
              </div>
              {datesOk ? (
                <p className="v-help">
                  {pluriel(joursOuvresEntre(ajouterJours(debut, -1), fin, ferieSet), "jour ouvré", "jours ouvrés")} du {formatDate(debut)} au {formatDate(fin)}.
                </p>
              ) : debut && fin && fin < debut ? (
                <p className="frm-e">La fin précède le début.</p>
              ) : null}
              {nonOuvres.length ? (
                <ul className="pm-nonouvres">
                  {nonOuvres.map((x) => (
                    <li key={x.jour}>
                      {formatDate(x.jour)} : {x.raison}
                    </li>
                  ))}
                </ul>
              ) : null}
              {horsTrimestre && trimestreFixe ? (
                <p className="frm-e">
                  La référence {d.reference} tient au trimestre T{trimestreFixe.t} {trimestreFixe.annee} : pour un autre trimestre, annulez cette mission et programmez-en une autre.
                </p>
              ) : null}
              {conflits.map((c) => (
                <p key={c.nom} className="frm-e">
                  {c.nom} est déjà en mission {c.o.reference} du {formatDate(c.o.debut)} au {formatDate(c.o.fin)} : changez les dates ou l&apos;équipe.
                </p>
              ))}
              <div className="pm-val">
                <Icone n={avecValidation ? "tampon" : "eclair"} s={18} w={2} />
                <div>
                  {correction ? (
                    <b>La mission corrigée repart au directeur de l&apos;inspection.</b>
                  ) : avecValidation ? (
                    <>
                      <b>La mission sera soumise au directeur de l&apos;inspection.</b>
                      <span className="v-help">
                        {soumettre
                          ? "Vous avez choisi de la lui soumettre."
                          : !type
                            ? "Choisissez le type d'inspection."
                            : !dispense
                              ? "Ce type d'inspection passe par sa validation."
                              : `Le programme ${annee ?? ""} n'est pas encore signé : toute mission passe par sa validation.`}
                      </span>
                    </>
                  ) : (
                    <>
                      <b>La mission part sans validation : son dossier s&apos;ouvre dès l&apos;enregistrement.</b>
                      <span className="v-help">Type dispensé par les réglages, programme {annee} signé.</span>
                    </>
                  )}
                  {!correction && dispense && signe ? (
                    <label className="pm-sw">
                      <input type="checkbox" checked={soumettre} onChange={(e) => setSoumettre(e.target.checked)} />
                      <span>Soumettre quand même au directeur</span>
                    </label>
                  ) : null}
                </div>
              </div>
            </>
          ) : null}

          <div className="pm-nav">
            {etape > 0 ? (
              <button type="button" className="v-btn ghost" onClick={() => setEtape(etape - 1)}>
                Précédent
              </button>
            ) : (
              <span />
            )}
            {etape < 2 ? (
              <button type="button" className="v-btn" onClick={() => setEtape(etape + 1)} disabled={!pret[etape]}>
                Suivant
              </button>
            ) : (
              <button type="button" className="v-btn" onClick={envoyer} disabled={!peutEnvoyer || enCours}>
                {enCours ? "Enregistrement…" : correction ? "Enregistrer la correction" : avecValidation ? "Programmer et soumettre" : "Programmer la mission"}
              </button>
            )}
          </div>
          {erreur ? (
            <p className="frm-e" role="alert">
              {erreur}
            </p>
          ) : null}
        </section>

        <aside className="v-card pm-recap" aria-label="Récapitulatif">
          <h2 className="cal-h">Récapitulatif</h2>
          <dl>
            <dt>Établissements</dt>
            <dd>
              {etabs.length ? (
                <ol>
                  {etabs.map((id) => (
                    <li key={id}>{parId.get(id)?.nom ?? "—"}</li>
                  ))}
                </ol>
              ) : (
                "—"
              )}
            </dd>
            <dt>Type</dt>
            <dd>{d.types.find((t) => t.code === type)?.libelle ?? "—"}</dd>
            <dt>Équipe</dt>
            <dd>{equipe.length ? equipe.map((c, i) => `${nomAgent.get(c) ?? "—"}${i === 0 ? " (principal)" : ""}`).join(", ") : "—"}</dd>
            <dt>Dates</dt>
            <dd>{datesOk ? `${formatDate(debut)} → ${formatDate(fin)}` : "—"}</dd>
          </dl>
        </aside>
      </div>
    </div>
  );
}

/** Fin proposée : le début plus le temps sur site, en jours ouvrés. */
function proposerFin(debut: string, jours: number, feries: ReadonlySet<string>): string {
  const premier = ajouterJoursOuvres(debut, 0, feries);
  return jours > 1 ? ajouterJoursOuvres(premier, jours - 1, feries) : premier;
}

/** Jours non ouvrés de la période : week-ends et fériés (avec leur nom). */
function joursNonOuvres(debut: string, fin: string, feries: ReadonlyMap<string, string>): { jour: string; raison: string }[] {
  const l: { jour: string; raison: string }[] = [];
  const set = new Set(feries.keys());
  for (let j = debut; j <= fin && l.length < 12; j = ajouterJours(j, 1)) {
    if (estOuvre(j, set)) continue;
    l.push({ jour: j, raison: feries.get(j) ?? (new Date(`${j}T00:00:00Z`).getUTCDay() === 6 ? "samedi" : "dimanche") });
  }
  return l;
}
