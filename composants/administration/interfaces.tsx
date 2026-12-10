"use client";

import { useActionState, useId, useState, type CSSProperties } from "react";
import { Icone } from "@/composants/icones";
import type { EtatForm } from "@/lib/etat-form";

// Console des interfaces (maquette « Interfaces », PAR-06, TEC-06) : une
// carte par connecteur, avec son état, son activité de la semaine et
// l'interrupteur qui l'ouvre ou le coupe (motif demandé) ; « Configurer »
// ouvre ses réglages, ses jetons (connecteurs appelés par le partenaire) et
// le test de connexion. Un jeton créé n'est montré qu'une fois.

export type EtatJeton = { erreur?: string; n: number; jeton?: string; prefixe?: string; expire?: string; ancienExpire?: string };

type Action = (e: EtatForm, fd: FormData) => Promise<EtatForm>;
type ActionJeton = (e: EtatJeton, fd: FormData) => Promise<EtatJeton>;
export type ActionsInterfaces = { regler: Action; basculer: Action; tester: Action; creer: ActionJeton; renouveler: ActionJeton; revoquer: Action };

export type VueJeton = {
  id: string;
  libelle: string;
  prefixe: string;
  portees: string[];
  cree: string;
  par: string;
  expire: string;
  etat: "valable" | "expire" | "revoque";
  revoque: string | null;
  motif: string | null;
  remplace: string | null;
  dernierAppel: string | null;
};

export type VueConnecteur = {
  code: string;
  libelle: string;
  objet: string;
  sens: string;
  mode: "api" | "fichiers" | "service";
  modeLibelle: string;
  etat: "prevu" | "ouvert" | "coupe";
  etiquette: { libelle: string; ton: string };
  environnement: "recette" | "production";
  adresse: string | null;
  authentification: string;
  frequence: string;
  portees: string[];
  limite: number;
  coupe: { le: string; par: string | null; motif: string } | null;
  modifie: string | null;
  activite: { recents: number; refus: number; dernier: string | null; jetons: number };
  jetons: VueJeton[] | null;
  /** Service appelé par SIRI : le secret est-il posé dans la configuration du serveur ? */
  secret: { variable: string; pose: boolean } | null;
};

type Libelles = { portees: { code: string; libelle: string }[]; authentifications: [string, string][]; frequences: [string, string][]; durees: [string, string][] };

export function ConsoleInterfaces({ connecteurs, actions, libelles }: { connecteurs: VueConnecteur[]; actions: ActionsInterfaces; libelles: Libelles }) {
  const [ouvert, setOuvert] = useState<string | null>(null);
  return (
    <div className="itf">
      {connecteurs.map((c, i) => (
        <Carte
          key={`${c.code}-${c.etat}`}
          c={c}
          i={i}
          ouvert={ouvert === c.code}
          basculerVue={() => setOuvert(ouvert === c.code ? null : c.code)}
          actions={actions}
          libelles={libelles}
        />
      ))}
    </div>
  );
}

function activite(c: VueConnecteur): string {
  const n = c.activite.recents;
  const quoi = c.mode === "fichiers" ? `message${n > 1 ? "s" : ""}` : `appel${n > 1 ? "s" : ""}`;
  const refus = c.activite.refus ? ` dont ${c.activite.refus} refusé${c.activite.refus > 1 ? "s" : ""}` : "";
  return `${n ? `${n} ${quoi}${refus}` : `aucun ${c.mode === "fichiers" ? "message" : "appel"}`} sur 7 jours`;
}

function Messages({ etat }: { etat: { erreur?: string; ok?: string } }) {
  return (
    <>
      {etat.erreur ? (
        <p className="frm-e" role="alert">
          {etat.erreur}
        </p>
      ) : null}
      {etat.ok ? (
        <p className="frm-ok" role="status">
          {etat.ok}
        </p>
      ) : null}
    </>
  );
}

function Carte({
  c,
  i,
  ouvert,
  basculerVue,
  actions,
  libelles,
}: {
  c: VueConnecteur;
  i: number;
  ouvert: boolean;
  basculerVue: () => void;
  actions: ActionsInterfaces;
  libelles: Libelles;
}) {
  const [coupure, setCoupure] = useState(false);
  const [etat, basculer, enCours] = useActionState(actions.basculer, { n: 0 });
  const id = useId();
  return (
    <div className={`v-card itf-c${ouvert ? " ouvert" : ""}`} style={{ "--i": i } as CSSProperties}>
      <div className="itf-h">
        <span className="lc-ic">
          <Icone n="prise" s={18} />
        </span>
        <div>
          <b>{c.libelle}</b>
          <div className="v-help">
            {c.sens} · {activite(c)} · dernier échange {c.activite.dernier ?? "—"}
          </div>
        </div>
        <span className="itf-a">
          <span className={`v-tag ${c.etiquette.ton}`}>{c.etiquette.libelle}</span>
          <button type="button" className="lien" aria-expanded={ouvert} aria-controls={`${id}-f`} onClick={basculerVue}>
            {ouvert ? "Fermer" : "Configurer"}
          </button>
          {c.etat === "ouvert" ? (
            <button
              type="button"
              role="switch"
              className="v-switch"
              aria-checked
              aria-label={`Couper ${c.libelle}`}
              aria-expanded={coupure}
              onClick={() => setCoupure(!coupure)}
            />
          ) : (
            <form action={basculer}>
              <input type="hidden" name="code" value={c.code} />
              <input type="hidden" name="ouvrir" value="1" />
              <button type="submit" role="switch" className="v-switch" aria-checked={false} aria-label={`Ouvrir ${c.libelle}`} disabled={enCours} />
            </form>
          )}
        </span>
      </div>
      {coupure && c.etat === "ouvert" ? (
        <form action={basculer} className="itf-cp" aria-busy={enCours || undefined}>
          <input type="hidden" name="code" value={c.code} />
          <input type="hidden" name="ouvrir" value="0" />
          <div className="v-field">
            <label htmlFor={`${id}-m`}>Pourquoi couper ce connecteur ?</label>
            <textarea
              id={`${id}-m`}
              className="v-input"
              name="motif"
              rows={2}
              required
              minLength={3}
              maxLength={500}
              placeholder="Ex. : appels anormaux depuis ce matin, en attente d'explication du partenaire"
            />
            <span className="v-help">Ses appels seront refusés aussitôt ; les autres connecteurs ne changent pas.</span>
          </div>
          <div className="frm-b">
            <button type="submit" className="v-btn sm crit" disabled={enCours}>
              Couper le connecteur
            </button>
            <button type="button" className="v-btn sm ghost" onClick={() => setCoupure(false)}>
              Annuler
            </button>
          </div>
        </form>
      ) : null}
      <Messages etat={etat} />
      {c.coupe ? (
        <p className="v-help itf-m">
          Coupé le {c.coupe.le}
          {c.coupe.par ? ` par ${c.coupe.par}` : ""} : {c.coupe.motif}
        </p>
      ) : null}
      {ouvert ? (
        <div className="itf-f" id={`${id}-f`}>
          <p className="v-help itf-o">
            <b>{c.objet}</b> · {c.modeLibelle}
          </p>
          <Reglages c={c} action={actions.regler} libelles={libelles} />
          {c.jetons ? <Jetons c={c} actions={actions} libelles={libelles} /> : null}
          {c.secret ? (
            <div className="v-field">
              <span className="itf-l">Secret</span>
              <div className="sec-l">
                <span className={`v-tag ${c.secret.pose ? "t-fait" : "t-neutre"}`}>{c.secret.pose ? "Posé" : "Non posé"}</span>
                <span className="v-help">
                  Jamais affiché ni exporté : il se pose dans la configuration du serveur, variable <code className="code">{c.secret.variable}</code>.
                </span>
              </div>
            </div>
          ) : null}
          <Tester code={c.code} action={actions.tester} />
        </div>
      ) : null}
    </div>
  );
}

function Reglages({ c, action, libelles }: { c: VueConnecteur; action: Action; libelles: Libelles }) {
  const [etat, agir, enCours] = useActionState(action, { n: 0 });
  const id = useId();
  return (
    <form action={agir} className="itf-r" aria-busy={enCours || undefined}>
      <input type="hidden" name="code" value={c.code} />
      <div className="v-field">
        <label htmlFor={`${id}-a`}>Adresse du service</label>
        <input id={`${id}-a`} className="v-input" name="adresse" defaultValue={c.adresse ?? ""} placeholder="https://…" inputMode="url" maxLength={500} />
        {c.mode === "api" ? <span className="v-help">Facultative : l&apos;adresse du système du partenaire, pour mémoire.</span> : null}
      </div>
      <div className="duo">
        <div className="v-field">
          <label htmlFor={`${id}-t`}>Authentification</label>
          <select id={`${id}-t`} className="v-input" name="authentification" defaultValue={c.authentification}>
            {libelles.authentifications.map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </div>
        <div className="v-field">
          <label htmlFor={`${id}-q`}>Fréquence</label>
          <select id={`${id}-q`} className="v-input" name="frequence" defaultValue={c.frequence}>
            {libelles.frequences.map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="duo">
        <div className="v-field">
          <label htmlFor={`${id}-l`}>Appels par minute et par jeton</label>
          <input id={`${id}-l`} className="v-input" name="limite_minute" type="number" min={1} max={6000} defaultValue={c.limite} />
        </div>
        <fieldset className="v-field itf-e">
          <legend className="itf-l">Environnement</legend>
          <div className="itf-seg">
            {(["recette", "production"] as const).map((e) => (
              <label key={e}>
                <input type="radio" name="environnement" value={e} defaultChecked={c.environnement === e} />
                {e === "recette" ? "Recette" : "Production"}
              </label>
            ))}
          </div>
        </fieldset>
      </div>
      {c.mode === "api" ? (
        <fieldset className="v-field">
          <legend className="itf-l">Portées que ses jetons peuvent porter</legend>
          <div className="itf-pt">
            {libelles.portees.map((p) => (
              <label key={p.code} className="frm-c">
                <input type="checkbox" name="portees" value={p.code} defaultChecked={c.portees.includes(p.code)} />
                <span>
                  <b>{p.code}</b>
                  <small className="v-help">{p.libelle}</small>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
      <div className="frm-b">
        <button type="submit" className="v-btn sm" disabled={enCours}>
          Enregistrer les réglages
        </button>
        {c.modifie ? <span className="v-help">Dernière modification : {c.modifie}</span> : null}
      </div>
      <Messages etat={etat} />
    </form>
  );
}

const ETATS_JETON = { valable: ["Valable", "t-fait"], expire: ["Expiré", "t-neutre"], revoque: ["Révoqué", "t-alerte"] } as const;

function Jetons({ c, actions, libelles }: { c: VueConnecteur; actions: ActionsInterfaces; libelles: Libelles }) {
  const [creation, setCreation] = useState(false);
  const [cree, creer, enCours] = useActionState(actions.creer, { n: 0 });
  const [renouvele, renouveler, enRenouvellement] = useActionState(actions.renouveler, { n: 0 });
  const [revocation, setRevocation] = useState<string | null>(null);
  const [revoque, revoquer, enRevocation] = useActionState(actions.revoquer, { n: 0 });
  const id = useId();
  const nouveau = cree.jeton ? cree : renouvele.jeton ? renouvele : null;
  const jetons = c.jetons ?? [];
  const ouvertes = libelles.portees.filter((p) => c.portees.includes(p.code));
  return (
    <section className="itf-j" aria-labelledby={`${id}-h`}>
      <div className="itf-jh">
        <span className="itf-l" id={`${id}-h`}>
          Jetons du partenaire
        </span>
        {!creation ? (
          <button type="button" className="v-btn sm ghost" onClick={() => setCreation(true)} disabled={!ouvertes.length}>
            <Icone n="plus" s={16} /> Nouveau jeton
          </button>
        ) : null}
      </div>
      {!ouvertes.length ? <p className="v-help">Choisissez d&apos;abord, dans les réglages, les portées que ses jetons pourront porter.</p> : null}
      {nouveau ? <JetonUneFois e={nouveau} /> : null}
      {creation && !cree.jeton ? (
        <form action={creer} className="itf-r" aria-busy={enCours || undefined}>
          <input type="hidden" name="code" value={c.code} />
          <div className="v-field">
            <label htmlFor={`${id}-n`}>Système qui l&apos;utilisera</label>
            <input id={`${id}-n`} className="v-input" name="libelle" required minLength={2} maxLength={160} placeholder="Ex. : serveur du guichet unique, production" />
          </div>
          <div className="duo">
            <fieldset className="v-field">
              <legend className="itf-l">Portées</legend>
              <div className="itf-pt">
                {ouvertes.map((p) => (
                  <label key={p.code} className="frm-c">
                    <input type="checkbox" name="portees" value={p.code} defaultChecked />
                    <span>
                      <b>{p.code}</b>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="v-field">
              <label htmlFor={`${id}-d`}>Durée</label>
              <select id={`${id}-d`} className="v-input" name="duree" defaultValue="365">
                {libelles.durees.map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="frm-b">
            <button type="submit" className="v-btn sm" disabled={enCours}>
              Créer le jeton
            </button>
            <button type="button" className="v-btn sm ghost" onClick={() => setCreation(false)}>
              Annuler
            </button>
          </div>
          {cree.erreur ? (
            <p className="frm-e" role="alert">
              {cree.erreur}
            </p>
          ) : null}
        </form>
      ) : null}
      {renouvele.erreur ? (
        <p className="frm-e" role="alert">
          {renouvele.erreur}
        </p>
      ) : null}
      <Messages etat={revoque} />
      {jetons.length ? (
        <ul className="itf-jl">
          {jetons.map((j) => {
            const [libelle, ton] = ETATS_JETON[j.etat];
            return (
              <li key={j.id} className={j.etat === "valable" ? "" : "retire"}>
                <div className="itf-ji">
                  <code className="code">{j.prefixe}…</code>
                  <span className={`v-tag ${ton}`}>{libelle}</span>
                  <b>{j.libelle}</b>
                </div>
                <div className="v-help">
                  {j.portees.join(", ")} · créé le {j.cree} par {j.par}
                  {j.remplace ? ` (remplace ${j.remplace}…)` : ""} · {j.etat === "expire" ? "expiré le" : "expire le"} {j.expire} · {j.dernierAppel ? `dernier appel le ${j.dernierAppel}` : "jamais appelé"}
                  {j.revoque ? ` · révoqué le ${j.revoque} : ${j.motif}` : ""}
                </div>
                {j.etat === "valable" ? (
                  revocation === j.id ? (
                    <form action={revoquer} className="itf-cp" aria-busy={enRevocation || undefined}>
                      <input type="hidden" name="jeton" value={j.id} />
                      <div className="v-field">
                        <label htmlFor={`${id}-r-${j.id}`}>Pourquoi révoquer ce jeton ?</label>
                        <input id={`${id}-r-${j.id}`} className="v-input" name="motif" required minLength={3} maxLength={500} placeholder="Ex. : jeton communiqué par erreur" />
                      </div>
                      <div className="frm-b">
                        <button type="submit" className="v-btn sm crit" disabled={enRevocation}>
                          Révoquer
                        </button>
                        <button type="button" className="v-btn sm ghost" onClick={() => setRevocation(null)}>
                          Annuler
                        </button>
                      </div>
                    </form>
                  ) : (
                    <div className="frm-b">
                      <form action={renouveler}>
                        <input type="hidden" name="jeton" value={j.id} />
                        <button type="submit" className="v-btn sm ghost" disabled={enRenouvellement}>
                          Renouveler
                        </button>
                      </form>
                      <button type="button" className="v-btn sm ghost" onClick={() => setRevocation(j.id)}>
                        Révoquer
                      </button>
                    </div>
                  )
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="v-help">Aucun jeton pour l&apos;instant.</p>
      )}
    </section>
  );
}

function JetonUneFois({ e }: { e: EtatJeton }) {
  const [copie, setCopie] = useState<"" | "ok" | "non">("");
  return (
    <div className="itf-n" role="status">
      <b>Jeton {e.prefixe}… créé{e.ancienExpire ? " en remplacement" : ""}</b>
      <div className="sec-l">
        <code className="code itf-v">{e.jeton}</code>
        <button
          type="button"
          className="v-btn sm ghost"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(e.jeton!);
              setCopie("ok");
            } catch {
              setCopie("non");
            }
          }}
        >
          <Icone n="copie" s={16} /> {copie === "ok" ? "Copié" : "Copier"}
        </button>
      </div>
      <p className="v-help">
        Il ne sera plus affiché : remettez-le au partenaire par un canal sûr. Valable jusqu&apos;au {e.expire}.
        {e.ancienExpire ? ` L'ancien jeton reste valable jusqu'au ${e.ancienExpire}, le temps que le partenaire bascule.` : ""}
        {copie === "non" ? " La copie n'a pas abouti : sélectionnez le jeton et copiez-le à la main." : ""}
      </p>
    </div>
  );
}

function Tester({ code, action }: { code: string; action: Action }) {
  const [etat, agir, enCours] = useActionState(action, { n: 0 });
  return (
    <form action={agir} className="itf-t" aria-busy={enCours || undefined}>
      <input type="hidden" name="code" value={code} />
      <div>
        <button type="submit" className="v-btn ghost sm" disabled={enCours}>
          <Icone n="essai" s={16} /> {enCours ? "Test en cours…" : "Tester la connexion"}
        </button>
      </div>
      <Messages etat={etat} />
    </form>
  );
}
