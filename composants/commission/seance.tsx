"use client";

import Link from "next/link";
import { useState, useTransition, type ReactNode } from "react";
import {
  annulerSeanceAction,
  avisAction,
  avisCasAction,
  cloturerAction,
  convocationsAction,
  convoquerAction,
  deplacerAction,
  inscrireAction,
  inscrireCasAction,
  inviterAction,
  modifierSeanceAction,
  ouvrirAction,
  pointAction,
  pointCasAction,
  retirerInviteAction,
  retirerPointAction,
  retirerPointCasAction,
  type RetourCommission,
} from "@/app/actions/commission";
import { Avatar } from "@/composants/avatar";
import { conclusionsDesExperts, TAG_AVIS, TAG_STATUT } from "@/composants/commission/commun";
import { Icone } from "@/composants/icones";
import {
  FORMES,
  LIBELLES_FORME,
  LIBELLES_QUALITE,
  LIBELLES_STATUT_SEANCE,
  NIVEAU_STATUT_SEANCE,
  type Forme,
} from "@/modules/homologation/commission-regles";
import type { FicheSeance, PointCasSeance, PointLu } from "@/modules/homologation/commission";
import { LIBELLES_NATURE_POINT } from "@/modules/vigilance/comites-regles";

// Fiche d'une séance pour son secrétariat, telle que la maquette validée la
// dessine (ses-*, odj-*, pt-*) : ordre du jour, participants et
// convocations, lieu ; le jour venu, les présences, puis l'avis arrêté
// point par point et la clôture. Chaque geste part au serveur, qui refait
// tous les contrôles ; la page se recharge sur l'état enregistré.


export function useGeste() {
  const [envoi, demarrer] = useTransition();
  const [retour, setRetour] = useState<RetourCommission | null>(null);
  const lancer = (f: () => Promise<RetourCommission>, apres?: (r: RetourCommission) => void) =>
    demarrer(async () => {
      setRetour(null);
      const r = await f();
      setRetour(r);
      apres?.(r);
    });
  return { envoi, retour, erreurs: retour?.erreurs ?? {}, lancer };
}

export function Retour({ r }: { r: RetourCommission | null }) {
  if (!r) return null;
  if (r.ok) return <p className="frm-ok" role="status">{r.ok}</p>;
  const e = r.erreurs ?? {};
  const t = e._ ?? Object.values(e)[0];
  return t ? (
    <p className="frm-e" role="alert">
      {t}
    </p>
  ) : null;
}

const longue = (iso: string) =>
  new Intl.DateTimeFormat("fr-FR", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date(`${iso}T00:00:00Z`));
const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
const lieuDe = (s: { forme: Forme; salle: string | null }) =>
  s.forme === "en_ligne" ? "en ligne" : `${s.salle ?? "salle à préciser"}${s.forme === "hybride" ? " et en ligne" : ""}`;

type Onglet = "odj" | "part" | "lieu";

export function FicheSeanceVue({ f, jour }: { f: FicheSeance; jour: string }) {
  const s = f.seance;
  const [o, setO] = useState<Onglet>("odj");
  const rapporteurs = [...new Map([...f.points, ...f.cas].filter((p) => p.rapporteurId).map((p) => [p.rapporteurId!, p.rapporteur ?? "—"])).entries()];
  const convoques = f.membres.filter((m) => m.convoque);
  const nb = convoques.length + rapporteurs.length + f.invites.length;
  const statut = s.statut;
  return (
    <div className="v-card boite ses-c">
      <div className="ses-h">
        <div>
          <div className="v-kicker">
            {f.instance.sigle} · {s.libelle}
            {s.extraordinaire ? " · extraordinaire" : ""}
          </div>
          <h2 className="v-h2">{capital(longue(s.date))}</h2>
          <div className="v-help">
            {s.debut} – {s.fin} · {lieuDe(s)}
          </div>
        </div>
        <span className={`v-tag ${TAG_STATUT[NIVEAU_STATUT_SEANCE[statut]]}`}>{LIBELLES_STATUT_SEANCE[statut]}</span>
      </div>
      {statut === "annulee" ? (
        <p className="v-help" style={{ margin: 0 }}>
          Annulée : {s.motifAnnulation}
        </p>
      ) : (
        <ol className="ses-e" aria-label="Avancement">
          {f.avancement.map((x, i) => (
            <li key={x.libelle} className={x.fait ? "f" : ""}>
              <i>{x.fait ? <Icone n="check" s={12} w={3} /> : i + 1}</i>
              {x.libelle}
            </li>
          ))}
        </ol>
      )}
      <div className="onglets" role="tablist">
        {(
          [
            ["odj", "Ordre du jour", f.points.length + f.cas.length, "liste"],
            ["part", "Participants", nb, "equipe"],
            ["lieu", "Lieu", null, "lieu"],
          ] as const
        ).map(([k, t, n, ic]) => (
          <button key={k} type="button" role="tab" aria-selected={o === k} onClick={() => setO(k)}>
            <Icone n={ic} s={16} />
            {t}
            {n !== null ? <span className="o-n">{n}</span> : null}
          </button>
        ))}
      </div>
      {o === "odj" ? <OrdreDuJour f={f} /> : null}
      {o === "part" ? <Participants f={f} rapporteurs={rapporteurs} nb={nb} /> : null}
      {o === "lieu" ? <Lieu f={f} jour={jour} /> : null}
      {statut === "close" || statut === "ouverte" ? (
        <div className="ses-a">
          <span className="esp" />
          <Link className="v-btn ghost sm" href={`/seances/${s.id}/pv`}>
            <Icone n="fichier" s={16} />
            {statut === "close" ? "Procès-verbal" : "Projet de procès-verbal"}
          </Link>
        </div>
      ) : null}
    </div>
  );
}

// ── Ordre du jour ───────────────────────────────────────────────────────

function OrdreDuJour({ f }: { f: FicheSeance }) {
  // Une instance qui ne reçoit que des cas de vigilance (CTVPS) : pas de rubrique « dossiers » vide.
  const casSeuls = !f.points.length && !f.retires.length && !f.prets.length && Boolean(f.cas.length || f.casPrets.length || f.casRetires.length);
  const g = useGeste();
  const [choisi, setChoisi] = useState(f.prets[0]?.numero ?? "");
  const s = f.seance;
  const ouverte = s.statut === "ouverte";
  return (
    <div className="ses-p">
      {f.points.length ? (
        <ol className="odj">
          {f.points.map((p, i) => (
            <PointOdj key={p.id} p={p} i={i} n={f.points.length} f={f} />
          ))}
        </ol>
      ) : f.cas.length || f.casPrets.length ? null : (
        <p className="v-help" style={{ margin: 0 }}>
          Aucun dossier inscrit.
        </p>
      )}
      {f.retires.length ? (
        <details className="seance-ret">
          <summary className="v-help">
            {f.retires.length > 1 ? `${f.retires.length} dossiers retirés ou reportés` : "1 dossier retiré ou reporté"}
          </summary>
          <ul>
            {f.retires.map((p) => (
              <li key={p.id}>
                <b>{p.numero}</b> · {p.objet} — {p.motifRetrait}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {f.peutPreparer && !casSeuls ? (
        <div className="ses-a">
          {f.prets.length ? (
            <>
              <label className="sr" htmlFor="inscrire">
                Dossier à inscrire
              </label>
              <select id="inscrire" className="v-input seance-sel" value={choisi} onChange={(e) => setChoisi(e.target.value)}>
                {f.prets.map((d) => (
                  <option key={d.numero} value={d.numero}>
                    {d.numero} · {d.objet}
                  </option>
                ))}
              </select>
              <button type="button" className="v-btn ghost sm" disabled={g.envoi || !choisi} onClick={() => g.lancer(() => inscrireAction(s.id, choisi))}>
                <Icone n="plus" s={16} w={2} />
                Inscrire
              </button>
            </>
          ) : (
            <span className="v-help">Aucun autre dossier prêt pour cette instance.</span>
          )}
        </div>
      ) : null}
      {f.cas.length || f.casPrets.length || f.casRetires.length ? <CasDeVigilance f={f} /> : null}
      {ouverte ? <Cloture f={f} /> : null}
      <Retour r={g.retour} />
    </div>
  );
}

// ── Cas de vigilance soumis à l'instance (0031) ─────────────────────────

function CasDeVigilance({ f }: { f: FicheSeance }) {
  const g = useGeste();
  const [choisi, setChoisi] = useState(f.casPrets[0]?.saisineId ?? "");
  const s = f.seance;
  const debut = f.points.length;
  return (
    <div className="seance-cas">
      <h4 className="seance-sh">
        Cas de vigilance <span>{f.cas.length}</span>
      </h4>
      {f.cas.length ? (
        <ol className="odj">
          {f.cas.map((p, i) => (
            <PointCasOdj key={p.id} p={p} i={debut + i} f={f} />
          ))}
        </ol>
      ) : null}
      {f.casRetires.length ? (
        <details className="seance-ret">
          <summary className="v-help">{f.casRetires.length > 1 ? `${f.casRetires.length} cas retirés ou reportés` : "1 cas retiré ou reporté"}</summary>
          <ul>
            {f.casRetires.map((p) => (
              <li key={p.id}>
                <b>{p.numero}</b> · {LIBELLES_NATURE_POINT[p.nature]} — {p.motifRetrait}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {f.peutPreparer ? (
        <div className="ses-a">
          {f.casPrets.length ? (
            <>
              <label className="sr" htmlFor="inscrire-cas">
                Cas ou signal à inscrire
              </label>
              <select id="inscrire-cas" className="v-input seance-sel" value={choisi} onChange={(e) => setChoisi(e.target.value)}>
                {f.casPrets.map((d) => (
                  <option key={d.saisineId} value={d.saisineId}>
                    {d.numero} · {LIBELLES_NATURE_POINT[d.nature]} · {d.produit}
                  </option>
                ))}
              </select>
              <button type="button" className="v-btn ghost sm" disabled={g.envoi || !choisi} onClick={() => g.lancer(() => inscrireCasAction(s.id, choisi))}>
                <Icone n="plus" s={16} w={2} />
                Inscrire à l&apos;ordre du jour
              </button>
            </>
          ) : (
            <span className="v-help">Aucun autre cas ni signal soumis à cette instance.</span>
          )}
        </div>
      ) : null}
      <Retour r={g.retour} />
    </div>
  );
}

function PointCasOdj({ p, i, f }: { p: PointCasSeance; i: number; f: FicheSeance }) {
  const g = useGeste();
  const [retrait, setRetrait] = useState<string | null>(null);
  const s = f.seance;
  const preparation = f.peutPreparer;
  const ouverte = s.statut === "ouverte";
  const close = s.statut === "close";
  const suspects = p.resume.produits.filter((x) => x.role !== "concomitant");
  return (
    <li className="odj-l seance-pt">
      <span className="odj-n">{i + 1}</span>
      <span className="odj-t">
        <Link href={p.lien} className="t-lien">
          <b>{p.numero}</b>
        </Link>
        <span>
          {LIBELLES_NATURE_POINT[p.nature]}
          {p.grave ? " grave" : ""} · {suspects.map((x) => x.nom).join(", ") || "produit non précisé"}
        </span>
      </span>
      {preparation ? (
        <label className="odj-r">
          <span className="sr">Rapporteur de {p.numero}</span>
          <select className="v-input" value={p.rapporteurId ?? ""} disabled={g.envoi} onChange={(e) => g.lancer(() => pointCasAction(p.id, { rapporteur: e.target.value }))}>
            <option value="">Rapporteur à choisir</option>
            {p.rapporteurs.map((r) => (
              <option key={r.code} value={r.code}>
                {r.libelle}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <span className="odj-r v-help">{p.rapporteur ? `Rapporteur : ${p.rapporteur}` : "Sans rapporteur"}</span>
      )}
      <span className="seance-act">
        {p.classificationLibelle ? <span className="v-tag t-fait">{p.classificationLibelle}</span> : null}
        {preparation || (ouverte && !p.classification) ? (
          <button
            type="button"
            className="ag-b"
            disabled={g.envoi}
            onClick={() => (s.statut === "preparation" ? g.lancer(() => retirerPointCasAction(p.id, "")) : setRetrait(retrait === null ? "" : null))}
            aria-label={`Retirer ${p.numero} de l'ordre du jour`}
            title="Retirer"
          >
            <Icone n="croix" s={14} />
          </button>
        ) : null}
      </span>
      {retrait !== null ? (
        <div className="seance-sous">
          <label className="v-help" htmlFor={`retrait-${p.id}`}>
            Motif du retrait, repris au procès-verbal
          </label>
          <textarea id={`retrait-${p.id}`} className="v-input" rows={2} value={retrait} onChange={(e) => setRetrait(e.target.value)} />
          <div className="ses-a">
            <button type="button" className="v-btn sm" disabled={g.envoi || retrait.trim().length < 3} onClick={() => g.lancer(() => retirerPointCasAction(p.id, retrait))}>
              Retirer de l&apos;ordre du jour
            </button>
            <button type="button" className="lien" onClick={() => setRetrait(null)}>
              Garder
            </button>
          </div>
        </div>
      ) : null}
      <div className="seance-sous">
        <p className="seance-q">
          <span className="v-help">Question : </span>
          {p.question}
        </p>
        <details className="seance-det">
          <summary className="v-help">Ce que lisent les membres</summary>
          <ResumeCas p={p} />
        </details>
        <Synthese p={p} modifiable={!close} enregistrer={(texte) => pointCasAction(p.id, { synthese: texte })} />
        {ouverte ? <AvisCas p={p} quorum={f.instance.quorum} /> : null}
        {close && p.classificationLibelle ? (
          <p style={{ margin: 0 }}>
            <b>Avis : {p.classificationLibelle}</b> — {p.conclusion}
            {p.recommandation ? <span className="v-help"> · recommandation : {p.recommandation}</span> : null}
          </p>
        ) : null}
      </div>
      <Retour r={g.retour} />
    </li>
  );
}

/** Le résumé de délibération : produits, lots, effets, âge et sexe, évaluation, investigation ; jamais l'identité. Pour un signal : produit, effet, origine, constat. */
export function ResumeCas({ p }: { p: { resume: PointCasSeance["resume"] } }) {
  const r = p.resume;
  return (
    <div className="seance-res">
      <ul>
        {r.produits.map((x, k) => (
          <li key={k}>
            <b>{x.nom}</b>
            {x.lot ? ` · lot ${x.lot}` : ""}
            {x.role === "concomitant" ? <span className="v-help"> · concomitant</span> : null}
          </li>
        ))}
      </ul>
      <ul>
        {r.effets.map((e, k) => (
          <li key={k}>
            {e.description}
            {e.grave ? <span className="v-tag t-alerte">Grave</span> : null}
          </li>
        ))}
      </ul>
      {r.patient ? <p className="v-help">Patient : {r.patient}</p> : null}
      {r.signal ? (
        <p className="v-help">
          Origine : {r.signal.origine} · {r.signal.cas ? `${r.signal.cas} cas rattaché${r.signal.cas > 1 ? "s" : ""}` : "aucun cas rattaché"}
        </p>
      ) : null}
      {r.evaluation ? (
        <p>
          <span className="v-help">{r.signal ? "Constat du pilote : " : "Évaluation de l'agence : "}</span>
          {r.evaluation.avis}
        </p>
      ) : null}
      {r.investigation ? (
        <p>
          <span className="v-help">Investigation ({r.investigation.hypothese.toLowerCase()}) : </span>
          {r.investigation.constats}
        </p>
      ) : null}
    </div>
  );
}

function AvisCas({ p, quorum }: { p: PointCasSeance; quorum: number }) {
  const g = useGeste();
  const [classification, setClassification] = useState(p.classification ?? "");
  const [conclusion, setConclusion] = useState(p.conclusion ?? "");
  const [recommandation, setRecommandation] = useState(p.recommandation ?? "");
  const inchange = classification === (p.classification ?? "") && conclusion === (p.conclusion ?? "") && recommandation === (p.recommandation ?? "");
  return (
    <div className="seance-avis">
      <p className="v-help" style={{ margin: 0 }}>
        {p.votants} {p.votants > 1 ? "membres présents prennent" : "membre présent prend"} part à l&apos;avis (quorum {quorum})
        {p.deports.length ? ` · ${p.deports.join(", ")} ${p.deports.length > 1 ? "se sont déportés" : "s'est déporté"}` : ""}
      </p>
      {p.votants < quorum ? (
        <p className="frm-e" style={{ margin: 0 }}>
          Quorum non atteint pour ce cas : retirez-le avec un motif, il sera reporté.
        </p>
      ) : (
        <>
          <label className="v-field">
            <span>Classification ({p.methode})</span>
            <select className="v-input" value={classification} onChange={(e) => setClassification(e.target.value)} aria-label={`Classification : ${p.numero}`}>
              <option value="">Choisir…</option>
              {p.categories.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.libelle}
                </option>
              ))}
            </select>
          </label>
          <textarea
            className="v-input"
            rows={2}
            aria-label={`Conclusion : ${p.numero}`}
            placeholder="Conclusion de l'instance, reprise au procès-verbal et transmise à l'évaluateur"
            value={conclusion}
            onChange={(e) => setConclusion(e.target.value)}
          />
          <textarea
            className="v-input"
            rows={2}
            aria-label={`Recommandation : ${p.numero}`}
            placeholder="Recommandation (facultatif) : mesure, information des professionnels, suivi du lot…"
            value={recommandation}
            onChange={(e) => setRecommandation(e.target.value)}
          />
          <div className="ses-a">
            <button
              type="button"
              className="v-btn sm"
              disabled={g.envoi || !classification || conclusion.trim().length < 3 || inchange}
              onClick={() => g.lancer(() => avisCasAction(p.id, JSON.stringify({ classification, conclusion, recommandation })))}
            >
              {p.classification ? "Modifier l'avis" : "Arrêter l'avis"}
            </button>
            {p.classification ? <span className="v-help">Modifiable jusqu&apos;à la clôture.</span> : null}
          </div>
        </>
      )}
      <Retour r={g.retour} />
    </div>
  );
}

function PointOdj({ p, i, n, f }: { p: PointLu; i: number; n: number; f: FicheSeance }) {
  const g = useGeste();
  const [retrait, setRetrait] = useState<string | null>(null);
  const s = f.seance;
  const preparation = f.peutPreparer;
  const ouverte = s.statut === "ouverte";
  const close = s.statut === "close";
  return (
    <li className="odj-l seance-pt">
      <span className="odj-n">{i + 1}</span>
      <span className="odj-t">
        <Link href={`/dossiers/${p.numero}`} className="t-lien">
          <b>{p.numero}</b>
        </Link>
        <span>
          {p.objet}
          {p.demandeur ? ` · ${p.demandeur}` : ""}
        </span>
      </span>
      {preparation ? (
        <label className="odj-r">
          <span className="sr">Rapporteur de {p.numero}</span>
          <select
            className="v-input"
            value={p.rapporteurId ?? ""}
            disabled={g.envoi}
            onChange={(e) => g.lancer(() => pointAction(p.id, { rapporteur: e.target.value }))}
          >
            <option value="">Rapporteur à choisir</option>
            {p.rapporteurs.map((r) => (
              <option key={r.code} value={r.code}>
                {r.libelle}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <span className="odj-r v-help">{p.rapporteur ? `Rapporteur : ${p.rapporteur}` : "Sans rapporteur"}</span>
      )}
      <span className="seance-act">
        {p.avisLibelle && p.niveau ? <span className={`v-tag ${TAG_AVIS[p.niveau]}`}>{p.avisLibelle}</span> : null}
        {preparation ? (
          <>
            <button type="button" className="ag-b" disabled={g.envoi || i === 0} onClick={() => g.lancer(() => deplacerAction(p.id, -1))} aria-label={`Avancer ${p.numero}`} title="Avancer">
              <Icone n="haut" s={14} />
            </button>
            <button type="button" className="ag-b" disabled={g.envoi || i === n - 1} onClick={() => g.lancer(() => deplacerAction(p.id, 1))} aria-label={`Reculer ${p.numero}`} title="Reculer">
              <Icone n="bas" s={14} />
            </button>
          </>
        ) : null}
        {(preparation || (ouverte && !p.avis)) ? (
          <button
            type="button"
            className="ag-b"
            disabled={g.envoi}
            onClick={() => (s.statut === "preparation" ? g.lancer(() => retirerPointAction(p.id, "")) : setRetrait(retrait === null ? "" : null))}
            aria-label={`Retirer ${p.numero} de l'ordre du jour`}
            title="Retirer"
          >
            <Icone n="croix" s={14} />
          </button>
        ) : null}
      </span>
      {retrait !== null ? (
        <div className="seance-sous">
          <label className="v-help" htmlFor={`retrait-${p.id}`}>
            Motif du retrait, repris au procès-verbal
          </label>
          <textarea id={`retrait-${p.id}`} className="v-input" rows={2} value={retrait} onChange={(e) => setRetrait(e.target.value)} />
          <div className="ses-a">
            <button type="button" className="v-btn sm" disabled={g.envoi || retrait.trim().length < 3} onClick={() => g.lancer(() => retirerPointAction(p.id, retrait))}>
              Retirer de l&apos;ordre du jour
            </button>
            <button type="button" className="lien" onClick={() => setRetrait(null)}>
              Garder
            </button>
          </div>
        </div>
      ) : null}
      <div className="seance-sous">
        <Synthese p={p} modifiable={!close} />
        {p.experts.length ? (
          <p className="v-help" style={{ margin: 0 }}>
            Rapports d&apos;expertise : {conclusionsDesExperts(p.experts)}
          </p>
        ) : null}
        {ouverte ? <AvisPoint p={p} quorum={f.instance.quorum} /> : null}
        {close && p.avisLibelle ? (
          <p style={{ margin: 0 }}>
            <b>Avis : {p.avisLibelle}</b>
            {p.motif ? ` — ${p.motif}` : ""}
            {p.echeanceReponse ? <span className="v-help"> · réponse attendue au plus tard le {p.echeanceReponse.split("-").reverse().join("/")}</span> : null}
          </p>
        ) : null}
      </div>
      <Retour r={g.retour} />
    </li>
  );
}

function Synthese({
  p,
  modifiable,
  enregistrer,
}: {
  p: { id: string; synthese: string | null };
  modifiable: boolean;
  enregistrer?: (texte: string) => Promise<RetourCommission>;
}) {
  const g = useGeste();
  const [texte, setTexte] = useState(p.synthese ?? "");
  if (!modifiable) return p.synthese ? <p className="seance-syn">{p.synthese}</p> : null;
  return (
    <details className="seance-det" open={!p.synthese ? undefined : false}>
      <summary className="v-help">{p.synthese ? "Synthèse présentée aux membres" : "Ajouter la synthèse présentée aux membres"}</summary>
      <textarea className="v-input" rows={3} value={texte} onChange={(e) => setTexte(e.target.value)} placeholder="Rapport consolidé : conclusions des experts, points à trancher…" />
      <div className="ses-a">
        <button type="button" className="v-btn ghost sm" disabled={g.envoi || texte === (p.synthese ?? "")} onClick={() => g.lancer(() => (enregistrer ? enregistrer(texte) : pointAction(p.id, { synthese: texte })))}>
          Enregistrer la synthèse
        </button>
        <span className="v-help">Les membres la lisent une fois leur déclaration d&apos;intérêts signée.</span>
      </div>
      <Retour r={g.retour} />
    </details>
  );
}

function AvisPoint({ p, quorum }: { p: PointLu; quorum: number }) {
  const g = useGeste();
  const [avis, setAvis] = useState<string | null>(p.avis ?? p.majoritaire);
  const [motif, setMotif] = useState(p.motif ?? "");
  const choisi = p.possibles.find((a) => a.code === avis);
  const votes = p.decompte.reduce((t, d) => t + d.n, 0);
  return (
    <div className="seance-avis">
      <p className="v-help" style={{ margin: 0 }}>
        {p.votants} {p.votants > 1 ? "membres présents prennent" : "membre présent prend"} part à l&apos;avis (quorum {quorum})
        {p.deports.length ? ` · ${p.deports.join(", ")} ${p.deports.length > 1 ? "se sont déportés" : "s'est déporté"}` : ""}
        {votes ? ` · votes : ${p.decompte.filter((d) => d.n).map((d) => `${d.libelle} ${d.n}`).join(", ")}` : " · aucun vote transmis"}
      </p>
      {p.votants < quorum ? (
        <p className="frm-e" style={{ margin: 0 }}>
          Quorum non atteint pour ce dossier : retirez-le avec un motif, il sera reporté.
        </p>
      ) : (
        <>
          <div className="chips" role="group" aria-label={`Avis sur ${p.numero}`}>
            {p.possibles.map((a) => (
              <button key={a.code} type="button" className="chip" aria-pressed={avis === a.code} onClick={() => setAvis(a.code)}>
                {a.libelle}
                {p.majoritaire === a.code ? <span className="o-n">majorité</span> : null}
              </button>
            ))}
          </div>
          {choisi?.motif || motif ? (
            <textarea
              className="v-input"
              rows={2}
              aria-label={`Motif : ${p.numero}`}
              placeholder="Motif, repris au procès-verbal et dans la notification au demandeur"
              value={motif}
              onChange={(e) => setMotif(e.target.value)}
            />
          ) : null}
          <div className="ses-a">
            <button
              type="button"
              className="v-btn sm"
              disabled={g.envoi || !avis || (avis === p.avis && motif === (p.motif ?? ""))}
              onClick={() => g.lancer(() => avisAction(p.id, avis!, motif))}
            >
              {p.avis ? "Modifier l'avis" : "Arrêter l'avis"}
            </button>
            {p.avis ? <span className="v-help">Modifiable jusqu&apos;à la clôture.</span> : null}
          </div>
        </>
      )}
      <Retour r={g.retour} />
    </div>
  );
}

function Cloture({ f }: { f: FicheSeance }) {
  const g = useGeste();
  const [confirmer, setConfirmer] = useState(false);
  const arretes = f.points.filter((p) => p.avis).length + f.cas.filter((p) => p.classification).length;
  const reportes = f.points.length + f.cas.length - arretes;
  return (
    <div className="v-card boite seance-clo">
      <b>Clore la séance</b>
      <p className="v-help" style={{ margin: 0 }}>
        {arretes} {arretes > 1 ? "avis s'appliqueront" : "avis s'appliquera"} aux dossiers et aux cas
        {reportes ? ` ; ${reportes} ${reportes > 1 ? "dossiers sans avis seront reportés" : "dossier sans avis sera reporté"} à une séance ultérieure` : ""}. Le
        procès-verbal sera arrêté et son empreinte gardée : rien ne changera plus.
      </p>
      <div className="ses-a">
        {confirmer ? (
          <>
            <button type="button" className="v-btn sm" disabled={g.envoi} onClick={() => g.lancer(() => cloturerAction(f.seance.id))}>
              Confirmer la clôture
            </button>
            <button type="button" className="lien" onClick={() => setConfirmer(false)}>
              Revenir
            </button>
          </>
        ) : (
          <button type="button" className="v-btn ghost sm" onClick={() => setConfirmer(true)}>
            <Icone n="verrou" s={16} />
            Clore la séance
          </button>
        )}
      </div>
      <Retour r={g.retour} />
    </div>
  );
}

// ── Participants ────────────────────────────────────────────────────────

function Groupe({ t, n, vide, children }: { t: string; n: ReactNode; vide?: string; children: ReactNode[] }) {
  return (
    <section className="pt-g">
      <h4>
        {t} <span>{n}</span>
      </h4>
      {children.length ? children : vide ? <p className="v-help" style={{ margin: "4px 0" }}>{vide}</p> : null}
    </section>
  );
}

const DECLARATION = { signee: ["Déclaration signée", "t-fait"], a_completer: ["Déclaration à compléter", "t-warn"] } as const;

function Participants({ f, rapporteurs, nb }: { f: FicheSeance; rapporteurs: [string, string][]; nb: number }) {
  const g = useGeste();
  const s = f.seance;
  const prep = f.peutPreparer;
  const convoques = f.membres.filter((m) => m.convoque).length;
  const tenue = s.statut === "ouverte" || s.statut === "close";
  return (
    <div className="ses-p">
      {f.peutOuvrir ? <Ouverture f={f} /> : null}
      <Groupe t="Membres de l'instance" n={`${convoques} / ${f.membres.length}`} vide="Aucun membre sous mandat à cette date : l'administration nomme les membres (Instances et mandats).">
        {f.membres.map((m) => (
          <div key={m.mandatId} className={`pt-l${m.convoque ? "" : " off"}`}>
            <Avatar nom={m.nom} s={30} />
            <span className="pt-t">
              <b>{m.nom}</b>
              <small>
                {LIBELLES_QUALITE[m.qualite]} · {m.discipline}
              </small>
            </span>
            {tenue && m.convoque ? (
              <span className={`v-tag ${m.present ? "t-fait" : "t-neutre"}`}>{m.present ? "Présent" : "Absent"}</span>
            ) : m.declaration ? (
              <span className={`v-tag ${DECLARATION[m.declaration][1]}`}>
                {DECLARATION[m.declaration][0]}
                {m.conflits ? ` · ${m.conflits} lien${m.conflits > 1 ? "s" : ""}` : ""}
              </span>
            ) : s.jalons.convoqueeLe && m.convoque ? (
              <span className="v-tag t-cours">Convoqué</span>
            ) : null}
            {prep ? (
              <button
                type="button"
                role="switch"
                className="v-switch"
                aria-checked={m.convoque}
                aria-label={`Convoquer ${m.nom}`}
                disabled={g.envoi}
                onClick={() => g.lancer(() => convoquerAction(s.id, m.mandatId, !m.convoque))}
              />
            ) : null}
          </div>
        ))}
      </Groupe>
      <Groupe t="Rapporteurs" n={rapporteurs.length} vide="Choisissez le rapporteur de chaque dossier : il est convoqué d'office.">
        {rapporteurs.map(([id, nom]) => (
          <div key={id} className="pt-l">
            <Avatar nom={nom} s={30} />
            <span className="pt-t">
              <b>{nom}</b>
              <small>{f.instance.roleLibelle}</small>
            </span>
            <span className="v-help">d&apos;office</span>
          </div>
        ))}
      </Groupe>
      <Groupe t="Invités" n={f.invites.length}>
        {f.invites.map((x) => (
          <div key={x.id} className="pt-l">
            <Avatar nom={x.nom} s={30} />
            <span className="pt-t">
              <b>{x.nom}</b>
              <small>{x.qualite}</small>
            </span>
            {tenue ? <span className={`v-tag ${x.present ? "t-fait" : "t-neutre"}`}>{x.present ? "Présent" : "Absent"}</span> : null}
            {prep ? (
              <button type="button" className="ag-b" disabled={g.envoi} onClick={() => g.lancer(() => retirerInviteAction(x.id))} aria-label={`Retirer ${x.nom}`}>
                <Icone n="croix" s={14} />
              </button>
            ) : null}
          </div>
        ))}
      </Groupe>
      {prep ? <Inviter seance={s.id} /> : null}
      {prep ? (
        <div className="ses-a">
          <span className={`v-help${convoques < f.instance.quorum ? " ko" : ""}`}>
            {f.manque ?? `Quorum : ${f.instance.quorum} membres ; ${convoques} convoqués.`}
          </span>
          <span className="esp" />
          <button type="button" className="v-btn sm" disabled={g.envoi || !!f.manque} onClick={() => g.lancer(() => convocationsAction(s.id))}>
            <Icone n="envoi" s={16} />
            {s.jalons.convoqueeLe ? "Renvoyer la convocation" : `Envoyer les convocations (${nb})`}
          </button>
        </div>
      ) : null}
      <Retour r={g.retour} />
    </div>
  );
}

function Inviter({ seance }: { seance: string }) {
  const g = useGeste();
  const [nom, setNom] = useState("");
  const [qualite, setQualite] = useState("");
  const ok = nom.trim().length > 2;
  return (
    <form
      className="pt-inv"
      onSubmit={(e) => {
        e.preventDefault();
        if (ok) g.lancer(() => inviterAction(seance, nom.trim(), qualite.trim() || "Invité"), (r) => (r.ok ? (setNom(""), setQualite("")) : null));
      }}
    >
      <input className="v-input" value={nom} onChange={(e) => setNom(e.target.value)} placeholder="Nom de l'invité" aria-label="Nom de l'invité" />
      <input className="v-input" value={qualite} onChange={(e) => setQualite(e.target.value)} placeholder="Qualité (expert, observateur…)" aria-label="Qualité" />
      <button type="submit" className="v-btn ghost sm" disabled={!ok || g.envoi}>
        <Icone n="plus" s={16} w={2} />
        Inviter
      </button>
      {g.retour?.erreurs ? <Retour r={g.retour} /> : null}
    </form>
  );
}

function Ouverture({ f }: { f: FicheSeance }) {
  const g = useGeste();
  const convoques = f.membres.filter((m) => m.convoque);
  const [presents, setPresents] = useState<string[]>([]);
  const [invites, setInvites] = useState<string[]>([]);
  const basculer = (l: string[], set: (x: string[]) => void, id: string) => set(l.includes(id) ? l.filter((x) => x !== id) : [...l, id]);
  const q = f.instance.quorum;
  return (
    <div className="v-card boite seance-clo">
      <b>Ouvrir la séance : présences</b>
      <p className="v-help" style={{ margin: 0 }}>
        Cochez les membres présents. La séance s&apos;ouvre si {q} au moins le sont ; un membre qui a déclaré un lien sur un dossier ne prend pas part à son avis.
      </p>
      {convoques.map((m) => (
        <label key={m.mandatId} className="check">
          <input type="checkbox" checked={presents.includes(m.mandatId)} onChange={() => basculer(presents, setPresents, m.mandatId)} />
          <span>
            {m.nom} <span className="v-help">· {LIBELLES_QUALITE[m.qualite]}{m.declaration ? "" : " · déclaration non signée"}</span>
          </span>
        </label>
      ))}
      {f.invites.map((x) => (
        <label key={x.id} className="check">
          <input type="checkbox" checked={invites.includes(x.id)} onChange={() => basculer(invites, setInvites, x.id)} />
          <span>
            {x.nom} <span className="v-help">· invité, {x.qualite}</span>
          </span>
        </label>
      ))}
      <div className="ses-a">
        <span className={`v-help${presents.length < q ? " ko" : ""}`}>
          {presents.length} présent{presents.length > 1 ? "s" : ""} sur {q} requis
        </span>
        <span className="esp" />
        <button type="button" className="v-btn sm" disabled={g.envoi || presents.length < q} onClick={() => g.lancer(() => ouvrirAction(f.seance.id, presents, invites))}>
          Ouvrir la séance
        </button>
      </div>
      <Retour r={g.retour} />
    </div>
  );
}

// ── Lieu ────────────────────────────────────────────────────────────────

function Lieu({ f, jour }: { f: FicheSeance; jour: string }) {
  const s = f.seance;
  const g = useGeste();
  const a = useGeste();
  const [v, setV] = useState({
    libelle: s.libelle,
    date: s.date,
    debut: s.debut,
    fin: s.fin,
    forme: s.forme,
    salle: s.salle ?? "",
    adresse: s.adresse ?? "",
    visio: s.visio ?? "",
    informations: s.informations ?? "",
    extraordinaire: s.extraordinaire,
  });
  const [motif, setMotif] = useState<string | null>(null);
  const maj = (x: Partial<typeof v>) => setV({ ...v, ...x });
  const e = g.erreurs;
  if (!f.peutPreparer) {
    return (
      <div className="ses-p">
        <dl className="seance-dl">
          <dt>Forme</dt>
          <dd>{LIBELLES_FORME[s.forme]}</dd>
          <dt>Horaire</dt>
          <dd>
            {s.debut} – {s.fin}
          </dd>
          {s.salle ? (
            <>
              <dt>Salle</dt>
              <dd>
                {s.salle}
                {s.adresse ? `, ${s.adresse}` : ""}
              </dd>
            </>
          ) : null}
          {s.visio ? (
            <>
              <dt>Visioconférence</dt>
              <dd>{s.visio}</dd>
            </>
          ) : null}
          {s.informations ? (
            <>
              <dt>Informations</dt>
              <dd>{s.informations}</dd>
            </>
          ) : null}
        </dl>
      </div>
    );
  }
  const champ = (k: keyof typeof v, l: string, type = "text", extra?: ReactNode) => (
    <label className="seance-ch">
      <span className="v-help">{l}</span>
      <input className="v-input" type={type} value={String(v[k])} onChange={(ev) => maj({ [k]: ev.target.value } as Partial<typeof v>)} min={type === "date" ? jour : undefined} />
      {e[k] ? <span className="hm-err">{e[k]}</span> : null}
      {extra}
    </label>
  );
  return (
    <div className="ses-p">
      <div className="grille2">
        {champ("libelle", "Intitulé")}
        {champ("date", "Date", "date")}
      </div>
      <div className="chips" role="group" aria-label="Forme">
        {FORMES.map((x) => (
          <button key={x} type="button" className="chip" aria-pressed={v.forme === x} onClick={() => maj({ forme: x })}>
            {LIBELLES_FORME[x]}
          </button>
        ))}
      </div>
      <div className="grille2">
        {champ("debut", "Début", "time")}
        {champ("fin", "Fin", "time")}
      </div>
      {v.forme !== "en_ligne" ? (
        <div className="grille2">
          {champ("salle", "Salle")}
          {champ("adresse", "Adresse")}
        </div>
      ) : null}
      {v.forme !== "sur_place" ? champ("visio", "Lien de visioconférence", "url") : null}
      <label className="seance-ch">
        <span className="v-help">Informations pratiques</span>
        <textarea className="v-input" rows={2} value={v.informations} placeholder="Accès, stationnement, pièce d'identité…" onChange={(ev) => maj({ informations: ev.target.value })} />
      </label>
      <label className="check">
        <input type="checkbox" checked={v.extraordinaire} onChange={(ev) => maj({ extraordinaire: ev.target.checked })} />
        <span>Séance extraordinaire</span>
      </label>
      <div className="ses-a">
        <button type="button" className="v-btn sm" disabled={g.envoi} onClick={() => g.lancer(() => modifierSeanceAction(s.id, JSON.stringify(v)))}>
          Enregistrer
        </button>
        {s.jalons.convoqueeLe ? <span className="v-help">Les convoqués sont prévenus de chaque changement.</span> : null}
        <span className="esp" />
        <button type="button" className="lien" onClick={() => setMotif(motif === null ? "" : null)}>
          Annuler la séance
        </button>
      </div>
      <Retour r={g.retour} />
      {motif !== null ? (
        <div className="v-card boite seance-clo">
          <label className="v-help" htmlFor="annulation">
            Motif de l&apos;annulation : les dossiers inscrits redeviennent prêts{s.jalons.convoqueeLe ? ", les convoqués sont prévenus" : ""}.
          </label>
          <textarea id="annulation" className="v-input" rows={2} value={motif} onChange={(ev) => setMotif(ev.target.value)} />
          <div className="ses-a">
            <button type="button" className="v-btn sm" disabled={a.envoi || motif.trim().length < 3} onClick={() => a.lancer(() => annulerSeanceAction(s.id, motif))}>
              Annuler la séance
            </button>
            <button type="button" className="lien" onClick={() => setMotif(null)}>
              Revenir
            </button>
          </div>
          <Retour r={a.retour} />
        </div>
      ) : null}
    </div>
  );
}
