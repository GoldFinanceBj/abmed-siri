import Link from "next/link";
import type { CSSProperties } from "react";
import { Coquille } from "@/composants/coquille";
import { PiecesDossier } from "@/composants/dossier/pieces";
import { Icone } from "@/composants/icones";
import { prm, type Params } from "@/composants/referentiels/commun";
import { Tiroir } from "@/composants/tiroir";
import type { Compte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { pluriel } from "@/lib/format";
import type { Pays } from "@/lib/pays";
import { paysCourant } from "@/lib/requete-pays";
import type { Piece } from "@/modules/ged/pieces";
import { donneesGbt, preuvesVersees } from "@/modules/pilotage/gbt";
import { preuvesProduites, type Indicateur } from "@/modules/pilotage/gbt-regles";
import { numeroIndicateur } from "@/modules/pilotage/gbt-objet";
import { donneesPilotage } from "@/modules/pilotage/pilotage";

// Preuves GBT (GBT-SR02.02 à SR09.08, offre § 2.5, indicateur 39) : pour
// chaque indicateur de l'outil de l'OMS visé, les preuves que SIRI produit
// seul, ce qui manque, et les pièces versées par l'agence. Les droits sont
// vérifiés par la page avant (peutPiloter).

const css = (o: Record<string, string | number>) => o as CSSProperties;
const BASE = "/pilotage/gbt";

export async function EcranGbt({ compte, params }: { compte: Compte; params: Params }) {
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const { trajets, contexte } = await donneesPilotage(sql, infos.fuseau);
  const courante = Number(contexte.jour.slice(0, 4));
  const a = Number(prm(params, "annee"));
  const annee = Number.isInteger(a) && a >= 2020 && a <= courante ? a : courante;
  const { indicateurs } = await donneesGbt(sql, compte, { annee, jour: contexte.jour, trajets, contexte });
  const { prets, total } = preuvesProduites(indicateurs);
  const suffixe = annee === courante ? "" : `annee=${annee}`;
  const lien = (o: { i?: string } = {}) => {
    const p = new URLSearchParams(suffixe);
    if (o.i) p.set("i", o.i);
    const s = p.toString();
    return s ? `${BASE}?${s}` : BASE;
  };
  const code = prm(params, "i") ?? "";
  const choisi = indicateurs.find((x) => x.code === code) ?? null;
  const versees = choisi ? await preuvesVersees(sql, compte, choisi.code) : null;
  return (
    <Coquille compte={compte} pays={infos} actif={BASE} groupe="Pilotage" titre="Preuves GBT">
      <div className="v-kicker">Évaluation de l&apos;OMS · outil mondial de référence (GBT)</div>
      <h1 className="titre">Preuves GBT</h1>
      <p className="v-muted chapo">
        L&apos;OMS note l&apos;{infos.agence} indicateur par indicateur. Pour chacun, SIRI rassemble les preuves issues du travail quotidien de {annee}
        {annee === courante ? " (à ce jour)" : ""}.{" "}
        {annee === courante ? <Link href={`${BASE}?annee=${annee - 1}`}>Voir {annee - 1}</Link> : <Link href={BASE}>Revenir à {courante}</Link>}
      </p>
      <div className="gbt-s">
        <span>
          <b className="v-num">{prets}</b> {prets > 1 ? "indicateurs prêts" : "indicateur prêt"} sur {total}
        </span>
        <div className={`barre${prets === total ? " ok" : ""}`}>
          <i style={{ width: `${Math.round((prets / total) * 100)}%` }} />
        </div>
        <a className="v-btn ghost sm" href={`${BASE}/export?annee=${annee}`}>
          <Icone n="telecharger" s={15} />
          Exporter le dossier
        </a>
      </div>
      <div className="gbt-l">
        {indicateurs.map((g, i) => {
          const n = g.preuves.length + g.versees;
          return (
            <Link key={g.code} className="gbt" href={lien({ i: g.code })} scroll={false} style={css({ "--i": i })}>
              <b className="gbt-c">{g.code === "PERF" ? "Fonctions" : g.code}</b>
              <span className="gbt-q">
                {g.question}
                <small>
                  {pluriel(n, "preuve", "preuves")}
                  {g.pret ? "" : g.manque.length > 1 ? ` · il manque ${g.manque.length} éléments` : " · il manque un élément"}
                </small>
              </span>
              <span className={`v-tag ${g.pret ? "t-fait" : "t-warn"}`}>{g.pret ? "Prêt" : "À compléter"}</span>
              <Icone n="chevron" s={16} />
            </Link>
          );
        })}
      </div>
      {code ? (
        choisi && versees ? (
          <PanneauIndicateur g={choisi} annee={annee} fermer={lien()} pieces={versees.pieces} peutVerser={versees.peutVerser} pays={infos} />
        ) : (
          <Tiroir fermer={lien()} kicker="Indicateur GBT" titre="Indicateur introuvable">
            <p className="v-help">Cet indicateur n&apos;existe pas.</p>
          </Tiroir>
        )
      ) : null}
    </Coquille>
  );
}

function PanneauIndicateur({
  g,
  annee,
  fermer,
  pieces,
  peutVerser,
  pays,
}: {
  g: Indicateur;
  annee: number;
  fermer: string;
  pieces: Piece[];
  peutVerser: boolean;
  pays: Pays;
}) {
  return (
    <Tiroir fermer={fermer} kicker="Indicateur GBT" titre={`Indicateur ${g.code}`} large>
      <header className="ent">
        <div className="chips">
          <span className={`v-tag ${g.pret ? "t-fait" : "t-warn"}`}>{g.pret ? "Prêt" : "À compléter"}</span>
        </div>
        <h2 className="v-h2">{g.question}</h2>
        <p className="v-muted">
          {g.code === "PERF" ? "" : `Indicateur ${g.code} · `}
          {g.intitule}
        </p>
      </header>
      <section className="sec">
        <div className="sec-h">
          <div>
            <h2>Les preuves</h2>
          </div>
        </div>
        <div className="fl-l">
          {g.preuves.map((p, i) => {
            const corps = (
              <>
                <span className="fl-t">
                  <b>{p.titre}</b>
                  <small>{p.sous}</small>
                </span>
                {p.niv === "warn" ? <span className="v-tag t-warn">À examiner</span> : <i />}
                {p.lien ? <Icone n="chevron" s={16} /> : <i />}
              </>
            );
            return p.lien ? (
              <Link key={i} className="fl" href={p.lien} style={css({ "--i": i })}>
                {corps}
              </Link>
            ) : (
              <div key={i} className="fl fl-x" style={css({ "--i": i })}>
                {corps}
              </div>
            );
          })}
        </div>
      </section>
      {g.manque.length ? (
        <div className="v-card boite manque">
          <div className="v-kicker">Ce qui manque</div>
          {g.manque.map((m) => (
            <p key={m}>{m}</p>
          ))}
        </div>
      ) : null}
      <section className="sec">
        <div className="sec-h">
          <div>
            <h2>Pièces versées par l&apos;agence</h2>
          </div>
        </div>
        <p className="v-help">
          {g.attendue
            ? `Attendue : ${g.attendue.toLowerCase()}. `
            : "Ce que SIRI ne produit pas seul (procédure signée, compte rendu, décision) se verse ici. "}
          Ces pièces restent internes à l&apos;agence.
        </p>
        <PiecesDossier
          objet="indicateur_gbt"
          numero={numeroIndicateur(g.code)}
          pieces={pieces}
          peutDeposer={peutVerser}
          vue="agent"
          pays={pays}
          partie={null}
          vide={peutVerser ? "Aucune pièce versée." : "Aucune pièce versée. Verser une preuve demande le droit des preuves GBT."}
        />
      </section>
      <div className="acts">
        <a className="v-btn ghost" href={`${BASE}/export?annee=${annee}&i=${encodeURIComponent(g.code)}`}>
          <Icone n="telecharger" s={16} />
          Exporter cet indicateur
        </a>
      </div>
    </Tiroir>
  );
}
