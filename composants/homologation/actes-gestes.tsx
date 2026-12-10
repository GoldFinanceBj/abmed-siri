"use client";

import { useState } from "react";
import { preparerActeAction, publierActeAction, renvoyerActeAction, signerActeAction } from "@/app/actions/homologation-actes";
import { Erreur, Retour, useGeste } from "@/composants/homologation/instruction-gestes";

// Gestes des actes de l'homologation, à l'écran : préparer l'acte (nature
// d'une variation, prix retenu, durée d'une suspension, observations ou
// motivation d'une mesure), attester la signature
// manuscrite datée ou renvoyer l'acte au rédacteur, notifier et publier. Le
// serveur refait tous les contrôles.

type Opt = { code: string; libelle: string };

export function PreparerActe({
  numero,
  etape,
  nature,
  naturesVariation,
  natureVariation,
  prixDemande,
}: {
  numero: string;
  etape: string;
  nature: string;
  naturesVariation: Opt[];
  /** Nature déjà fixée à la complétude : elle ne se choisit plus. */
  natureVariation: string | null;
  prixDemande: number | null;
}) {
  const [observations, setObservations] = useState("");
  const [variation, setVariation] = useState(natureVariation ?? "");
  const [prix, setPrix] = useState(prixDemande ? String(prixDemande) : "");
  const [duree, setDuree] = useState("");
  const g = useGeste();
  const motivee = nature === "suspension" || nature === "retrait";
  const pret = (nature !== "variation" || !!variation) && (nature !== "prix" || !!prix.trim()) && (!motivee || observations.trim().length >= 3);
  return (
    <div className="hm-rep">
      {nature === "suspension" ? (
        <label className="v-field">
          <span>Durée de la suspension, en mois</span>
          <input className="v-input" inputMode="numeric" value={duree} maxLength={3} placeholder="Vide : jusqu'à sa levée" onChange={(e) => setDuree(e.target.value)} />
          <small className="v-help">Une suspension à durée fixée prend fin d&apos;elle-même à son terme ; sans durée, elle dure jusqu&apos;à sa levée.</small>
        </label>
      ) : null}
      {nature === "variation" || nature === "prix" ? (
        <div className="hm-2c">
          {nature === "variation" ? (
            <label className="v-field">
              <span>Nature de la variation retenue</span>
              <select className="v-input" value={variation} disabled={!!natureVariation} onChange={(e) => setVariation(e.target.value)}>
                <option value="">Choisir…</option>
                {naturesVariation.map((n) => (
                  <option key={n.code} value={n.code}>
                    {n.libelle}
                  </option>
                ))}
              </select>
              {natureVariation ? <small className="v-help">Fixée à l&apos;examen de complétude.</small> : null}
            </label>
          ) : null}
          {nature === "prix" ? (
            <label className="v-field">
              <span>Prix grossiste hors taxe retenu (FCFA)</span>
              <input className="v-input" inputMode="numeric" value={prix} maxLength={15} onChange={(e) => setPrix(e.target.value)} />
              <small className="v-help">{prixDemande ? `Demandé : ${prixDemande.toLocaleString("fr-FR")} FCFA.` : "Le prix demandé n'est pas renseigné."}</small>
            </label>
          ) : null}
        </div>
      ) : null}
      <label className="v-field">
        <span>{motivee ? "Motivation, portée sur l'acte" : "Observations portées sur l'acte (facultatif)"}</span>
        <textarea
          className="v-input"
          rows={motivee ? 3 : 2}
          maxLength={4000}
          value={observations}
          placeholder={motivee ? "Les faits et les raisons de santé publique qui fondent la mesure…" : "Conditions particulières, réserves levées…"}
          onChange={(e) => setObservations(e.target.value)}
        />
        <Erreur e={g.erreurs.observations} />
      </label>
      <Retour r={g.retour} />
      <div className="hm-act">
        <button
          type="button"
          className="v-btn sm"
          disabled={g.envoi || !pret}
          onClick={() => g.lancer(() => preparerActeAction(numero, etape, { observations, nature_variation: variation || null, prix: prix || null, duree_mois: duree.trim() || null }))}
        >
          {g.envoi ? "…" : "Préparer l'acte et l'envoyer au parapheur"}
        </button>
      </div>
    </div>
  );
}

export function SignerActe({ numero, etape, min, jour, pdfPret }: { numero: string; etape: string; min: string; jour: string; pdfPret: boolean }) {
  const [le, setLe] = useState(jour);
  const [motif, setMotif] = useState("");
  const g = useGeste();
  const r = useGeste();
  return (
    <div className="hm-rep">
      <p className="v-help" style={{ margin: 0 }}>
        Lisez le PDF, signez-le à la main, puis inscrivez la signature : elle est datée et inscrite au journal à votre nom. L&apos;acte prend effet à cette date.
      </p>
      <div className="hm-2c">
        <label className="v-field">
          <span>Signé le</span>
          <input className="v-input" type="date" min={min} max={jour} value={le} onChange={(e) => setLe(e.target.value)} />
          <Erreur e={g.erreurs.le} />
        </label>
      </div>
      <Retour r={g.retour && !g.retour.erreurs?.le ? g.retour : null} />
      <div className="hm-act">
        <button type="button" className="v-btn sm" disabled={g.envoi || r.envoi || !le || !pdfPret} onClick={() => g.lancer(() => signerActeAction(numero, etape, le))}>
          {g.envoi ? "…" : pdfPret ? "Inscrire la signature" : "PDF en préparation…"}
        </button>
      </div>
      <details className="ddo-x">
        <summary>Renvoyer au rédacteur…</summary>
        <div className="hm-rep" style={{ marginTop: 8 }}>
          <label className="v-field">
            <span>Ce qui est à reprendre</span>
            <textarea className="v-input" rows={2} maxLength={2000} value={motif} placeholder="Erreur dans l'acte, mention manquante…" onChange={(e) => setMotif(e.target.value)} />
            <small className="v-help">Le document est annulé et le dossier revient à l&apos;édition des actes ; le motif est inscrit au journal.</small>
            <Erreur e={r.erreurs.motif} />
          </label>
          <Retour r={r.retour && !r.retour.erreurs?.motif ? r.retour : null} />
          <div className="hm-act">
            <button type="button" className="v-btn ghost sm" disabled={r.envoi || g.envoi || motif.trim().length < 3} onClick={() => r.lancer(() => renvoyerActeAction(numero, etape, motif))}>
              {r.envoi ? "…" : "Renvoyer l'acte"}
            </button>
          </div>
        </div>
      </details>
    </div>
  );
}

export function PublierActe({ numero, etape, min, jour, repertoire }: { numero: string; etape: string; min: string; jour: string; repertoire: boolean }) {
  const [le, setLe] = useState(jour);
  const g = useGeste();
  return (
    <div className="hm-rep">
      <p className="v-help" style={{ margin: 0 }}>
        Le titulaire est prévenu dans son espace et lit l&apos;acte signé.
        {repertoire ? " L'autorisation entre au répertoire public des médicaments autorisés." : " Le répertoire public est mis à jour."}
      </p>
      <div className="hm-2c">
        <label className="v-field">
          <span>Notifié le</span>
          <input className="v-input" type="date" min={min} max={jour} value={le} onChange={(e) => setLe(e.target.value)} />
          <Erreur e={g.erreurs.le} />
        </label>
      </div>
      <Retour r={g.retour && !g.retour.erreurs?.le ? g.retour : null} />
      <div className="hm-act">
        <button type="button" className="v-btn sm" disabled={g.envoi || !le} onClick={() => g.lancer(() => publierActeAction(numero, etape, le))}>
          {g.envoi ? "…" : "Notifier et publier"}
        </button>
      </div>
    </div>
  );
}
