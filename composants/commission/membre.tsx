"use client";

import Link from "next/link";
import { useState } from "react";
import { declarationSeanceAction, voterAction } from "@/app/actions/commission";
import { conclusionsDesExperts, TAG_AVIS } from "@/composants/commission/commun";
import { ResumeCas, Retour, useGeste } from "@/composants/commission/seance";
import type { CasDuMembre, PointDuMembre, SeanceDuMembre } from "@/modules/homologation/commission";

// La séance vue par un membre de l'instance (maquette : « Membre
// d'instance ») : sa déclaration d'intérêts du jour, puis les dossiers de
// l'ordre du jour qu'elle lui ouvre et ses votes, une fois la séance
// ouverte. Un dossier où il a déclaré un lien reste masqué, sans vote.
// Les cas de vigilance soumis à l'instance (0031) se déclarent de même ; le
// membre en lit le résumé de délibération, sans identité ; l'avis est arrêté
// en séance par le secrétariat, sans vote individuel.

export function DeclarationDuJour({ v }: { v: SeanceDuMembre }) {
  const g = useGeste();
  const [conflits, setConflits] = useState<string[]>([]);
  const [precisions, setPrecisions] = useState("");
  const nouveaux = v.points.filter((p) => p.aDeclarer);
  const casNouveaux = v.cas.filter((p) => p.aDeclarer);
  const basculer = (id: string) => setConflits(conflits.includes(id) ? conflits.filter((x) => x !== id) : [...conflits, id]);
  return (
    <div className="v-card boite">
      <h3 className="v-serif" style={{ margin: "0 0 6px" }}>
        {v.declaration ? "Compléter ma déclaration d'intérêts" : "Déclaration d'intérêts du jour"}
      </h3>
      <p className="v-help">
        {v.declaration
          ? "Des dossiers ont été ajoutés à l'ordre du jour depuis votre déclaration. Cochez ceux pour lesquels vous avez un lien : vous ne les verrez pas et ne voterez pas."
          : "Cochez les dossiers pour lesquels vous avez un lien (avec le demandeur, le titulaire ou le fabricant) : vous ne les verrez pas et ne voterez pas. Ce qui est déclaré ne se retire pas."}
      </p>
      {nouveaux.map((p) => (
        <label key={p.id} className="check">
          <input type="checkbox" checked={conflits.includes(p.id)} onChange={() => basculer(p.id)} />
          <span>
            {p.numero} · {p.objet}
          </span>
        </label>
      ))}
      {casNouveaux.length ? <p className="v-help">Cas de vigilance : un lien avec le titulaire ou le fabricant des produits en cause.</p> : null}
      {casNouveaux.map((p) => (
        <label key={p.id} className="check">
          <input type="checkbox" checked={conflits.includes(p.id)} onChange={() => basculer(p.id)} />
          <span>
            {p.numero} · {p.nature} · {p.produits}
          </span>
        </label>
      ))}
      <label className="seance-ch" style={{ marginTop: 10 }}>
        <span className="v-help">Précisions (facultatif), reprises au procès-verbal</span>
        <textarea className="v-input" rows={2} value={precisions} onChange={(e) => setPrecisions(e.target.value)} />
      </label>
      <div style={{ marginTop: 12 }}>
        <button
          type="button"
          className="v-btn"
          disabled={g.envoi}
          onClick={() =>
            g.lancer(() =>
              declarationSeanceAction(
                v.seance.id,
                conflits.map((id) => nouveaux.find((p) => p.id === id)?.dossierId ?? casNouveaux.find((p) => p.id === id)?.casId ?? ""),
                precisions,
              ),
            )
          }
        >
          Signer ma déclaration
        </button>
      </div>
      <Retour r={g.retour} />
    </div>
  );
}

export function PointsDuMembre({ v }: { v: SeanceDuMembre }) {
  const g = useGeste();
  const [votes, setVotes] = useState<Record<string, { avis: string; motif: string }>>({});
  const ouverts = v.points.filter((p) => p.peutVoter);
  const choisir = (p: PointDuMembre, avis: string) => setVotes({ ...votes, [p.id]: { avis, motif: votes[p.id]?.motif ?? "" } });
  const pret = Object.entries(votes).every(([id, x]) => {
    const p = v.points.find((y) => y.id === id);
    const a = p?.possibles.find((y) => y.code === x.avis);
    return a && (!a.motif || x.motif.trim().length >= 3);
  });
  const visibles = v.points.filter((p) => !p.aDeclarer);
  const cas = v.cas.filter((p) => !p.aDeclarer);
  if (!visibles.length && !cas.length) return null;
  return (
    <div className="seance-m">
      {cas.map((p) => (
        <CasVu key={p.id} p={p} />
      ))}
      {visibles.map((p) =>
        p.conflit ? (
          <div key={p.id} className="v-card boite v-help">
            {p.rang}. {p.numero} — masqué (lien d&apos;intérêts déclaré)
          </div>
        ) : (
          <div key={p.id} className="v-card boite">
            <div className="sec-h">
              <div>
                <b>
                  {p.rang}.{" "}
                  <Link href={`/dossiers/${p.numero}`} className="t-lien">
                    {p.numero}
                  </Link>
                </b>{" "}
                · {p.objet}
                <div className="v-help">
                  {p.demandeur ? `${p.demandeur} · ` : ""}Rapporteur : {p.rapporteur ?? "à désigner"}
                </div>
              </div>
              {p.avis ? <span className={`v-tag ${p.avis.niveau ? TAG_AVIS[p.avis.niveau] : "t-neutre"}`}>{p.avis.libelle}</span> : null}
            </div>
            <p style={{ margin: "0 0 10px" }}>{p.synthese ?? "La synthèse du rapporteur sera présentée en séance ; le dossier et les rapports d'expertise sont ouverts."}</p>
            {p.experts.length ? (
              <p className="v-help" style={{ margin: "0 0 10px" }}>
                Rapports d&apos;expertise : {conclusionsDesExperts(p.experts)}
              </p>
            ) : null}
            {p.avis?.motif ? <p className="v-help">Motif de l&apos;avis : {p.avis.motif}</p> : null}
            {p.monVote ? (
              <p className="v-help" style={{ margin: 0 }}>
                Votre vote : <b>{p.monVote.libelle}</b>
                {p.monVote.motif ? ` — ${p.monVote.motif}` : ""}
              </p>
            ) : p.peutVoter ? (
              <>
                <div className="chips" role="group" aria-label={`Votre avis sur ${p.numero}`}>
                  {p.possibles.map((a) => (
                    <button key={a.code} type="button" className="chip" aria-pressed={votes[p.id]?.avis === a.code} onClick={() => choisir(p, a.code)}>
                      {a.libelle}
                    </button>
                  ))}
                </div>
                {votes[p.id] && p.possibles.find((a) => a.code === votes[p.id]!.avis)?.motif ? (
                  <textarea
                    className="v-input"
                    rows={2}
                    style={{ marginTop: 10 }}
                    aria-label={`Motif : ${p.numero}`}
                    placeholder="Motif, transmis au secrétariat"
                    value={votes[p.id]!.motif}
                    onChange={(e) => setVotes({ ...votes, [p.id]: { ...votes[p.id]!, motif: e.target.value } })}
                  />
                ) : null}
                {g.erreurs[p.id] ? <p className="frm-e" style={{ marginTop: 8 }}>{g.erreurs[p.id]}</p> : null}
              </>
            ) : null}
          </div>
        ),
      )}
      {ouverts.some((p) => !p.monVote) ? (
        <div>
          <button
            type="button"
            className="v-btn"
            disabled={g.envoi || !Object.keys(votes).length || !pret}
            onClick={() => g.lancer(() => voterAction(v.seance.id, JSON.stringify({ votes })), (r) => (r.ok ? setVotes({}) : null))}
          >
            Transmettre mes votes
          </button>
          <p className="v-help">Un vote transmis ne change plus ; le secrétariat arrête l&apos;avis de l&apos;instance.</p>
        </div>
      ) : null}
      <Retour r={g.retour?.erreurs?._ || g.retour?.ok ? g.retour : null} />
    </div>
  );
}

function CasVu({ p }: { p: CasDuMembre }) {
  if (p.conflit) {
    return (
      <div className="v-card boite v-help">
        Cas {p.rang}. {p.numero} — masqué (lien d&apos;intérêts déclaré)
      </div>
    );
  }
  return (
    <div className="v-card boite">
      <div className="sec-h">
        <div>
          <b>
            Cas {p.rang}. {p.numero}
          </b>{" "}
          · {p.nature} · {p.produits}
          <div className="v-help">Rapporteur : {p.rapporteur ?? "à désigner"}</div>
        </div>
        {p.avis ? <span className="v-tag t-fait">{p.avis.classification}</span> : null}
      </div>
      {p.question ? (
        <p className="seance-q">
          <span className="v-help">Question posée : </span>
          {p.question}
        </p>
      ) : null}
      {p.resume ? <ResumeCas p={{ resume: p.resume }} /> : null}
      <p style={{ margin: "10px 0 0" }}>{p.synthese ?? "La synthèse du rapporteur sera présentée en séance."}</p>
      {p.avis ? (
        <p className="v-help" style={{ margin: "10px 0 0" }}>
          Avis de l&apos;instance : {p.avis.conclusion}
          {p.avis.recommandation ? ` · recommandation : ${p.avis.recommandation}` : ""}
        </p>
      ) : null}
    </div>
  );
}
