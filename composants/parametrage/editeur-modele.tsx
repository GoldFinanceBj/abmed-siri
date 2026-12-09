"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useLayoutEffect, useRef, useState, useTransition } from "react";
import type { Apercu } from "@/modules/parametrage/modeles";
import type { EtatForm } from "@/lib/etat-form";

// Éditeur d'un modèle de document : le texte (HTML simple, champs entre
// doubles accolades), les champs à insérer, et l'aperçu A4 rempli avec un
// dossier fictif, recalculé par le serveur à chaque pause de la frappe.
// L'aperçu est un cadre isolé sans script (sandbox) : rien de ce qu'on tape
// ne s'exécute dans la page.

export type FamilleChamps = { libelle: string; champs: { cle: string; libelle: string }[] };

const A4 = 794; // 210 mm à 96 ppp

/** Morceaux de mise en forme insérés à l'emplacement du curseur (`¦` : où placer le texte sélectionné). */
const MORCEAUX: [libelle: string, avant: string, apres: string][] = [
  ["Titre", "<h1>", "</h1>"],
  ["Intertitre", "<h2>", "</h2>"],
  ["Paragraphe", "<p>", "</p>"],
  ["Gras", "<b>", "</b>"],
  ["Tableau", "<table>\n  <tr><th>Libellé</th><td>", "</td></tr>\n  <tr><th>Libellé</th><td></td></tr>\n</table>"],
  ["Signature", '<p style="margin-top:14mm;text-align:right">', "Le Directeur général</p>"],
  ["Saut de page", '<div style="break-after:page"></div>\n', ""],
];

export function EditeurModele({
  code,
  titre,
  numero,
  initial,
  depuis,
  familles,
  enregistrer,
  apercu,
}: {
  code: string;
  titre: string;
  /** Dernière version enregistrée : la suivante porte numero + 1. */
  numero: number;
  initial: string;
  /** Version dont on est reparti, si ce n'est pas la dernière. */
  depuis: number | null;
  familles: FamilleChamps[];
  enregistrer: (etat: EtatForm, fd: FormData) => Promise<EtatForm>;
  apercu: (titre: string, gabarit: string) => Promise<Apercu>;
}) {
  const [texte, setTexte] = useState(initial);
  const [rendu, setRendu] = useState<Apercu | null>(null);
  const [calcul, lancer] = useTransition();
  const [etat, agir, enCours] = useActionState(enregistrer, { n: 0 });
  const zone = useRef<HTMLTextAreaElement>(null);
  const router = useRouter();
  const modifie = texte !== initial || depuis !== null;

  // Aperçu : 450 ms après la dernière frappe.
  useEffect(() => {
    const t = setTimeout(() => {
      lancer(async () => {
        const r = await apercu(titre, texte);
        setRendu((avant) => (r.html ? r : { ...r, html: avant?.html ?? null }));
      });
    }, 450);
    return () => clearTimeout(t);
  }, [texte, titre, apercu]);

  // Quitter la page avec des modifications non enregistrées : le navigateur demande confirmation.
  useEffect(() => {
    if (!modifie) return;
    const f = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", f);
    return () => window.removeEventListener("beforeunload", f);
  }, [modifie]);

  // Curseur à replacer une fois le nouveau texte affiché (avant que l'agent ne tape la suite).
  const curseur = useRef<number | null>(null);
  useLayoutEffect(() => {
    const z = zone.current;
    if (z && curseur.current !== null) {
      z.focus();
      z.setSelectionRange(curseur.current, curseur.current);
      curseur.current = null;
    }
  }, [texte]);

  /** Insère au curseur ; une sélection est entourée (Gras, Titre…). */
  const inserer = (avant: string, apres = "") => {
    const z = zone.current;
    const debut = z?.selectionStart ?? texte.length;
    const fin = z?.selectionEnd ?? texte.length;
    curseur.current = debut + avant.length + (fin - debut);
    setTexte(texte.slice(0, debut) + avant + texte.slice(debut, fin) + apres + texte.slice(fin));
  };
  // Les boutons d'insertion ne prennent pas le focus : le texte garde son curseur et sa sélection.
  const garderFocus = (e: React.MouseEvent) => e.preventDefault();

  const erreurs = rendu?.erreurs ?? [];
  return (
    <div className="mdl-p">
      <section className="v-card mdl-ed" aria-label="Texte du modèle">
        <div className="mdl-bar" role="toolbar" aria-label="Mise en forme">
          {MORCEAUX.map(([l, a, b]) => (
            <button key={l} type="button" className="chip" onMouseDown={garderFocus} onClick={() => inserer(a, b)}>
              {l}
            </button>
          ))}
        </div>
        <textarea
          id="mdl-texte"
          aria-label="Texte du modèle"
          ref={zone}
          className="v-input mdl-texte"
          value={texte}
          onChange={(e) => setTexte(e.target.value)}
          spellCheck
          rows={20}
          aria-invalid={erreurs.length > 0 || undefined}
          aria-describedby="mdl-etat"
        />
        <div id="mdl-etat" className="mdl-etat" aria-live="polite">
          {erreurs.length ? (
            <ul className="cir-l crit">
              {erreurs.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          ) : modifie ? (
            <span className="v-help">
              {depuis !== null ? `Repris de la version ${depuis}. ` : ""}Modifications non enregistrées.
            </span>
          ) : (
            <span className="v-help">Identique à la version {numero}.</span>
          )}
        </div>
        <form action={agir} className="mdl-act">
          <input type="hidden" name="modele" value={code} />
          <input type="hidden" name="numero" value={numero} />
          <input type="hidden" name="gabarit" value={texte} />
          {etat.erreur ? (
            <p className="frm-e" role="alert">
              {etat.erreur}
            </p>
          ) : null}
          <button type="submit" className="v-btn" disabled={!modifie || erreurs.length > 0 || enCours}>
            {enCours ? "Enregistrement…" : `Enregistrer la version ${numero + 1}`}
          </button>
          {modifie ? (
            <button
              type="button"
              className="v-btn ghost"
              onClick={() => (depuis !== null ? router.push(`/parametrage/modeles/${encodeURIComponent(code)}`) : setTexte(initial))}
            >
              Annuler les modifications
            </button>
          ) : null}
        </form>
        <details className="mdl-ch" open>
          <summary>Champs repris du dossier</summary>
          <p className="v-help">Un clic insère le champ à l&apos;emplacement du curseur ; il sera rempli avec les données du dossier.</p>
          {familles.map((f) => (
            <div className="mdl-fam" key={f.libelle}>
              <small>{f.libelle}</small>
              <div className="chips">
                {f.champs.map((c) => (
                  <button
                    key={c.cle}
                    type="button"
                    className="chip"
                    title={`{{${c.cle}}}`}
                    onMouseDown={garderFocus}
                    onClick={() => inserer(`{{${c.cle}}}`)}
                  >
                    {c.libelle}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </details>
      </section>
      <section className="mdl-ap" aria-label="Aperçu avec un dossier fictif">
        <div className="mdl-aph">
          <b>Aperçu</b>
          <span className="v-help">{calcul ? "Mise à jour…" : "Dossier fictif · la mise en page exacte est dans le PDF d'essai"}</span>
        </div>
        <Feuille html={rendu?.html ?? null} terne={erreurs.length > 0} />
      </section>
    </div>
  );
}

/** Page A4 réduite à la largeur disponible ; la hauteur suit le contenu. */
function Feuille({ html, terne }: { html: string | null; terne: boolean }) {
  const boite = useRef<HTMLDivElement>(null);
  const cadre = useRef<HTMLIFrameElement>(null);
  const [k, setK] = useState(0.6);
  const [h, setH] = useState(1123);

  useLayoutEffect(() => {
    const b = boite.current;
    if (!b) return;
    const o = new ResizeObserver(([e]) => setK(Math.min(1, (e?.contentRect.width ?? A4) / A4)));
    o.observe(b);
    return () => o.disconnect();
  }, []);

  const mesurer = () => {
    // Même origine (sandbox sans script) : la page parente peut lire la hauteur, le cadre ne peut rien exécuter.
    const d = cadre.current?.contentDocument;
    if (d) setH(Math.max(1123, d.documentElement.scrollHeight));
  };

  return (
    <div ref={boite} className={`mdl-feuille${terne ? " terne" : ""}`} style={{ height: html ? h * k : 240 }}>
      {html ? (
        <iframe
          ref={cadre}
          title="Aperçu du document"
          sandbox="allow-same-origin"
          srcDoc={html}
          onLoad={mesurer}
          style={{ width: A4, height: h, transform: `scale(${k})` }}
        />
      ) : (
        <span className="v-help">Préparation de l&apos;aperçu…</span>
      )}
    </div>
  );
}
