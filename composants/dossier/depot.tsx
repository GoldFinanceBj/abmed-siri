"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type DragEvent } from "react";
import { Icone } from "@/composants/icones";

// Dépôt d'un fichier sur un dossier, par morceaux de 4 Mio envoyés à SIRI,
// chacun avec son empreinte SHA-256. Après une coupure (réseau, page
// fermée), il suffit de choisir à nouveau le même fichier : l'envoi reprend
// là où il s'était arrêté (identifiant gardé dans ce navigateur, 48 h).

const ESSAIS = 5;
const attendre = (ms: number) => new Promise((r) => setTimeout(r, ms));

class Refus extends Error {}

async function lireErreur(r: Response): Promise<string> {
  const j = (await r.json().catch(() => null)) as { message?: string } | null;
  return j?.message ?? "Le serveur n'a pas pu enregistrer le fichier : réessayez.";
}

async function empreinte(o: Uint8Array): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", o as Uint8Array<ArrayBuffer>));
  return Array.from(h, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Une requête, refaite après une coupure ou une erreur passagère ; un refus du serveur s'arrête aussitôt. */
async function avecReprise(faire: () => Promise<Response>): Promise<Response> {
  for (let k = 1; ; k++) {
    let r: Response | null = null;
    try {
      r = await faire();
    } catch {
      // coupure réseau : on réessaie
    }
    if (r && (r.ok || (r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429))) return r;
    if (k >= ESSAIS) {
      throw new Refus(r ? await lireErreur(r) : "La connexion a été coupée : vérifiez le réseau, puis choisissez à nouveau le fichier pour reprendre.");
    }
    await attendre(Math.min(8000, 600 * 2 ** k));
  }
}

type Etat = { id: string; nbMorceaux: number; tailleMorceau: number; recus: number[]; statut: string };

function taille(octets: number): string {
  if (octets < 1024 * 1024) return `${Math.max(1, Math.round(octets / 1024))} Ko`;
  if (octets < 1024 ** 3) return `${(octets / 1024 ** 2).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} Mo`;
  return `${(octets / 1024 ** 3).toLocaleString("fr-FR", { maximumFractionDigits: 2 })} Go`;
}

const sansExtension = (nom: string) => nom.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();

export function DepotPiece({
  objet = "dossier",
  numero,
  pieceId,
  agent,
  intitule,
  libelleFixe,
  partie = "le demandeur",
}: {
  /** Ce à quoi la pièce se rattache : un dossier, un rapport périodique (PSUR), un indicateur GBT. */
  objet?: "dossier" | "rapport_periodique" | "indicateur_gbt" | "analyse_laboratoire";
  /** Côté usager, nommé dans le choix de visibilité ; null : pièce interne à l'agence, sans choix. */
  partie?: string | null;
  numero: string;
  /** Nouvelle version d'une pièce existante ; absent : nouvelle pièce. */
  pieceId?: string;
  agent: boolean;
  /** Intitulé de la pièce complétée (nouvelle version). */
  intitule?: string;
  /** Nouvelle pièce à l'intitulé imposé (pièce attendue d'une demande) : pas de saisie. */
  libelleFixe?: string;
}) {
  const router = useRouter();
  const choix = useRef<HTMLInputElement>(null);
  const [ouvert, setOuvert] = useState(false);
  const [fichier, setFichier] = useState<File | null>(null);
  const [libelle, setLibelle] = useState("");
  const [visibilite, setVisibilite] = useState<"interne" | "dossier">("interne");
  const [survol, setSurvol] = useState(false);
  const [avance, setAvance] = useState<{ fait: number; total: number; repris: boolean } | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [fini, setFini] = useState<string | null>(null);
  const enCours = avance !== null;

  const prendre = (f: File | undefined) => {
    if (!f) return;
    setFichier(f);
    setErreur(null);
    setFini(null);
    if (!pieceId && !libelleFixe && !libelle) setLibelle(sansExtension(f.name).slice(0, 300));
  };

  async function envoyer() {
    if (!fichier) return;
    setErreur(null);
    const cle = `siri-envoi:${numero}:${pieceId ?? libelleFixe ?? "nouvelle"}:${fichier.name}:${fichier.size}:${fichier.lastModified}`;
    let local: string | null = null;
    try {
      local = localStorage.getItem(cle);
    } catch {
      // stockage du navigateur indisponible : pas de reprise, l'envoi marche quand même
    }
    try {
      setAvance({ fait: 0, total: fichier.size, repris: false });
      let etat: Etat | null = null;
      if (local) {
        const r = await fetch(`/api/envois/${local}`, { cache: "no-store" }).catch(() => null);
        if (r?.ok) {
          const e = (await r.json()) as Etat;
          if (e.statut === "en_cours") etat = e;
        }
      }
      if (!etat) {
        const r = await avecReprise(() =>
          fetch("/api/envois", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              objet,
              numero,
              pieceId,
              libelle: pieceId ? undefined : (libelleFixe ?? libelle),
              // Une pièce attendue d'une demande est partagée avec le demandeur.
              visibilite: !pieceId && agent ? (partie === null ? "interne" : libelleFixe ? "dossier" : visibilite) : undefined,
              nom: fichier.name,
              taille: fichier.size,
            }),
          }),
        );
        if (!r.ok) throw new Refus(await lireErreur(r));
        etat = (await r.json()) as Etat;
        try {
          localStorage.setItem(cle, etat.id);
        } catch {
          // idem
        }
      }
      const recus = new Set(etat.recus);
      const tailleDe = (n: number) => Math.min(etat.tailleMorceau, fichier.size - n * etat.tailleMorceau);
      let fait = [...recus].reduce((s, n) => s + tailleDe(n), 0);
      setAvance({ fait, total: fichier.size, repris: recus.size > 0 });
      for (let n = 0; n < etat.nbMorceaux; n++) {
        if (recus.has(n)) continue;
        const debut = n * etat.tailleMorceau;
        const morceau = new Uint8Array(await fichier.slice(debut, debut + tailleDe(n)).arrayBuffer());
        const sha = await empreinte(morceau);
        const r = await avecReprise(() =>
          fetch(`/api/envois/${etat.id}/morceaux/${n}`, {
            method: "PUT",
            headers: { "content-type": "application/octet-stream", "x-sha256": sha },
            body: morceau as Uint8Array<ArrayBuffer>,
          }),
        );
        if (!r.ok) throw new Refus(await lireErreur(r));
        fait += morceau.length;
        setAvance((a) => (a ? { ...a, fait } : a));
      }
      const r = await avecReprise(() => fetch(`/api/envois/${etat.id}/fin`, { method: "POST" }));
      if (!r.ok) throw new Refus(await lireErreur(r));
      try {
        localStorage.removeItem(cle);
      } catch {
        // idem
      }
      setFini(`« ${fichier.name} » est déposé. L'antivirus l'analyse : il sera téléchargeable dans un instant.`);
      setFichier(null);
      setLibelle("");
      setOuvert(false);
      router.refresh();
    } catch (e) {
      setErreur(e instanceof Refus ? e.message : "L'envoi s'est interrompu : choisissez à nouveau le fichier pour le reprendre.");
    } finally {
      setAvance(null);
    }
  }

  const deposer = (e: DragEvent) => {
    e.preventDefault();
    setSurvol(false);
    if (!enCours) prendre(e.dataTransfer.files[0]);
  };

  if (!ouvert) {
    return (
      <div className="dp">
        <button type="button" className={pieceId || libelleFixe ? "v-btn ghost sm" : "v-btn"} onClick={() => setOuvert(true)}>
          <Icone n={pieceId ? "rafraichir" : libelleFixe ? "depot" : "plus"} s={16} w={2} />
          {pieceId ? "Nouvelle version" : libelleFixe ? "Déposer" : "Déposer une pièce"}
        </button>
        {fini ? <p className="bd-msg ok" role="status">{fini}</p> : null}
      </div>
    );
  }

  const pct = avance ? Math.floor((avance.fait / avance.total) * 100) : 0;
  return (
    <form
      className="dp dp-f"
      onSubmit={(e) => {
        e.preventDefault();
        void envoyer();
      }}
    >
      {pieceId ? <div className="dp-t">Nouvelle version de « {intitule} »</div> : libelleFixe ? <div className="dp-t">{libelleFixe}</div> : null}
      <div
        className={`v-drop dp-z${survol ? " over" : ""}`}
        onClick={() => !enCours && choix.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setSurvol(true);
        }}
        onDragLeave={() => setSurvol(false)}
        onDrop={deposer}
        role="button"
        tabIndex={0}
        aria-label="Choisir un fichier"
        onKeyDown={(e) => {
          if ((e.key === "Enter" || e.key === " ") && !enCours) {
            e.preventDefault();
            choix.current?.click();
          }
        }}
      >
        <Icone n="depot" s={22} />
        {fichier ? (
          <span>
            <b>{fichier.name}</b> · {taille(fichier.size)}
          </span>
        ) : (
          <span>Glissez le fichier ici, ou cliquez pour le choisir</span>
        )}
        <small className="v-help">PDF, Word, Excel, PowerPoint, OpenDocument, image, XML, CSV ou ZIP · 1 Go au plus</small>
        <input
          ref={choix}
          type="file"
          hidden
          accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.odt,.ods,.zip,.jpg,.jpeg,.png,.tif,.tiff,.xml,.csv,.txt"
          onChange={(e) => {
            prendre(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
      </div>
      {!pieceId && !libelleFixe ? (
        <label className="bd-motif">
          <span>Intitulé de la pièce</span>
          <input
            className="v-input"
            value={libelle}
            onChange={(e) => setLibelle(e.target.value)}
            minLength={2}
            maxLength={300}
            required
            disabled={enCours}
            placeholder="Ex. : Résumé des caractéristiques du produit"
          />
        </label>
      ) : null}
      {!pieceId && !libelleFixe && agent && partie !== null ? (
        <fieldset className="dp-v" disabled={enCours}>
          <legend>Qui la voit</legend>
          <label>
            <input type="radio" name="visibilite" checked={visibilite === "interne"} onChange={() => setVisibilite("interne")} />
            Agence seulement
          </label>
          <label>
            <input type="radio" name="visibilite" checked={visibilite === "dossier"} onChange={() => setVisibilite("dossier")} />
            Partagée avec {partie}
          </label>
        </fieldset>
      ) : null}
      {avance ? (
        <div className="dp-p" role="status" aria-live="polite">
          <div className="v-bar">
            <i style={{ width: `${pct}%` }} />
          </div>
          <span className="v-help">
            {avance.repris ? "Reprise de l'envoi · " : ""}
            {taille(avance.fait)} sur {taille(avance.total)} ({pct} %)
          </span>
        </div>
      ) : null}
      {erreur ? <p className="bd-msg ko" role="alert">{erreur}</p> : null}
      <div className="bd-btn">
        <button type="submit" className="v-btn" disabled={!fichier || enCours}>
          <Icone n="envoi" s={16} w={2} />
          {enCours ? "Envoi…" : erreur ? "Reprendre l'envoi" : "Déposer"}
        </button>
        <button
          type="button"
          className="v-btn ghost"
          disabled={enCours}
          onClick={() => {
            setOuvert(false);
            setFichier(null);
            setErreur(null);
          }}
        >
          Annuler
        </button>
      </div>
    </form>
  );
}
