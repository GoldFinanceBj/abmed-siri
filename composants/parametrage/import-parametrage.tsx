"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Icone } from "@/composants/icones";
import { formatHorodatage, formatTaille, pluriel } from "@/lib/format";
import type { Bilan, BilanSection, EtatLigne, LigneImport, Section } from "@/modules/parametrage/transfert";

// Import d'un paramétrage : le fichier choisi est analysé aussitôt (aperçu
// rejoué côté serveur puis annulé), chaque section se coche ou se décoche
// (nouvel aperçu), puis l'import se confirme. Le fichier reste dans le
// navigateur entre l'aperçu et l'import.

const ETATS: Record<EtatLigne, { tag: string; un: string; des: string }> = {
  nouveau: { tag: "t-cours", un: "nouveau", des: "nouveaux" },
  modifie: { tag: "t-warn", un: "modifié", des: "modifiés" },
  identique: { tag: "t-neutre", un: "identique", des: "identiques" },
  ignore: { tag: "t-alerte", un: "écarté", des: "écartés" },
};

const compter = (s: BilanSection, e: EtatLigne) => s.lignes.filter((l) => l.etat === e).length;
const changements = (b: Bilan) =>
  b.sections.filter((s) => s.choisie).reduce((n, s) => n + compter(s, "nouveau") + compter(s, "modifie"), 0);

export function ImportParametrage({ pays, fuseau }: { pays: string; fuseau: string }) {
  const router = useRouter();
  const choixRef = useRef<HTMLInputElement>(null);
  const [fichier, setFichier] = useState<File | null>(null);
  const [bilan, setBilan] = useState<Bilan | null>(null);
  const [enCours, setEnCours] = useState<"analyse" | "import" | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [confirmer, setConfirmer] = useState(false);
  const [survol, setSurvol] = useState(false);
  // Choix coché à l'instant, en attendant le nouvel aperçu.
  const [voulu, setVoulu] = useState<Section[] | null>(null);
  // Seule la dernière demande compte (cases cochées en rafale).
  const demande = useRef(0);

  async function envoyer(f: File, choix: Section[] | null, appliquer: boolean) {
    const no = ++demande.current;
    setEnCours(appliquer ? "import" : "analyse");
    setErreur(null);
    const corps = new FormData();
    corps.append("fichier", f);
    if (choix) {
      corps.append("choix", "1");
      for (const s of choix) corps.append("section", s);
    }
    if (appliquer) corps.append("appliquer", "1");
    try {
      const r = await fetch("/api/parametrage/import", { method: "POST", body: corps });
      const j = (await r.json().catch(() => null)) as (Bilan & { message?: string }) | null;
      if (no !== demande.current) return;
      setVoulu(null);
      if (!r.ok || !j?.sections) {
        setErreur(j?.message ?? "L'analyse n'a pas abouti : réessayez dans un instant.");
        if (appliquer) setConfirmer(false);
        return;
      }
      setBilan(j);
      setConfirmer(false);
      if (appliquer) router.refresh();
    } catch {
      if (no !== demande.current) return;
      setVoulu(null);
      setErreur("Le serveur ne répond pas : vérifiez la connexion, puis réessayez.");
    } finally {
      if (no === demande.current) setEnCours(null);
    }
  }

  function choisir(f: File | undefined) {
    if (!f) return;
    setFichier(f);
    setBilan(null);
    setConfirmer(false);
    void envoyer(f, null, false);
  }

  function basculer(s: Section) {
    if (!fichier || !bilan || bilan.applique || enCours === "import") return;
    const avant = voulu ?? bilan.sections.filter((x) => x.choisie).map((x) => x.section);
    const choix = bilan.sections.map((x) => x.section).filter((x) => (x === s ? !avant.includes(x) : avant.includes(x)));
    setVoulu(choix);
    void envoyer(fichier, choix, false);
  }

  const recommencer = () => {
    demande.current++;
    setEnCours(null);
    setVoulu(null);
    setFichier(null);
    setBilan(null);
    setErreur(null);
    setConfirmer(false);
    if (choixRef.current) choixRef.current.value = "";
  };

  const n = bilan ? changements(bilan) : 0;
  const choisies = bilan ? bilan.sections.filter((s) => s.choisie).map((s) => s.section) : [];

  return (
    <div className="trf">
      {!bilan || !bilan.applique ? (
        <div
          className={`v-drop trf-z${survol ? " over" : ""}`}
          onClick={() => !enCours && choixRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setSurvol(true);
          }}
          onDragLeave={() => setSurvol(false)}
          onDrop={(e) => {
            e.preventDefault();
            setSurvol(false);
            if (!enCours) choisir(e.dataTransfer.files[0]);
          }}
          role="button"
          tabIndex={0}
          aria-label="Choisir le fichier du paramétrage"
          onKeyDown={(e) => {
            if ((e.key === "Enter" || e.key === " ") && !enCours) {
              e.preventDefault();
              choixRef.current?.click();
            }
          }}
        >
          <Icone n="depot" s={22} />
          {fichier ? (
            <span>
              <b>{fichier.name}</b> · {formatTaille(fichier.size)}
            </span>
          ) : (
            <span>Glissez ici le fichier exporté, ou cliquez pour le choisir</span>
          )}
          <small className="v-help">Fichier .json téléchargé par « Exporter », 5 Mo au plus</small>
          <input ref={choixRef} type="file" hidden accept=".json,application/json" onChange={(e) => choisir(e.target.files?.[0])} />
        </div>
      ) : null}

      {enCours ? (
        <p className="v-help trf-e" role="status">
          {enCours === "analyse" ? "Analyse du fichier…" : "Import en cours…"}
        </p>
      ) : null}
      {erreur ? (
        <p className="frm-e" role="alert">
          {erreur}
        </p>
      ) : null}

      {bilan ? (
        <>
          {bilan.applique ? (
            <p className="frm-ok" role="status">
              Import inscrit au journal : {pluriel(bilan.sections.reduce((x, s) => x + compter(s, "nouveau"), 0), "élément ajouté", "éléments ajoutés")},{" "}
              {pluriel(bilan.sections.reduce((x, s) => x + compter(s, "modifie"), 0), "mis à jour", "mis à jour")}.
            </p>
          ) : null}
          <div className="trf-f">
            <Icone n="fichier" s={18} />
            <div>
              <b>
                Paramétrage {bilan.fichier.instance ? `de l'instance ${bilan.fichier.instance}` : ""}
                {bilan.fichier.nomPays ? ` (${bilan.fichier.nomPays})` : ` (pays « ${bilan.fichier.pays} »)`}
              </b>
              <small>
                Exporté le {dateExport(bilan.fichier.exporte_le, fuseau)}
                {bilan.fichier.exporte_par ? ` par ${bilan.fichier.exporte_par}` : ""} · empreinte {bilan.fichier.empreinte.slice(0, 12)}…
              </small>
            </div>
            {bilan.fichier.conforme ? (
              <span className="v-tag t-fait">Empreinte vérifiée</span>
            ) : (
              <span className="v-tag t-warn">Modifié depuis l&apos;export</span>
            )}
          </div>
          {!bilan.fichier.conforme ? (
            <p className="v-help trf-w">
              Le contenu ne correspond plus à l&apos;empreinte inscrite à l&apos;export : le fichier a été retouché. Vérifiez sa provenance avant
              d&apos;importer ; chaque élément reste contrôlé.
            </p>
          ) : null}
          {bilan.fichier.pays !== pays && !bilan.applique ? (
            <p className="v-help trf-w">Paramétrage d&apos;un autre pays : les jours fériés ne sont pas cochés d&apos;office.</p>
          ) : null}

          <ul className="trf-s">
            {bilan.sections.map((s) => (
              <SectionImport
                key={s.section}
                s={s}
                coche={voulu ? voulu.includes(s.section) : s.choisie}
                applique={bilan.applique}
                occupe={enCours === "import"}
                basculer={() => basculer(s.section)}
              />
            ))}
          </ul>

          {bilan.bloquant ? (
            <p className="frm-e" role="alert">
              {bilan.bloquant}
            </p>
          ) : null}

          {bilan.applique ? (
            <div className="trf-a">
              <button type="button" className="v-btn ghost" onClick={recommencer}>
                Importer un autre fichier
              </button>
            </div>
          ) : confirmer ? (
            <div className="trf-c" role="group" aria-label="Confirmer l'import">
              <p>
                Importer {pluriel(n, "changement", "changements")} dans {pluriel(choisies.length, "section", "sections")} ? Les versions en
                vigueur des circuits et des modèles changent pour les nouveaux dossiers ; les dossiers en cours gardent les leurs. L&apos;import est
                inscrit au journal.
              </p>
              <div className="trf-a">
                <button type="button" className="v-btn" disabled={!!enCours} onClick={() => fichier && void envoyer(fichier, choisies, true)}>
                  Confirmer l&apos;import
                </button>
                <button type="button" className="v-btn ghost" disabled={!!enCours} onClick={() => setConfirmer(false)}>
                  Annuler
                </button>
              </div>
            </div>
          ) : (
            <div className="trf-a">
              <button type="button" className="v-btn" disabled={!!enCours || !n || !!bilan.bloquant} onClick={() => setConfirmer(true)}>
                {n ? `Importer ${pluriel(n, "changement", "changements")}` : "Rien à importer"}
              </button>
              <button type="button" className="v-btn ghost" disabled={!!enCours} onClick={recommencer}>
                Choisir un autre fichier
              </button>
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}

function dateExport(iso: string, fuseau: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return formatHorodatage(d, fuseau);
}

function SectionImport({
  s,
  coche,
  applique,
  occupe,
  basculer,
}: {
  s: BilanSection;
  coche: boolean;
  applique: boolean;
  occupe: boolean;
  basculer: () => void;
}) {
  const aVoir = s.lignes.filter((l) => l.etat !== "identique" || l.notes.length);
  const id = `trf-${s.section}`;
  return (
    <li className={s.choisie ? "" : "off"}>
      <div className="trf-h">
        <label htmlFor={id}>
          <input
            id={id}
            type="checkbox"
            checked={coche}
            disabled={!s.permise || applique || occupe}
            onChange={basculer}
          />
          <b>{s.libelle}</b>
        </label>
        <span className="trf-n">
          {!s.permise ? (
            <span className="v-help">Réservé à qui paramètre cette partie · {pluriel(s.total, "élément", "éléments")}</span>
          ) : !s.choisie ? (
            <span className="v-help">Non importée · {pluriel(s.total, "élément", "éléments")} dans le fichier</span>
          ) : (
            (["nouveau", "modifie", "identique", "ignore"] as EtatLigne[]).map((e) => {
              const k = compter(s, e);
              return k ? (
                <span key={e} className={`v-tag ${ETATS[e].tag}`}>
                  {k} {k > 1 ? ETATS[e].des : ETATS[e].un}
                </span>
              ) : null;
            })
          )}
        </span>
      </div>
      {s.choisie && s.gardes ? (
        <small className="v-help trf-g">
          {pluriel(s.gardes, "élément de cette base absent du fichier, gardé tel quel", "éléments de cette base absents du fichier, gardés tels quels")}.
        </small>
      ) : null}
      {s.choisie && aVoir.length ? (
        <details className="trf-d" open={aVoir.length <= 6 && !applique}>
          <summary>{aVoir.length > 1 ? `Voir les ${aVoir.length} éléments qui changent ou demandent attention` : "Voir l'élément"}</summary>
          <ul>
            {aVoir.map((l) => (
              <Ligne key={l.cle} l={l} />
            ))}
          </ul>
        </details>
      ) : null}
    </li>
  );
}

function Ligne({ l }: { l: LigneImport }) {
  return (
    <li>
      <span className={`v-tag ${ETATS[l.etat].tag}`}>{ETATS[l.etat].un}</span>
      <span>
        <b>{l.libelle}</b>
        {l.details.length ? <small>{l.details.join(" · ")}</small> : null}
        {l.notes.map((n) => (
          <small key={n} className="trf-o">
            {n}
          </small>
        ))}
      </span>
    </li>
  );
}
