"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type CSSProperties, type ReactNode } from "react";
import { enregistrerBrouillonInspectionAction } from "@/app/actions/inspection-parametrage";
import { Icone } from "@/composants/icones";
import {
  DIFFUSIONS,
  DOCUMENTS_DELAI,
  FAMILLES_SUITE,
  GRAVITES,
  LIBELLES_DIFFUSION,
  LIBELLES_DOCUMENT_DELAI,
  LIBELLES_FAMILLE_SUITE,
  LIBELLES_GRAVITE,
  LIBELLES_SUITE_CONCLUSION,
  SUITES_CONCLUSION,
  codeDeLibelle,
  conclusionCalculee,
  graviteProposee,
  suiteDe,
  type FamilleSuite,
  type Gravite,
  type SuiteConclusion,
  type Parametre,
} from "@/modules/inspection/regles";

// Éditeur des réglages de l'inspection (Paramétrage → Grilles d'inspection),
// d'après la maquette validée. Il travaille sur une copie du brouillon et
// l'enregistre d'un geste ; le serveur contrôle la forme à l'enregistrement et
// la cohérence à la publication. En lecture seule pour la version en vigueur.

type Option = { code: string; libelle: string; actif?: boolean };
type Onglet = "grilles" | "conclusion" | "gravite" | "delais" | "suites" | "preparation";

const ONGLETS: [Onglet, string][] = [
  ["grilles", "Grilles"],
  ["conclusion", "Conclusion"],
  ["gravite", "Arbre de gravité"],
  ["delais", "Délais et barèmes"],
  ["suites", "Décisions et suites"],
  ["preparation", "Préparation"],
];
const TEINTES = { fait: "Favorable", warn: "Avec réserve", crit: "Défavorable" } as const;
const CLASSE_TEINTE = { fait: "t-fait", warn: "t-warn", crit: "t-alerte" } as const;
const UNITES_DELAI = { heures: "heures", jours_ouvres: "jours ouvrés", jours: "jours" } as const;

function Nombre(props: { valeur: number | null; changer: (n: number | null) => void; label: string; min?: number; max?: number; nul?: boolean; pas?: number; off: boolean }) {
  return (
    <input
      className="v-input"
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

function deplacer<T>(l: T[], de: number, vers: number) {
  const [x] = l.splice(de, 1);
  l.splice(vers, 0, x!);
}

export function EditeurInspection({
  initial,
  numero,
  categories,
  types,
  circuits,
}: {
  initial: Parametre;
  /** Numéro du brouillon modifiable ; nul : lecture seule. */
  numero: number | null;
  categories: Option[];
  types: Option[];
  circuits: Option[];
}) {
  const router = useRouter();
  const off = numero === null;
  const [p, setP] = useState<Parametre>(initial);
  const [sale, setSale] = useState(false);
  const [message, setMessage] = useState<{ ok?: string; erreur?: string } | null>(null);
  const [envoi, demarrer] = useTransition();
  const [onglet, setOnglet] = useState<Onglet>("grilles");
  const toutes = [...categories.filter((c) => c.actif !== false || p.grilles[c.code]), ...Object.keys(p.grilles).filter((k) => !categories.some((c) => c.code === k)).map((code) => ({ code, libelle: code }))];
  const [cat, setCat] = useState<string>(toutes[0]?.code ?? "");
  const [essai, setEssai] = useState<string[]>([]);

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
      const r = await enregistrerBrouillonInspectionAction(numero ?? 0, JSON.stringify(p));
      if (r.erreur) setMessage({ erreur: r.erreur });
      else {
        setSale(false);
        setMessage({ ok: "Brouillon enregistré. Ce qui reste à corriger est listé dans la carte du brouillon, plus haut." });
        router.refresh();
      }
    });

  const nomConclusion = (c: string) => p.conclusions.find((x) => x.code === c)?.libelle ?? c;
  const questions = p.arbre.etapes.flatMap((e) => e.questions);

  // ── Grilles ──
  const grille = p.grilles[cat];
  const vueGrilles = (
    <>
      <div className="chips ins-cats" role="group" aria-label="Catégorie d'établissement">
        {toutes.map((c) => (
          <button key={c.code} type="button" className="chip" aria-pressed={c.code === cat} onClick={() => setCat(c.code)}>
            {c.libelle}
            <span className="o-n">{p.grilles[c.code]?.points.length ?? 0}</span>
          </button>
        ))}
      </div>
      {!grille ? (
        <div className="vide-c petit">
          <b>Aucune grille pour cette catégorie</b>
          <span className="v-help">Ses établissements ne peuvent pas être inspectés sur grille tant qu&apos;elle n&apos;existe pas.</span>
          {off ? null : (
            <button
              type="button"
              className="v-btn sm"
              onClick={() =>
                maj((x) => {
                  x.grilles[cat] = { duree: { valeur: 1, unite: "jours" }, points: [{ code: "point_1", libelle: "Nouveau point de contrôle", reference: "", gravite: "majeur" }], documents: [] };
                })
              }
            >
              <Icone n="plus" s={16} /> Créer la grille
            </button>
          )}
        </div>
      ) : (
        <div className="ins-gr">
          <div className="gr-t">
            <span>Durée sur site</span>
            <Nombre valeur={grille.duree.valeur} min={1} max={365} label="Durée sur site" off={off} changer={(n) => maj((x) => void (x.grilles[cat]!.duree.valeur = n ?? 1))} />
            <select
              className="v-input ins-u"
              aria-label="Unité de la durée"
              value={grille.duree.unite}
              disabled={off}
              onChange={(e) => maj((x) => void (x.grilles[cat]!.duree.unite = e.target.value as "heures" | "jours"))}
            >
              <option value="heures">heures</option>
              <option value="jours">jours</option>
            </select>
            <span className="v-help">barème : agenda et charge des missions</span>
          </div>
          <ol className="gr">
            {grille.points.map((x, i) => (
              <li key={x.code} className="gr-l" style={{ "--i": i } as CSSProperties}>
                <span className="et-n">{i + 1}</span>
                <input
                  className="v-input"
                  aria-label="Point de contrôle"
                  value={x.libelle}
                  disabled={off}
                  onChange={(e) => maj((y) => void (y.grilles[cat]!.points[i]!.libelle = e.target.value))}
                />
                <input
                  className="v-input gr-r"
                  aria-label="Référence"
                  placeholder="Référence"
                  value={x.reference}
                  disabled={off}
                  onChange={(e) => maj((y) => void (y.grilles[cat]!.points[i]!.reference = e.target.value))}
                />
                <select
                  className="v-input gr-g"
                  aria-label="Gravité par défaut"
                  value={x.gravite}
                  disabled={off}
                  onChange={(e) => maj((y) => void (y.grilles[cat]!.points[i]!.gravite = e.target.value as Gravite))}
                >
                  {GRAVITES.map((g) => (
                    <option key={g} value={g}>
                      {LIBELLES_GRAVITE[g]}
                    </option>
                  ))}
                </select>
                <Deplacer
                  i={i}
                  n={grille.points.length}
                  off={off}
                  quoi={`le point ${i + 1}`}
                  bouger={(a, b) => maj((y) => deplacer(y.grilles[cat]!.points, a, b))}
                  retirer={grille.points.length > 1 ? () => maj((y) => void y.grilles[cat]!.points.splice(i, 1)) : undefined}
                />
              </li>
            ))}
          </ol>
          {off ? null : (
            <div className="ajouts">
              <button
                type="button"
                className="v-btn ghost sm"
                onClick={() =>
                  maj((y) => {
                    const l = y.grilles[cat]!.points;
                    l.push({ code: codeDeLibelle("Nouveau point", l.map((z) => z.code)), libelle: "Nouveau point de contrôle", reference: "", gravite: "majeur" });
                  })
                }
              >
                <Icone n="plus" s={16} /> Point de contrôle
              </button>
              <button type="button" className="v-btn ghost sm" onClick={() => maj((y) => void delete y.grilles[cat])}>
                Retirer la grille
              </button>
            </div>
          )}
          <label className="v-field">
            <span>
              Documents demandés d&apos;habitude sur site <small className="v-help">un par ligne ; proposés sur la tablette, qui en ajoute d&apos;autres</small>
            </span>
            <textarea
              className="v-input"
              rows={3}
              value={(grille.documents ?? []).join("\n")}
              disabled={off}
              onChange={(e) => maj((y) => void (y.grilles[cat]!.documents = e.target.value.split("\n")))}
            />
          </label>
          <p className="v-help">
            Un point garde son identité d&apos;une version à l&apos;autre : les relevés des missions déjà programmées restent rattachés à leur version de la grille.
          </p>
        </div>
      )}
    </>
  );

  // ── Conclusion ──
  const vueConclusion = (
    <div className="deux">
      <div className="g">
        <Carte kicker="Règle de conclusion · arbitrage ouvert" aide="Liste des conclusions et seuils ouverts avec l'agence : ils se règlent ici. La première ligne qui s'applique l'emporte.">
          <label className="v-field">
            <span>Mode</span>
            <select className="v-input" value={p.mode} disabled={off} onChange={(e) => maj((x) => void (x.mode = e.target.value as Parametre["mode"]))}>
              <option value="calculee">Calculée, puis motivée par l&apos;inspecteur</option>
              <option value="motivee">Motivée : l&apos;inspecteur choisit, motif obligatoire s&apos;il s&apos;écarte du calcul</option>
            </select>
          </label>
          {p.seuils.map((s, i) => (
            <div className="rg-l" key={i}>
              <select className="v-input ins-c" aria-label={`Conclusion du seuil ${i + 1}`} value={s.conclusion} disabled={off} onChange={(e) => maj((x) => void (x.seuils[i]!.conclusion = e.target.value))}>
                {p.conclusions.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.libelle}
                  </option>
                ))}
              </select>
              <span>dès</span>
              <Nombre valeur={s.critiques} nul min={1} label={`Écarts critiques, seuil ${i + 1}`} off={off} changer={(n) => maj((x) => void (x.seuils[i]!.critiques = n))} />
              <span>critique ou</span>
              <Nombre valeur={s.majeurs} nul min={1} label={`Écarts majeurs, seuil ${i + 1}`} off={off} changer={(n) => maj((x) => void (x.seuils[i]!.majeurs = n))} />
              <span>majeurs ou</span>
              <Nombre valeur={s.mineurs} nul min={1} label={`Écarts mineurs, seuil ${i + 1}`} off={off} changer={(n) => maj((x) => void (x.seuils[i]!.mineurs = n))} />
              <span>mineurs</span>
              <Deplacer i={i} n={p.seuils.length} off={off} quoi={`le seuil ${i + 1}`} bouger={(a, b) => maj((x) => deplacer(x.seuils, a, b))} retirer={() => maj((x) => void x.seuils.splice(i, 1))} />
            </div>
          ))}
          <div className="rg-l">
            <span>Sinon</span>
            <select className="v-input ins-c" aria-label="Conclusion par défaut" value={p.conclusion_defaut} disabled={off} onChange={(e) => maj((x) => void (x.conclusion_defaut = e.target.value))}>
              {p.conclusions.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.libelle}
                </option>
              ))}
            </select>
          </div>
          {off ? null : (
            <div className="ajouts">
              <button type="button" className="v-btn ghost sm" onClick={() => maj((x) => void x.seuils.push({ conclusion: x.conclusions.at(-1)!.code, critiques: 1, majeurs: null, mineurs: null }))}>
                <Icone n="plus" s={16} /> Seuil
              </button>
            </div>
          )}
          <div className="rg-x">
            {[
              [0, 0],
              [0, 2],
              [1, 0],
              [0, 6],
            ].map(([c, m]) => {
              const k = conclusionCalculee(p, { critiques: c!, majeurs: m!, mineurs: 0 });
              const conc = p.conclusions.find((x) => x.code === k);
              return (
                <div key={`${c}-${m}`}>
                  <span className="v-help">
                    {c} critique, {m} majeurs
                  </span>
                  <span className={`v-tag ${conc ? CLASSE_TEINTE[conc.niveau] : "t-neutre"}`}>{nomConclusion(k)}</span>
                </div>
              );
            })}
          </div>
        </Carte>
        <Carte kicker="Conclusions" aide="Le vocabulaire des rapports. Un code ne change pas ; il est repris par les seuils et les statuts.">
          <ol className="rg-s">
            {p.conclusions.map((c, i) => (
              <li key={c.code}>
                <input className="v-input" aria-label={`Conclusion ${i + 1}`} value={c.libelle} disabled={off} onChange={(e) => maj((x) => void (x.conclusions[i]!.libelle = e.target.value))} />
                <select className="v-input" aria-label={`Teinte de « ${c.libelle} »`} value={c.niveau} disabled={off} onChange={(e) => maj((x) => void (x.conclusions[i]!.niveau = e.target.value as keyof typeof TEINTES))}>
                  {Object.entries(TEINTES).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
                <span className="ins-code">
                  <span className={`v-tag ${CLASSE_TEINTE[c.niveau]}`}>{c.libelle || "—"}</span>
                  {off || p.conclusions.length <= 2 ? null : (
                    <button type="button" className="mv" aria-label={`Retirer la conclusion ${c.libelle}`} onClick={() => maj((x) => void x.conclusions.splice(i, 1))}>
                      <Icone n="croix" s={13} />
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ol>
          {off ? null : (
            <div className="ajouts">
              <button
                type="button"
                className="v-btn ghost sm"
                onClick={() => maj((x) => void x.conclusions.push({ code: codeDeLibelle("Nouvelle conclusion", x.conclusions.map((c) => c.code)), libelle: "Nouvelle conclusion", niveau: "warn", suite: null }))}
              >
                <Icone n="plus" s={16} /> Conclusion
              </button>
            </div>
          )}
        </Carte>
      </div>
      <div className="d">
        <Carte kicker="Statut, conclusion, suite" aide="Trois procédures, trois vocabulaires : une seule correspondance.">
          <ol className="rg-s">
            {p.statuts.map((s, i) => (
              <li key={i}>
                <input className="v-input" aria-label={`Statut ${i + 1}`} value={s.libelle} disabled={off} onChange={(e) => maj((x) => void (x.statuts[i]!.libelle = e.target.value))} />
                <select className="v-input ins-c" aria-label={`Conclusion du statut ${i + 1}`} value={s.conclusion} disabled={off} onChange={(e) => maj((x) => void (x.statuts[i]!.conclusion = e.target.value))}>
                  {p.conclusions.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.libelle}
                    </option>
                  ))}
                </select>
                <input className="v-input" aria-label={`Suite : ${s.libelle}`} placeholder="Suite" value={s.suite} disabled={off} onChange={(e) => maj((x) => void (x.statuts[i]!.suite = e.target.value))} />
                {off || p.statuts.length <= 1 ? null : (
                  <button type="button" className="mv" aria-label={`Retirer le statut ${s.libelle}`} onClick={() => maj((x) => void x.statuts.splice(i, 1))}>
                    <Icone n="croix" s={13} />
                  </button>
                )}
              </li>
            ))}
          </ol>
          {off ? null : (
            <div className="ajouts">
              <button type="button" className="v-btn ghost sm" onClick={() => maj((x) => void x.statuts.push({ libelle: "Nouveau statut", conclusion: x.conclusion_defaut, suite: "" }))}>
                <Icone n="plus" s={16} /> Statut
              </button>
            </div>
          )}
        </Carte>
        <Carte kicker="Écart non discuté avec l'établissement" aide="Un écart non discuté ne peut pas figurer au rapport.">
          <select className="v-input" aria-label="Écart non discuté" value={p.non_discute} disabled={off} onChange={(e) => maj((x) => void (x.non_discute = e.target.value as Parametre["non_discute"]))}>
            <option value="soumission">Inscrit, mais bloque la soumission du rapport</option>
            <option value="inscription">Refusé dès l&apos;inscription</option>
          </select>
        </Carte>
        <Carte kicker="Circuit du rapport" aide="Le rapport soumis par l'inspecteur principal est approuvé par le directeur de l'inspection, après relecture si elle est demandée.">
          <label className="frm-cc">
            <input type="checkbox" checked={p.rapport.relecture} disabled={off} onChange={(e) => maj((x) => void (x.rapport.relecture = e.target.checked))} />
            <span>Relecture par le chef de service (ou l&apos;antenne) avant l&apos;approbation</span>
          </label>
          <label className="v-field">
            <span>Diffusion proposée</span>
            <select className="v-input" value={p.rapport.diffusion} disabled={off} onChange={(e) => maj((x) => void (x.rapport.diffusion = e.target.value as Parametre["rapport"]["diffusion"]))}>
              {DIFFUSIONS.map((d) => (
                <option key={d} value={d}>
                  {LIBELLES_DIFFUSION[d]}
                </option>
              ))}
            </select>
          </label>
        </Carte>
      </div>
    </div>
  );

  // ── Arbre de gravité ──
  const proposee = graviteProposee(p.arbre, essai);
  const vueGravite = (
    <div className="deux">
      <div className="g">
        <Carte kicker={`Arbre de gravité · ${questions.length} questions`} aide="Les questions sont à reprendre mot pour mot de la procédure de l'agence. Une question peut, à elle seule, proposer une gravité.">
          <label className="v-field">
            <span>Définition du « critique »</span>
            <textarea className="v-input" rows={2} value={p.arbre.definition} disabled={off} onChange={(e) => maj((x) => void (x.arbre.definition = e.target.value))} />
          </label>
          {p.arbre.etapes.map((et, e) => (
            <div className="rg-a" key={e}>
              <div className="ins-et">
                <b>{e + 1}.</b>
                <input className="v-input" aria-label={`Étape ${e + 1}`} value={et.libelle} disabled={off} onChange={(ev) => maj((x) => void (x.arbre.etapes[e]!.libelle = ev.target.value))} />
                {off || p.arbre.etapes.length <= 1 ? null : (
                  <button type="button" className="mv" aria-label={`Retirer l'étape ${e + 1}`} onClick={() => maj((x) => void x.arbre.etapes.splice(e, 1))}>
                    <Icone n="croix" s={13} />
                  </button>
                )}
              </div>
              {et.questions.map((q, j) => (
                <div className="ins-q" key={q.code}>
                  <input
                    className="v-input"
                    aria-label={`Question ${q.code}`}
                    value={q.libelle}
                    disabled={off}
                    onChange={(ev) => maj((x) => void (x.arbre.etapes[e]!.questions[j]!.libelle = ev.target.value))}
                  />
                  <select
                    className="v-input"
                    aria-label={`Gravité proposée par « ${q.libelle} »`}
                    value={q.gravite ?? ""}
                    disabled={off}
                    onChange={(ev) => maj((x) => void (x.arbre.etapes[e]!.questions[j]!.gravite = (ev.target.value || null) as Gravite | null))}
                  >
                    <option value="">Seule, ne décide pas</option>
                    {GRAVITES.map((g) => (
                      <option key={g} value={g}>
                        {LIBELLES_GRAVITE[g]} au moins
                      </option>
                    ))}
                  </select>
                  {off || et.questions.length <= 1 ? null : (
                    <button
                      type="button"
                      className="mv"
                      aria-label={`Retirer la question ${q.code}`}
                      onClick={() =>
                        maj((x) => {
                          x.arbre.etapes[e]!.questions.splice(j, 1);
                          for (const c of x.arbre.combinaisons) c.questions = c.questions.filter((z) => z !== q.code);
                        })
                      }
                    >
                      <Icone n="croix" s={13} />
                    </button>
                  )}
                </div>
              ))}
              {off || et.questions.length >= 10 ? null : (
                <button
                  type="button"
                  className="cir-aj"
                  onClick={() => maj((x) => void x.arbre.etapes[e]!.questions.push({ code: codeDeLibelle("question", questions.map((z) => z.code)), libelle: "Nouvelle question ?", gravite: null }))}
                >
                  <Icone n="plus" s={15} /> Question
                </button>
              )}
            </div>
          ))}
          {off || p.arbre.etapes.length >= 10 ? null : (
            <div className="ajouts">
              <button
                type="button"
                className="v-btn ghost sm"
                onClick={() =>
                  maj((x) => void x.arbre.etapes.push({ libelle: "Nouvelle étape", questions: [{ code: codeDeLibelle("question", questions.map((z) => z.code)), libelle: "Nouvelle question ?", gravite: null }] }))
                }
              >
                <Icone n="plus" s={16} /> Étape
              </button>
            </div>
          )}
        </Carte>
      </div>
      <div className="d">
        <Carte kicker="Combinaisons" aide="Toutes les questions cochées à « oui » proposent au moins cette gravité.">
          {p.arbre.combinaisons.map((c, i) => (
            <div className="ins-comb" key={i}>
              <div className="ins-qs">
                {questions.map((q) => (
                  <label key={q.code} className="ins-case">
                    <input
                      type="checkbox"
                      checked={c.questions.includes(q.code)}
                      disabled={off}
                      onChange={(e) =>
                        maj((x) => {
                          const l = x.arbre.combinaisons[i]!.questions;
                          x.arbre.combinaisons[i]!.questions = e.target.checked ? [...l, q.code] : l.filter((z) => z !== q.code);
                        })
                      }
                    />
                    {q.libelle}
                  </label>
                ))}
              </div>
              <div className="rg-l">
                <span>→</span>
                <select className="v-input ins-c" aria-label={`Gravité de la combinaison ${i + 1}`} value={c.gravite} disabled={off} onChange={(e) => maj((x) => void (x.arbre.combinaisons[i]!.gravite = e.target.value as Gravite))}>
                  {GRAVITES.map((g) => (
                    <option key={g} value={g}>
                      {LIBELLES_GRAVITE[g]}
                    </option>
                  ))}
                </select>
                {off ? null : (
                  <button type="button" className="mv" aria-label={`Retirer la combinaison ${i + 1}`} onClick={() => maj((x) => void x.arbre.combinaisons.splice(i, 1))}>
                    <Icone n="croix" s={13} />
                  </button>
                )}
              </div>
            </div>
          ))}
          {off ? null : (
            <div className="ajouts">
              <button type="button" className="v-btn ghost sm" onClick={() => maj((x) => void x.arbre.combinaisons.push({ questions: questions.slice(0, 2).map((q) => q.code), gravite: "critique" }))}>
                <Icone n="plus" s={16} /> Combinaison
              </button>
            </div>
          )}
        </Carte>
        <Carte kicker="Cumuls" aide="Au moins tant de « oui », toutes étapes confondues, proposent au moins cette gravité.">
          {p.arbre.cumuls.map((c, i) => (
            <div className="rg-l" key={i}>
              <span>Au moins</span>
              <Nombre valeur={c.nombre} min={1} max={100} label={`Nombre de « oui », cumul ${i + 1}`} off={off} changer={(n) => maj((x) => void (x.arbre.cumuls[i]!.nombre = n ?? 1))} />
              <span>« oui » →</span>
              <select className="v-input ins-c" aria-label={`Gravité du cumul ${i + 1}`} value={c.gravite} disabled={off} onChange={(e) => maj((x) => void (x.arbre.cumuls[i]!.gravite = e.target.value as Gravite))}>
                {GRAVITES.map((g) => (
                  <option key={g} value={g}>
                    {LIBELLES_GRAVITE[g]}
                  </option>
                ))}
              </select>
              {off ? null : (
                <button type="button" className="mv" aria-label={`Retirer le cumul ${i + 1}`} onClick={() => maj((x) => void x.arbre.cumuls.splice(i, 1))}>
                  <Icone n="croix" s={13} />
                </button>
              )}
            </div>
          ))}
          {off ? null : (
            <div className="ajouts">
              <button type="button" className="v-btn ghost sm" onClick={() => maj((x) => void x.arbre.cumuls.push({ nombre: 2, gravite: "majeur" }))}>
                <Icone n="plus" s={16} /> Cumul
              </button>
            </div>
          )}
        </Carte>
        <Carte kicker="Essayer l'arbre" aide="Cochez les « oui » : la gravité proposée suit les réglages affichés, enregistrés ou non.">
          <div className="ins-qs">
            {questions.map((q) => (
              <label key={q.code} className="ins-case">
                <input type="checkbox" checked={essai.includes(q.code)} onChange={(e) => setEssai((l) => (e.target.checked ? [...l, q.code] : l.filter((z) => z !== q.code)))} />
                {q.libelle}
              </label>
            ))}
          </div>
          <div className="rg-x">
            <div>
              <span className="v-help">Gravité proposée</span>
              <span className={`v-tag ${proposee === "critique" ? "t-alerte" : proposee === "majeur" ? "t-warn" : "t-neutre"}`}>{LIBELLES_GRAVITE[proposee]}</span>
            </div>
          </div>
        </Carte>
      </div>
    </div>
  );

  // ── Délais et barèmes ──
  const champDelai = (i: number, cote: "critique" | "autre") => {
    const d = p.delais[i]![cote];
    return (
      <span className="ins-d">
        <Nombre valeur={d.valeur} min={1} max={3650} label={`Délai ${cote === "critique" ? "avec écart critique" : "sinon"}, ligne ${i + 1}`} off={off} changer={(n) => maj((x) => void (x.delais[i]![cote].valeur = n ?? 1))} />
        <select className="v-input" aria-label={`Unité, ligne ${i + 1}`} value={d.unite} disabled={off} onChange={(e) => maj((x) => void (x.delais[i]![cote].unite = e.target.value as keyof typeof UNITES_DELAI))}>
          {Object.entries(UNITES_DELAI).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </span>
    );
  };
  const ligne = (libelle: string, champ: ReactNode, suite?: string) => (
    <div className="rg-l">
      <span>{libelle}</span>
      {champ}
      {suite ? <span>{suite}</span> : null}
    </div>
  );
  const vueDelais = (
    <div className="deux">
      <div className="g">
        <Carte
          kicker="Délais des rapports · arbitrage ouvert"
          aide="Une ligne « Tous les types » par document ; une ligne pour un type d'inspection la remplace pour ce type. Le délai court de la fin de la visite."
        >
          <div className="ins-t">
            <table className="t">
              <thead>
                <tr>
                  <th>Document</th>
                  <th>Type d&apos;inspection</th>
                  <th>Avec écart critique</th>
                  <th>Sinon</th>
                  <th aria-label="Retirer" />
                </tr>
              </thead>
              <tbody>
                {p.delais.map((d, i) => (
                  <tr key={i}>
                    <td>
                      <select className="v-input" aria-label={`Document, ligne ${i + 1}`} value={d.document} disabled={off} onChange={(e) => maj((x) => void (x.delais[i]!.document = e.target.value as (typeof DOCUMENTS_DELAI)[number]))}>
                        {DOCUMENTS_DELAI.map((k) => (
                          <option key={k} value={k}>
                            {LIBELLES_DOCUMENT_DELAI[k]}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <select className="v-input" aria-label={`Type d'inspection, ligne ${i + 1}`} value={d.type ?? ""} disabled={off} onChange={(e) => maj((x) => void (x.delais[i]!.type = e.target.value || null))}>
                        <option value="">Tous les types</option>
                        {types.map((t) => (
                          <option key={t.code} value={t.code}>
                            {t.libelle}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>{champDelai(i, "critique")}</td>
                    <td>{champDelai(i, "autre")}</td>
                    <td>
                      {off ? null : (
                        <button type="button" className="mv" aria-label={`Retirer la ligne ${i + 1}`} onClick={() => maj((x) => void x.delais.splice(i, 1))}>
                          <Icone n="croix" s={13} />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {off ? null : (
            <div className="ajouts">
              <button
                type="button"
                className="v-btn ghost sm"
                onClick={() => maj((x) => void x.delais.push({ document: "rapport", type: types[0]?.code ?? null, critique: { valeur: 15, unite: "jours" }, autre: { valeur: 30, unite: "jours" } }))}
              >
                <Icone n="plus" s={16} /> Délai
              </button>
            </div>
          )}
        </Carte>
        <Carte kicker="Plan d'actions de l'établissement">
          {ligne("Réponse de l'établissement sous", <Nombre valeur={p.plan.reponse_jours} min={1} max={365} label="Jours pour répondre" off={off} changer={(n) => maj((x) => void (x.plan.reponse_jours = n ?? 1))} />, "jours")}
          {ligne("Complément demandé sous", <Nombre valeur={p.plan.complement_jours} min={1} max={365} label="Jours pour compléter" off={off} changer={(n) => maj((x) => void (x.plan.complement_jours = n ?? 1))} />, "jours")}
          {ligne("Évaluation d'une réponse sous", <Nombre valeur={p.plan.evaluation_jours} min={1} max={365} label="Jours pour évaluer" off={off} changer={(n) => maj((x) => void (x.plan.evaluation_jours = n ?? 1))} />, "jours après sa réception")}
          {ligne("Relance après", <Nombre valeur={p.plan.relance_jours} min={1} max={365} label="Jours avant relance" off={off} changer={(n) => maj((x) => void (x.plan.relance_jours = n ?? 1))} />, "jours sans réponse")}
          {ligne("Délai supplémentaire jusqu'à", <Nombre valeur={p.plan.prolongation_max_jours} min={0} max={365} label="Délai supplémentaire" off={off} changer={(n) => maj((x) => void (x.plan.prolongation_max_jours = n ?? 0))} />, "jours")}
          {ligne("Inspection de suivi si une échéance dépasse", <Nombre valeur={p.plan.suivi_au_dela_mois} min={1} max={60} label="Mois après la visite" off={off} changer={(n) => maj((x) => void (x.plan.suivi_au_dela_mois = n ?? 1))} />, "mois après la visite")}
          <label className="ins-case">
            <input type="checkbox" checked={p.plan.mineurs_sans_action} disabled={off} onChange={(e) => maj((x) => void (x.plan.mineurs_sans_action = e.target.checked))} />
            Les écarts mineurs se corrigent sans action à proposer
          </label>
          <p className="v-help">Délais propres à une catégorie d&apos;établissement (fabricants soumis aux bonnes pratiques de fabrication : 30 jours…) ; ils remplacent ceux ci-dessus.</p>
          {p.plan.categories.length ? (
            <div className="ins-t">
              <table className="t">
                <thead>
                  <tr>
                    <th>Catégorie</th>
                    <th>Réponse sous</th>
                    <th>Complément sous</th>
                    <th aria-label="Retirer" />
                  </tr>
                </thead>
                <tbody>
                  {p.plan.categories.map((c, i) => (
                    <tr key={i}>
                      <td>
                        <select className="v-input" aria-label={`Catégorie, ligne ${i + 1}`} value={c.categorie} disabled={off} onChange={(e) => maj((x) => void (x.plan.categories[i]!.categorie = e.target.value))}>
                          {toutes.map((t) => (
                            <option key={t.code} value={t.code} disabled={t.code !== c.categorie && p.plan.categories.some((y) => y.categorie === t.code)}>
                              {t.libelle}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <span className="ins-d">
                          <Nombre valeur={c.reponse_jours} min={1} max={365} label={`Jours pour répondre, ${c.categorie}`} off={off} changer={(n) => maj((x) => void (x.plan.categories[i]!.reponse_jours = n ?? 1))} />
                          <span>jours</span>
                        </span>
                      </td>
                      <td>
                        <span className="ins-d">
                          <Nombre valeur={c.complement_jours} min={1} max={365} label={`Jours pour compléter, ${c.categorie}`} off={off} changer={(n) => maj((x) => void (x.plan.categories[i]!.complement_jours = n ?? 1))} />
                          <span>jours</span>
                        </span>
                      </td>
                      <td>
                        {off ? null : (
                          <button type="button" className="mv" aria-label={`Retirer la catégorie ${c.categorie}`} onClick={() => maj((x) => void x.plan.categories.splice(i, 1))}>
                            <Icone n="croix" s={13} />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          {off || !toutes.some((t) => !p.plan.categories.some((y) => y.categorie === t.code)) ? null : (
            <div className="ajouts">
              <button
                type="button"
                className="v-btn ghost sm"
                onClick={() =>
                  maj((x) => {
                    const libre = toutes.find((t) => !x.plan.categories.some((y) => y.categorie === t.code));
                    if (libre) x.plan.categories.push({ categorie: libre.code, reponse_jours: x.plan.reponse_jours, complement_jours: x.plan.complement_jours });
                  })
                }
              >
                <Icone n="plus" s={16} /> Délais d&apos;une catégorie
              </button>
            </div>
          )}
        </Carte>
      </div>
      <div className="d">
        <Carte kicker="Risque et périodicité" aide="Note de risque = note du niveau + poids des écarts de la dernière inspection. Réinspection due = dernière inspection + périodicité.">
          {p.risque.niveaux.map((n, i) => (
            <div className="rg-l" key={n.code}>
              <input className="v-input ins-n" aria-label={`Niveau ${n.code}`} value={n.libelle} disabled={off} onChange={(e) => maj((x) => void (x.risque.niveaux[i]!.libelle = e.target.value))} />
              <span>note</span>
              <Nombre valeur={n.note} min={0} max={100} pas={0.1} label={`Note du niveau ${n.libelle}`} off={off} changer={(v) => maj((x) => void (x.risque.niveaux[i]!.note = v ?? 0))} />
              <span>tous les</span>
              <Nombre valeur={n.periodicite_mois} min={1} max={120} label={`Périodicité du niveau ${n.libelle}`} off={off} changer={(v) => maj((x) => void (x.risque.niveaux[i]!.periodicite_mois = v ?? 1))} />
              <span>mois</span>
            </div>
          ))}
          {ligne("Poids d'un écart critique", <Nombre valeur={p.risque.poids_critique} min={0} max={100} pas={0.1} label="Poids d'un écart critique" off={off} changer={(v) => maj((x) => void (x.risque.poids_critique = v ?? 0))} />)}
          {ligne("Poids d'un écart majeur", <Nombre valeur={p.risque.poids_majeur} min={0} max={100} pas={0.1} label="Poids d'un écart majeur" off={off} changer={(v) => maj((x) => void (x.risque.poids_majeur = v ?? 0))} />)}
          {ligne("À programmer sans inspection depuis", <Nombre valeur={p.risque.sans_inspection_mois} min={1} max={120} label="Mois sans inspection" off={off} changer={(v) => maj((x) => void (x.risque.sans_inspection_mois = v ?? 1))} />, "mois")}
        </Carte>
        <Carte kicker="Missions">
          <label className="v-field">
            <span>Circuit des missions</span>
            <select className="v-input" value={p.circuit ?? ""} disabled={off} onChange={(e) => maj((x) => void (x.circuit = e.target.value || null))}>
              <option value="">— Aucun —</option>
              {p.circuit && !circuits.some((c) => c.code === p.circuit) ? <option value={p.circuit}>« {p.circuit} » (inconnu ici)</option> : null}
              {circuits.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.libelle}
                </option>
              ))}
            </select>
          </label>
          {ligne("Équipe de", <Nombre valeur={p.equipe.min} min={1} max={10} label="Inspecteurs au moins" off={off} changer={(v) => maj((x) => void (x.equipe.min = v ?? 1))} />, "à")}
          {ligne("", <Nombre valeur={p.equipe.max} min={1} max={20} label="Inspecteurs au plus" off={off} changer={(v) => maj((x) => void (x.equipe.max = v ?? 1))} />, "inspecteurs")}
          <label className="ins-case">
            <input type="checkbox" checked={p.equipe.bloquant} disabled={off} onChange={(e) => maj((x) => void (x.equipe.bloquant = e.target.checked))} />
            Bloquer une mission hors de ces bornes (sinon : simple avertissement)
          </label>
          <fieldset className="ins-sv">
            <legend>Sans validation du directeur, une fois le programme de l&apos;année signé</legend>
            {types.map((t) => (
              <label key={t.code} className="ins-case">
                <input
                  type="checkbox"
                  checked={p.types_sans_validation.includes(t.code)}
                  disabled={off}
                  onChange={(e) =>
                    maj((x) => void (x.types_sans_validation = e.target.checked ? [...x.types_sans_validation, t.code] : x.types_sans_validation.filter((c) => c !== t.code)))
                  }
                />
                {t.libelle}
              </label>
            ))}
            <p className="v-help">Les autres types, et toute mission tant que le programme n&apos;est pas signé, attendent la validation du directeur de l&apos;inspection.</p>
          </fieldset>
          {ligne("Photos par point ou par écart", <Nombre valeur={p.photos_max} min={1} max={50} label="Photos au plus" off={off} changer={(v) => maj((x) => void (x.photos_max = v ?? 1))} />, "au plus")}
          {ligne("Risque immédiat : évaluation sous", <Nombre valeur={p.alerte.evaluation_heures} min={1} max={240} label="Heures pour évaluer" off={off} changer={(v) => maj((x) => void (x.alerte.evaluation_heures = v ?? 1))} />, "h")}
          {ligne("Information de la direction générale sous", <Nombre valeur={p.alerte.information_dg_heures} min={1} max={480} label="Heures pour informer" off={off} changer={(v) => maj((x) => void (x.alerte.information_dg_heures = v ?? 1))} />, "h")}
          {ligne("Signalement : recevabilité sous", <Nombre valeur={p.signalement.recevabilite_heures} min={1} max={240} label="Heures pour la recevabilité" off={off} changer={(v) => maj((x) => void (x.signalement.recevabilite_heures = v ?? 1))} />, "h")}
          {ligne("Résultats d'un signalement transmis sous", <Nombre valeur={p.signalement.transmission_heures} min={1} max={720} label="Heures pour transmettre" off={off} changer={(v) => maj((x) => void (x.signalement.transmission_heures = v ?? 1))} />, "h après la cotation")}
          {ligne("Importation : préavis de l'importateur", <Nombre valeur={p.importation.preavis_heures} min={1} max={720} label="Heures de préavis" off={off} changer={(v) => maj((x) => void (x.importation.preavis_heures = v ?? 1))} />, "h avant l'arrivée")}
          {ligne("Marge de péremption à l'arrivée", <Nombre valeur={p.importation.marge_mois} min={0} max={60} label="Mois de validité restants" off={off} changer={(v) => maj((x) => void (x.importation.marge_mois = v ?? 0))} />, "mois au moins")}
          {ligne(
            "Produit à homologuer : part de la durée de vie",
            <>
              <Nombre valeur={p.importation.fraction_numerateur} min={1} max={9} label="Numérateur" off={off} changer={(v) => maj((x) => void (x.importation.fraction_numerateur = v ?? 1))} />
              <Nombre valeur={p.importation.fraction_denominateur} min={1} max={10} label="Dénominateur" off={off} changer={(v) => maj((x) => void (x.importation.fraction_denominateur = v ?? 1))} />
            </>,
            "(2 et 3 : deux tiers)",
          )}
          {ligne("Inspecteurs pour un contrôle à l'importation", <Nombre valeur={p.importation.inspecteurs_min} min={1} max={3} label="Au moins" off={off} changer={(v) => maj((x) => void (x.importation.inspecteurs_min = v ?? 1))} />, "au moins (un seul admis par dérogation)")}
          {ligne("Mesure conservatoire : décision sous", <Nombre valeur={p.mesure_decision_jours} min={1} max={365} label="Jours pour décider" off={off} changer={(v) => maj((x) => void (x.mesure_decision_jours = v ?? 1))} />, "jours")}
          {ligne("Certificat de conformité valable", <Nombre valeur={p.certificat_validite_mois} min={1} max={120} label="Mois de validité" off={off} changer={(v) => maj((x) => void (x.certificat_validite_mois = v ?? 1))} />, "mois")}
        </Carte>
      </div>
    </div>
  );

  // ── Préparation ──
  const vuePreparation = (
    <Carte kicker="Préparation d'une mission" aide="Points cochés avant le départ, horodatés et journalisés. Un point bloquant empêche le départ sur site tant qu'il n'est pas fait.">
      <ol className="gr">
        {p.preparation.map((x, i) => (
          <li key={x.code} className="gr-l ins-p" style={{ "--i": i } as CSSProperties}>
            <span className="et-n">{i + 1}</span>
            <input className="v-input" aria-label={`Point de préparation ${i + 1}`} value={x.libelle} disabled={off} onChange={(e) => maj((y) => void (y.preparation[i]!.libelle = e.target.value))} />
            <input className="v-input" aria-label={`Détail du point ${i + 1}`} placeholder="Détail" value={x.detail} disabled={off} onChange={(e) => maj((y) => void (y.preparation[i]!.detail = e.target.value))} />
            <label className="ins-case">
              <input type="checkbox" checked={x.bloquant} disabled={off} onChange={(e) => maj((y) => void (y.preparation[i]!.bloquant = e.target.checked))} />
              Bloquant
            </label>
            <Deplacer i={i} n={p.preparation.length} off={off} quoi={`le point ${i + 1}`} bouger={(a, b) => maj((y) => deplacer(y.preparation, a, b))} retirer={() => maj((y) => void y.preparation.splice(i, 1))} />
          </li>
        ))}
      </ol>
      {off || p.preparation.length >= 20 ? null : (
        <div className="ajouts">
          <button
            type="button"
            className="v-btn ghost sm"
            onClick={() => maj((y) => void y.preparation.push({ code: codeDeLibelle("point", y.preparation.map((z) => z.code)), libelle: "Nouveau point", detail: "", bloquant: false }))}
          >
            <Icone n="plus" s={16} /> Point de préparation
          </button>
        </div>
      )}
    </Carte>
  );

  // ── Décisions et suites ──
  const catalogue = p.suites.catalogue;
  const vueSuites = (
    <div className="deux">
      <div className="g">
        <Carte
          kicker="Ce qu'appelle chaque conclusion"
          aide="La décision ne reprend pas la conclusion : elle suit celle du rapport approuvé. Sans choix, la teinte décide (favorable : certificat ; avec réserve : suivi ; défavorable : décision du directeur général)."
        >
          <ol className="rg-s">
            {p.conclusions.map((c, i) => (
              <li key={c.code}>
                <span className={`v-tag ${CLASSE_TEINTE[c.niveau]}`}>{c.libelle || "—"}</span>
                <select
                  className="v-input"
                  aria-label={`Suite de « ${c.libelle} »`}
                  value={c.suite ?? ""}
                  disabled={off}
                  onChange={(e) => maj((x) => void (x.conclusions[i]!.suite = (e.target.value || null) as SuiteConclusion | null))}
                >
                  <option value="">Selon la teinte : {LIBELLES_SUITE_CONCLUSION[suiteDe({ ...c, suite: null })].toLowerCase()}</option>
                  {SUITES_CONCLUSION.map((k) => (
                    <option key={k} value={k}>
                      {LIBELLES_SUITE_CONCLUSION[k]}
                    </option>
                  ))}
                </select>
              </li>
            ))}
          </ol>
        </Carte>
        <Carte kicker="Suites qui ne se cumulent pas" aide="Une suite cochée grise l'autre dans la proposition au directeur général ; le serveur refuse le cumul.">
          {p.suites.incompatibles.length ? (
            <ol className="rg-s">
              {p.suites.incompatibles.map(([a, b], i) => (
                <li key={i} className="ins-inc">
                  <select className="v-input" aria-label={`Non-cumul ${i + 1} : première suite`} value={a} disabled={off} onChange={(e) => maj((x) => void (x.suites.incompatibles[i]![0] = e.target.value))}>
                    {catalogue.map((t) => (
                      <option key={t.code} value={t.code}>
                        {t.libelle}
                      </option>
                    ))}
                  </select>
                  <span className="v-help">ne se cumule pas avec</span>
                  <select className="v-input" aria-label={`Non-cumul ${i + 1} : seconde suite`} value={b} disabled={off} onChange={(e) => maj((x) => void (x.suites.incompatibles[i]![1] = e.target.value))}>
                    {catalogue.map((t) => (
                      <option key={t.code} value={t.code}>
                        {t.libelle}
                      </option>
                    ))}
                  </select>
                  {off ? null : (
                    <button type="button" className="mv" aria-label={`Retirer le non-cumul ${i + 1}`} onClick={() => maj((x) => void x.suites.incompatibles.splice(i, 1))}>
                      <Icone n="croix" s={13} />
                    </button>
                  )}
                </li>
              ))}
            </ol>
          ) : (
            <p className="v-help">Toutes les suites se cumulent.</p>
          )}
          {off || catalogue.length < 2 || p.suites.incompatibles.length >= 30 ? null : (
            <div className="ajouts">
              <button type="button" className="v-btn ghost sm" onClick={() => maj((x) => void x.suites.incompatibles.push([catalogue[0]!.code, catalogue[1]!.code]))}>
                <Icone n="plus" s={16} /> Non-cumul
              </button>
            </div>
          )}
        </Carte>
      </div>
      <div className="d">
        <Carte
          kicker={`Bibliothèque des suites · ${catalogue.length}`}
          aide="Les suites que le directeur de l'inspection propose au directeur général. Avec un destinataire extérieur, la suite se transmet avec une lettre de saisine et ses pièces ; le contrôle court à partir de la notification. Les suites pénales ne se voient qu'avec l'habilitation."
        >
          <ol className="gr">
            {catalogue.map((t, i) => (
              <li key={t.code} className="gr-l ins-su" style={{ "--i": i } as CSSProperties}>
                <span className="et-n">{i + 1}</span>
                <input className="v-input" aria-label={`Suite ${i + 1}`} value={t.libelle} disabled={off} onChange={(e) => maj((y) => void (y.suites.catalogue[i]!.libelle = e.target.value))} />
                <Deplacer
                  i={i}
                  n={catalogue.length}
                  off={off}
                  quoi={`la suite ${t.libelle}`}
                  bouger={(a, b) => maj((y) => deplacer(y.suites.catalogue, a, b))}
                  retirer={() =>
                    maj((y) => {
                      y.suites.catalogue.splice(i, 1);
                      y.suites.incompatibles = y.suites.incompatibles.filter(([a, b]) => a !== t.code && b !== t.code);
                    })
                  }
                />
                <select className="v-input ins-su-l" aria-label={`Famille de « ${t.libelle} »`} value={t.famille} disabled={off} onChange={(e) => maj((y) => void (y.suites.catalogue[i]!.famille = e.target.value as FamilleSuite))}>
                  {FAMILLES_SUITE.map((f) => (
                    <option key={f} value={f}>
                      {LIBELLES_FAMILLE_SUITE[f]}
                    </option>
                  ))}
                </select>
                <input
                  className="v-input ins-su-l"
                  aria-label={`Destinataire de « ${t.libelle} »`}
                  placeholder="Destinataire extérieur (vide : l'établissement)"
                  value={t.destinataire}
                  disabled={off}
                  onChange={(e) => maj((y) => void (y.suites.catalogue[i]!.destinataire = e.target.value))}
                />
                <div className="ins-su-o">
                  <label className="ins-case">
                    <input type="checkbox" checked={t.duree} disabled={off} onChange={(e) => maj((y) => void (y.suites.catalogue[i]!.duree = e.target.checked))} />
                    Durée
                  </label>
                  <label className="ins-case">
                    <input type="checkbox" checked={t.montant} disabled={off} onChange={(e) => maj((y) => void (y.suites.catalogue[i]!.montant = e.target.checked))} />
                    Montant
                  </label>
                  <label className="ins-case">
                    <input type="checkbox" checked={t.verification} disabled={off} onChange={(e) => maj((y) => void (y.suites.catalogue[i]!.verification = e.target.checked))} />
                    Vérification sur place
                  </label>
                  <span className="ins-su-j">
                    Contrôle sous
                    <Nombre valeur={t.controle_jours} min={1} max={730} label={`Jours avant le contrôle de « ${t.libelle} »`} off={off} changer={(v) => maj((y) => void (y.suites.catalogue[i]!.controle_jours = v ?? 1))} />
                    jours
                  </span>
                </div>
              </li>
            ))}
          </ol>
          {off || catalogue.length >= 30 ? null : (
            <div className="ajouts">
              <button
                type="button"
                className="v-btn ghost sm"
                onClick={() =>
                  maj(
                    (y) =>
                      void y.suites.catalogue.push({
                        code: codeDeLibelle("Nouvelle suite", y.suites.catalogue.map((z) => z.code)),
                        libelle: "Nouvelle suite",
                        famille: "administrative",
                        destinataire: "",
                        duree: false,
                        montant: false,
                        verification: false,
                        controle_jours: 30,
                      }),
                  )
                }
              >
                <Icone n="plus" s={16} /> Suite
              </button>
            </div>
          )}
        </Carte>
      </div>
    </div>
  );

  const vues: Record<Onglet, ReactNode> = { grilles: vueGrilles, conclusion: vueConclusion, gravite: vueGravite, delais: vueDelais, suites: vueSuites, preparation: vuePreparation };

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
