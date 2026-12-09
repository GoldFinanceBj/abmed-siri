"use client";

import Link from "next/link";
import { useActionState, useId, useState, type CSSProperties } from "react";
import { Icone } from "@/composants/icones";
import type { EtatForm } from "@/lib/etat-form";
import {
  CANAUX_IMPORT_INTERNES,
  instantLocal,
  LIBELLES_CANAL_IMPORT,
  LIBELLES_MOTIF_LOT,
  LIBELLES_POINT_ENTREE,
  LOTS_MAX,
  margeLot,
  MOTIFS_LOT,
  POINTS_ENTREE,
  preavisHeures,
  type MotifLot,
  type ReglageImport,
} from "@/modules/inspection/importations-regles";

// Demande de contrôle à l'importation (C3.1) : déposée par l'importateur
// depuis son espace, ou saisie par un agent (avec le canal de réception). Le
// préavis et la marge de péremption de chaque lot se calculent pendant la
// saisie ; le serveur refait tous les calculs et contrôles au dépôt. Une
// saisie refusée revient avec ce qui avait été tapé, lots compris.

type Lot = { produit: string; lot: string; peremption: string; motif: MotifLot | ""; duree_vie_mois: string; quantite: string };
const LOT_VIDE: Lot = { produit: "", lot: "", peremption: "", motif: "homologue", duree_vie_mois: "", quantite: "" };
type Option = { code: string; libelle: string };

const un = (x: string | string[] | undefined) => (Array.isArray(x) ? (x[0] ?? "") : (x ?? ""));

function lotsDe(brut: string): Lot[] {
  try {
    const l: unknown = JSON.parse(brut);
    if (!Array.isArray(l) || !l.length) return [{ ...LOT_VIDE }];
    return l.map((x: Record<string, unknown>) => ({
      produit: String(x.produit ?? ""),
      lot: String(x.lot ?? ""),
      peremption: String(x.peremption ?? ""),
      motif: x.motif === "a_homologuer" ? "a_homologuer" : "homologue",
      duree_vie_mois: x.duree_vie_mois === null || x.duree_vie_mois === undefined ? "" : String(x.duree_vie_mois),
      quantite: String(x.quantite ?? ""),
    }));
  } catch {
    return [{ ...LOT_VIDE }];
  }
}

export function FormulaireImport({
  action,
  interne,
  importateurs,
  produits,
  reglage,
  fuseau,
  jour,
  annuler,
}: {
  action: (etat: EtatForm, fd: FormData) => Promise<EtatForm>;
  /** Saisie par un agent : le canal de réception est demandé. */
  interne?: boolean;
  importateurs: Option[];
  produits: { id: string; nom: string }[];
  reglage: ReglageImport;
  fuseau: string;
  jour: string;
  annuler: string;
}) {
  const [etat, agir, enCours] = useActionState(action, { n: 0 });
  return <Saisie key={etat.n} etat={etat} agir={agir} enCours={enCours} {...{ interne, importateurs, produits, reglage, fuseau, jour, annuler }} />;
}

function Saisie({
  etat,
  agir,
  enCours,
  interne,
  importateurs,
  produits,
  reglage,
  fuseau,
  jour,
  annuler,
}: {
  etat: EtatForm;
  agir: (fd: FormData) => void;
  enCours: boolean;
  interne?: boolean;
  importateurs: Option[];
  produits: { id: string; nom: string }[];
  reglage: ReglageImport;
  fuseau: string;
  jour: string;
  annuler: string;
}) {
  const id = useId();
  const v = etat.valeurs ?? {};
  const [lots, setLots] = useState<Lot[]>(() => lotsDe(un(v.lots)));
  const [arriveeJour, setArriveeJour] = useState(un(v.arrivee_jour));
  const [arriveeHeure, setArriveeHeure] = useState(un(v.arrivee_heure) || "08:00");
  const [froid, setFroid] = useState(un(v.chaine_froid) === "on");
  const parNom = new Map(produits.map((p) => [p.nom.toLowerCase(), p.id]));

  const changer = (i: number, k: keyof Lot, x: string) => setLots((l) => l.map((y, j) => (j === i ? { ...y, [k]: x } : y)));
  const envoi = JSON.stringify(
    lots.map((l) => ({
      ...l,
      produit_id: parNom.get(l.produit.trim().toLowerCase()) ?? null,
      duree_vie_mois: l.duree_vie_mois === "" ? null : l.duree_vie_mois,
    })),
  );

  const arriveeValide = /^\d{4}-\d{2}-\d{2}$/.test(arriveeJour) && /^\d{2}:\d{2}$/.test(arriveeHeure);
  const preavis = arriveeValide ? preavisHeures(new Date(), instantLocal(arriveeJour, arriveeHeure, fuseau)) : null;
  const champ = (nom: string, libelle: string, entree: React.ReactNode, o: { span?: number; aide?: string; requis?: boolean } = {}) => (
    <div className="v-field" style={{ "--s": o.span ?? 6, "--sm": (o.span ?? 6) <= 4 ? 6 : 12 } as CSSProperties}>
      <label htmlFor={`${id}-${nom}`}>
        {libelle}
        {o.requis ? <span className="frm-r" aria-hidden> *</span> : null}
      </label>
      {entree}
      {o.aide ? <span className="v-help">{o.aide}</span> : null}
    </div>
  );

  return (
    <form action={agir} className="frm imx-f" aria-busy={enCours || undefined}>
      <input type="hidden" name="lots" value={envoi} />
      {etat.erreur ? (
        <p className="frm-e" role="alert">
          {etat.erreur}
        </p>
      ) : null}
      <div className="frm-g">
        <div className="frm-t">
          <h3>Importateur et expédition</h3>
          <p className="v-help">
            Demande à déposer au moins {reglage.preavis_heures} heures avant l&apos;arrivée des produits. Un inspecteur viendra les contrôler au lieu indiqué.
          </p>
        </div>
        {interne
          ? champ(
              "canal",
              "Demande reçue par",
              <select id={`${id}-canal`} name="canal" className="v-input" required defaultValue={un(v.canal)}>
                <option value="">Choisir…</option>
                {CANAUX_IMPORT_INTERNES.map((c) => (
                  <option key={c} value={c}>
                    {LIBELLES_CANAL_IMPORT[c]}
                  </option>
                ))}
              </select>,
              { requis: true },
            )
          : null}
        {champ(
          "etablissement",
          "Établissement importateur",
          <select id={`${id}-etablissement`} name="etablissement" className="v-input" required defaultValue={un(v.etablissement)}>
            <option value="">Choisir…</option>
            {importateurs.map((o) => (
              <option key={o.code} value={o.code}>
                {o.libelle}
              </option>
            ))}
          </select>,
          { requis: true, span: interne ? 6 : 8 },
        )}
        {champ(
          "autorisation_numero",
          "Autorisation d'importation (visa)",
          <input id={`${id}-autorisation_numero`} name="autorisation_numero" className="v-input" maxLength={60} placeholder="AIM-2026-0142" defaultValue={un(v.autorisation_numero)} />,
          { span: interne ? 6 : 4, aide: "Numéro délivré par l'agence, s'il y en a un." },
        )}
        {champ(
          "provenance",
          "Pays de provenance",
          <input id={`${id}-provenance`} name="provenance" className="v-input" required maxLength={100} placeholder="Inde" defaultValue={un(v.provenance)} />,
          { requis: true, span: 4 },
        )}
        {champ(
          "point_entree",
          "Point d'entrée",
          <select id={`${id}-point_entree`} name="point_entree" className="v-input" required defaultValue={un(v.point_entree)}>
            <option value="">Choisir…</option>
            {POINTS_ENTREE.map((p) => (
              <option key={p} value={p}>
                {LIBELLES_POINT_ENTREE[p]}
              </option>
            ))}
          </select>,
          { requis: true, span: 4 },
        )}
        {champ(
          "lieu_controle",
          "Lieu du contrôle",
          <input id={`${id}-lieu_controle`} name="lieu_controle" className="v-input" required maxLength={300} placeholder="Magasin sous douane, zone portuaire" defaultValue={un(v.lieu_controle)} />,
          { requis: true, span: 4 },
        )}
        {champ(
          "arrivee_jour",
          "Arrivée prévue le",
          <input id={`${id}-arrivee_jour`} name="arrivee_jour" type="date" className="v-input" required min={jour} value={arriveeJour} onChange={(e) => setArriveeJour(e.target.value)} />,
          { requis: true, span: 4 },
        )}
        {champ(
          "arrivee_heure",
          "Vers",
          <input id={`${id}-arrivee_heure`} name="arrivee_heure" type="time" className="v-input" required value={arriveeHeure} onChange={(e) => setArriveeHeure(e.target.value)} />,
          { span: 2 },
        )}
        <div className="v-field imx-pr" style={{ "--s": 6, "--sm": 12 } as CSSProperties} aria-live="polite">
          {preavis === null ? (
            <span className="v-help">Le préavis se calcule depuis l&apos;arrivée déclarée.</span>
          ) : preavis >= reglage.preavis_heures ? (
            <span className="v-tag t-fait">Préavis de {preavis} h</span>
          ) : (
            <>
              <span className="v-tag t-alerte">Préavis de {Math.max(preavis, 0)} h : moins des {reglage.preavis_heures} h exigées</span>
              <span className="v-help">La demande est reçue, mais signalée hors délai à l&apos;inspection.</span>
            </>
          )}
        </div>
        <label className="v-field frm-c" style={{ "--s": 6, "--sm": 12 } as CSSProperties}>
          <input type="checkbox" name="chaine_froid" checked={froid} onChange={(e) => setFroid(e.target.checked)} />
          <span>
            <b>Produits sous chaîne du froid</b>
            <span className="v-help">Vaccins, insulines…</span>
          </span>
        </label>
        {froid
          ? champ(
              "temperature",
              "Température exigée",
              <input id={`${id}-temperature`} name="temperature" className="v-input" required maxLength={60} placeholder="2 à 8 °C" defaultValue={un(v.temperature)} />,
              { requis: true },
            )
          : null}

        <div className="frm-t">
          <h3>Produits et lots</h3>
          <p className="v-help">
            Marge exigée à l&apos;arrivée : {reglage.marge_mois} mois de validité, ou {reglage.fraction_numerateur}/{reglage.fraction_denominateur} de la durée de vie
            pour un produit à homologuer.
          </p>
        </div>
        <ol className="imx-ls">
          {lots.map((l, i) => {
            const pret = arriveeValide && /^\d{4}-\d{2}$/.test(l.peremption) && (l.motif !== "a_homologuer" || Number(l.duree_vie_mois) > 0);
            const m = pret ? margeLot({ peremption: l.peremption, motif: l.motif || "homologue", duree_vie_mois: Number(l.duree_vie_mois) || null }, arriveeJour, reglage) : null;
            const connu = parNom.has(l.produit.trim().toLowerCase());
            return (
              <li key={i} className="v-card boite imx-l">
                <div className="imx-lh">
                  <b>Lot {i + 1}</b>
                  {m ? (
                    <span className={`v-tag ${m.ok ? "t-fait" : "t-alerte"}`}>
                      {m.reste < 0 ? "Périmé à l'arrivée" : `${m.reste} mois à l'arrivée`} · {m.ok ? "marge suffisante" : `${m.min} mois exigés`}
                    </span>
                  ) : null}
                  {lots.length > 1 ? (
                    <button type="button" className="v-btn ghost sm" onClick={() => setLots((x) => x.filter((_, j) => j !== i))} aria-label={`Retirer le lot ${i + 1}`}>
                      <Icone n="croix" s={14} w={2} />
                      Retirer
                    </button>
                  ) : null}
                </div>
                <div className="frm-g">
                  <div className="v-field" style={{ "--s": 6, "--sm": 12 } as CSSProperties}>
                    <label htmlFor={`${id}-p${i}`}>
                      Produit<span className="frm-r" aria-hidden> *</span>
                    </label>
                    <input id={`${id}-p${i}`} className="v-input" list={`${id}-produits`} required maxLength={300} placeholder="Nom, dosage, forme" value={l.produit} onChange={(e) => changer(i, "produit", e.target.value)} />
                    {l.produit.trim() ? <span className="v-help">{connu ? "Produit du référentiel : son AMM sera vérifiée." : "Produit hors référentiel : il sera vérifié au contrôle."}</span> : null}
                  </div>
                  <div className="v-field" style={{ "--s": 3, "--sm": 6 } as CSSProperties}>
                    <label htmlFor={`${id}-l${i}`}>
                      N° de lot<span className="frm-r" aria-hidden> *</span>
                    </label>
                    <input id={`${id}-l${i}`} className="v-input" required maxLength={60} value={l.lot} onChange={(e) => changer(i, "lot", e.target.value)} />
                  </div>
                  <div className="v-field" style={{ "--s": 3, "--sm": 6 } as CSSProperties}>
                    <label htmlFor={`${id}-e${i}`}>
                      Péremption<span className="frm-r" aria-hidden> *</span>
                    </label>
                    <input id={`${id}-e${i}`} className="v-input" type="month" required min={jour.slice(0, 7)} value={l.peremption} onChange={(e) => changer(i, "peremption", e.target.value)} />
                  </div>
                  <div className="v-field" style={{ "--s": l.motif === "a_homologuer" ? 4 : 6, "--sm": 12 } as CSSProperties}>
                    <label htmlFor={`${id}-m${i}`}>Motif d&apos;importation</label>
                    <select id={`${id}-m${i}`} className="v-input" value={l.motif} onChange={(e) => changer(i, "motif", e.target.value)}>
                      {MOTIFS_LOT.map((x) => (
                        <option key={x} value={x}>
                          {LIBELLES_MOTIF_LOT[x]}
                        </option>
                      ))}
                    </select>
                  </div>
                  {l.motif === "a_homologuer" ? (
                    <div className="v-field" style={{ "--s": 3, "--sm": 6 } as CSSProperties}>
                      <label htmlFor={`${id}-d${i}`}>
                        Durée de vie (mois)<span className="frm-r" aria-hidden> *</span>
                      </label>
                      <input id={`${id}-d${i}`} className="v-input" type="number" min={1} max={120} required value={l.duree_vie_mois} onChange={(e) => changer(i, "duree_vie_mois", e.target.value)} />
                    </div>
                  ) : null}
                  <div className="v-field" style={{ "--s": l.motif === "a_homologuer" ? 5 : 6, "--sm": l.motif === "a_homologuer" ? 6 : 12 } as CSSProperties}>
                    <label htmlFor={`${id}-q${i}`}>
                      Quantité<span className="frm-r" aria-hidden> *</span>
                    </label>
                    <input id={`${id}-q${i}`} className="v-input" required maxLength={120} placeholder="6 000 boîtes" value={l.quantite} onChange={(e) => changer(i, "quantite", e.target.value)} />
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
        <datalist id={`${id}-produits`}>
          {produits.map((p) => (
            <option key={p.id} value={p.nom} />
          ))}
        </datalist>
        <div style={{ "--s": 12 } as CSSProperties}>
          <button type="button" className="v-btn ghost sm" disabled={lots.length >= LOTS_MAX} onClick={() => setLots((x) => [...x, { ...LOT_VIDE }])}>
            <Icone n="plus" s={14} w={2} />
            Ajouter un lot
          </button>
        </div>
        {champ(
          "observations",
          "Observations",
          <textarea id={`${id}-observations`} name="observations" className="v-input" rows={3} maxLength={2000} placeholder="Facultatif" defaultValue={un(v.observations)} />,
          { span: 12 },
        )}
      </div>
      <div className="frm-a">
        <button type="submit" className="v-btn" disabled={enCours}>
          {enCours ? "Envoi…" : interne ? "Enregistrer la demande" : "Envoyer la demande"}
        </button>
        <Link className="v-btn ghost" href={annuler}>
          Annuler
        </Link>
      </div>
    </form>
  );
}
