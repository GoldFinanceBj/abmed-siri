"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type CSSProperties, type ReactNode } from "react";
import { enregistrerBrouillonHomologationAction } from "@/app/actions/homologation-parametrage";
import { Icone } from "@/composants/icones";
import {
  FAMILLES,
  FAMILLES_DELIVRANT,
  ISSUES_AVIS,
  LIBELLES_FAMILLE,
  LIBELLES_MESURE,
  NATURES_MESURE,
  LIBELLES_ISSUE,
  LIBELLES_NATURE,
  LIBELLES_UNITE,
  NATURES_CHAMP,
  UNITES_DUREE,
  codeDeLibelle,
  montantEnClair,
  type Duree,
  type Famille,
  type NatureMesure,
  type IssueAvis,
  type NatureChamp,
  type Parametre,
  type UniteDuree,
} from "@/modules/homologation/regles";

// Éditeur des réglages de l'homologation (Paramétrage → Réglages de
// l'homologation). Il travaille sur une copie du brouillon et l'enregistre
// d'un geste ; le serveur contrôle la forme à l'enregistrement et la
// cohérence à la publication. En lecture seule pour la version en vigueur.

type Option = { code: string; libelle: string };
type Onglet = "types" | "voies" | "instruction" | "regles" | "sessions";

const ONGLETS: [Onglet, string][] = [
  ["types", "Types de demande"],
  ["voies", "Voies et avis"],
  ["instruction", "Instruction"],
  ["regles", "Délais et règles"],
  ["sessions", "Sessions de dépôt"],
];
const TEINTES = { fait: "Favorable", warn: "Avec réserve", crit: "Défavorable" } as const;

function Nombre(props: { valeur: number | null; changer: (n: number | null) => void; label: string; min?: number; max?: number; nul?: boolean; pas?: number; off: boolean; classe?: string }) {
  return (
    <input
      className={`v-input ${props.classe ?? "ins-k"}`}
      type="number"
      inputMode="decimal"
      aria-label={props.label}
      min={props.min ?? 0}
      max={props.max}
      step={props.pas ?? 1}
      value={props.valeur ?? ""}
      disabled={props.off}
      onChange={(e) => {
        const t = e.target.value;
        if (t === "") props.changer(props.nul ? null : 0);
        else if (Number.isFinite(Number(t))) props.changer(Number(t));
      }}
    />
  );
}

/** Une durée (nombre et unité) ; « aucun » si elle peut manquer. */
function ChampDuree({ d, changer, label, off, nul }: { d: Duree | null; changer: (d: Duree | null) => void; label: string; off: boolean; nul?: boolean }) {
  return (
    <span className="ins-d">
      {d ? <Nombre valeur={d.valeur} min={1} max={3650} label={`${label} : nombre`} off={off} changer={(n) => changer({ ...d, valeur: n ?? 1 })} /> : null}
      <select
        className="v-input ins-u"
        aria-label={`${label} : unité`}
        value={d?.unite ?? ""}
        disabled={off}
        onChange={(e) => changer(e.target.value ? { valeur: d?.valeur ?? 1, unite: e.target.value as UniteDuree } : null)}
      >
        {nul ? <option value="">aucun</option> : null}
        {UNITES_DUREE.map((u) => (
          <option key={u} value={u}>
            {LIBELLES_UNITE[u]}
          </option>
        ))}
      </select>
    </span>
  );
}

function Deplacer({ i, n, bouger, retirer, off, quoi }: { i: number; n: number; bouger: (de: number, vers: number) => void; retirer?: () => void; off: boolean; quoi: string }) {
  if (off) return null;
  return (
    <span className="et-o">
      <button type="button" className="mv monte" aria-label={`Monter ${quoi}`} disabled={i === 0} onClick={() => bouger(i, i - 1)}>
        <Icone n="chevron" s={14} />
      </button>
      <button type="button" className="mv descend" aria-label={`Descendre ${quoi}`} disabled={i === n - 1} onClick={() => bouger(i, i + 1)}>
        <Icone n="chevron" s={14} />
      </button>
      {retirer ? (
        <button type="button" className="mv" aria-label={`Retirer ${quoi}`} onClick={retirer}>
          <Icone n="croix" s={13} />
        </button>
      ) : null}
    </span>
  );
}

function Carte({ kicker, children, aide }: { kicker: string; children: ReactNode; aide?: string }) {
  return (
    <div className="v-card boite regle">
      <div className="v-kicker">{kicker}</div>
      {children}
      {aide ? <p className="v-help">{aide}</p> : null}
    </div>
  );
}

function Case({ coche, changer, off, children }: { coche: boolean; changer: (b: boolean) => void; off: boolean; children: ReactNode }) {
  return (
    <label className="ins-case">
      <input type="checkbox" checked={coche} disabled={off} onChange={(e) => changer(e.target.checked)} />
      {children}
    </label>
  );
}

type ListePoints = "criteres" | "controles_echantillons" | "sections_rapport";

/** Liste ordonnée de points de l'instruction (critères, contrôles, sections) : libellé, code, aide. */
function Points({ p, cle, quoi, nouveau, max, off, maj }: { p: Parametre; cle: ListePoints; quoi: string; nouveau: string; max: number; off: boolean; maj: (f: (x: Parametre) => void) => void }) {
  const l = p.instruction[cle];
  return (
    <>
      <ol className="gr">
        {l.map((x, k) => (
          <li key={k} className="gr-l ins-pt" style={{ "--i": k } as CSSProperties}>
            <span className="et-n">{k + 1}</span>
            <input className="v-input" aria-label={`${quoi} ${k + 1}`} value={x.libelle} disabled={off} onChange={(e) => maj((y) => void (y.instruction[cle][k]!.libelle = e.target.value))} />
            <input className="v-input gr-r" aria-label={`Code : ${quoi.toLowerCase()} ${k + 1}`} value={x.code} disabled={off} onChange={(e) => maj((y) => void (y.instruction[cle][k]!.code = e.target.value))} />
            <input
              className="v-input ins-aide"
              aria-label={`Aide : ${quoi.toLowerCase()} ${k + 1}`}
              placeholder="Aide affichée à l'agent (facultatif)"
              value={x.aide}
              disabled={off}
              onChange={(e) => maj((y) => void (y.instruction[cle][k]!.aide = e.target.value))}
            />
            <Deplacer
              i={k}
              n={l.length}
              off={off}
              quoi={`${quoi.toLowerCase()} ${k + 1}`}
              bouger={(a, b) => maj((y) => deplacer(y.instruction[cle], a, b))}
              retirer={l.length > 1 ? () => maj((y) => void y.instruction[cle].splice(k, 1)) : undefined}
            />
          </li>
        ))}
      </ol>
      {off || l.length >= max ? null : (
        <div className="ajouts">
          <button
            type="button"
            className="v-btn ghost sm"
            onClick={() => maj((y) => void y.instruction[cle].push({ code: codeDeLibelle(nouveau, y.instruction[cle].map((z) => z.code)), libelle: nouveau, aide: "" }))}
          >
            <Icone n="plus" s={16} /> {quoi}
          </button>
        </div>
      )}
    </>
  );
}

function deplacer<T>(l: T[], de: number, vers: number) {
  const [x] = l.splice(de, 1);
  l.splice(vers, 0, x!);
}

export function EditeurHomologation({
  initial,
  numero,
  circuits,
  listes,
}: {
  initial: Parametre;
  /** Numéro du brouillon modifiable ; nul : lecture seule. */
  numero: number | null;
  /** Circuits de l'homologation. */
  circuits: Option[];
  /** Listes des nomenclatures, pour les champs à choix. */
  listes: Option[];
}) {
  const router = useRouter();
  const off = numero === null;
  const [p, setP] = useState<Parametre>(initial);
  const [sale, setSale] = useState(false);
  const [message, setMessage] = useState<{ ok?: string; erreur?: string } | null>(null);
  const [envoi, demarrer] = useTransition();
  const [onglet, setOnglet] = useState<Onglet>("types");
  const [it, setIt] = useState(0);

  useEffect(() => {
    if (!sale) return;
    const f = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", f);
    return () => window.removeEventListener("beforeunload", f);
  }, [sale]);

  const maj = (f: (x: Parametre) => void) => {
    if (off) return;
    setP((avant) => {
      const x = structuredClone(avant);
      f(x);
      return x;
    });
    setSale(true);
    setMessage(null);
  };

  const enregistrer = () =>
    demarrer(async () => {
      const r = await enregistrerBrouillonHomologationAction(numero ?? 0, JSON.stringify(p));
      if (r.erreur) setMessage({ erreur: r.erreur });
      else {
        setSale(false);
        setMessage({ ok: "Brouillon enregistré. Ce qui reste à corriger est listé dans la carte du brouillon, plus haut." });
        router.refresh();
      }
    });

  // ── Types de demande ──
  const i = Math.min(it, p.types.length - 1);
  const t = p.types[i]!;
  const majT = (f: (x: Parametre["types"][number]) => void) => maj((x) => f(x.types[i]!));
  const delivrant = FAMILLES_DELIVRANT.includes(t.famille);
  const vueTypes = (
    <>
      <div className="chips ins-cats" role="group" aria-label="Type de demande">
        {p.types.map((x, k) => (
          <button key={x.code} type="button" className="chip" aria-pressed={k === i} onClick={() => setIt(k)}>
            {x.libelle}
            <span className="o-n">{x.pieces.length}</span>
          </button>
        ))}
        {off || p.types.length >= 30 ? null : (
          <button
            type="button"
            className="chip"
            onClick={() => {
              maj((x) =>
                void x.types.push({
                  code: codeDeLibelle("Nouveau type", x.types.map((y) => y.code)),
                  libelle: "Nouveau type de demande",
                  famille: "initiale",
                  circuit: null,
                  en_ligne: true,
                  redevance: 0,
                  pieces: [{ code: "lettre", libelle: "Lettre de demande", obligatoire: true, aide: "" }],
                  champs: [],
                  echantillons: false,
                  sessions: false,
                  avis: x.avis.filter((a) => a.issue === "favorable").map((a) => a.code).slice(0, 1),
                  regularisation: { valeur: 1, unite: "mois" },
                  mesure: null,
                  delivre: { libelle: "Autorisation", sigle: "AUT", validite_mois: 60, renouvelable: true },
                }),
              );
              setIt(p.types.length);
            }}
          >
            <Icone n="plus" s={14} /> Type
          </button>
        )}
      </div>
      <div className="deux">
        <div className="g">
          <Carte kicker={`${LIBELLES_FAMILLE[t.famille]} · ${t.redevance ? montantEnClair(t.redevance) : "sans redevance"}`}>
            <label className="v-field">
              <span>Libellé</span>
              <input className="v-input" value={t.libelle} disabled={off} onChange={(e) => majT((x) => void (x.libelle = e.target.value))} />
            </label>
            <div className="ins-2">
              <label className="v-field">
                <span>Nature</span>
                <select
                  className="v-input"
                  value={t.famille}
                  disabled={off}
                  onChange={(e) =>
                    majT((x) => {
                      x.famille = e.target.value as Famille;
                      if (FAMILLES_DELIVRANT.includes(x.famille)) x.delivre ??= { libelle: "Autorisation", sigle: "AUT", validite_mois: 60, renouvelable: true };
                      else x.delivre = null;
                      x.mesure = x.famille === "mesure" ? (x.mesure ?? "suspension") : null;
                    })
                  }
                >
                  {FAMILLES.map((f) => (
                    <option key={f} value={f}>
                      {LIBELLES_FAMILLE[f]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="v-field">
                <span>Circuit suivi</span>
                <select className="v-input" value={t.circuit ?? ""} disabled={off} onChange={(e) => majT((x) => void (x.circuit = e.target.value || null))}>
                  <option value="">Aucun (dépôt impossible)</option>
                  {circuits.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.libelle}
                    </option>
                  ))}
                  {t.circuit && !circuits.some((c) => c.code === t.circuit) ? <option value={t.circuit}>{t.circuit} (inconnu)</option> : null}
                </select>
              </label>
            </div>
            {t.famille === "mesure" ? (
              <label className="v-field">
                <span>Mesure décidée</span>
                <select className="v-input" value={t.mesure ?? "suspension"} disabled={off} onChange={(e) => majT((x) => void (x.mesure = e.target.value as NatureMesure))}>
                  {NATURES_MESURE.map((m) => (
                    <option key={m} value={m}>
                      {LIBELLES_MESURE[m]}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <div className="rg-l">
              <span>Redevance</span>
              <Nombre valeur={t.redevance} min={0} pas={1000} label="Redevance" off={off} classe="ins-n" changer={(n) => majT((x) => void (x.redevance = n ?? 0))} />
              <span>FCFA, payée au dépôt</span>
            </div>
            <div className="rg-l">
              <span>Compléments à fournir sous</span>
              <ChampDuree d={t.regularisation} label="Délai de régularisation" off={off} changer={(d) => majT((x) => void (x.regularisation = d ?? x.regularisation))} />
              <span>après l&apos;examen de complétude, horloge arrêtée</span>
            </div>
            <div className="ins-su-o">
              <Case coche={t.en_ligne} off={off} changer={(b) => majT((x) => void (x.en_ligne = b))}>
                Déposable en ligne par le demandeur
              </Case>
              <Case coche={t.sessions} off={off} changer={(b) => majT((x) => void (x.sessions = b))}>
                Seulement pendant une session de dépôt
              </Case>
              <Case coche={t.echantillons} off={off} changer={(b) => majT((x) => void (x.echantillons = b))}>
                Échantillons sur rendez-vous
              </Case>
            </div>
            <fieldset className="ins-sv">
              <legend>Avis possibles de l&apos;instance</legend>
              <div className="ins-su-o">
                {p.avis.map((a) => (
                  <Case
                    key={a.code}
                    coche={t.avis.includes(a.code)}
                    off={off}
                    changer={(b) => majT((x) => void (x.avis = b ? p.avis.map((y) => y.code).filter((c) => c === a.code || x.avis.includes(c)) : x.avis.filter((c) => c !== a.code)))}
                  >
                    {a.libelle}
                  </Case>
                ))}
              </div>
            </fieldset>
            {delivrant && t.delivre ? (
              <fieldset className="ins-sv">
                <legend>Autorisation délivrée</legend>
                <input
                  className="v-input"
                  aria-label="Libellé de l'autorisation délivrée"
                  value={t.delivre.libelle}
                  disabled={off}
                  onChange={(e) => majT((x) => void (x.delivre!.libelle = e.target.value))}
                />
                <div className="rg-l">
                  <input
                    className="v-input"
                    style={{ width: 90 }}
                    aria-label="Sigle"
                    value={t.delivre.sigle}
                    disabled={off}
                    onChange={(e) => majT((x) => void (x.delivre!.sigle = e.target.value.toUpperCase()))}
                  />
                  <span>valable</span>
                  <Nombre valeur={t.delivre.validite_mois} min={1} max={240} label="Validité en mois" off={off} changer={(n) => majT((x) => void (x.delivre!.validite_mois = n ?? 1))} />
                  <span>mois</span>
                  <Case coche={t.delivre.renouvelable} off={off} changer={(b) => majT((x) => void (x.delivre!.renouvelable = b))}>
                    renouvelable
                  </Case>
                </div>
              </fieldset>
            ) : null}
            {off || p.types.length <= 1 ? null : (
              <div className="ajouts">
                <button
                  type="button"
                  className="v-btn ghost sm"
                  onClick={() => {
                    maj((x) => void x.types.splice(i, 1));
                    setIt(Math.max(0, i - 1));
                  }}
                >
                  Retirer ce type
                </button>
                <span className="v-help">Les demandes déjà déposées gardent la version qui le contient.</span>
              </div>
            )}
          </Carte>
        </div>
        <div className="d">
          <Carte kicker="Pièces attendues" aide="Liste de contrôle de l'examen de complétude. Une pièce garde son identité d'une version à l'autre.">
            <ol className="gr">
              {t.pieces.map((x, k) => (
                <li key={x.code} className="gr-l ins-pc" style={{ "--i": k } as CSSProperties}>
                  <span className="et-n">{k + 1}</span>
                  <input className="v-input" aria-label={`Pièce ${k + 1}`} value={x.libelle} disabled={off} onChange={(e) => majT((y) => void (y.pieces[k]!.libelle = e.target.value))} />
                  <Case coche={x.obligatoire} off={off} changer={(b) => majT((y) => void (y.pieces[k]!.obligatoire = b))}>
                    Obligatoire
                  </Case>
                  <Deplacer i={k} n={t.pieces.length} off={off} quoi={`la pièce ${k + 1}`} bouger={(a, b) => majT((y) => deplacer(y.pieces, a, b))} retirer={() => majT((y) => void y.pieces.splice(k, 1))} />
                  <input
                    className="v-input ins-pc-a"
                    aria-label={`Aide pour la pièce ${k + 1}`}
                    placeholder="Aide au demandeur (facultatif)"
                    value={x.aide}
                    disabled={off}
                    onChange={(e) => majT((y) => void (y.pieces[k]!.aide = e.target.value))}
                  />
                </li>
              ))}
            </ol>
            {off || t.pieces.length >= 60 ? null : (
              <div className="ajouts">
                <button
                  type="button"
                  className="v-btn ghost sm"
                  onClick={() => majT((y) => void y.pieces.push({ code: codeDeLibelle("Nouvelle pièce", y.pieces.map((z) => z.code)), libelle: "Nouvelle pièce", obligatoire: true, aide: "" }))}
                >
                  <Icone n="plus" s={16} /> Pièce
                </button>
              </div>
            )}
          </Carte>
          <Carte kicker="Champs du formulaire" aide="En plus de l'identification du produit (nom, substances, dosage, forme, titulaire, fabricant), toujours demandée.">
            {t.champs.length ? (
              <ol className="gr">
                {t.champs.map((x, k) => (
                  <li key={x.code} className="gr-l ins-ch" style={{ "--i": k } as CSSProperties}>
                    <span className="et-n">{k + 1}</span>
                    <input className="v-input" aria-label={`Champ ${k + 1}`} value={x.libelle} disabled={off} onChange={(e) => majT((y) => void (y.champs[k]!.libelle = e.target.value))} />
                    <Deplacer i={k} n={t.champs.length} off={off} quoi={`le champ ${k + 1}`} bouger={(a, b) => majT((y) => deplacer(y.champs, a, b))} retirer={() => majT((y) => void y.champs.splice(k, 1))} />
                    <span className="ins-ch-o">
                      <select
                        className="v-input"
                        aria-label={`Nature du champ ${k + 1}`}
                        value={x.nature}
                        disabled={off}
                        onChange={(e) =>
                          majT((y) => {
                            const c = y.champs[k]!;
                            c.nature = e.target.value as NatureChamp;
                            c.liste = c.nature === "liste" ? (c.liste ?? listes[0]?.code ?? null) : null;
                          })
                        }
                      >
                        {NATURES_CHAMP.map((n) => (
                          <option key={n} value={n}>
                            {LIBELLES_NATURE[n]}
                          </option>
                        ))}
                      </select>
                      {x.nature === "liste" ? (
                        <select className="v-input ins-c" aria-label={`Liste du champ ${k + 1}`} value={x.liste ?? ""} disabled={off} onChange={(e) => majT((y) => void (y.champs[k]!.liste = e.target.value || null))}>
                          {listes.map((l) => (
                            <option key={l.code} value={l.code}>
                              {l.libelle}
                            </option>
                          ))}
                        </select>
                      ) : null}
                      <Case coche={x.obligatoire} off={off} changer={(b) => majT((y) => void (y.champs[k]!.obligatoire = b))}>
                        Obligatoire
                      </Case>
                    </span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="v-help">Aucun champ en plus.</p>
            )}
            {off || t.champs.length >= 60 ? null : (
              <div className="ajouts">
                <button
                  type="button"
                  className="v-btn ghost sm"
                  onClick={() =>
                    majT((y) => void y.champs.push({ code: codeDeLibelle("Nouveau champ", y.champs.map((z) => z.code)), libelle: "Nouveau champ", nature: "texte", liste: null, obligatoire: false, aide: "" }))
                  }
                >
                  <Icone n="plus" s={16} /> Champ
                </button>
              </div>
            )}
          </Carte>
        </div>
      </div>
    </>
  );

  // ── Voies et avis ──
  const vueVoies = (
    <div className="ins-gr">
      <Carte kicker="Voies d'instruction · arbitrage ouvert" aide="La voie se fixe à l'évaluation administrative : elle donne la priorité à l'affectation et le délai de l'évaluation technique. Une voie à décision de référence exige une autorité de la liste de reconnaissance (Listes des formulaires → Autorités de référence).">
        <div className="ins-t">
          <table className="t">
            <thead>
              <tr>
                <th>Voie</th>
                <th>Priorité</th>
                <th>Évaluation technique</th>
                <th>Décision de référence</th>
                <th aria-label="Ordre" />
              </tr>
            </thead>
            <tbody>
              {p.voies.map((v, k) => (
                <tr key={v.code}>
                  <td>
                    <input className="v-input" aria-label={`Voie ${k + 1}`} value={v.libelle} disabled={off} onChange={(e) => maj((x) => void (x.voies[k]!.libelle = e.target.value))} />
                  </td>
                  <td>
                    <Nombre valeur={v.priorite} min={1} max={9} label={`Priorité de la voie ${k + 1}`} off={off} classe="ins-n" changer={(n) => maj((x) => void (x.voies[k]!.priorite = n ?? 1))} />
                  </td>
                  <td>
                    <ChampDuree d={v.evaluation} label={`Évaluation technique, voie ${k + 1}`} off={off} changer={(d) => maj((x) => void (x.voies[k]!.evaluation = d ?? x.voies[k]!.evaluation))} />
                  </td>
                  <td>
                    <Case coche={v.reference} off={off} changer={(b) => maj((x) => void (x.voies[k]!.reference = b))}>
                      exigée
                    </Case>
                  </td>
                  <td>
                    <Deplacer i={k} n={p.voies.length} off={off} quoi={`la voie ${k + 1}`} bouger={(a, b) => maj((x) => deplacer(x.voies, a, b))} retirer={p.voies.length > 1 ? () => maj((x) => void x.voies.splice(k, 1)) : undefined} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {off || p.voies.length >= 10 ? null : (
          <div className="ajouts">
            <button
              type="button"
              className="v-btn ghost sm"
              onClick={() => maj((x) => void x.voies.push({ code: codeDeLibelle("Nouvelle voie", x.voies.map((z) => z.code)), libelle: "Nouvelle voie", reference: false, priorite: 3, evaluation: { valeur: 7, unite: "jours_ouvres" }, aide: "" }))}
            >
              <Icone n="plus" s={16} /> Voie
            </button>
          </div>
        )}
      </Carte>
      <Carte kicker="Avis de l'instance · arbitrage ouvert" aide="Liste fermée des avis, avec leur suite : la notification en découle. Chaque type de demande choisit ses avis possibles. Pendant la réponse du demandeur, l'horloge de l'agence est arrêtée.">
        <div className="ins-t">
          <table className="t">
            <thead>
              <tr>
                <th>Avis</th>
                <th>Suite</th>
                <th>Teinte</th>
                <th>Réponse du demandeur</th>
                <th>Motif</th>
                <th aria-label="Ordre" />
              </tr>
            </thead>
            <tbody>
              {p.avis.map((a, k) => (
                <tr key={a.code}>
                  <td>
                    <input className="v-input" aria-label={`Avis ${k + 1}`} value={a.libelle} disabled={off} onChange={(e) => maj((x) => void (x.avis[k]!.libelle = e.target.value))} />
                  </td>
                  <td>
                    <select className="v-input ins-av" aria-label={`Suite de l'avis ${k + 1}`} value={a.issue} disabled={off} onChange={(e) => maj((x) => void (x.avis[k]!.issue = e.target.value as IssueAvis))}>
                      {ISSUES_AVIS.map((s) => (
                        <option key={s} value={s}>
                          {LIBELLES_ISSUE[s]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <select className="v-input" aria-label={`Teinte de l'avis ${k + 1}`} value={a.niveau} disabled={off} onChange={(e) => maj((x) => void (x.avis[k]!.niveau = e.target.value as "fait" | "warn" | "crit"))}>
                      {(Object.keys(TEINTES) as (keyof typeof TEINTES)[]).map((n) => (
                        <option key={n} value={n}>
                          {TEINTES[n]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <ChampDuree d={a.reponse} nul label={`Réponse à l'avis ${k + 1}`} off={off} changer={(d) => maj((x) => void (x.avis[k]!.reponse = d))} />
                  </td>
                  <td>
                    <Case coche={a.motif} off={off} changer={(b) => maj((x) => void (x.avis[k]!.motif = b))}>
                      exigé
                    </Case>
                  </td>
                  <td>
                    <Deplacer
                      i={k}
                      n={p.avis.length}
                      off={off}
                      quoi={`l'avis ${k + 1}`}
                      bouger={(d, v) => maj((x) => deplacer(x.avis, d, v))}
                      retirer={p.avis.length > 1 ? () => maj((x) => {
                        x.avis.splice(k, 1);
                        for (const y of x.types) y.avis = y.avis.filter((c) => c !== a.code);
                      }) : undefined}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {off || p.avis.length >= 10 ? null : (
          <div className="ajouts">
            <button
              type="button"
              className="v-btn ghost sm"
              onClick={() => maj((x) => void x.avis.push({ code: codeDeLibelle("Nouvel avis", x.avis.map((z) => z.code)), libelle: "Nouvel avis", niveau: "warn", issue: "reserve", motif: true, reponse: { valeur: 3, unite: "mois" } }))}
            >
              <Icone n="plus" s={16} /> Avis
            </button>
          </div>
        )}
      </Carte>
      <Carte kicker="Natures de variation" aide="Fixée à l'examen de la variation. Une variation majeure est évaluée et soumise à l'instance ; une mineure est approuvée par le service, puis rapportée à la session suivante.">
        <ol className="gr">
          {p.natures_variation.map((n, k) => (
            <li key={k} className="gr-l ins-nv" style={{ "--i": k } as CSSProperties}>
              <span className="et-n">{k + 1}</span>
              <input className="v-input" aria-label={`Nature ${k + 1}`} value={n.libelle} disabled={off} onChange={(e) => maj((x) => void (x.natures_variation[k]!.libelle = e.target.value))} />
              <input className="v-input gr-r" aria-label={`Code de la nature ${k + 1}`} value={n.code} disabled={off} onChange={(e) => maj((x) => void (x.natures_variation[k]!.code = e.target.value))} />
              <Case coche={n.majeure} off={off} changer={(b) => maj((x) => void (x.natures_variation[k]!.majeure = b))}>
                Majeure
              </Case>
              <Deplacer i={k} n={p.natures_variation.length} off={off} quoi={`la nature ${k + 1}`} bouger={(a, b) => maj((x) => deplacer(x.natures_variation, a, b))} retirer={() => maj((x) => void x.natures_variation.splice(k, 1))} />
            </li>
          ))}
        </ol>
        {off || p.natures_variation.length >= 20 ? null : (
          <div className="ajouts">
            <button type="button" className="v-btn ghost sm" onClick={() => maj((x) => void x.natures_variation.push({ code: `N${x.natures_variation.length + 1}`, libelle: "Nouvelle nature", majeure: false }))}>
              <Icone n="plus" s={16} /> Nature
            </button>
          </div>
        )}
      </Carte>
    </div>
  );

  // ── Instruction ──
  const vueInstruction = (
    <div className="deux">
      <div className="g">
        <Carte kicker="Évaluation administrative" aide="Chaque critère est déclaré conforme ou non conforme ; un critère non conforme devient une question au demandeur, avec arrêt de l'horloge.">
          <Points p={p} cle="criteres" quoi="Critère" nouveau="Nouveau critère" max={30} off={off} maj={maj} />
        </Carte>
        <Carte kicker="Réponse aux questions" aide="Délai laissé au demandeur pour répondre aux questions de l'évaluation administrative. Celui de la complétude est fixé par type de demande (régularisation).">
          <div className="rg-l">
            <span>Le demandeur répond sous</span>
            <ChampDuree d={p.instruction.reponse_administrative} label="Délai de réponse administrative" off={off} changer={(d) => maj((x) => void (x.instruction.reponse_administrative = d ?? x.instruction.reponse_administrative))} />
          </div>
        </Carte>
      </div>
      <div className="d">
        <Carte kicker="Contrôles des échantillons" aide="Vérifiés à la réception ; des échantillons non conformes renvoient le demandeur à un nouveau dépôt.">
          <Points p={p} cle="controles_echantillons" quoi="Contrôle" nouveau="Nouveau contrôle" max={20} off={off} maj={maj} />
        </Carte>
        <Carte kicker="Rapport d'évaluation technique" aide="Sections du rapport de chaque expert : une appréciation et un commentaire par section, puis une conclusion.">
          <Points p={p} cle="sections_rapport" quoi="Section" nouveau="Nouvelle section" max={12} off={off} maj={maj} />
          <div className="rg-l">
            <span>Au plus</span>
            <Nombre valeur={p.instruction.experts_max} min={1} max={5} label="Nombre maximal d'experts par dossier" off={off} changer={(n) => maj((x) => void (x.instruction.experts_max = Math.min(5, Math.max(1, n ?? 1))))} />
            <span>experts par dossier</span>
          </div>
        </Carte>
      </div>
    </div>
  );

  // ── Délais et règles ──
  const vueRegles = (
    <div className="deux">
      <div className="g">
        <Carte kicker="Passages et recours" aide="Au dernier passage encore insuffisant, la demande est rejetée d'elle-même : il faut la redéposer et payer de nouveau.">
          <div className="rg-l">
            <span>Rejet définitif au</span>
            <Nombre valeur={p.passages_max} min={1} max={9} label="Nombre de passages" off={off} changer={(n) => maj((x) => void (x.passages_max = n ?? 3))} />
            <span>e passage avec des insuffisances persistantes</span>
          </div>
          <div className="rg-l">
            <span>Recours possible après un silence de l&apos;agence de</span>
            <ChampDuree d={p.recours} nul label="Silence ouvrant le recours" off={off} changer={(d) => maj((x) => void (x.recours = d))} />
          </div>
        </Carte>
        <Carte kicker="Pénalités de renouvellement · arbitrage ouvert" aide="Calculées depuis l'expiration de l'autorisation, par mois commencé ; la fiche est validée par le chef de service.">
          <div className="rg-l">
            <Nombre valeur={p.penalites.par_mois} min={0} pas={1000} label="Pénalité par mois de retard" off={off} classe="ins-n" changer={(n) => maj((x) => void (x.penalites.par_mois = n ?? 0))} />
            <span>FCFA par mois de retard, plafonnées à</span>
            <Nombre valeur={p.penalites.plafond} nul min={0} pas={1000} label="Plafond des pénalités" off={off} classe="ins-n" changer={(n) => maj((x) => void (x.penalites.plafond = n))} />
            <span>FCFA (vide : sans plafond)</span>
          </div>
          <div className="rg-l">
            <span>À payer sous</span>
            <ChampDuree d={p.penalites.paiement} label="Délai de paiement des pénalités" off={off} changer={(d) => maj((x) => void (x.penalites.paiement = d ?? x.penalites.paiement))} />
            <span>sinon recalcul</span>
          </div>
        </Carte>
      </div>
      <div className="d">
        <Carte kicker="Règle des prix · arbitrage ouvert" aide="Critères calculés pour chaque demande et montrés à la commission tarifaire, qui décide.">
          <div className="rg-l">
            <span>Hausse acceptée jusqu&apos;à</span>
            <Nombre valeur={p.prix.hausse_max_pct} min={0} max={1000} pas={0.5} label="Hausse maximale en pour cent" off={off} changer={(n) => maj((x) => void (x.prix.hausse_max_pct = n ?? 0))} />
            <span>%, après</span>
            <Nombre valeur={p.prix.anciennete_min_ans} min={0} max={50} label="Ancienneté minimale en années" off={off} changer={(n) => maj((x) => void (x.prix.anciennete_min_ans = n ?? 0))} />
            <span>ans d&apos;enregistrement</span>
          </div>
        </Carte>
        <Carte kicker="Alertes d'expiration" aide="Le titulaire et l'agence sont prévenus avant l'échéance de chaque autorisation, à ces dates (jours avant l'expiration).">
          <div className="rg-l">
            {p.alertes_expiration.map((j, k) => (
              <span key={k} className="ins-d">
                <Nombre valeur={j} min={1} max={730} label={`Alerte ${k + 1}, jours avant l'expiration`} off={off} changer={(n) => maj((x) => void (x.alertes_expiration[k] = n ?? 1))} />
                {off ? null : (
                  <button type="button" className="mv" aria-label={`Retirer l'alerte ${k + 1}`} onClick={() => maj((x) => void x.alertes_expiration.splice(k, 1))}>
                    <Icone n="croix" s={13} />
                  </button>
                )}
              </span>
            ))}
            <span>jours avant</span>
          </div>
          {off || p.alertes_expiration.length >= 6 ? null : (
            <div className="ajouts">
              <button type="button" className="v-btn ghost sm" onClick={() => maj((x) => void x.alertes_expiration.push(15))}>
                <Icone n="plus" s={16} /> Alerte
              </button>
            </div>
          )}
        </Carte>
      </div>
    </div>
  );

  // ── Sessions de dépôt ──
  const vueSessions = (
    <Carte kicker="Sessions de dépôt" aide="Les types de demande « seulement pendant une session » ne se déposent qu'entre ces dates ; hors session, le portail annonce la prochaine.">
      {p.sessions_depot.length ? (
        <div className="ins-t">
          <table className="t">
            <thead>
              <tr>
                <th>Session</th>
                <th>Du</th>
                <th>Au</th>
                <th aria-label="Retirer" />
              </tr>
            </thead>
            <tbody>
              {p.sessions_depot.map((s, k) => (
                <tr key={k}>
                  <td>
                    <input className="v-input" aria-label={`Session ${k + 1}`} value={s.libelle} disabled={off} onChange={(e) => maj((x) => void (x.sessions_depot[k]!.libelle = e.target.value))} />
                  </td>
                  <td>
                    <input className="v-input" type="date" aria-label={`Début de la session ${k + 1}`} value={s.du} disabled={off} onChange={(e) => maj((x) => void (x.sessions_depot[k]!.du = e.target.value))} />
                  </td>
                  <td>
                    <input className="v-input" type="date" aria-label={`Fin de la session ${k + 1}`} value={s.au} disabled={off} onChange={(e) => maj((x) => void (x.sessions_depot[k]!.au = e.target.value))} />
                  </td>
                  <td>
                    {off ? null : (
                      <button type="button" className="mv" aria-label={`Retirer la session ${k + 1}`} onClick={() => maj((x) => void x.sessions_depot.splice(k, 1))}>
                        <Icone n="croix" s={13} />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="v-help">Aucune session : le dépôt est ouvert toute l&apos;année.</p>
      )}
      {off || p.sessions_depot.length >= 24 ? null : (
        <div className="ajouts">
          <button
            type="button"
            className="v-btn ghost sm"
            onClick={() => {
              const dernier = p.sessions_depot.map((s) => s.au).sort().at(-1);
              const debut = dernier ? new Date(Date.parse(dernier) + 86_400_000 * 60).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
              const fin = new Date(Date.parse(debut) + 86_400_000 * 25).toISOString().slice(0, 10);
              maj((x) => void x.sessions_depot.push({ libelle: "Nouvelle session", du: debut, au: fin }));
            }}
          >
            <Icone n="plus" s={16} /> Session
          </button>
        </div>
      )}
    </Carte>
  );

  const vues: Record<Onglet, ReactNode> = { types: vueTypes, voies: vueVoies, instruction: vueInstruction, regles: vueRegles, sessions: vueSessions };

  return (
    <div className="ins-e">
      <div className="ins-barre">
        <div className="chips" role="group" aria-label="Rubriques">
          {ONGLETS.map(([k, v]) => (
            <button key={k} type="button" className="chip" aria-pressed={onglet === k} onClick={() => setOnglet(k)}>
              {v}
            </button>
          ))}
        </div>
        {off ? null : (
          <div className="ins-enr">
            <span className="v-help" role="status">
              {envoi ? "Enregistrement…" : sale ? "Modifications non enregistrées" : "Brouillon à jour"}
            </span>
            <button type="button" className="v-btn sm" disabled={!sale || envoi} onClick={enregistrer}>
              Enregistrer le brouillon
            </button>
          </div>
        )}
      </div>
      {message?.erreur ? (
        <p className="frm-e" role="alert">
          {message.erreur}
        </p>
      ) : message?.ok ? (
        <p className="frm-ok" role="status">
          {message.ok}
        </p>
      ) : null}
      {vues[onglet]}
    </div>
  );
}
