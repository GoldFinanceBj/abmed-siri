import Link from "next/link";
import type { CSSProperties } from "react";
import { Avatar } from "@/composants/avatar";
import { AttributionEtape, FormulaireMessage, IssuesEtape } from "@/composants/dossier/gestes";
import { DocumentsDossier } from "@/composants/dossier/documents";
import { PiecesDossier } from "@/composants/dossier/pieces";
import { Icone } from "@/composants/icones";
import { peut, peutAgirSurEtape, peutEcrireSurDossier, type Compte } from "@/lib/autorisation";
import { formatDate, formatHorodatage } from "@/lib/format";
import { LIBELLES_ACTION } from "@/lib/journal";
import type { Pays } from "@/lib/pays";
import { libelleDeclencheur } from "@/modules/circuits/declencheurs";
import type { Etape } from "@/modules/circuits/definition";
import { situation, type Niveau } from "@/modules/circuits/corbeille";
import { joursOuvresEntre } from "@/modules/circuits/jours-ouvres";
import type { EtapeOuverte } from "@/modules/circuits/moteur";
import type { ModeleDisponible } from "@/modules/documents/documents";
import type { DocumentVisible } from "@/modules/documents/gestes";
import type { Fiche, LigneEtape, LigneJournal, Message } from "@/modules/dossiers/fiche";
import type { Piece } from "@/modules/ged/pieces";

// La fiche d'un dossier, d'après l'écran « Dossier » de la maquette validée :
// bandeau d'étape (où il en est, chez qui, ce que l'on peut faire), puis le
// processus (à venir, en cours, fait), le journal du dossier, et les échanges
// avec le demandeur. Un agent et un demandeur voient la même fiche ; le
// demandeur ne voit ni le nom des agents, ni leurs motifs internes, ni le journal.

export type Vue = "agent" | "usager";
export type Onglet = "processus" | "pieces" | "documents" | "journal";

export type ProprietesFiche = {
  compte: Compte;
  pays: Pays;
  fiche: Fiche;
  jour: string;
  feries: ReadonlySet<string>;
  vue: Vue;
  onglet: Onglet;
  /** Adresse de la fiche, pour les onglets. */
  adresse: string;
  messages: Message[];
  journal: LigneJournal[];
  /** Agents qui tiennent le rôle de l'étape ouverte (attribution). */
  porteurs: { id: string; nom: string }[];
  pieces: Piece[];
  peutDeposer: boolean;
  documents: DocumentVisible[];
  /** Modèles que ce compte peut produire à la demande. */
  modeles: ModeleDisponible[];
  /** Libellés des modèles que les issues de l'étape ouverte produiront. */
  libellesModeles: ReadonlyMap<string, string>;
  /** Encart propre à la fonction (homologation : demande, redevance, quittance). */
  encart?: React.ReactNode;
};

const MOIS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];
const TAG: Record<Niveau, string> = { crit: "t-alerte", warn: "t-warn", cours: "t-cours", neutre: "t-neutre", fait: "t-fait", reserve: "t-reserve" };

const i = (n: number) => ({ "--i": n }) as CSSProperties;

function Cal({ jour }: { jour: string }) {
  const [, m, j] = jour.split("-");
  return (
    <span className="cal-b" aria-hidden="true">
      <b>{Number(j)}</b>
      <small>{MOIS[Number(m) - 1]}</small>
    </span>
  );
}

function libelleRole(p: ProprietesFiche, role: string | null | undefined): string {
  if (!role) return p.pays.agence;
  return p.vue === "usager" ? p.pays.agence : (p.fiche.roles.get(role) ?? role);
}

/** Qui tient une étape (ouverte ou à venir), tel que la personne qui regarde doit le lire. */
function chez(p: ProprietesFiche, acteur: Etape["acteur"], role: string | null | undefined, attribueNom?: string | null): string {
  if (acteur === "demandeur") return p.vue === "usager" ? "vous" : (p.fiche.demandeurNom ?? "le demandeur");
  if (acteur === "systeme") return "SIRI";
  if (p.vue === "usager") return p.pays.agence;
  return attribueNom ?? libelleRole(p, role);
}

/** Qui a franchi une étape passée. */
function auteur(p: ProprietesFiche, e: LigneEtape): string {
  if (e.acteur === "demandeur") return p.vue === "usager" ? "Vous" : (p.fiche.demandeurNom ?? "Le demandeur");
  if (p.vue === "usager" || !e.parNom) return e.acteur === "systeme" ? "SIRI" : p.pays.agence;
  return e.parNom;
}

function ouverteDe(e: LigneEtape): EtapeOuverte {
  return { id: e.id, etape_code: e.code, role_code: e.roleCode, acteur: e.acteur, attribue_a: e.attribueA, date_entree: e.dateEntree };
}

function avancement(entree: string, echeance: string, jour: string, feries: ReadonlySet<string>): number {
  const total = joursOuvresEntre(entree, echeance, feries);
  if (total <= 0) return jour >= echeance ? 1 : 0;
  return Math.max(0, Math.min(1, joursOuvresEntre(entree, jour, feries) / total));
}

function delaiCible(e: Etape): string {
  if (!e.delai) return "sans délai fixé";
  return `cible ${e.delai.jours} j ${e.delai.unite === "ouvres" ? "ouvrés" : "calendaires"}`;
}

// ── Bandeau ─────────────────────────────────────────────────────────────

function Bandeau({ p }: { p: ProprietesFiche }) {
  const f = p.fiche;
  const o = f.ouverte;
  const faites = f.etapes.filter((e) => e.dateSortie !== null && !e.finale);
  const finale = f.etapes.find((e) => e.finale);
  const suite = f.suite.filter((e) => !e.finale);
  const fin = f.suite.find((e) => e.finale) ?? (finale ? { libelle: finale.libelle } : undefined);
  const n = faites.length + (o ? 1 : 0) + suite.length;
  const rang = faites.length + 1;
  const moi = o ? peutAgirSurEtape(p.compte, f.portee, o.etape, ouverteDe(o.ligne)) : false;
  const etat = !o ? "fini" : o.etape.acteur === "demandeur" ? "attente" : moi ? "moi" : "ailleurs";
  const sit = o?.ligne.echeance ? situation(o.ligne.echeance, p.jour, p.feries) : null;
  const qui = o ? chez(p, o.etape.acteur, o.etape.role, o.ligne.attribueNom) : "";
  const k =
    etat === "fini"
      ? f.statut === "abandonne"
        ? "Dossier abandonné"
        : "Circuit terminé"
      : etat === "attente"
        ? `Horloge arrêtée · chez ${qui}`
        : etat === "moi"
          ? `À vous · étape ${rang} sur ${n}`
          : `Étape ${rang} sur ${n} · chez ${qui}`;
  const sous = !o
    ? `Terminé le ${formatDate(finale?.dateEntree)} ; le dossier reste consultable.`
    : etat === "attente"
      ? `Le délai de ${p.pays.agence} est suspendu jusqu'à ${p.vue === "usager" ? "votre réponse" : "la réponse du demandeur"}.`
      : `${f.circuitLibelle} · étape ouverte le ${formatDate(o.ligne.dateEntree)}${o.ligne.echeance ? ` · échéance le ${formatDate(o.ligne.echeance)}` : ""}`;
  const part = o?.ligne.echeance ? avancement(o.ligne.dateEntree, o.ligne.echeance, p.jour, p.feries) : null;
  const ensuite = suite[0] ?? f.suite.find((e) => e.finale);
  return (
    <section className={`bandeau ${etat}`}>
      <div className="bd-h">
        <div className="bd-t">
          <div className="bd-k">
            {moi ? <span className="pouls-p" aria-hidden="true" /> : null}
            {k}
          </div>
          <h1>{o ? o.etape.libelle : (finale?.libelle ?? "Dossier terminé")}</h1>
          <p>{sous}</p>
        </div>
        <div className="bd-a">
          {sit ? (
            <span className="bd-r">
              <small>{etat === "attente" ? "Réponse" : "Échéance"}</small>
              <b>{sit.reste}</b>
            </span>
          ) : null}
          {moi && o && o.transitions.some((t) => !t.declencheur) ? (
            <IssuesEtape
              dossier={f.id}
              etape={o.ligne.code}
              issues={o.transitions.filter((t) => !t.declencheur).map((t) => ({
                action: t.action,
                libelle: t.libelle,
                motif: t.motif,
                vers: f.definition.etapes.find((x) => x.code === t.vers)?.libelle ?? t.vers,
                documents: t.documents.map((c) => p.libellesModeles.get(c) ?? c),
              }))}
            />
          ) : null}
        </div>
      </div>
      <div className="bd-p" role="img" aria-label={o ? `Étape ${rang} sur ${n}` : "Circuit terminé"}>
        {faites.map((e, k) => (
          <i key={e.id} className="f" style={i(k)} title={`${k + 1}. ${e.libelle}`} />
        ))}
        {o ? (
          <i className={etat === "attente" ? "a" : "c"} style={i(faites.length)} title={`${rang}. ${o.etape.libelle}`}>
            {etat !== "attente" && part !== null ? <s style={{ width: `${Math.round(part * 100)}%` }} /> : null}
          </i>
        ) : null}
        {suite.map((e, k) => (
          <i key={e.code} style={i(rang + k)} title={`${rang + k + 1}. ${e.libelle}`} />
        ))}
      </div>
      <div className="bd-b">
        <span>{f.etapes[0]?.libelle}</span>
        {o && ensuite ? (
          <span className="bd-e">
            <Icone n="suite" s={13} />
            Ensuite : « {ensuite.libelle} »{ensuite.finale ? "" : ` · ${chez(p, ensuite.acteur, ensuite.role)}`}
          </span>
        ) : null}
        <span>{fin?.libelle}</span>
      </div>
    </section>
  );
}

// ── Processus ───────────────────────────────────────────────────────────

function Attribution({ p }: { p: ProprietesFiche }) {
  const o = p.fiche.ouverte;
  if (p.vue !== "agent" || !o || o.etape.acteur !== "agence" || !o.etape.role) return null;
  const c = p.compte;
  const attribuer = peut(c, "dossiers.attribuer");
  let libre: { a: string | null; libelle: string } | null = null;
  if (c.roles.includes(o.etape.role)) {
    if (o.ligne.attribueA === null) libre = { a: c.id, libelle: "Prendre ce dossier" };
    else if ([c.id, ...c.supplee].includes(o.ligne.attribueA)) libre = { a: null, libelle: "Rendre à l'équipe" };
  }
  if (!attribuer && !libre) return null;
  return (
    <AttributionEtape dossier={p.fiche.id} etape={o.ligne.code} actuel={o.ligne.attribueA} choix={attribuer ? p.porteurs : []} libre={libre} />
  );
}

function Chrono({ p }: { p: ProprietesFiche }) {
  const f = p.fiche;
  const o = f.ouverte;
  const faites = f.etapes.filter((e) => e.dateSortie !== null && !e.finale);
  const finale = f.etapes.find((e) => e.finale);
  const rang = faites.length + 1;
  const attente = o?.etape.acteur === "demandeur";
  const moi = o ? peutAgirSurEtape(p.compte, f.portee, o.etape, ouverteDe(o.ligne)) : false;
  const sit = o?.ligne.echeance ? situation(o.ligne.echeance, p.jour, p.feries) : null;
  const concerne = (e: Etape) => (p.vue === "usager" ? e.acteur === "demandeur" : !!e.role && p.compte.roles.includes(e.role));
  const qui = o ? chez(p, o.etape.acteur, o.etape.role, o.ligne.attribueNom) : "";
  return (
    <ol className="chrono">
      {f.suite.length ? (
        <li className="ch-avenir">
          <details>
            <summary className="ch-pl">
              <Icone n="chevron" s={15} />
              <b>À venir</b>
              <span className="o-n">{f.suite.length}</span>
              <span className="v-help">jusqu&apos;à « {f.suite[f.suite.length - 1]!.libelle} »</span>
            </summary>
            <ol className="ch-fut">
              {f.suite.map((e, k) => (
                <li key={e.code} style={i(k)}>
                  <span className="ch-n">{e.finale ? <Icone n="drapeau" s={13} /> : rang + k + 1}</span>
                  <span>
                    <b>{e.libelle}</b>
                    <small>{e.finale ? "Fin du circuit" : `${chez(p, e.acteur, e.role)} · ${delaiCible(e)}`}</small>
                  </span>
                  {!e.finale && concerne(e) ? <span className="vous">vous</span> : null}
                </li>
              ))}
            </ol>
          </details>
        </li>
      ) : null}
      {finale ? (
        <li className="ch-fait ch-fin">
          <Cal jour={finale.dateEntree} />
          <div className="ch-carte">
            <div className="ch-h">
              <div>
                <h4>{finale.libelle}</h4>
                <div className="v-help">{f.statut === "abandonne" ? "Dossier abandonné" : "Circuit terminé"}</div>
              </div>
              <span className={`v-tag ${f.statut === "abandonne" ? "t-neutre" : "t-fait"}`}>{f.statut === "abandonne" ? "Abandonné" : "Terminé"}</span>
            </div>
          </div>
        </li>
      ) : null}
      {o ? (
        <li className={`ch-cours${attente ? " attente" : ""}`}>
          <Cal jour={o.ligne.dateEntree} />
          <div className="ch-carte">
            <div className="ch-h">
              <div>
                <div className="v-kicker">
                  {attente ? "En attente du demandeur" : "En cours"} · étape {rang}
                </div>
                <h3>{o.etape.libelle}</h3>
              </div>
              {sit ? <span className={`v-tag ${TAG[sit.niveau]}`}>{sit.reste}</span> : null}
            </div>
            <div className="ch-qui">
              <Avatar nom={qui} s={26} />
              <span>{moi ? "Vous" : qui}</span>
              {p.vue === "agent" && o.etape.acteur === "agence" ? (
                <span className="v-help">
                  · {libelleRole(p, o.etape.role)}
                  {o.ligne.attribueA ? "" : " · non attribuée"}
                </span>
              ) : null}
            </div>
            {o.ligne.echeance ? (
              <div className="ch-temps">
                <div className={`barre ${sit?.niveau === "crit" ? "crit" : sit?.niveau === "warn" ? "warn" : ""}`}>
                  <i style={{ width: `${Math.round(avancement(o.ligne.dateEntree, o.ligne.echeance, p.jour, p.feries) * 100)}%` }} />
                </div>
                <span className="v-help">
                  ouverte le {formatDate(o.ligne.dateEntree)} · échéance le {formatDate(o.ligne.echeance)}
                </span>
              </div>
            ) : null}
            <div className="ch-att">
              <div className="v-kicker">Issues possibles</div>
              <ul>
                {o.transitions.map((t) => (
                  <li key={t.action}>
                    <Icone n={t.declencheur ? "horloge" : "cible"} s={14} />
                    {t.libelle}
                    {t.declencheur ? <span className="v-help"> · d&apos;elle-même : {libelleDeclencheur(f.fonction, t.declencheur).toLowerCase()}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
            <Attribution p={p} />
          </div>
        </li>
      ) : null}
      {faites
        .slice()
        .reverse()
        .map((e, k) => {
          const duree = joursOuvresEntre(e.dateEntree, e.dateSortie!, p.feries);
          const prevu = e.echeance ? joursOuvresEntre(e.dateEntree, e.echeance, p.feries) : null;
          const hors = e.echeance !== null && e.dateSortie! > e.echeance;
          const par = auteur(p, e);
          return (
            <li className="ch-fait" key={e.id} style={i(k)}>
              <Cal jour={e.dateSortie!} />
              <div className="ch-carte">
                <div className="ch-h">
                  <div>
                    <h4>{e.libelle}</h4>
                    <div className="ch-qui">
                      <Avatar nom={par} s={22} />
                      <span>{par}</span>
                      <span className="v-help">
                        · {e.actionLibelle ?? e.action} · {duree} j{prevu !== null ? ` pour ${prevu} prévus` : ""}
                      </span>
                    </div>
                  </div>
                  {hors ? (
                    <span className="v-tag t-alerte">Hors délai</span>
                  ) : (
                    <span className="ok-p">
                      <Icone n="check" s={13} w={3} />
                    </span>
                  )}
                </div>
                {e.motif && (p.vue === "agent" || e.acteur === "demandeur") ? <p className="v-help ch-motif">Motif : {e.motif}</p> : null}
              </div>
            </li>
          );
        })}
      <li className="ch-fait ch-depot">
        <Cal jour={f.dateDepot} />
        <div className="ch-carte">
          <div className="ch-h">
            <div>
              <h4>Dossier déposé</h4>
              <div className="ch-qui">
                {f.demandeurNom ?? f.organisationNom ? (
                  <>
                    <Avatar nom={(p.vue === "usager" ? "Vous" : (f.demandeurNom ?? f.organisationNom))!} s={22} />
                    <span>{p.vue === "usager" ? "Vous" : (f.demandeurNom ?? f.organisationNom)}</span>
                  </>
                ) : null}
                <span className="v-help">
                  · {f.circuitLibelle}
                  {p.vue === "agent" ? ` (version ${f.circuitVersion})` : ""}
                </span>
              </div>
            </div>
            <span className="ok-p">
              <Icone n="check" s={13} w={3} />
            </span>
          </div>
        </div>
      </li>
    </ol>
  );
}

// ── Journal du dossier ──────────────────────────────────────────────────

function phrase(j: LigneJournal, f: Fiche): string {
  const lib = (code: unknown) => f.definition.etapes.find((e) => e.code === code)?.libelle ?? String(code ?? "");
  const d = j.details;
  switch (j.action) {
    case "creation":
      return "a ouvert le dossier";
    case "transition": {
      const t = f.definition.transitions.find((x) => x.de === d.de && x.action === d.action);
      return `a choisi « ${t?.libelle ?? String(d.action)} » : « ${lib(d.de)} » → « ${lib(d.vers)} »${d.motif ? ` — motif : ${String(d.motif)}` : ""}`;
    }
    case "attribution":
      return d.a ? `a attribué l'étape « ${lib(d.etape)} »` : `a rendu l'étape « ${lib(d.etape)} » à l'équipe`;
    case "message":
      return "a écrit un message";
    case "depot_fichier":
      return `a déposé « ${String(d.nom)} » (version ${String(d.version_numero)})`;
    case "telechargement":
      return `a téléchargé « ${String(d.nom)} » (version ${String(d.version_numero)})`;
    case "analyse_antivirus":
      return d.resultat === "saine"
        ? "a analysé un fichier déposé : aucun virus"
        : d.resultat === "infectee"
          ? `a bloqué un fichier déposé : ${String(d.detail ?? "virus détecté")}`
          : d.resultat === "non_analysee"
            ? "n'a pas analysé un fichier déposé (antivirus absent)"
            : `n'a pas pu analyser un fichier après ${String(d.essais)} essais`;
    case "relance":
      return `a relancé : échéance de « ${lib(d.etape)} » le ${formatDate(d.echeance as string)}`;
    case "depassement":
      return `a signalé le dépassement du délai de « ${lib(d.etape)} »`;
    case "escalade":
      return `a signalé le retard de « ${lib(d.etape)} » à la hiérarchie`;
    default:
      return (LIBELLES_ACTION[j.action] ?? j.action).toLowerCase();
  }
}

function Journal({ p }: { p: ProprietesFiche }) {
  return (
    <>
      <ol className="journal">
        {p.journal.map((j, k) => (
          <li key={j.id} style={i(Math.min(k, 14))}>
            <Avatar nom={j.qui ?? "SIRI"} s={28} />
            <div>
              <div>
                <b>{j.qui ?? "SIRI"}</b> {phrase(j, p.fiche)}
              </div>
              <div className="v-help">
                {formatHorodatage(j.survenuLe, p.pays.fuseau)} · n° {j.id}
              </div>
            </div>
          </li>
        ))}
      </ol>
      <p className="v-help">Journal en ajout seul : chaque entrée porte l&apos;empreinte de la précédente ; rien ne s&apos;efface.</p>
    </>
  );
}

// ── Échanges ────────────────────────────────────────────────────────────

function Echanges({ p }: { p: ProprietesFiche }) {
  const f = p.fiche;
  const avec = p.vue === "usager" ? `avec ${p.pays.agence}` : f.demandeurNom ? `avec ${f.demandeurNom}` : "";
  return (
    <div className="ech">
      <div className="ech-h">
        <Icone n="message" s={17} />
        <b>Échanges</b>
        <span className="v-help">{avec}</span>
      </div>
      <div className="ech-l">
        {!p.messages.length ? (
          <p className="v-help ech-0">
            {f.demandeurId ? "Aucun message." : "Le demandeur n'a pas de compte SIRI : les échanges passent par courrier."}
          </p>
        ) : null}
        {p.messages.map((m) => {
          const mien = m.compteId === p.compte.id;
          const nom = p.vue === "usager" && m.espace === "agents" ? p.pays.agence : m.auteur;
          return (
            <div className={`msg${mien ? " mien" : ""}`} key={m.id}>
              <Avatar nom={nom} s={26} />
              <div>
                <div className="msg-b">{m.texte}</div>
                <div className="v-help">
                  {mien ? "Vous" : nom} · {formatHorodatage(m.creeLe, p.pays.fuseau)}
                </div>
              </div>
            </div>
          );
        })}
      </div>
      {peutEcrireSurDossier(p.compte, f.portee) ? (
        <FormulaireMessage numero={f.numero} placeholder={p.vue === "usager" ? `Écrire à ${p.pays.agence}…` : "Écrire au demandeur…"} />
      ) : null}
    </div>
  );
}

// ── Fiche ───────────────────────────────────────────────────────────────

function Informations({ p }: { p: ProprietesFiche }) {
  const f = p.fiche;
  return (
    <section className="v-card dos-i" aria-label="Informations">
      <div className="dos-i-t">
        <div className="v-kicker">{f.numero}</div>
        <div className="dos-o">{f.objet}</div>
      </div>
      <dl className="defs-l">
        {f.demandeurNom || f.organisationNom ? (
          <>
            <dt>Demandeur</dt>
            <dd>
              {f.demandeurNom ?? f.organisationNom}
              {f.demandeurNom && f.organisationNom ? <small>{f.organisationNom}</small> : null}
            </dd>
          </>
        ) : null}
        <dt>Déposé le</dt>
        <dd>{formatDate(f.dateDepot)}</dd>
        {f.echeanceGlobale ? (
          <>
            <dt>Délai global</dt>
            <dd>
              {formatDate(f.echeanceGlobale)}
              {f.delaiGlobalJours !== null ? (
                <small>
                  {f.delaiGlobalJours} j{f.joursArret ? ` + ${f.joursArret} j d'horloge arrêtée` : ""}
                </small>
              ) : null}
            </dd>
          </>
        ) : null}
        <dt>Procédure</dt>
        <dd>
          {f.circuitLibelle}
          {p.vue === "agent" ? <small>version {f.circuitVersion} du circuit</small> : null}
        </dd>
      </dl>
    </section>
  );
}

export function FicheDossier(p: ProprietesFiche) {
  // Le demandeur n'a pas de journal : l'onglet le ramène au processus.
  const onglet: Onglet = p.vue === "usager" && p.onglet === "journal" ? "processus" : p.onglet;
  return (
    <>
      <Bandeau p={p} />
      <div className="dos-g">
        <div className="dos-c">
          <Informations p={p} />
          {p.encart}
          <div className="onglets" role="tablist">
            <Link role="tab" href={p.adresse} aria-selected={onglet === "processus"} scroll={false}>
              <Icone n="activite" s={16} />
              Processus
            </Link>
            <Link role="tab" href={`${p.adresse}?o=pieces`} aria-selected={onglet === "pieces"} scroll={false}>
              <Icone n="trombone" s={16} />
              Pièces<span className="o-n">{p.pieces.length}</span>
            </Link>
            <Link role="tab" href={`${p.adresse}?o=documents`} aria-selected={onglet === "documents"} scroll={false}>
              <Icone n="tampon" s={16} />
              Documents<span className="o-n">{p.documents.length}</span>
            </Link>
            {p.vue === "agent" ? (
              <Link role="tab" href={`${p.adresse}?o=journal`} aria-selected={onglet === "journal"} scroll={false}>
                <Icone n="historique" s={16} />
                Journal<span className="o-n">{p.journal.length}</span>
              </Link>
            ) : null}
          </div>
          <div className="ong-c" key={onglet}>
            {onglet === "journal" ? (
              <Journal p={p} />
            ) : onglet === "documents" ? (
              <DocumentsDossier numero={p.fiche.numero} documents={p.documents} modeles={p.modeles} vue={p.vue} pays={p.pays} />
            ) : onglet === "pieces" ? (
              <PiecesDossier numero={p.fiche.numero} pieces={p.pieces} peutDeposer={p.peutDeposer} vue={p.vue} pays={p.pays} />
            ) : (
              <Chrono p={p} />
            )}
          </div>
        </div>
        <aside className="dos-e" aria-label="Échanges">
          <Echanges p={p} />
        </aside>
      </div>
    </>
  );
}
