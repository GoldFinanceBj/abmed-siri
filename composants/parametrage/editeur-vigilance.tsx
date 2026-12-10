"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type ReactNode } from "react";
import { enregistrerBrouillonVigilanceAction } from "@/app/actions/vigilance-parametrage";
import { Icone } from "@/composants/icones";
import type { Parametre } from "@/modules/vigilance/regles";

// Éditeur des réglages de la vigilance : délais de tri, d'évaluation, de
// réponse et d'investigation, fenêtre de recherche des doublons, méthode et
// catégories d'imputabilité, classification des MAPI, instances saisies. Il travaille sur une copie du brouillon et l'enregistre d'un
// geste ; le serveur contrôle la forme à l'enregistrement et la cohérence à la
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

type Cle = "imputabilite" | "mapi";

/** Catégories ordonnées (libellé modifiable, code figé) d'une classification. */
function Categories({ p, cle, max, off, maj }: { p: Parametre; cle: Cle; max: number; off: boolean; maj: (f: (x: Parametre) => void) => void }) {
  const cats = p[cle].categories;
  return (
    <>
      <ol className="vig-cat">
        {cats.map((c, i) => (
          <li key={i}>
            <input
              className="v-input"
              aria-label={`Catégorie ${i + 1}`}
              value={c.libelle}
              maxLength={120}
              disabled={off}
              onChange={(e) => maj((x) => void (x[cle].categories[i]!.libelle = e.target.value))}
            />
            <code className="v-help">{c.code}</code>
            {off ? null : (
              <span className="et-o">
                <button type="button" className="mv monte" aria-label={`Monter ${c.libelle}`} disabled={i === 0} onClick={() => maj((x) => void x[cle].categories.splice(i - 1, 0, ...x[cle].categories.splice(i, 1)))}>
                  <Icone n="chevron" s={14} />
                </button>
                <button
                  type="button"
                  className="mv descend"
                  aria-label={`Descendre ${c.libelle}`}
                  disabled={i === cats.length - 1}
                  onClick={() => maj((x) => void x[cle].categories.splice(i + 1, 0, ...x[cle].categories.splice(i, 1)))}
                >
                  <Icone n="chevron" s={14} />
                </button>
                <button type="button" className="mv" aria-label={`Retirer ${c.libelle}`} disabled={cats.length <= 2} onClick={() => maj((x) => void x[cle].categories.splice(i, 1))}>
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
          onClick={() => maj((x) => void x[cle].categories.push({ code: codeDe("Nouvelle catégorie", x[cle].categories.map((y) => y.code)), libelle: "Nouvelle catégorie" }))}
        >
          <Icone n="plus" s={16} /> Catégorie
        </button>
      )}
    </>
  );
}

export function EditeurVigilance({
  initial,
  numero,
  instances,
}: {
  initial: Parametre;
  numero: number | null;
  /** Les instances actives, à désigner pour les avis de vigilance. */
  instances: { code: string; sigle: string; libelle: string }[];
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
            aide="Les instances auxquelles un évaluateur peut soumettre un cas (CTVPS, comité MAPI…). Leur secrétariat l'inscrit à une séance ; l'instance y arrête son avis, que la clôture transmet au cas. Les instances se créent dans Administration → Instances et mandats."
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
            <Categories p={p} cle="imputabilite" max={12} off={off} maj={maj} />
          </Carte>
          <Carte
            kicker="Classification des MAPI"
            aide="L'instance saisie classe chaque manifestation post-vaccinale dans l'une de ces catégories (OMS 2018 par défaut, hypothèse à confirmer avec l'agence). Pour les autres cas, elle emploie les catégories d'imputabilité."
          >
            <label className="v-field">
              <span>Méthode</span>
              <input className="v-input" value={p.mapi.methode} maxLength={80} disabled={off} onChange={(e) => maj((x) => void (x.mapi.methode = e.target.value))} />
            </label>
            <Categories p={p} cle="mapi" max={16} off={off} maj={maj} />
          </Carte>
        </div>
      </div>
    </div>
  );
}
