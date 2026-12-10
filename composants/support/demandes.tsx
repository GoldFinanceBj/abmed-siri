import Link from "next/link";
import { agirDemandeAction } from "@/app/actions/support";
import { Avatar } from "@/composants/avatar";
import { Icone } from "@/composants/icones";
import { Geste } from "@/composants/inspection/suites";
import { formatDate, formatHorodatage } from "@/lib/format";
import {
  IMPACTS,
  libelleDelai,
  libelleGabarit,
  LIBELLES_PRIORITE,
  LIBELLES_STATUT,
  PRIORITES,
  type Priorite,
  type ReglageSupport,
  type Suivi,
} from "@/modules/support/regles";
import type { DemandeVue, FicheDemande, MessageVue } from "@/modules/support/support";

// Les demandes de support, communes aux agents, aux usagers et au support :
// la liste, la fiche (fil des échanges et gestes) et le rappel des
// engagements de service. Le serveur refait chaque contrôle.

export const TAG_PRIORITE: Record<Priorite, string> = { bloquant: "t-alerte", majeur: "t-warn", mineur: "t-neutre" };
export const TAG_SUIVI: Record<Suivi["niveau"], string> = { fait: "t-fait", warn: "t-warn", crit: "t-alerte", neutre: "t-neutre", cours: "t-cours" };

/** « Bloquant : pris en charge sous 4 h ouvrées, résolu sous 1 j ouvré. » */
export function lignesEngagements(r: ReglageSupport): { priorite: Priorite; texte: string }[] {
  return PRIORITES.map((p) => {
    const prise = r.priseEnCharge[p];
    const resolution = r.resolution[p];
    const t = [prise ? `pris en charge sous ${libelleDelai(prise)}` : "pris en charge sans délai fixé", resolution ? `résolu sous ${libelleDelai(resolution)}` : null]
      .filter(Boolean)
      .join(", ");
    return { priorite: p, texte: t };
  });
}

export function Engagements({ r, jour }: { r: ReglageSupport; jour: string }) {
  const garantie = r.garantieJusquAu && r.garantieJusquAu >= jour ? r.garantieJusquAu : null;
  return (
    <div className="v-card par-s sup-eng">
      <h2 className="cal-h">Nos engagements</h2>
      <ul className="sup-el">
        {lignesEngagements(r).map((l) => (
          <li key={l.priorite}>
            <span className={`v-tag ${TAG_PRIORITE[l.priorite]}`}>{LIBELLES_PRIORITE[l.priorite]}</span>
            <span>{l.texte}</span>
          </li>
        ))}
      </ul>
      <p className="v-help">
        Heures ouvrées : {r.horaires.debut.replace(":", " h ")} à {r.horaires.fin.replace(":", " h ")}, du lundi au vendredi, hors jours fériés.
        {garantie ? ` Délais de résolution garantis jusqu'au ${formatDate(garantie)}.` : ""}
      </p>
    </div>
  );
}

export function ListeDemandes({
  demandes,
  base,
  fuseau,
  vueSupport = false,
}: {
  demandes: DemandeVue[];
  base: string;
  fuseau: string;
  vueSupport?: boolean;
}) {
  return (
    <div className="v-card tab-w">
      <table className="t">
        <thead>
          <tr>
            <th>Demande</th>
            <th>Priorité</th>
            <th>{vueSupport ? "Écrite par" : "Écrite le"}</th>
            <th>Suivi</th>
          </tr>
        </thead>
        <tbody>
          {demandes.map((d) => (
            <tr key={d.numero}>
              <td>
                <Link className="t-lien" href={`${base}/${d.numero}`}>
                  <b>{d.titre}</b>
                </Link>
                <div className="v-help">
                  {d.numero}
                  {d.ecran ? ` · ${libelleGabarit(d.ecran)}` : ""}
                </div>
              </td>
              <td data-l="Priorité">
                <span className={`v-tag ${TAG_PRIORITE[d.priorite]}`}>{LIBELLES_PRIORITE[d.priorite]}</span>
              </td>
              <td data-l={vueSupport ? "Écrite par" : "Écrite le"}>
                {vueSupport ? (
                  <>
                    {d.auteur}
                    <div className="v-help">
                      {d.auteurEspace === "usagers" ? "usager" : "agent"} · {formatHorodatage(d.cree_le, fuseau)}
                    </div>
                  </>
                ) : (
                  <span className="nw">{formatHorodatage(d.cree_le, fuseau)}</span>
                )}
              </td>
              <td data-l="Suivi">
                <span className={`v-tag ${TAG_SUIVI[d.suivi.niveau]}`}>{d.suivi.texte}</span>
                {d.prisPar && d.statut !== "nouvelle" && vueSupport ? <div className="v-help">{d.prisPar}</div> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const PHRASES: Record<string, (duSupport: boolean) => string> = {
  message: (s) => (s ? "a répondu" : "a écrit"),
  prise_en_charge: () => "a pris la demande en charge",
  requalification: () => "a changé la priorité",
  resolution: () => "a résolu la demande",
  reouverture: () => "a rouvert la demande",
};

function Message({ m, fuseau, k }: { m: MessageVue; fuseau: string; k: number }) {
  return (
    <li style={{ "--i": Math.min(k, 14) } as React.CSSProperties} className={m.duSupport ? "sup-du" : undefined}>
      <Avatar nom={m.auteur} s={28} />
      <div>
        <div>
          <b>{m.auteur}</b> {m.duSupport ? <span className="v-help">(support)</span> : null} {PHRASES[m.geste]?.(m.duSupport) ?? m.geste}
          {m.geste === "requalification" && m.priorite ? (
            <>
              {" "}
              : <span className={`v-tag ${TAG_PRIORITE[m.priorite]}`}>{LIBELLES_PRIORITE[m.priorite]}</span>
            </>
          ) : null}
        </div>
        {m.texte ? <div className="vig-motif sup-t">{m.texte}</div> : null}
        <div className="v-help">{formatHorodatage(m.cree_le, fuseau)}</div>
      </div>
    </li>
  );
}

const FAITS: Record<string, string> = {
  envoyee: "Demande envoyée : le support est prévenu. Vous serez averti ici et dans la cloche à chaque réponse.",
};

export function FicheDemandeSupport({ f, fuseau, liste, fait }: { f: FicheDemande; fuseau: string; liste: { href: string; libelle: string }; fait?: string }) {
  const options = PRIORITES.filter((p) => p !== f.priorite).map((p) => ({ code: p, libelle: `${LIBELLES_PRIORITE[p]} — ${IMPACTS[p].toLowerCase()}` }));
  const cache = { numero: f.numero };
  return (
    <>
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href={liste.href}>{liste.libelle}</Link> · {f.numero}
          </div>
          <h1 className="titre">{f.titre}</h1>
          <p className="v-help">
            Écrite par {f.estAuteur ? "vous" : f.auteur} le {formatHorodatage(f.cree_le, fuseau)}
            {f.ecran ? ` · depuis « ${libelleGabarit(f.ecran)} »` : ""}
          </p>
        </div>
        <div className="mis-etat">
          <span className={`v-tag ${TAG_PRIORITE[f.priorite]}`}>{LIBELLES_PRIORITE[f.priorite]}</span>
          <span className={`v-tag ${TAG_SUIVI[f.suivi.niveau]}`}>{f.suivi.texte}</span>
        </div>
      </div>
      {fait && FAITS[fait] ? (
        <p className="frm-ok par-ok" role="status">
          {FAITS[fait]}
        </p>
      ) : null}

      <div className="mis-g">
        <div className="vig-d">
          <section className="v-card par-s">
            <h2 className="cal-h">Ce qui se passe</h2>
            <div className="sup-t">{f.description}</div>
            <p className="v-help">{IMPACTS[f.priorite]}.</p>
          </section>
          <section className="sec">
            <div className="sec-h">
              <h2>Échanges</h2>
            </div>
            {f.messages.length ? (
              <ol className="journal">
                {f.messages.map((m, k) => (
                  <Message key={m.id} m={m} fuseau={fuseau} k={k} />
                ))}
              </ol>
            ) : (
              <p className="v-help">{f.estSupport && !f.estAuteur ? "Aucun échange encore : prenez la demande en charge ou répondez." : "Aucune réponse encore : le support est prévenu."}</p>
            )}
          </section>
        </div>
        <div className="vig-d">
          <section className="v-card par-s sgn-s">
            <h2 className="cal-h">{f.statut === "resolue" ? "Demande résolue" : "Répondre"}</h2>
            {f.statut === "resolue" ? (
              <>
                <p className="v-help">
                  Résolue le {f.resolue_le ? formatHorodatage(f.resolue_le, fuseau) : "—"}. Si le problème revient ou que la réponse ne suffit pas, rouvrez-la en disant
                  pourquoi.
                </p>
                <Geste
                  action={agirDemandeAction}
                  cache={{ ...cache, geste: "reouverture" }}
                  resume="Rouvrir la demande…"
                  champs={[{ t: "texte", nom: "texte", libelle: "Pourquoi la rouvrir", requis: true, lignes: 3, max: 1000 }]}
                  bouton="Rouvrir"
                />
              </>
            ) : (
              <Geste
                action={agirDemandeAction}
                cache={{ ...cache, geste: "message" }}
                champs={[{ t: "texte", nom: "texte", libelle: f.estSupport && !f.estAuteur ? "Votre réponse" : "Votre message", requis: true, lignes: 4, max: 4000 }]}
                bouton="Envoyer"
              />
            )}
            {f.estSupport && f.statut !== "resolue" ? (
              <div className="sup-g">
                {f.statut === "nouvelle" ? (
                  <Geste
                    action={agirDemandeAction}
                    cache={{ ...cache, geste: "prise_en_charge" }}
                    aide="La personne qui a écrit est prévenue ; le délai de résolution court."
                    champs={[]}
                    bouton="Prendre en charge"
                  />
                ) : null}
                <Geste
                  action={agirDemandeAction}
                  cache={{ ...cache, geste: "resolution" }}
                  resume="Résoudre la demande…"
                  aide="Dites ce qui a été fait : la personne qui a écrit le lit et peut rouvrir la demande."
                  champs={[{ t: "texte", nom: "texte", libelle: "Ce qui a été fait", requis: true, lignes: 3, max: 4000 }]}
                  bouton="Résoudre"
                />
                <Geste
                  action={agirDemandeAction}
                  cache={{ ...cache, geste: "requalification" }}
                  resume="Changer la priorité…"
                  aide="Les échéances sont recalculées depuis l'heure de la demande."
                  champs={[
                    { t: "choix", nom: "priorite", libelle: "Nouvelle priorité", options, requis: true },
                    { t: "texte", nom: "texte", libelle: "Motif", requis: true, lignes: 2, max: 1000 },
                  ]}
                  bouton="Changer"
                />
              </div>
            ) : null}
          </section>
          <section className="v-card par-s">
            <h2 className="cal-h">Échéances</h2>
            <dl className="defs">
              <dt>Prise en charge</dt>
              <dd>
                {f.pris_le
                  ? `${formatHorodatage(f.pris_le, fuseau)}${f.prisPar ? `, par ${f.prisPar}` : ""}`
                  : f.echeance_prise
                    ? `attendue avant le ${formatHorodatage(f.echeance_prise, fuseau)}`
                    : "sans délai fixé"}
              </dd>
              <dt>Résolution</dt>
              <dd>
                {f.resolue_le
                  ? formatHorodatage(f.resolue_le, fuseau)
                  : f.echeance_resolution
                    ? `attendue avant le ${formatHorodatage(f.echeance_resolution, fuseau)}`
                    : "sans délai fixé"}
              </dd>
              <dt>État</dt>
              <dd>{LIBELLES_STATUT[f.statut]}</dd>
            </dl>
          </section>
        </div>
      </div>
    </>
  );
}

export function VideDemandes({ nouvelle }: { nouvelle: string }) {
  return (
    <div className="vide-c">
      <Icone n="message" s={28} w={2} />
      <b>Aucune demande pour l&apos;instant</b>
      <span className="v-help">
        Un écran bloque, un chiffre paraît faux, une question sur SIRI : <Link href={nouvelle}>écrivez au support</Link>. Vous suivez ici sa réponse.
      </span>
    </div>
  );
}
