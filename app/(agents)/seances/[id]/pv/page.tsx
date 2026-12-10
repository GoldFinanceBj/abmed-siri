import Link from "next/link";
import { notFound } from "next/navigation";
import { Coquille } from "@/composants/coquille";
import { Imprimer } from "@/composants/imprimer";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { dateLongue, formatHorodatage } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { procesVerbal, type ProcesVerbal } from "@/modules/homologation/commission";
import { LIBELLES_FORME, LIBELLES_QUALITE, type Qualite } from "@/modules/homologation/commission-regles";

export const metadata = { title: "Procès-verbal · SIRI" };

// Procès-verbal d'une séance : arrêté à la clôture (contenu figé, empreinte
// SHA-256 recalculée à chaque lecture), ou projet pendant la séance. Le
// secrétariat et les membres convoqués le lisent et l'impriment.

const qualite = (q: string) => LIBELLES_QUALITE[q as Qualite] ?? q;

export default async function PV({ params }: { params: Promise<{ id: string }> }) {
  const compte = await exigerCompte("agents");
  const { id } = await params;
  const { pays, infos } = await paysCourant();
  let pv: ProcesVerbal;
  try {
    pv = await procesVerbal(base(pays), compte, id);
  } catch (e) {
    if (e instanceof Introuvable) notFound();
    throw e;
  }
  const c = pv.contenu;
  const presents = c.membres.filter((m) => m.present);
  const absents = c.membres.filter((m) => !m.present);
  const examines = c.points.filter((p) => !p.retrait);
  const reportes = c.points.filter((p) => p.retrait);
  const casExamines = (c.cas ?? []).filter((p) => !p.retrait);
  const casReportes = (c.cas ?? []).filter((p) => p.retrait);
  return (
    <Coquille compte={compte} pays={infos} actif="/seances" groupe="Mon travail" titre="Procès-verbal">
      <div className="ent-p pv-ent">
        <div>
          <div className="v-kicker">
            {c.instance.sigle} · {c.seance.libelle}
          </div>
          <h1 className="titre">{pv.statut === "close" ? "Procès-verbal" : "Projet de procès-verbal"}</h1>
        </div>
        <div className="ses-a">
          <Link className="lien" href={`/seances/${pv.seanceId}`}>
            Retour à la séance
          </Link>
          <Imprimer />
        </div>
      </div>
      <article className="v-card boite pvs">
        {pv.statut !== "close" ? (
          <p className="pv-projet">Projet : la séance est en cours. Le procès-verbal est arrêté à la clôture.</p>
        ) : pv.intact ? (
          <p className="pv-ok">Procès-verbal arrêté, intact : son contenu correspond à l&apos;empreinte gardée à la clôture.</p>
        ) : (
          <p className="frm-e">Attention : le contenu ne correspond plus à l&apos;empreinte gardée à la clôture. Signalez-le à l&apos;administrateur.</p>
        )}
        <header className="pv-h">
          <div className="v-kicker">{c.instance.libelle}</div>
          <h2 className="v-h2">
            {c.seance.libelle}
            {c.seance.extraordinaire ? " (séance extraordinaire)" : ""}
          </h2>
          <p className="v-help" style={{ margin: 0 }}>
            Séance du {dateLongue(c.seance.date)}, de {c.seance.debut} à {c.seance.fin} · {LIBELLES_FORME[c.seance.forme].toLowerCase()}
            {c.seance.lieu ? `, ${c.seance.lieu}` : ""}
          </p>
        </header>

        <section>
          <h3>Présences</h3>
          <p>
            {presents.length} {presents.length > 1 ? "membres présents" : "membre présent"} sur {c.membres.length}{" "}
            {c.membres.length > 1 ? "convoqués" : "convoqué"} (quorum : {c.instance.quorum}).
          </p>
          <ul className="pv-l">
            {presents.map((m) => (
              <li key={m.nom}>
                {m.nom} — {qualite(m.qualite)}, {m.discipline}
              </li>
            ))}
          </ul>
          {absents.length ? <p className="v-help">Absents : {absents.map((m) => `${m.nom} (${qualite(m.qualite).toLowerCase()})`).join(", ")}.</p> : null}
          {c.invites.length ? (
            <p className="v-help">Invités : {c.invites.map((x) => `${x.nom}, ${x.qualite}${x.present ? "" : " (absent)"}`).join(" ; ")}.</p>
          ) : null}
        </section>

        <section>
          <h3>Dossiers examinés</h3>
          {examines.length ? (
            <ol className="pv-pts">
              {examines.map((p) => (
                <li key={p.numero}>
                  <b>
                    {p.numero} · {p.objet}
                  </b>
                  <div className="v-help">
                    {p.demandeur ? `${p.demandeur} · ` : ""}Rapporteur : {p.rapporteur ?? "—"}
                  </div>
                  {p.deports.length ? <div className="v-help">Ne prennent pas part (lien d&apos;intérêts déclaré) : {p.deports.join(", ")}.</div> : null}
                  {p.votes.some((v) => v.n) ? (
                    <div className="v-help">
                      Votes des membres : {p.votes.filter((v) => v.n).map((v) => `${v.libelle} ${v.n}`).join(", ")}.
                    </div>
                  ) : null}
                  <p style={{ margin: "6px 0 0" }}>
                    Avis de l&apos;instance : <b>{p.avis ?? "non arrêté"}</b>
                    {p.motif ? ` — ${p.motif}` : ""}
                  </p>
                </li>
              ))}
            </ol>
          ) : (
            <p className="v-help">Aucun dossier examiné.</p>
          )}
        </section>

        {reportes.length ? (
          <section>
            <h3>Dossiers retirés ou reportés</h3>
            <ul className="pv-l">
              {reportes.map((p) => (
                <li key={p.numero}>
                  {p.numero} · {p.objet} — {p.retrait}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {casExamines.length ? (
          <section>
            <h3>Cas de vigilance examinés</h3>
            <ol className="pv-pts">
              {casExamines.map((p) => (
                <li key={p.numero}>
                  <b>
                    {p.numero} · {p.nature} · {p.produit}
                  </b>
                  <div className="v-help">
                    {p.effet} · Rapporteur : {p.rapporteur ?? "—"}
                  </div>
                  <div className="v-help">Question posée : {p.question}</div>
                  {p.deports.length ? <div className="v-help">Ne prennent pas part (lien d&apos;intérêts déclaré) : {p.deports.join(", ")}.</div> : null}
                  <p style={{ margin: "6px 0 0" }}>
                    Avis de l&apos;instance : <b>{p.classification ?? "non arrêté"}</b>
                    {p.conclusion ? ` — ${p.conclusion}` : ""}
                  </p>
                  {p.recommandation ? <p style={{ margin: "4px 0 0" }}>Recommandation : {p.recommandation}</p> : null}
                </li>
              ))}
            </ol>
          </section>
        ) : null}

        {casReportes.length ? (
          <section>
            <h3>Cas retirés ou reportés</h3>
            <ul className="pv-l">
              {casReportes.map((p) => (
                <li key={p.numero}>
                  {p.numero} · {p.nature} — {p.retrait}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <footer className="pv-f">
          {c.close ? (
            <p style={{ margin: 0 }}>
              Séance close le {formatHorodatage(c.close.le, infos.fuseau)} par {c.close.par}.
            </p>
          ) : null}
          {pv.empreinte ? (
            <p className="v-help" style={{ margin: 0 }}>
              Empreinte SHA-256 : <code className="hash">{pv.empreinte}</code>
            </p>
          ) : null}
        </footer>
      </article>
    </Coquille>
  );
}
