"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { enregistrerBrouillonDemarchesAction } from "@/app/actions/demarches";
import { Icone } from "@/composants/icones";
import { Carte, Case, ListeChamps, ListePieces, type Option } from "@/composants/parametrage/elements";
import {
  DELIVRE_PAR_EFFET,
  ECRANS,
  EFFETS,
  FONCTIONS_DEMARCHES,
  LIBELLES_PRESENCE,
  PRESENCES,
  effetsDe,
  type Effet,
  type FonctionDemarche,
  type Parametre,
  type Presence,
  type TypeDemarche,
} from "@/modules/demarches/regles";
import { codeDeLibelle } from "@/modules/homologation/regles";

// Éditeur des types de démarches des six autres fonctions (Paramétrage →
// Démarches). Il travaille sur une copie du brouillon et l'enregistre d'un
// geste ; le serveur contrôle la forme à l'enregistrement et la cohérence à
// la publication. En lecture seule pour la version en vigueur.

const PARTIES: [keyof Pick<TypeDemarche, "organisation" | "etablissement" | "produit">, string, string][] = [
  ["organisation", "Organisation demanderesse", "Titulaire, importateur, promoteur, fabricant… Au portail : celle que le compte représente."],
  ["etablissement", "Établissement visé", "Choisi dans le référentiel ; au portail, parmi ceux de l'organisation."],
  ["produit", "Produit visé", "Choisi dans le référentiel ; au portail, parmi ceux de l'organisation."],
];

export function EditeurDemarches({
  initial,
  numero,
  circuits,
  listes,
}: {
  initial: Parametre;
  /** Numéro du brouillon modifiable ; nul : lecture seule. */
  numero: number | null;
  /** Circuits des six fonctions. */
  circuits: (Option & { fonction: string })[];
  /** Listes des nomenclatures, pour les champs à choix. */
  listes: Option[];
}) {
  const router = useRouter();
  const off = numero === null;
  const [p, setP] = useState<Parametre>(initial);
  const [sale, setSale] = useState(false);
  const [message, setMessage] = useState<{ ok?: string; erreur?: string } | null>(null);
  const [envoi, demarrer] = useTransition();
  const [fonction, setFonction] = useState<FonctionDemarche>(initial.types[0]?.fonction ?? "li");
  const [code, setCode] = useState<string | null>(null);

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
      const r = await enregistrerBrouillonDemarchesAction(numero ?? 0, JSON.stringify(p));
      if (r.erreur) setMessage({ erreur: r.erreur });
      else {
        setSale(false);
        setMessage({ ok: "Brouillon enregistré. Ce qui reste à corriger est listé dans la carte du brouillon, plus haut." });
        router.refresh();
      }
    });

  const types = p.types.filter((t) => t.fonction === fonction);
  const t = types.find((x) => x.code === code) ?? types[0] ?? null;
  const i = t ? p.types.indexOf(t) : -1;
  const majT = (f: (x: TypeDemarche) => void) => maj((x) => f(x.types[i]!));
  const effets = effetsDe(fonction);
  const circuitsFn = circuits.filter((c) => c.fonction === fonction);

  const ajouter = () => {
    const nouveau = codeDeLibelle("Nouvelle démarche", p.types.map((y) => y.code));
    maj((x) =>
      void x.types.push({
        code: nouveau,
        libelle: "Nouvelle démarche",
        fonction,
        circuit: null,
        en_ligne: false,
        organisation: "requise",
        etablissement: "aucune",
        produit: "aucune",
        pieces: [{ code: "demande", libelle: "Demande", obligatoire: true, aide: "" }],
        champs: [],
        effet: null,
        acte: null,
        aide: "",
      }),
    );
    setCode(nouveau);
  };

  return (
    <div className="ins-e">
      <div className="ins-barre">
        <div className="chips" role="group" aria-label="Fonction">
          {FONCTIONS_DEMARCHES.map((f) => (
            <button
              key={f}
              type="button"
              className="chip"
              aria-pressed={fonction === f}
              onClick={() => {
                setFonction(f);
                setCode(null);
              }}
            >
              {ECRANS[f].court}
              <span className="o-n">{p.types.filter((x) => x.fonction === f).length}</span>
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

      <p className="v-help">{ECRANS[fonction].intro}</p>
      <div className="chips ins-cats" role="group" aria-label={`Types de démarches : ${ECRANS[fonction].titre}`}>
        {types.map((x) => (
          <button key={x.code} type="button" className="chip" aria-pressed={x === t} onClick={() => setCode(x.code)}>
            {x.libelle}
            <span className="o-n">{x.pieces.length}</span>
          </button>
        ))}
        {off || p.types.length >= 150 ? null : (
          <button type="button" className="chip" onClick={ajouter}>
            <Icone n="plus" s={14} /> Type
          </button>
        )}
      </div>

      {t ? (
        <div className="deux">
          <div className="g">
            <Carte kicker={`${ECRANS[fonction].titre} · ${t.en_ligne ? "déposée en ligne" : "ouverte à l'agence"}`}>
              <label className="v-field">
                <span>Libellé</span>
                <input className="v-input" value={t.libelle} disabled={off} onChange={(e) => majT((x) => void (x.libelle = e.target.value))} />
              </label>
              <div className="ins-2">
                <label className="v-field">
                  <span>Circuit suivi</span>
                  <select className="v-input" value={t.circuit ?? ""} disabled={off} onChange={(e) => majT((x) => void (x.circuit = e.target.value || null))}>
                    <option value="">Aucun (ouverture impossible)</option>
                    {circuitsFn.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.libelle}
                      </option>
                    ))}
                    {t.circuit && !circuitsFn.some((c) => c.code === t.circuit) ? <option value={t.circuit}>{t.circuit} (autre fonction ou inconnu)</option> : null}
                  </select>
                </label>
                <label className="v-field">
                  <span>Ce que produit la décision</span>
                  <select
                    className="v-input"
                    value={t.effet ?? ""}
                    disabled={off}
                    onChange={(e) =>
                      majT((x) => {
                        x.effet = (e.target.value || null) as Effet | null;
                        // Un effet qui ne délivre rien n'a pas d'acte à régler.
                        if (!(x.effet && DELIVRE_PAR_EFFET[x.effet])) x.acte = null;
                      })
                    }
                  >
                    <option value="">Rien d&apos;autre que la décision</option>
                    {effets.map((e) => (
                      <option key={e} value={e}>
                        {EFFETS[e].libelle}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {t.effet && DELIVRE_PAR_EFFET[t.effet] ? <ActeDelivre t={t} off={off} majT={majT} /> : null}
              <div className="ins-su-o">
                <Case coche={t.en_ligne} off={off} changer={(b) => majT((x) => void (x.en_ligne = b))}>
                  Déposable en ligne par le demandeur
                </Case>
              </div>
              <p className="v-help">
                Si l&apos;étape initiale du circuit est à l&apos;agence, la démarche s&apos;ouvre d&apos;office et part aussitôt ; sinon elle se complète, puis se dépose.
              </p>
              <fieldset className="ins-sv">
                <legend>Sur quoi porte la démarche</legend>
                {PARTIES.map(([cle, libelle, aide]) => (
                  <label key={cle} className="v-field">
                    <span>{libelle}</span>
                    <select className="v-input" value={t[cle]} disabled={off} onChange={(e) => majT((x) => void (x[cle] = e.target.value as Presence))} aria-describedby={`aide-${cle}`}>
                      {PRESENCES.map((v) => (
                        <option key={v} value={v}>
                          {LIBELLES_PRESENCE[v]}
                        </option>
                      ))}
                    </select>
                    <small id={`aide-${cle}`} className="v-help">
                      {aide}
                    </small>
                  </label>
                ))}
              </fieldset>
              <label className="v-field">
                <span>Ce que le demandeur doit savoir avant de commencer</span>
                <textarea className="v-input" rows={3} maxLength={600} value={t.aide} disabled={off} onChange={(e) => majT((x) => void (x.aide = e.target.value))} />
              </label>
              {off ? null : (
                <div className="ajouts">
                  <button
                    type="button"
                    className="v-btn ghost sm"
                    onClick={() => {
                      maj((x) => void x.types.splice(i, 1));
                      setCode(null);
                    }}
                  >
                    Retirer ce type
                  </button>
                  <span className="v-help">Les démarches déjà ouvertes gardent la version qui le contient.</span>
                </div>
              )}
            </Carte>
          </div>
          <div className="d">
            <Carte kicker="Pièces attendues" aide="Les pièces obligatoires doivent être jointes avant le dépôt. Une pièce garde son identité d'une version à l'autre.">
              <ListePieces pieces={t.pieces} off={off} maj={(f) => majT((y) => f(y.pieces))} />
            </Carte>
            <Carte kicker="Champs du formulaire" aide="Un champ obligatoire ne l'est qu'au dépôt : la démarche s'enregistre incomplète.">
              <ListeChamps champs={t.champs} off={off} listes={listes} vide="Aucun champ : la démarche ne porte que son objet et ses pièces." maj={(f) => majT((y) => f(y.champs))} />
            </Carte>
          </div>
        </div>
      ) : (
        <div className="vide-c">
          <b>Aucun type de démarche pour cette fonction</b>
          <span className="v-help">{off ? "La version affichée n'en prévoit pas." : "« Type » en ajoute un ; il faut lui donner un circuit de la fonction."}</span>
        </div>
      )}
    </div>
  );
}

/** Ce que délivre la décision (licence, agrément, autorisation d'importation) : la valeur par défaut de l'effet, ou celle de l'agence. */
function ActeDelivre({ t, off, majT }: { t: TypeDemarche; off: boolean; majT: (f: (x: TypeDemarche) => void) => void }) {
  const defaut = DELIVRE_PAR_EFFET[t.effet!]!;
  const a = t.acte ?? { libelle: defaut.libelle, sigle: defaut.sigle, validite_mois: defaut.validite_mois };
  const fixer = (f: (x: NonNullable<TypeDemarche["acte"]>) => void) =>
    majT((x) => {
      const n = { ...(x.acte ?? { libelle: defaut.libelle, sigle: defaut.sigle, validite_mois: defaut.validite_mois }) };
      f(n);
      x.acte = n;
    });
  return (
    <fieldset className="ins-sv">
      <legend>Ce que délivre la décision</legend>
      <label className="v-field">
        <span>Libellé de l&apos;acte</span>
        <input className="v-input" value={a.libelle} maxLength={120} disabled={off} onChange={(e) => fixer((n) => void (n.libelle = e.target.value))} />
      </label>
      <div className="ins-2">
        <label className="v-field">
          <span>Sigle</span>
          <input className="v-input" value={a.sigle} maxLength={12} disabled={off} onChange={(e) => fixer((n) => void (n.sigle = e.target.value.toUpperCase()))} aria-describedby="aide-sigle" />
          <small id="aide-sigle" className="v-help">
            Repris dans le numéro de l&apos;acte : …-{a.sigle || "…"}-AAAA-0001.
          </small>
        </label>
        <label className="v-field">
          <span>Validité (mois)</span>
          <input
            className="v-input"
            type="number"
            min={1}
            max={240}
            value={a.validite_mois ?? ""}
            disabled={off}
            onChange={(e) => fixer((n) => void (n.validite_mois = e.target.value ? Number(e.target.value) : null))}
            aria-describedby="aide-validite"
          />
          <small id="aide-validite" className="v-help">
            Laissée vide : sans terme.
          </small>
        </label>
      </div>
    </fieldset>
  );
}
