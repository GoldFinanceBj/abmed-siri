"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type ReactNode } from "react";
import { enregistrerBrouillonVigilanceAction } from "@/app/actions/vigilance-parametrage";
import { Icone } from "@/composants/icones";
import { EFFETS_MESURE_SIGNAL, LIBELLES_EFFET_MESURE, type EffetMesureSignal, type Parametre } from "@/modules/vigilance/regles";

// Éditeur des réglages de la vigilance : délais de tri, d'évaluation, de
// réponse et d'investigation, fenêtre de recherche des doublons, méthode et
// catégories d'imputabilité, classification des MAPI, instances saisies,
// signaux et mesures. Il travaille sur une copie du brouillon et l'enregistre
// d'un geste ; le serveur contrôle la forme à l'enregistrement et la cohérence à la
// publication. En lecture seule pour la version en vigueur.

function Nombre(props: { valeur: number; changer: (n: number) => void; label: string; min: number; max: number; off: boolean }) {
  return (
    <input
      className="v-input"
      type="number"
      inputMode="numeric"
      aria-label={props.label}
      min={props.min}
      max={props.max}
      value={Number.isFinite(props.valeur) ? props.valeur : ""}
      disabled={props.off}
      onChange={(e) => props.changer(e.target.value === "" ? Number.NaN : Number(e.target.value))}
    />
  );
}

function Carte({ kicker, children, aide }: { kicker: string; children: ReactNode; aide?: string }) {
  return (
    <div className="v-card boite regle">
      <div className="v-kicker">{kicker}</div>
      {children}
      {aide ? <p className="v-help">{aide}</p> : null}
    </div>
  );
}

const codeDe = (libelle: string, pris: string[]) => {
  const base =
    libelle
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .replace(/^(?![a-z])/, "c_")
      .slice(0, 36) || "categorie";
  let c = base;
  for (let i = 2; pris.includes(c); i++) c = `${base}_${i}`;
  return c;
};

type Categorie = { code: string; libelle: string };

/** Catégories ordonnées (libellé modifiable, code figé) d'une classification. */
function Categories({
  p,
  liste,
  min = 2,
  max,
  off,
  maj,
  nom = "Catégorie",
  nouveau = "Nouvelle catégorie",
}: {
  p: Parametre;
  liste: (x: Parametre) => Categorie[];
  min?: number;
  max: number;
  off: boolean;
  maj: (f: (x: Parametre) => void) => void;
  nom?: string;
  nouveau?: string;
}) {
  const cats = liste(p);
  return (
    <>
      <ol className="vig-cat">
        {cats.map((c, i) => (
          <li key={i}>
            <input
              className="v-input"
              aria-label={`${nom} ${i + 1}`}
              value={c.libelle}
              maxLength={120}
              disabled={off}
              onChange={(e) => maj((x) => void (liste(x)[i]!.libelle = e.target.value))}
            />
            <code className="v-help">{c.code}</code>
            {off ? null : (
              <span className="et-o">
                <button type="button" className="mv monte" aria-label={`Monter ${c.libelle}`} disabled={i === 0} onClick={() => maj((x) => void liste(x).splice(i - 1, 0, ...liste(x).splice(i, 1)))}>
                  <Icone n="chevron" s={14} />
                </button>
                <button
                  type="button"
                  className="mv descend"
                  aria-label={`Descendre ${c.libelle}`}
                  disabled={i === cats.length - 1}
                  onClick={() => maj((x) => void liste(x).splice(i + 1, 0, ...liste(x).splice(i, 1)))}
                >
                  <Icone n="chevron" s={14} />
                </button>
                <button type="button" className="mv" aria-label={`Retirer ${c.libelle}`} disabled={cats.length <= min} onClick={() => maj((x) => void liste(x).splice(i, 1))}>
                  <Icone n="croix" s={13} />
                </button>
              </span>
            )}
          </li>
        ))}
      </ol>
      {off || cats.length >= max ? null : (
        <button
          type="button"
          className="v-btn ghost sm"
          onClick={() => maj((x) => void liste(x).push({ code: codeDe(nouveau, liste(x).map((y) => y.code)), libelle: nouveau }))}
        >
          <Icone n="plus" s={16} /> {nom}
        </button>
      )}
    </>
  );
}

/** Libellés courts pour la liste ; le libellé complet en infobulle. */
const COURTS: Record<EffetMesureSignal, string> = { suivi: "Suivie par la vigilance", suspension: "Suspension d'AMM", retrait: "Retrait d'AMM" };
const EFFETS: { code: EffetMesureSignal; libelle: string; titre: string }[] = EFFETS_MESURE_SIGNAL.map((code) => ({ code, libelle: COURTS[code], titre: LIBELLES_EFFET_MESURE[code] }));

/** Mesures possibles sur un signal : libellé modifiable, nature (suivi, suspension, retrait), code figé. */
function Mesures({ p, off, maj }: { p: Parametre; off: boolean; maj: (f: (x: Parametre) => void) => void }) {
  const l = p.signaux.mesures;
  return (
    <>
      <ol className="vig-cat vig-mes">
        {l.map((m, i) => (
          <li key={i}>
            <input
              className="v-input"
              aria-label={`Mesure ${i + 1}`}
              value={m.libelle}
              maxLength={120}
              disabled={off}
              onChange={(e) => maj((x) => void (x.signaux.mesures[i]!.libelle = e.target.value))}
            />
            <select
              className="v-input"
              aria-label={`Nature de ${m.libelle}`}
              value={m.effet}
              disabled={off}
              onChange={(e) => maj((x) => void (x.signaux.mesures[i]!.effet = e.target.value as EffetMesureSignal))}
            >
              {EFFETS.map((o) => (
                <option key={o.code} value={o.code} title={o.titre}>
                  {o.libelle}
                </option>
              ))}
            </select>
            <code className="v-help">{m.code}</code>
            <span className="et-o">
              {off ? null : (
                <button type="button" className="mv" aria-label={`Retirer ${m.libelle}`} disabled={l.length <= 1} onClick={() => maj((x) => void x.signaux.mesures.splice(i, 1))}>
                  <Icone n="croix" s={13} />
                </button>
              )}
            </span>
          </li>
        ))}
      </ol>
      {off || l.length >= 12 ? null : (
        <button
          type="button"
          className="v-btn ghost sm"
          onClick={() =>
            maj((x) => void x.signaux.mesures.push({ code: codeDe("Nouvelle mesure", x.signaux.mesures.map((y) => y.code)), libelle: "Nouvelle mesure", effet: "suivi" }))
          }
        >
          <Icone n="plus" s={16} /> Mesure
        </button>
      )}
    </>
  );
}

/** Partenaires proposés à la transmission d'une alerte (douanes, OMS…). */
function Partenaires({ p, off, maj }: { p: Parametre; off: boolean; maj: (f: (x: Parametre) => void) => void }) {
  const l = p.alertes.partenaires;
  return (
    <>
      <ol className="vig-cat">
        {l.map((x, i) => (
          <li key={i}>
            <input className="v-input" aria-label={`Partenaire ${i + 1}`} value={x} maxLength={200} disabled={off} onChange={(e) => maj((y) => void (y.alertes.partenaires[i] = e.target.value))} />
            {off ? null : (
              <span className="et-o">
                <button type="button" className="mv" aria-label={`Retirer ${x}`} onClick={() => maj((y) => void y.alertes.partenaires.splice(i, 1))}>
                  <Icone n="croix" s={13} />
                </button>
              </span>
            )}
          </li>
        ))}
      </ol>
      {off || l.length >= 20 ? null : (
        <button type="button" className="v-btn ghost sm" onClick={() => maj((y) => void y.alertes.partenaires.push("Nouveau partenaire"))}>
          <Icone n="plus" s={16} /> Partenaire
        </button>
      )}
    </>
  );
}

export function EditeurVigilance({
  initial,
  numero,
  instances,
  categories,
}: {
  initial: Parametre;
  numero: number | null;
  /** Les instances actives, à désigner pour les avis de vigilance. */
  instances: { code: string; sigle: string; libelle: string }[];
  /** Les catégories d'établissements actives, que les alertes qualité peuvent viser. */
  categories: { code: string; libelle: string }[];
}) {
  const router = useRouter();
  const off = numero === null;
  const [p, setP] = useState<Parametre>(initial);
  const [sale, setSale] = useState(false);
  const [message, setMessage] = useState<{ ok?: string; erreur?: string } | null>(null);
  const [envoi, demarrer] = useTransition();

  useEffect(() => {
    if (!sale) return;
    const f = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", f);
    return () => window.removeEventListener("beforeunload", f);
  }, [sale]);

  const maj = (f: (x: Parametre) => void) => {
    if (off) return;
    setP((avant) => {
      const x = structuredClone(avant);
      f(x);
      return x;
    });
    setSale(true);
    setMessage(null);
  };

  const enregistrer = () =>
    demarrer(async () => {
      const r = await enregistrerBrouillonVigilanceAction(numero ?? 0, JSON.stringify(p));
      if (r.erreur) setMessage({ erreur: r.erreur });
      else {
        setSale(false);
        setMessage({ ok: "Brouillon enregistré. Ce qui reste à corriger est listé dans la carte du brouillon, plus haut." });
        router.refresh();
      }
    });

  const ligne = (libelle: string, champ: ReactNode, suite?: string) => (
    <div className="rg-l">
      <span>{libelle}</span>
      {champ}
      {suite ? <span>{suite}</span> : null}
    </div>
  );
  const champE2B = (k: keyof Parametre["e2b"], libelle: string, max: number) => (
    <input className="v-input vig-sel" aria-label={libelle} value={p.e2b[k]} maxLength={max} disabled={off} onChange={(e) => maj((x) => void (x.e2b[k] = e.target.value))} />
  );
  const d = p.delais;
  const inconnues = p.comites.filter((k) => !instances.some((x) => x.code === k));

  return (
    <div className="ins-e vig-reg">
      {off ? null : (
        <div className="ins-barre">
          <span />
          <div className="ins-enr">
            <span className="v-help" role="status">
              {envoi ? "Enregistrement…" : sale ? "Modifications non enregistrées" : "Brouillon à jour"}
            </span>
            <button type="button" className="v-btn sm" disabled={!sale || envoi} onClick={enregistrer}>
              Enregistrer le brouillon
            </button>
          </div>
        </div>
      )}
      {message?.erreur ? (
        <p className="frm-e" role="alert">
          {message.erreur}
        </p>
      ) : message?.ok ? (
        <p className="frm-ok" role="status">
          {message.ok}
        </p>
      ) : null}
      <div className="deux">
        <div className="g">
          <Carte
            kicker="Délais · hypothèse de travail"
            aide="En jours calendaires. Le délai de tri court de la réception ; celui de l'évaluation, du tri (la gravité retenue au tri le fixe). Un délai dépassé prévient les responsables du tri et l'évaluateur, une fois. Un cas garde les délais de la version en vigueur à sa réception."
          >
            {ligne("Tri d'une déclaration reçue", <Nombre valeur={d.tri_jours} min={1} max={30} label="Jours pour le tri" off={off} changer={(v) => maj((x) => void (x.delais.tri_jours = v))} />, "jours")}
            {ligne("Évaluation d'un cas grave", <Nombre valeur={d.evaluation_grave_jours} min={1} max={90} label="Jours pour un cas grave" off={off} changer={(v) => maj((x) => void (x.delais.evaluation_grave_jours = v))} />, "jours")}
            {ligne("Évaluation d'un cas non grave", <Nombre valeur={d.evaluation_non_grave_jours} min={1} max={365} label="Jours pour un cas non grave" off={off} changer={(v) => maj((x) => void (x.delais.evaluation_non_grave_jours = v))} />, "jours")}
            {ligne("Réponse à une demande d'information", <Nombre valeur={d.complement_jours} min={1} max={180} label="Jours pour répondre" off={off} changer={(v) => maj((x) => void (x.delais.complement_jours = v))} />, "jours")}
            {ligne("Rapport d'investigation d'une MAPI", <Nombre valeur={d.investigation_jours} min={1} max={90} label="Jours pour l'investigation" off={off} changer={(v) => maj((x) => void (x.delais.investigation_jours = v))} />, "jours")}
          </Carte>
          <Carte
            kicker="Doublons"
            aide="Deux déclarations sont rapprochées au tri quand elles portent sur le même médicament suspect et que leurs effets débutent à moins de ce nombre de jours, ou qu'elles décrivent le même patient. Le rapprochement est proposé, jamais imposé : le responsable du tri décide."
          >
            {ligne("Écart entre les débuts des effets", <Nombre valeur={p.doublons.fenetre_jours} min={0} max={365} label="Jours d'écart" off={off} changer={(v) => maj((x) => void (x.doublons.fenetre_jours = v))} />, "jours au plus")}
          </Carte>
          <Carte
            kicker="Instances saisies"
            aide="Les instances auxquelles un évaluateur peut soumettre un cas, et le pilote un signal (CTVPS, comité MAPI…). Leur secrétariat l'inscrit à une séance ; l'instance y arrête son avis, que la clôture transmet au cas. Les instances se créent dans Administration → Instances et mandats."
          >
            {instances.length ? (
              <div className="frm-cs">
                {instances.map((x) => (
                  <label key={x.code} className="frm-cc">
                    <input
                      type="checkbox"
                      disabled={off}
                      checked={p.comites.includes(x.code)}
                      onChange={(e) => maj((y) => void (y.comites = e.target.checked ? [...y.comites, x.code] : y.comites.filter((k) => k !== x.code)))}
                    />
                    {x.sigle} · {x.libelle}
                  </label>
                ))}
              </div>
            ) : (
              <p className="v-help">Aucune instance active.</p>
            )}
            {inconnues.length ? <p className="v-help">Désignées mais inactives ou absentes : {inconnues.join(", ")}.</p> : null}
          </Carte>
        </div>
        <div className="g">
          <Carte
            kicker="Imputabilité"
            aide="La méthode est inscrite avec chaque évaluation ; l'évaluateur choisit une catégorie pour chaque couple médicament suspect × effet. Retirer une catégorie ne change pas les évaluations déjà faites."
          >
            <label className="v-field">
              <span>Méthode</span>
              <input
                className="v-input"
                value={p.imputabilite.methode}
                maxLength={80}
                disabled={off}
                onChange={(e) => maj((x) => void (x.imputabilite.methode = e.target.value))}
              />
            </label>
            <Categories p={p} liste={(x) => x.imputabilite.categories} max={12} off={off} maj={maj} />
          </Carte>
          <Carte
            kicker="Classification des MAPI"
            aide="L'instance saisie classe chaque manifestation post-vaccinale dans l'une de ces catégories (OMS 2018 par défaut, hypothèse à confirmer avec l'agence). Pour les autres cas, elle emploie les catégories d'imputabilité."
          >
            <label className="v-field">
              <span>Méthode</span>
              <input className="v-input" value={p.mapi.methode} maxLength={80} disabled={off} onChange={(e) => maj((x) => void (x.mapi.methode = e.target.value))} />
            </label>
            <Categories p={p} liste={(x) => x.mapi.categories} max={16} off={off} maj={maj} />
          </Carte>
        </div>
      </div>
      <Carte
        kicker="Signaux et mesures · hypothèse de travail"
        aide="Le pilote d'un signal peut demander l'avis d'une instance saisie ; si une instance est choisie ici, aucune mesure ne se décide sans son avis. Une suspension ou un retrait vise une AMM du produit : l'homologation ouvre le dossier et l'acte prend effet à sa signature. Les autres mesures se suivent dans le signal jusqu'à leur mise en œuvre."
      >
        <div className="deux">
          <div className="g">
            {ligne(
              "Avis préalable à toute mesure",
              <select
                className="v-input vig-sel"
                aria-label="Instance consultée avant toute mesure"
                value={p.signaux.avis_prealable ?? ""}
                disabled={off}
                onChange={(e) => maj((x) => void (x.signaux.avis_prealable = e.target.value || null))}
              >
                <option value="">Aucun : l&apos;agence décide seule</option>
                {p.comites.map((k) => {
                  const x = instances.find((y) => y.code === k);
                  return (
                    <option key={k} value={k}>
                      {x ? `${x.sigle} · ${x.libelle}` : k}
                    </option>
                  );
                })}
              </select>,
            )}
            {ligne(
              "Prochain point d'une surveillance",
              <Nombre valeur={p.signaux.surveillance_mois} min={1} max={24} label="Mois avant le prochain point" off={off} changer={(v) => maj((x) => void (x.signaux.surveillance_mois = v))} />,
              "mois",
            )}
          </div>
          <div className="g">
            <div className="v-kicker">Avis possibles d&apos;une instance</div>
            <Categories p={p} liste={(x) => x.signaux.avis} max={8} off={off} maj={maj} nom="Avis" nouveau="Nouvel avis" />
          </div>
        </div>
        <div className="v-kicker">Mesures possibles</div>
        <Mesures p={p} off={off} maj={maj} />
      </Carte>
      <Carte
        kicker="Rapports périodiques (PSUR) · hypothèse de travail"
        aide="En jours calendaires. L'évaluation court de la réception du rapport ; des compléments demandés au titulaire arrêtent l'horloge jusqu'à sa réponse. Au renouvellement, l'agent de l'homologation fixe l'échéance de la réponse de la vigilance : le délai ci-dessous n'est que proposé. Un délai dépassé prévient l'évaluateur (ou le titulaire), une fois."
      >
        <div className="g">
          {ligne("Évaluation d'un rapport reçu", <Nombre valeur={p.psur.evaluation_jours} min={1} max={365} label="Jours pour l'évaluation" off={off} changer={(v) => maj((x) => void (x.psur.evaluation_jours = v))} />, "jours")}
          {ligne("Réponse du titulaire à des compléments", <Nombre valeur={p.psur.complement_jours} min={1} max={180} label="Jours pour les compléments" off={off} changer={(v) => maj((x) => void (x.psur.complement_jours = v))} />, "jours")}
          {ligne("Réponse à l'homologation (renouvellement), proposée", <Nombre valeur={p.psur.reponse_jours} min={1} max={180} label="Jours pour répondre à l'homologation" off={off} changer={(v) => maj((x) => void (x.psur.reponse_jours = v))} />, "jours")}
        </div>
      </Carte>
      <Carte
        kicker="Alertes qualité · hypothèse de travail"
        aide="Une alerte demande une de ces mesures aux établissements et au public. À la diffusion, les catégories cochées ici sont proposées d'office (l'agent peut en retirer ou en ajouter) ; les partenaires sont proposés à la transmission. Passé le délai, les établissements qui n'ont pas accusé réception sont relancés une fois, d'eux-mêmes, et l'auteur de l'alerte est prévenu."
      >
        <div className="deux">
          <div className="g">
            {ligne("Accusé de réception attendu sous", <Nombre valeur={p.alertes.accuse_jours} min={1} max={30} label="Jours pour accuser réception" off={off} changer={(v) => maj((x) => void (x.alertes.accuse_jours = v))} />, "jours")}
            <div className="v-kicker">Mesures possibles</div>
            <Categories p={p} liste={(x) => x.alertes.mesures} min={1} max={12} off={off} maj={maj} nom="Mesure" nouveau="Nouvelle mesure" />
          </div>
          <div className="g">
            <div className="v-kicker">Établissements visés d&apos;office</div>
            {categories.length ? (
              <div className="frm-cs">
                {categories.map((x) => (
                  <label key={x.code} className="frm-cc">
                    <input
                      type="checkbox"
                      disabled={off}
                      checked={p.alertes.categories.includes(x.code)}
                      onChange={(e) =>
                        maj((y) => void (y.alertes.categories = e.target.checked ? [...y.alertes.categories, x.code] : y.alertes.categories.filter((k) => k !== x.code)))
                      }
                    />
                    {x.libelle}
                  </label>
                ))}
              </div>
            ) : (
              <p className="v-help">Aucune catégorie d&apos;établissement active (Paramétrage → Nomenclatures).</p>
            )}
            <div className="v-kicker">Partenaires proposés</div>
            <Partenaires p={p} off={off} maj={maj} />
          </div>
        </div>
      </Carte>
      <Carte
        kicker="Échanges E2B avec VigiFlow · hypothèse de travail"
        aide="Identifiants des échanges au format ICH E2B(R3), à confirmer avec l'OMS-UMC à l'ouverture de l'accès VigiFlow. L'identifiant de l'agence préfixe ses rapports (« BJ-ABMED-2026-0001 ») ; il ne se change plus une fois des cas transmis, sinon VigiFlow les prendrait pour d'autres cas. La version de MedDRA est celle du codage des évaluateurs."
      >
        <div className="g">
          {ligne("Identifiant de l'agence (expéditeur, N.1.3)", champE2B("expediteur", "Identifiant de l'agence", 40))}
          {ligne("Identifiant de VigiFlow (destinataire, N.1.4)", champE2B("destinataire", "Identifiant de VigiFlow", 40))}
          {ligne("Version de MedDRA (E.i.2.1a)", champE2B("meddra", "Version de MedDRA", 5))}
        </div>
      </Carte>
    </div>
  );
}
