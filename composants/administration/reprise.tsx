"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Icone } from "@/composants/icones";
import { formatTaille, pluriel } from "@/lib/format";
import { CIBLE_RECONCILIATION, NATURES, SORTS, type Nature, type Sort } from "@/modules/reprise/regles";
import type { Apercu, BilanReprise } from "@/modules/reprise/reprise";

// Reprise d'un fichier du stock : le fichier choisi est analysé aussitôt
// (rien n'est écrit), les anomalies s'affichent ligne par ligne, puis la
// reprise se confirme. Le fichier reste dans le navigateur entre l'analyse et
// la reprise ; le serveur refait l'analyse au moment de reprendre.

const TEINTES: Record<Sort, string> = { reprise: "t-cours", deja: "t-neutre", ecartee: "t-alerte" };
const pct = (x: number) => `${Math.round(x * 1000) / 10} %`.replace(".", ",");

export function RepriseDonnees() {
  const router = useRouter();
  const choixRef = useRef<HTMLInputElement>(null);
  const [nature, setNature] = useState<Nature>("amm");
  const [fichier, setFichier] = useState<File | null>(null);
  const [apercu, setApercu] = useState<Apercu | null>(null);
  const [bilan, setBilan] = useState<BilanReprise | null>(null);
  const [enCours, setEnCours] = useState<"analyse" | "reprise" | "rapport" | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [confirmer, setConfirmer] = useState(false);
  const [survol, setSurvol] = useState(false);
  // Seule la dernière demande compte (nature changée pendant l'analyse).
  const demande = useRef(0);

  function corps(f: File, n: Nature, extra: Record<string, string> = {}) {
    const fd = new FormData();
    fd.append("nature", n);
    fd.append("fichier", f);
    for (const [k, v] of Object.entries(extra)) fd.append(k, v);
    return fd;
  }

  async function analyser(f: File, n: Nature) {
    const no = ++demande.current;
    setEnCours("analyse");
    setErreur(null);
    setApercu(null);
    setConfirmer(false);
    try {
      const r = await fetch("/api/reprise", { method: "POST", body: corps(f, n) });
      const j = (await r.json().catch(() => null)) as (Apercu & { message?: string }) | null;
      if (no !== demande.current) return;
      if (!r.ok || !j?.decompte) setErreur(j?.message ?? "L'analyse n'a pas abouti : réessayez dans un instant.");
      else setApercu(j);
    } catch {
      if (no === demande.current) setErreur("Le serveur ne répond pas : vérifiez la connexion, puis réessayez.");
    } finally {
      if (no === demande.current) setEnCours(null);
    }
  }

  async function reprendre() {
    if (!fichier) return;
    const no = ++demande.current;
    setEnCours("reprise");
    setErreur(null);
    try {
      const r = await fetch("/api/reprise", { method: "POST", body: corps(fichier, nature, { appliquer: "1" }) });
      const j = (await r.json().catch(() => null)) as (BilanReprise & { message?: string }) | null;
      if (no !== demande.current) return;
      setConfirmer(false);
      if (!r.ok || !j?.lotId) {
        setErreur(j?.message ?? "La reprise n'a pas abouti : rien n'a été écrit, réessayez dans un instant.");
        return;
      }
      setBilan(j);
      router.refresh();
    } catch {
      if (no === demande.current) setErreur("Le serveur ne répond pas : vérifiez dans la liste des reprises si celle-ci est inscrite avant de recommencer.");
    } finally {
      if (no === demande.current) setEnCours(null);
    }
  }

  async function telechargerAnalyse() {
    if (!fichier) return;
    setEnCours("rapport");
    setErreur(null);
    try {
      const r = await fetch("/api/reprise", { method: "POST", body: corps(fichier, nature, { rapport: "1" }) });
      if (!r.ok) {
        const j = (await r.json().catch(() => null)) as { message?: string } | null;
        setErreur(j?.message ?? "Le rapport n'a pas pu être produit : réessayez dans un instant.");
        return;
      }
      const nom = /filename="([^"]+)"/.exec(r.headers.get("content-disposition") ?? "")?.[1] ?? "analyse-reprise.csv";
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = nom;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch {
      setErreur("Le serveur ne répond pas : vérifiez la connexion, puis réessayez.");
    } finally {
      setEnCours(null);
    }
  }

  function choisir(f: File | undefined) {
    if (!f) return;
    setFichier(f);
    setBilan(null);
    void analyser(f, nature);
  }

  function changerNature(n: Nature) {
    if (n === nature || enCours === "reprise") return;
    setNature(n);
    setBilan(null);
    if (fichier) void analyser(fichier, n);
  }

  const recommencer = () => {
    demande.current++;
    setEnCours(null);
    setFichier(null);
    setApercu(null);
    setBilan(null);
    setErreur(null);
    setConfirmer(false);
    if (choixRef.current) choixRef.current.value = "";
  };

  const d = apercu?.decompte;
  const aReprendre = d ? d.reprise : 0;

  return (
    <div className="trf rp">
      <div className="rp-b">
        <div className="chips" role="group" aria-label="Contenu du fichier">
          {(Object.keys(NATURES) as Nature[]).map((n) => (
            <button key={n} type="button" className="chip" aria-pressed={nature === n} disabled={enCours === "reprise"} onClick={() => changerNature(n)}>
              {NATURES[n]}
            </button>
          ))}
        </div>
        <a className="v-btn sm ghost" href={`/administration/reprise/modele?nature=${nature}`}>
          <Icone n="telecharger" s={16} /> Modèle de fichier
        </a>
      </div>

      {bilan ? null : (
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
          aria-label="Choisir le fichier du stock"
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
            <span>Glissez ici le fichier du stock, ou cliquez pour le choisir</span>
          )}
          <small className="v-help">Tableur enregistré en CSV (Excel : « CSV UTF-8 » ou « CSV séparateur point-virgule »), 4 Mo au plus</small>
          <input ref={choixRef} type="file" hidden accept=".csv,.txt,.tsv,text/csv" onChange={(e) => choisir(e.target.files?.[0])} />
        </div>
      )}

      {enCours ? (
        <p className="v-help trf-e" role="status">
          {enCours === "analyse" ? "Analyse du fichier, ligne par ligne…" : enCours === "reprise" ? "Reprise en cours : ne fermez pas la page…" : "Préparation du rapport…"}
        </p>
      ) : null}
      {erreur ? (
        <p className="frm-e" role="alert">
          {erreur}
        </p>
      ) : null}

      {bilan ? (
        <>
          <p className="frm-ok" role="status">
            Reprise inscrite au journal :{" "}
            {[
              bilan.decompte.reprise ? pluriel(bilan.decompte.reprise, "ligne reprise", "lignes reprises") : "",
              bilan.decompte.deja ? pluriel(bilan.decompte.deja, "ligne déjà dans SIRI", "lignes déjà dans SIRI") : "",
              bilan.decompte.ecartee ? pluriel(bilan.decompte.ecartee, "ligne écartée", "lignes écartées") : "",
              bilan.organisationsCreees ? pluriel(bilan.organisationsCreees, "organisation créée", "organisations créées") : "",
            ]
              .filter(Boolean)
              .join(", ")}
            . Réconciliation :{" "}
            {pct(bilan.concordantes / bilan.decompte.lignes)} des lignes du fichier sont dans SIRI avec les mêmes valeurs.
          </p>
          <div className="trf-a">
            <a className="v-btn" href={`/administration/reprise/${bilan.lotId}/rapport`}>
              <Icone n="telecharger" s={16} /> Rapport de la reprise
            </a>
            <button type="button" className="v-btn ghost" onClick={recommencer}>
              Reprendre un autre fichier
            </button>
          </div>
        </>
      ) : apercu && d ? (
        <>
          <div className="trf-f">
            <Icone n="fichier" s={18} />
            <div>
              <b>{apercu.fichier.nom}</b>
              <small>
                {formatTaille(apercu.fichier.taille)} · {apercu.encodage === "utf-8" ? "UTF-8" : "Windows-1252 (Excel)"} · séparateur {apercu.separateur} · empreinte{" "}
                {apercu.fichier.sha256.slice(0, 12)}…
              </small>
            </div>
            <span className="v-tag t-neutre">{pluriel(d.lignes, "ligne", "lignes")}</span>
          </div>

          <div className="rp-c">
            <span className="v-help">Colonnes reconnues :</span>
            {apercu.colonnes.reconnues.map((c) => (
              <span key={c.entete} className="v-tag t-fait" title={c.entete === c.libelle ? undefined : `« ${c.entete} »`}>
                {c.libelle}
              </span>
            ))}
            {apercu.colonnes.ignorees.length ? (
              <span className="v-help">· ignorées : {apercu.colonnes.ignorees.join(", ")}</span>
            ) : null}
          </div>

          <div className="trf-n rp-d" aria-label="Ce que la reprise ferait">
            <span className="v-tag t-cours">{pluriel(d.reprise, "à reprendre", "à reprendre")}</span>
            {d.deja ? <span className="v-tag t-neutre">{d.deja} déjà dans SIRI</span> : null}
            {d.ecartee ? <span className="v-tag t-alerte">{pluriel(d.ecartee, "écartée", "écartées")}</span> : null}
            {d.avertissements ? <span className="v-tag t-warn">{pluriel(d.avertissements, "avertissement", "avertissements")}</span> : null}
            <span className="v-help">
              Réconciliation attendue : {pct((d.reprise + d.deja) / d.lignes)} (cible {pct(CIBLE_RECONCILIATION)})
            </span>
          </div>

          {apercu.lignes.length ? (
            <div className="v-card tab-w">
              <table className="t rp-t">
                <thead>
                  <tr>
                    <th>Ligne</th>
                    <th>Numéro</th>
                    <th>Nom</th>
                    <th>Sort</th>
                    <th>Anomalies</th>
                  </tr>
                </thead>
                <tbody>
                  {apercu.lignes.map((l) => (
                    <tr key={l.ligne}>
                      <td className="nw">{l.ligne}</td>
                      <td data-l="Numéro" className="nw">{l.cle ?? <span className="cir-s">—</span>}</td>
                      <td data-l="Nom">{l.nom ?? <span className="cir-s">—</span>}</td>
                      <td data-l="Sort">
                        <span className={`v-tag ${TEINTES[l.sort]}`}>{SORTS[l.sort]}</span>
                      </td>
                      <td data-l="Anomalies">
                        <ul className="rp-m">
                          {l.anomalies.map((a, i) => (
                            <li key={i} className={a.gravite === "bloquante" ? "bl" : undefined}>
                              {a.message}
                            </li>
                          ))}
                        </ul>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {apercu.autres ? <p className="v-help rp-p">Et {pluriel(apercu.autres, "autre ligne", "autres lignes")} : voir le rapport complet.</p> : null}
            </div>
          ) : (
            <p className="v-help">Aucune anomalie : toutes les lignes sont prêtes.</p>
          )}

          {confirmer ? (
            <div className="trf-c" role="group" aria-label="Confirmer la reprise">
              <p>
                {aReprendre
                  ? `Reprendre ${pluriel(aReprendre, "ligne", "lignes")} dans SIRI ? Les produits, AMM ou établissements manquants sont créés ; rien de ce que SIRI tient déjà n'est modifié.`
                  : `Inscrire le rapprochement de ${pluriel(d.deja, "ligne déjà dans SIRI", "lignes déjà dans SIRI")} ? Rien n'est créé ni modifié.`}{" "}
                Le fichier source et le rapport sont gardés ; une reprise ne se défait pas : une erreur se corrige ensuite dans les référentiels.
              </p>
              <div className="trf-a">
                <button type="button" className="v-btn" disabled={!!enCours} onClick={() => void reprendre()}>
                  Confirmer la reprise
                </button>
                <button type="button" className="v-btn ghost" disabled={!!enCours} onClick={() => setConfirmer(false)}>
                  Annuler
                </button>
              </div>
            </div>
          ) : (
            <div className="trf-a">
              <button type="button" className="v-btn" disabled={!!enCours || (!aReprendre && !d.deja)} onClick={() => setConfirmer(true)}>
                {aReprendre ? `Reprendre ${pluriel(aReprendre, "ligne", "lignes")}` : d.deja ? "Inscrire le rapprochement" : "Rien à reprendre"}
              </button>
              <button type="button" className="v-btn ghost" disabled={!!enCours} onClick={() => void telechargerAnalyse()}>
                <Icone n="telecharger" s={16} /> Rapport de l&apos;analyse
              </button>
              <button type="button" className="v-btn ghost" disabled={enCours === "reprise"} onClick={recommencer}>
                Choisir un autre fichier
              </button>
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}
