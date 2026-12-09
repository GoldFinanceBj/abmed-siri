"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Icone } from "@/composants/icones";
import type { Coffre } from "@/composants/terrain/coffre";
import { cleConstat, cleJalon, saisir, trancher, type EtatLocal, type FichierLocal } from "@/composants/terrain/etat";
import { date, empreinte, heure, jourHeure, pluriel, position, reduirePhoto } from "@/composants/terrain/outils";
import { PaveSignature } from "@/composants/terrain/signature";
import { ActionsImmediates } from "@/composants/terrain/urgences";
import type { EtablissementPaquet, Paquet } from "@/modules/inspection/releve";
import {
  JALONS,
  LIBELLES_JALON,
  LIBELLES_STATUT_PRODUIT,
  libelleConstat,
  NIVEAU_STATUT_PRODUIT,
  normaliser,
  REPONSES,
  statutProduit,
  type Jalon,
} from "@/modules/inspection/releve-regles";
import { LIBELLES_GRAVITE, type PointGrille } from "@/modules/inspection/regles";

// Relevé d'une mission sur la tablette (maquette validée « Relevé sur
// tablette ») : un établissement à la fois — fiche et historique, déroulé de
// la journée, conflits à trancher, grille point par point (constat, photos,
// commentaire), alerte de risque immédiat et mesure conservatoire
// (urgences.tsx), vérification d'un produit sans réseau, et signature de
// l'inspecté à la clôture.

type Props = {
  paquet: Paquet;
  etat: EtatLocal;
  moi: string;
  coffre: Coffre;
  changer: (f: (e: EtatLocal) => EtatLocal) => Promise<void>;
  signaler: (texte: string, niveau?: "ok" | "warn" | "crit") => void;
};

const NIVEAU_TAG = { fait: "t-fait", warn: "t-warn", crit: "t-alerte" } as const;

export function ReleveMission({ paquet, etat, moi, coffre, changer, signaler }: Props) {
  const [etabId, setEtabId] = useState(paquet.etablissements[0]?.id ?? "");
  const e = paquet.etablissements.find((x) => x.id === etabId) ?? paquet.etablissements[0]!;
  const conflits = Object.entries(etat.conflits).filter(([c]) => c.startsWith(`${e.id}|`));

  return (
    <div className="tb-c">
      {paquet.etablissements.length > 1 ? (
        <div className="chips" role="group" aria-label="Établissement">
          {paquet.etablissements.map((x) => (
            <button key={x.id} type="button" className="chip" aria-pressed={x.id === e.id} onClick={() => setEtabId(x.id)}>
              {x.nom}
            </button>
          ))}
        </div>
      ) : null}
      <div>
        <div className="v-kicker">
          {paquet.mission.reference} · {e.nom}
        </div>
        <h2 className="v-serif tr-t">Grille « {e.categorieLibelle} »</h2>
        {paquet.ordre ? (
          <p className="v-help tr-om">
            Ordre de mission {paquet.ordre.numero}, signé le {date(paquet.ordre.signe_le)} par {paquet.ordre.signe_par} : à présenter à l&apos;ouverture ; l&apos;établissement
            le vérifie sur la page « Vérifier un document » de SIRI avec le code {paquet.ordre.code}.
          </p>
        ) : paquet.ordre === null ? (
          <p className="v-help tr-om">
            <span className="v-tag t-warn">Ordre de mission non signé</span> au préchargement : emportez l&apos;ordre papier ou préchargez de nouveau une fois signé.
          </p>
        ) : null}
      </div>
      <Fiche e={e} />
      <Journee e={e} etat={etat} moi={moi} coffre={coffre} changer={changer} signaler={signaler} />
      <ActionsImmediates paquet={paquet} e={e} etat={etat} moi={moi} coffre={coffre} changer={changer} signaler={signaler} />
      {conflits.map(([c, s]) => (
        <Conflit key={c} cle={c} point={e.grille?.find((p) => c.endsWith(`|${p.code}`))?.libelle ?? c} etat={etat} serveur={s} changer={changer} />
      ))}
      {e.grille ? (
        e.grille.map((p) => <Point key={p.code} e={e} p={p} etat={etat} moi={moi} photosMax={paquet.photosMax} coffre={coffre} changer={changer} signaler={signaler} />)
      ) : (
        <p className="v-help">Pas de grille pour cette catégorie d&apos;établissement dans les réglages de la mission.</p>
      )}
      <Produits paquet={paquet} />
    </div>
  );
}

function Fiche({ e }: { e: EtablissementPaquet }) {
  return (
    <details className="v-card boite tr-f">
      <summary>
        <Icone n="etab" s={16} />
        <b>Fiche de l&apos;établissement</b>
        <span className="v-help">
          {[e.commune, e.niveauRisque ? `risque ${e.niveauRisque === "eleve" ? "élevé" : e.niveauRisque}` : null, pluriel(e.historique.length, "inspection précédente", "inspections précédentes")]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </summary>
      <dl className="defs">
        <dt>Adresse</dt>
        <dd>{[e.adresse, e.commune, e.departement].filter(Boolean).join(", ") || "—"}</dd>
        <dt>Responsable</dt>
        <dd>{[e.responsable.nom, e.responsable.qualite].filter(Boolean).join(", ") || "—"}</dd>
        <dt>Autorisations</dt>
        <dd>{e.autorisations.length ? e.autorisations.map((a) => `${a.numero} (${a.statut}${a.expire_le ? `, jusqu'au ${date(a.expire_le)}` : ""})`).join(" · ") : "—"}</dd>
        <dt>Historique</dt>
        <dd>{e.historique.length ? e.historique.map((h) => `${h.reference}, ${h.type.toLowerCase()}, ${date(h.debut)}`).join(" · ") : "Aucune inspection dans SIRI."}</dd>
      </dl>
    </details>
  );
}

function Journee({ e, etat, moi, coffre, changer, signaler }: Omit<Props, "paquet"> & { e: EtablissementPaquet }) {
  const [cloture, setCloture] = useState(false);
  const fait = (j: Jalon) => etat.jalons[cleJalon(e.id, j)];
  const suivant = JALONS.findIndex((j) => !fait(j));
  const marquer = async (j: Jalon) => {
    if (j === "cloture") return setCloture(true);
    const maintenant = new Date().toISOString();
    const p = j === "ouverture" ? await position() : { position: null, refusee: false };
    await changer((x) => ({
      ...x,
      jalons: { ...x.jalons, [cleJalon(e.id, j)]: { fait_le: maintenant, par: moi, position: p.position, position_refusee: p.refusee, envoye: false } },
    }));
    if (j === "ouverture") {
      signaler(
        p.position ? `Ouverture notée, position relevée (à ${Math.round(p.position.precision)} m près).` : p.refusee ? "Ouverture notée ; position refusée par la tablette." : "Ouverture notée ; position indisponible.",
      );
    } else signaler(`${LIBELLES_JALON[j]} : noté à ${heure(maintenant)}.`);
  };
  const ouverture = fait("ouverture");
  return (
    <div className="v-card boite jr">
      <ol className="jr-s">
        {JALONS.map((j, i) => {
          const x = fait(j);
          return (
            <li key={j} className={x ? "f" : i === suivant ? "c" : ""}>
              <button type="button" disabled={i !== suivant} onClick={() => void marquer(j)}>
                <i>{x ? <Icone n="check" s={11} w={3} /> : i + 1}</i>
                <span>{LIBELLES_JALON[j]}</span>
                <small>{x ? heure(x.fait_le) : ""}</small>
              </button>
            </li>
          );
        })}
      </ol>
      {ouverture && !ouverture.envoye ? (
        <p className="v-help jr-x">
          <Icone n="lieu" s={14} />
          {ouverture.position
            ? `Arrivée à ${heure(ouverture.fait_le)}, position ${ouverture.position.latitude.toFixed(5)}, ${ouverture.position.longitude.toFixed(5)}.`
            : ouverture.position_refusee
              ? `Arrivée à ${heure(ouverture.fait_le)} ; position refusée.`
              : `Arrivée à ${heure(ouverture.fait_le)} ; position indisponible.`}
        </p>
      ) : null}
      {cloture ? <Cloture e={e} etat={etat} moi={moi} coffre={coffre} changer={changer} signaler={signaler} fermer={() => setCloture(false)} /> : null}
    </div>
  );
}

function Cloture({ e, etat, moi, coffre, changer, signaler, fermer }: Omit<Props, "paquet"> & { e: EtablissementPaquet; fermer: () => void }) {
  const [nom, setNom] = useState(e.responsable.nom ?? "");
  const [qualite, setQualite] = useState(e.responsable.qualite ?? "");
  const [refus, setRefus] = useState(false);
  const [motif, setMotif] = useState("");
  const [image, setImage] = useState<Blob | null>(null);
  const ecarts = (e.grille ?? []).flatMap((p) => {
    const k = etat.constats[cleConstat(e.id, p.code)];
    return k?.statut === "ecart" ? [{ p, k }] : [];
  });
  const pret = nom.trim().length >= 2 && qualite.trim().length >= 2 && (refus || image !== null);
  const valider = async () => {
    const maintenant = new Date().toISOString();
    const id = crypto.randomUUID();
    let fichier: FichierLocal | null = null;
    if (!refus && image) {
      fichier = { id: crypto.randomUUID(), nature: "signature", etablissement: e.id, point: null, pris_le: maintenant, sha256: await empreinte(image), envoye: false };
      await coffre.ecrireFichier(fichier.id, image);
    }
    await changer((x) => ({
      ...x,
      fichiers: fichier ? [...x.fichiers, fichier] : x.fichiers,
      signatures: [
        ...x.signatures,
        { id, etablissement: e.id, objet: "cloture", mesure: null, role: null, nom: nom.trim(), qualite: qualite.trim(), refus, motif_refus: refus ? motif.trim() || null : null, fichier: fichier?.id ?? null, signee_le: maintenant, envoyee: false },
      ],
      jalons: { ...x.jalons, [cleJalon(e.id, "cloture")]: { fait_le: maintenant, par: moi, position: null, position_refusee: false, envoye: false } },
    }));
    signaler(refus ? "Clôture notée : refus de signer consigné." : "Clôture notée : liste des écarts signée.");
    fermer();
  };
  return (
    <div className="tr-clo">
      <div className="v-kicker">Réunion de clôture · liste des écarts lue au responsable</div>
      {ecarts.length ? (
        <ol className="tr-ec">
          {ecarts.map(({ p, k }) => (
            <li key={p.code}>
              <b>{libelleConstat(k.statut, k.gravite)}</b> — {p.libelle}
              {k.commentaire ? ` : ${k.commentaire}` : ""}
            </li>
          ))}
        </ol>
      ) : (
        <p className="v-help">Aucun écart relevé sur la grille.</p>
      )}
      <div className="grille2">
        <label className="tr-l">
          <span>Nom du signataire</span>
          <input className="v-input" value={nom} onChange={(x) => setNom(x.target.value)} autoComplete="off" />
        </label>
        <label className="tr-l">
          <span>Qualité</span>
          <input className="v-input" value={qualite} onChange={(x) => setQualite(x.target.value)} autoComplete="off" />
        </label>
      </div>
      <label className="check">
        <input type="checkbox" checked={refus} onChange={(x) => setRefus(x.target.checked)} />
        <span>Le responsable refuse de signer</span>
      </label>
      {refus ? (
        <textarea className="v-input" rows={2} value={motif} onChange={(x) => setMotif(x.target.value)} placeholder="Motif donné par le responsable (facultatif)" aria-label="Motif du refus" />
      ) : (
        <PaveSignature onChange={setImage} />
      )}
      <div className="tr-a">
        <button type="button" className="v-btn sm ghost" onClick={fermer}>
          Annuler
        </button>
        <button type="button" className="v-btn sm" disabled={!pret} onClick={() => void valider()}>
          <Icone n="signature" s={15} />
          {refus ? "Consigner le refus et clore" : "Clore la visite"}
        </button>
      </div>
    </div>
  );
}

function Conflit({ cle, point, etat, serveur, changer }: { cle: string; point: string; etat: EtatLocal; serveur: EtatLocal["conflits"][string]; changer: Props["changer"] }) {
  const [choix, setChoix] = useState<"mienne" | "serveur" | null>(null);
  const k = etat.constats[cle];
  if (!k) return null;
  const versions = [
    ["mienne", "Ma saisie", `${libelleConstat(k.statut, k.gravite)}${k.commentaire ? ` — ${k.commentaire}` : ""}`, `saisie sur cette tablette à ${heure(k.saisi_le)}`],
    ["serveur", "Déjà sur le serveur", `${libelleConstat(serveur.statut, serveur.gravite)}${serveur.commentaire ? ` — ${serveur.commentaire}` : ""}`, `saisie par ${serveur.saisi_par} à ${heure(serveur.saisi_le)}`],
  ] as const;
  return (
    <div className="conflit" role="group" aria-label={`Conflit sur ${point}`}>
      <b>Conflit sur « {point} »</b>
      <p className="tr-cp">Deux inspecteurs ont saisi ce point hors connexion. Choisissez la version à garder ; l&apos;autre reste dans l&apos;historique.</p>
      <div className="grille2">
        {versions.map(([v, t, texte, qui]) => (
          <label key={v} className="v-card boite tr-cv">
            <input type="radio" name={`conflit-${cle}`} checked={choix === v} onChange={() => setChoix(v)} /> <b>{t}</b>
            <div>{texte}</div>
            <div className="v-help">{qui}</div>
          </label>
        ))}
      </div>
      <div className="tr-a">
        <button type="button" className="v-btn sm" disabled={!choix} onClick={() => void changer((x) => trancher(x, cle, choix!))}>
          Garder cette version
        </button>
      </div>
    </div>
  );
}

function Point({ e, p, etat, moi, photosMax, coffre, changer, signaler }: Omit<Props, "paquet"> & { e: EtablissementPaquet; p: PointGrille; photosMax: number }) {
  const c = cleConstat(e.id, p.code);
  const k = etat.constats[c];
  const reponse = k ? REPONSES.find((r) => r.statut === k.statut && r.gravite === k.gravite)?.code : undefined;
  const [ouvert, setOuvert] = useState(false);
  const [texte, setTexte] = useState(k?.commentaire ?? "");
  // Le commentaire change ailleurs (synchronisation, conflit tranché) : on le reprend.
  const [vu, setVu] = useState(k?.commentaire ?? "");
  if ((k?.commentaire ?? "") !== vu) {
    setVu(k?.commentaire ?? "");
    setTexte(k?.commentaire ?? "");
  }
  const photos = etat.fichiers.filter((f) => f.nature === "photo" && f.etablissement === e.id && f.point === p.code);
  const locales = photos.filter((f) => !f.envoye);
  const surSiri = (e.releve.photos[p.code] ?? 0) + photos.filter((f) => f.envoye).length;
  const place = photosMax - surSiri - locales.length;

  const repondre = (code: string) => {
    const r = REPONSES.find((x) => x.code === code)!;
    void changer((x) => saisir(x, c, { statut: r.statut, gravite: r.gravite, commentaire: texte.trim() }, moi, new Date().toISOString()));
  };
  const commenter = () => {
    if (!k || texte.trim() === k.commentaire) return;
    void changer((x) => saisir(x, c, { statut: k.statut, gravite: k.gravite, commentaire: texte.trim() }, moi, new Date().toISOString()));
  };
  const ajouter = async (fichiers: FileList | null) => {
    if (!fichiers) return;
    const l = [...fichiers].slice(0, Math.max(0, place));
    const nouvelles: FichierLocal[] = [];
    for (const f of l) {
      try {
        const b = await reduirePhoto(f);
        const id = crypto.randomUUID();
        await coffre.ecrireFichier(id, b);
        nouvelles.push({ id, nature: "photo", etablissement: e.id, point: p.code, pris_le: new Date().toISOString(), sha256: await empreinte(b), envoye: false });
      } catch {
        signaler("Une photo n'a pas pu être lue : reprenez-la.", "warn");
      }
    }
    if (nouvelles.length) {
      await changer((x) => ({ ...x, fichiers: [...x.fichiers, ...nouvelles] }));
      signaler(`${pluriel(nouvelles.length, "photo gardée", "photos gardées")} sur la tablette, chiffrée${nouvelles.length > 1 ? "s" : ""}.`);
    }
  };
  const retirer = async (id: string) => {
    await coffre.effacerFichier(id);
    await changer((x) => ({ ...x, fichiers: x.fichiers.filter((f) => f.id !== id) }));
  };

  return (
    <div className="v-card boite tb-p">
      <div className="tb-h">
        <b>{p.libelle}</b>
        {k ? (
          <span className="v-help">
            {k.aEnvoyer ? <span className="tr-pt" title="À envoyer" /> : null}
            saisi à {heure(k.saisi_le)}
            {k.par !== moi ? ` par ${k.par}` : ""}
          </span>
        ) : null}
      </div>
      <div className="v-help">
        {p.reference ? `${p.reference} · ` : ""}gravité de référence : {LIBELLES_GRAVITE[p.gravite].toLowerCase()}
      </div>
      <div className="chips" role="group" aria-label={`Constat : ${p.libelle}`}>
        {REPONSES.map((r) => (
          <button key={r.code} type="button" className="chip" aria-pressed={reponse === r.code} onClick={() => repondre(r.code)}>
            {r.libelle}
          </button>
        ))}
      </div>
      <div className="tb-x">
        <div className="ph-l">
          {locales.map((f, i) => (
            <Vignette key={f.id} id={f.id} coffre={coffre} i={i} retirer={() => void retirer(f.id)} />
          ))}
          {place > 0 ? (
            <label className="ph-a">
              <Icone n="photo" s={18} />
              <small>Photo</small>
              <input type="file" accept="image/*" capture="environment" multiple aria-label={`Photo : ${p.libelle}`} onChange={(x) => void ajouter(x.target.files).then(() => (x.target.value = ""))} />
            </label>
          ) : (
            <span className="ph-a plein">
              <small>{photosMax} au plus</small>
            </span>
          )}
        </div>
        {surSiri ? <span className="v-help">{pluriel(surSiri, "photo déjà sur SIRI", "photos déjà sur SIRI")}</span> : null}
        {!(ouvert || k?.commentaire) ? (
          <button type="button" className="tb-cm" onClick={() => setOuvert(true)}>
            <Icone n="message" s={16} />
            Commentaire
          </button>
        ) : null}
      </div>
      {ouvert || k?.commentaire ? (
        <textarea
          className="v-input"
          rows={2}
          value={texte}
          autoFocus={ouvert && !k?.commentaire}
          placeholder={k ? "Ce que vous avez constaté…" : "Choisissez d'abord le constat, puis décrivez-le…"}
          aria-label={`Commentaire : ${p.libelle}`}
          onChange={(x) => setTexte(x.target.value)}
          onBlur={commenter}
        />
      ) : null}
    </div>
  );
}

function Vignette({ id, coffre, i, retirer }: { id: string; coffre: Coffre; i: number; retirer: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let u: string | null = null;
    void coffre.lireFichier(id).then((b) => {
      if (b) setUrl((u = URL.createObjectURL(b)));
    });
    return () => {
      if (u) URL.revokeObjectURL(u);
    };
  }, [id, coffre]);
  return (
    <span className="ph" style={{ "--i": i } as React.CSSProperties}>
      {/* eslint-disable-next-line @next/next/no-img-element -- photo déchiffrée sur la tablette (blob:), hors de next/image */}
      <span className="ph-v">{url ? <img src={url} alt="Photo du constat" /> : null}</span>
      <button type="button" className="ph-x" aria-label="Retirer la photo" onClick={retirer}>
        <Icone n="croix" s={12} w={2.4} />
      </button>
    </span>
  );
}

function Produits({ paquet }: { paquet: Paquet }) {
  const [q, setQ] = useState("");
  const index = useMemo(() => paquet.produits.map((p) => ({ p, t: normaliser(`${p.nom} ${p.substances}`) })), [paquet.produits]);
  const n = normaliser(q);
  const trouves = n.length > 2 ? index.filter((x) => n.split(" ").every((m) => x.t.includes(m))).slice(0, 8) : [];
  const champ = useRef<HTMLInputElement>(null);
  return (
    <div className="v-card boite tb-p">
      <div className="v-kicker">Vérifier un produit sans réseau</div>
      <input ref={champ} className="v-input" value={q} onChange={(x) => setQ(x.target.value)} placeholder="Nom ou substance du produit trouvé en rayon" aria-label="Produit à vérifier" />
      {n.length > 2 ? (
        trouves.length ? (
          <ul className="tr-pr">
            {trouves.map(({ p }) => {
              const s = statutProduit(p.amm, paquet.jour);
              return (
                <li key={p.id}>
                  <span>
                    <b>{p.nom}</b>
                    <small className="v-help">{[p.substances, p.forme, p.titulaire, p.amm?.numero].filter(Boolean).join(" · ")}</small>
                  </span>
                  <span className={`v-tag ${NIVEAU_TAG[NIVEAU_STATUT_PRODUIT[s]]}`}>{LIBELLES_STATUT_PRODUIT[s]}</span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="tr-pv">
            <span className="v-tag t-alerte">Absent du référentiel</span> <span className="v-help">produit non autorisé : à relever comme écart et à signaler</span>
          </p>
        )
      ) : (
        <p className="v-help">Copie du référentiel des produits du {jourHeure(paquet.genere_le)} ({pluriel(paquet.produits.length, "produit")}).</p>
      )}
    </div>
  );
}
