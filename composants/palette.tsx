"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Icone, type NomIcone } from "@/composants/icones";

// Recherche globale (maquette validée : bouton « cherche » de la barre du haut,
// palette au centre). Ctrl K ou ⌘ K l'ouvre de partout, « / » aussi hors d'un
// champ. Les écrans du menu se filtrent sur place ; dossiers, référentiels et
// comptes viennent de /api/recherche, selon les droits relus côté serveur.
// Sans JavaScript, le bouton reste un lien vers la page de recherche.

export type Ecran = { href: string; libelle: string; groupe: string; icone: NomIcone };

type Resultat = { titre: string; detail: string | null; href: string };
type Groupe = { type: string; libelle: string; resultats: Resultat[]; plus: boolean; tous: string | null };
type Ligne = { cle: string; icone: NomIcone; titre: string; detail: string | null; href: string; groupe: string };

const ICONES: Record<string, NomIcone> = {
  dossier: "dossiers",
  produit: "produits",
  etablissement: "etab",
  organisation: "equipe",
  compte: "utilisateur",
};
const MIN = 2;
const rien = () => () => {};
const plat = (t: string) => t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export function Palette({ ecrans }: { ecrans: Ecran[] }) {
  const router = useRouter();
  const chemin = usePathname();
  const [ouverteSur, setOuverteSur] = useState<string | null>(null);
  const ouverte = ouverteSur === chemin;
  const [q, setQ] = useState("");
  const [trouve, setTrouve] = useState<{ q: string; groupes: Groupe[] } | null>(null);
  const [panne, setPanne] = useState(false);
  const [sel, setSel] = useState(0);
  const bouton = useRef<HTMLAnchorElement>(null);
  const champ = useRef<HTMLInputElement>(null);
  const liste = useRef<HTMLDivElement>(null);

  const ouvrir = () => {
    setQ("");
    setTrouve(null);
    setSel(0);
    setOuverteSur(chemin);
  };
  const fermer = () => {
    setOuverteSur(null);
    bouton.current?.focus();
  };

  // Le serveur ne connaît pas le clavier : « Ctrl K » d'abord, « ⌘ K » sur Mac après l'hydratation.
  const mac = useSyncExternalStore(
    rien,
    () => /Mac|iPhone|iPad/.test(navigator.platform),
    () => false,
  );

  // Raccourcis globaux.
  useEffect(() => {
    const touche = (e: KeyboardEvent) => {
      const cible = e.target as HTMLElement | null;
      const saisie = !!cible && (cible.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(cible.tagName));
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (ouverte) fermer();
        else ouvrir();
      } else if (e.key === "/" && !saisie && !ouverte) {
        e.preventDefault();
        ouvrir();
      }
    };
    document.addEventListener("keydown", touche);
    return () => document.removeEventListener("keydown", touche);
  });

  useEffect(() => {
    if (ouverte) champ.current?.focus();
  }, [ouverte]);

  // Interrogation du serveur, 180 ms après la dernière frappe.
  const texte = q.trim();
  useEffect(() => {
    if (!ouverte || texte.length < MIN) return;
    const arret = new AbortController();
    const t = setTimeout(async () => {
      try {
        const r = await fetch(`/api/recherche?q=${encodeURIComponent(texte)}`, { signal: arret.signal, cache: "no-store" });
        if (!r.ok) throw new Error(String(r.status));
        setTrouve((await r.json()) as { q: string; groupes: Groupe[] });
        setPanne(false);
      } catch (e) {
        if (!arret.signal.aborted) setPanne(true);
        void e;
      }
    }, 180);
    return () => {
      clearTimeout(t);
      arret.abort();
    };
  }, [texte, ouverte]);

  const lignes: Ligne[] = useMemo(() => {
    const p = plat(texte);
    const vus = ecrans
      .filter((e) => !p || plat(`${e.libelle} ${e.groupe}`).includes(p))
      .slice(0, p ? 4 : 8)
      .map((e) => ({ cle: `e:${e.href}`, icone: e.icone, titre: e.libelle, detail: e.groupe, href: e.href, groupe: p ? "Écrans" : "Aller à" }));
    const donnees =
      trouve && trouve.q === texte && texte.length >= MIN
        ? trouve.groupes.flatMap((g) => [
            ...g.resultats.map((r, i) => ({ cle: `${g.type}:${i}:${r.href}`, icone: ICONES[g.type] ?? "recherche", ...r, groupe: g.libelle })),
            ...(g.plus && g.tous
              ? [{ cle: `${g.type}:tous`, icone: "suite" as NomIcone, titre: `Tous les ${g.libelle.toLowerCase()} pour « ${texte} »`, detail: null, href: g.tous, groupe: g.libelle }]
              : []),
          ])
        : [];
    const tout =
      texte.length >= MIN
        ? [{ cle: "tout", icone: "recherche" as NomIcone, titre: `Tous les résultats pour « ${texte} »`, detail: null, href: `/recherche?q=${encodeURIComponent(texte)}`, groupe: "" }]
        : [];
    return [...donnees, ...vus, ...tout];
  }, [ecrans, texte, trouve]);

  const enCours = texte.length >= MIN && (!trouve || trouve.q !== texte) && !panne;
  const courant = Math.min(sel, Math.max(lignes.length - 1, 0));

  useEffect(() => {
    liste.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [courant]);

  const aller = (href: string) => {
    setOuverteSur(null);
    router.push(href);
  };

  const clavier = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      fermer();
    } else if (e.key === "Tab") {
      // Le choix se fait aux flèches : le focus reste dans le champ.
      e.preventDefault();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setSel(lignes.length ? (courant + 1) % lignes.length : 0);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSel(lignes.length ? (courant - 1 + lignes.length) % lignes.length : 0);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const l = lignes[courant];
      if (l) aller(l.href);
    }
  };

  return (
    <>
      <a
        ref={bouton}
        href="/recherche"
        className="cherche"
        aria-haspopup="dialog"
        aria-expanded={ouverte}
        aria-label="Rechercher"
        onClick={(e) => {
          e.preventDefault();
          ouvrir();
        }}
      >
        <Icone n="recherche" s={17} />
        <span>Rechercher un dossier, un produit…</span>
        <kbd>{mac ? "⌘ K" : "Ctrl K"}</kbd>
      </a>
      {ouverte ? (
        <>
          <div className="voile" onClick={fermer} />
          <div className="palette" role="dialog" aria-modal="true" aria-label="Recherche" onKeyDown={clavier}>
            <div className="pa-i">
              <Icone n="recherche" s={19} />
              <input
                ref={champ}
                type="search"
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  setSel(0);
                }}
                placeholder="Numéro de dossier, produit, DCI, AMM, établissement, agent…"
                aria-label="Rechercher"
                aria-controls="pa-res"
                aria-activedescendant={lignes[courant] ? `pa-${courant}` : undefined}
                autoComplete="off"
                spellCheck={false}
                maxLength={80}
              />
              <kbd>Échap</kbd>
            </div>
            <div className="res" id="pa-res" role="listbox" aria-label="Résultats" ref={liste}>
              {lignes.map((l, i) => {
                const entete = l.groupe && (i === 0 || lignes[i - 1]!.groupe !== l.groupe) ? l.groupe : null;
                return (
                  <div key={l.cle} role="presentation">
                    {entete ? <div className="pa-g" role="presentation">{entete}</div> : null}
                    <button
                      type="button"
                      id={`pa-${i}`}
                      role="option"
                      aria-selected={i === courant}
                      className={i === courant ? "sel" : undefined}
                      tabIndex={-1}
                      onMouseMove={() => i !== courant && setSel(i)}
                      onClick={() => aller(l.href)}
                    >
                      <span className="pa-ic">
                        <Icone n={l.icone} s={16} />
                      </span>
                      <span className="pa-t">{l.titre}</span>
                      {l.detail ? <span className="v-help">{l.detail}</span> : <span />}
                    </button>
                  </div>
                );
              })}
              <p className="pa-e" role="status">
                {texte.length < MIN
                  ? "Tapez au moins deux lettres : accents et majuscules n'ont pas d'importance."
                  : panne
                    ? "La recherche n'a pas abouti : vérifiez la connexion, puis réessayez."
                    : enCours
                      ? "Recherche…"
                      : trouve?.groupes.length
                        ? "↑ ↓ pour choisir, Entrée pour ouvrir."
                        : lignes.some((l) => l.cle.startsWith("e:"))
                          ? "Aucun dossier ni fiche : seul l'écran ci-dessus correspond."
                          : `Aucun dossier ni fiche ne correspond à « ${texte} ».`}
              </p>
            </div>
          </div>
        </>
      ) : null}
    </>
  );
}
