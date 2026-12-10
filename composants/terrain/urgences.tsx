"use client";

import { useEffect, useState } from "react";
import { Icone } from "@/composants/icones";
import type { Coffre } from "@/composants/terrain/coffre";
import type { EtatLocal, FichierLocal, SignatureLocale } from "@/composants/terrain/etat";
import { date, empreinte, heure, pluriel } from "@/composants/terrain/outils";
import { PaveSignature } from "@/composants/terrain/signature";
import {
  LIBELLES_ALERTE,
  LIBELLES_MESURE,
  LIBELLES_ROLE_PV,
  pvIncomplet,
  rolesRequis,
  TYPES_ALERTE,
  TYPES_MESURE,
  type RolePv,
  type TypeAlerte,
  type TypeMesure,
} from "@/modules/inspection/mesures-regles";
import type { EtablissementPaquet, Paquet } from "@/modules/inspection/releve";

// Actions immédiates sur site (maquette validée « Relevé sur tablette ») :
// alerte de risque immédiat et mesure conservatoire, hors connexion. La
// mesure s'inscrit à la clôture de son procès-verbal, signé sur la
// tablette par l'inspecteur, le représentant de l'établissement (ou son
// refus) et l'officier de police judiciaire s'il y a eu appui ; tout part
// ensemble à la synchronisation.

type Props = {
  paquet: Paquet;
  e: EtablissementPaquet;
  etat: EtatLocal;
  moi: string;
  coffre: Coffre;
  changer: (f: (e: EtatLocal) => EtatLocal) => Promise<void>;
  signaler: (texte: string, niveau?: "ok" | "warn" | "crit") => void;
};

export function ActionsImmediates(p: Props) {
  const [ouvert, setOuvert] = useState<"alerte" | "mesure" | null>(null);
  const alertes = p.etat.alertes.filter((a) => a.etablissement === p.e.id);
  const mesures = p.etat.mesures.filter((m) => m.etablissement === p.e.id);
  const basculer = (x: "alerte" | "mesure") => setOuvert((o) => (o === x ? null : x));
  return (
    <>
      <div className="tb-u">
        <button type="button" className="v-btn sm crit" aria-expanded={ouvert === "alerte"} onClick={() => basculer("alerte")}>
          <Icone n="alerte" s={15} />
          Risque immédiat
        </button>
        <button type="button" className="v-btn sm ghost" aria-expanded={ouvert === "mesure"} onClick={() => basculer("mesure")}>
          <Icone n="verrou" s={15} />
          Mesure conservatoire
        </button>
      </div>
      {ouvert === "alerte" ? <Alerte {...p} fermer={() => setOuvert(null)} /> : null}
      {ouvert === "mesure" ? <Mesure {...p} fermer={() => setOuvert(null)} /> : null}
      {alertes.length || mesures.length ? (
        <ul className="tr-ai">
          {alertes.map((a) => (
            <li key={a.id}>
              <span className="v-tag t-alerte">{LIBELLES_ALERTE[a.type]}</span>
              <span>
                Alerte donnée à {heure(a.donnee_le)} — {a.description}
              </span>
              <small className="v-help">{a.envoyee ? "reçue par SIRI, direction prévenue" : "part à la synchronisation"}</small>
            </li>
          ))}
          {mesures.map((m) => (
            <li key={m.id}>
              <span className="v-tag t-warn">{LIBELLES_MESURE[m.type]}</span>
              <span>
                {m.objet} — procès-verbal clos à {heure(m.prise_le)}
              </span>
              <small className="v-help">{m.envoyee ? "reçue par SIRI, numérotée, PDF au dossier" : "part à la synchronisation"}</small>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

function Alerte({ paquet, e, changer, signaler, fermer }: Props & { fermer: () => void }) {
  const [type, setType] = useState<TypeAlerte | null>(null);
  const [description, setDescription] = useState("");
  const pret = type !== null && description.trim().length >= 3;
  const d = paquet.delais;
  const donner = async () => {
    if (!type) return;
    const maintenant = new Date().toISOString();
    await changer((x) => ({
      ...x,
      alertes: [...x.alertes, { id: crypto.randomUUID(), etablissement: e.id, type, description: description.trim(), donnee_le: maintenant, envoyee: false }],
    }));
    signaler("Alerte notée : synchronisez dès que le réseau revient, la direction est prévenue à la réception.", "warn");
    fermer();
  };
  return (
    <div className="v-card boite tr-u">
      <div className="v-kicker">Risque immédiat · {e.nom}</div>
      <div className="chips" role="group" aria-label="Type de risque">
        {TYPES_ALERTE.map((t) => (
          <button key={t} type="button" className="chip" aria-pressed={type === t} onClick={() => setType(t)}>
            {LIBELLES_ALERTE[t]}
          </button>
        ))}
      </div>
      <label className="tr-l">
        <span>Ce que vous voyez</span>
        <textarea className="v-input" rows={3} maxLength={2000} value={description} onChange={(x) => setDescription(x.target.value)} />
      </label>
      <div className="v-kicker">Qui est prévenu</div>
      <ol className="pa-p">
        <li className="c">
          <i>1</i>
          <span>
            Directeur de l&apos;inspection
            <small>{d ? `évalue sous ${d.evaluation_heures} h` : "évalue l'alerte"}</small>
          </span>
        </li>
        <li>
          <i>2</i>
          <span>
            Directeur général
            <small>{d ? `informé sous ${d.information_dg_heures} h, décide` : "informé, décide"}</small>
          </span>
        </li>
        <li>
          <i>3</i>
          <span>
            Établissement
            <small>décision notifiée</small>
          </span>
        </li>
      </ol>
      <p className="v-help">Hors connexion, l&apos;alerte part à la prochaine synchronisation : cherchez du réseau au plus vite, ou appelez la direction.</p>
      <div className="tr-a">
        <button type="button" className="v-btn sm ghost" onClick={fermer}>
          Annuler
        </button>
        <button type="button" className="v-btn sm crit" disabled={!pret} onClick={() => void donner()}>
          <Icone n="alerte" s={15} />
          Donner l&apos;alerte
        </button>
      </div>
    </div>
  );
}

type Signee = { role: RolePv; nom: string; qualite: string; refus: boolean; motif: string | null; image: Blob | null; le: string };

function Mesure({ paquet, e, moi, coffre, changer, signaler, fermer }: Props & { fermer: () => void }) {
  const [etape, setEtape] = useState<1 | 2>(1);
  const [type, setType] = useState<TypeMesure | null>(null);
  const [objet, setObjet] = useState("");
  const [scelles, setScelles] = useState("");
  const [opj, setOpj] = useState(false);
  const [signees, setSignees] = useState<Signee[]>([]);
  const [signe, setSigne] = useState<RolePv | null>(null);
  const [prise] = useState(() => new Date().toISOString());
  const roles = rolesRequis(opj);
  const manque = pvIncomplet(
    opj,
    signees.filter((s) => roles.includes(s.role)),
  );
  const clore = async () => {
    if (!type || manque) return;
    const id = crypto.randomUUID();
    const fichiers: FichierLocal[] = [];
    const signatures: SignatureLocale[] = [];
    for (const s of signees.filter((x) => roles.includes(x.role))) {
      let fichier: string | null = null;
      if (s.image) {
        const f: FichierLocal = { id: crypto.randomUUID(), nature: "signature", etablissement: e.id, point: null, pris_le: s.le, sha256: await empreinte(s.image), envoye: false };
        await coffre.ecrireFichier(f.id, s.image);
        fichiers.push(f);
        fichier = f.id;
      }
      signatures.push({
        id: crypto.randomUUID(),
        etablissement: e.id,
        objet: "mesure",
        mesure: id,
        role: s.role,
        nom: s.nom,
        qualite: s.qualite,
        refus: s.refus,
        motif_refus: s.refus ? s.motif : null,
        fichier,
        signee_le: s.le,
        envoyee: false,
      });
    }
    await changer((x) => ({
      ...x,
      fichiers: [...x.fichiers, ...fichiers],
      signatures: [...x.signatures, ...signatures],
      mesures: [...x.mesures, { id, etablissement: e.id, type, objet: objet.trim(), scelles: scelles.trim() || null, opj, prise_le: prise, envoyee: false }],
    }));
    const jours = paquet.delais?.mesure_decision_jours;
    signaler(`Procès-verbal clos : ${LIBELLES_MESURE[type].toLowerCase()} gardée sur la tablette${jours ? `, décision du DG attendue sous ${pluriel(jours, "jour")}` : ""}.`);
    fermer();
  };

  if (etape === 1) {
    return (
      <div className="v-card boite tr-u">
        <div className="v-kicker">Mesure conservatoire · {e.nom}</div>
        <div className="chips" role="group" aria-label="Mesure">
          {TYPES_MESURE.map((t) => (
            <button key={t} type="button" className="chip" aria-pressed={type === t} onClick={() => setType(t)}>
              {LIBELLES_MESURE[t]}
            </button>
          ))}
        </div>
        <label className="tr-l">
          <span>Produits, lots ou zones</span>
          <input className="v-input" maxLength={1000} value={objet} onChange={(x) => setObjet(x.target.value)} placeholder="ex. chambre froide n° 2, 14 cartons" autoComplete="off" />
        </label>
        <label className="tr-l">
          <span>Scellés posés (facultatif)</span>
          <input className="v-input" maxLength={500} value={scelles} onChange={(x) => setScelles(x.target.value)} placeholder="ex. n° S-0412 à S-0415" autoComplete="off" />
        </label>
        <div className="tr-sw">
          <button type="button" role="switch" className="v-switch" aria-checked={opj} aria-labelledby="mc-opj" onClick={() => setOpj(!opj)} />
          <span id="mc-opj">Avec l&apos;appui d&apos;un officier de police judiciaire</span>
        </div>
        <div className="tr-a">
          <button type="button" className="v-btn sm ghost" onClick={fermer}>
            Annuler
          </button>
          <button type="button" className="v-btn sm" disabled={!type || objet.trim().length < 3} onClick={() => setEtape(2)}>
            Procès-verbal
          </button>
        </div>
      </div>
    );
  }

  const enCours = signe ? signees.find((s) => s.role === signe) : undefined;
  return (
    <div className="v-card boite tr-u">
      <div className="pv">
        <div className="v-kicker">Procès-verbal de {LIBELLES_MESURE[type!].toLowerCase()}</div>
        <p>
          {e.nom} · {date(paquet.jour)} à {heure(prise)} · {objet.trim()}
        </p>
        <p className="v-help">
          {scelles.trim() ? `Scellés ${scelles.trim()}. ` : "Sans scellé. "}
          {opj ? "Avec l'appui d'un officier de police judiciaire. " : ""}
          Numéroté et rangé en PDF au dossier de la mission à la synchronisation.
        </p>
      </div>
      <div className="sg-l">
        {roles.map((r) => {
          const s = signees.find((x) => x.role === r);
          return (
            <button key={r} type="button" className={`sg${s ? " on" : ""}`} aria-pressed={signe === r} onClick={() => setSigne(signe === r ? null : r)}>
              {s?.image ? <Apercu image={s.image} /> : <Icone n={s?.refus ? "croix" : "signature"} s={18} />}
              <span>
                <b>{LIBELLES_ROLE_PV[r]}</b>
                <small>{s ? (s.refus ? `refus consigné à ${heure(s.le)}` : `${s.nom}, signé à ${heure(s.le)}`) : "signer sur l'écran"}</small>
              </span>
            </button>
          );
        })}
      </div>
      {signe ? (
        <Signer
          key={signe}
          role={signe}
          depart={enCours ?? { role: signe, nom: signe === "inspecteur" ? moi : signe === "etablissement" ? (e.responsable.nom ?? "") : "", qualite: signe === "inspecteur" ? "Inspecteur" : signe === "etablissement" ? (e.responsable.qualite ?? "") : "", refus: false, motif: null, image: null, le: "" }}
          valider={(s) => {
            setSignees((l) => [...l.filter((x) => x.role !== s.role), s]);
            setSigne(null);
          }}
        />
      ) : null}
      {manque && !signe ? <p className="v-help">{manque}</p> : null}
      <div className="tr-a">
        <button type="button" className="v-btn sm ghost" onClick={() => setEtape(1)}>
          Retour
        </button>
        <button type="button" className="v-btn sm" disabled={manque !== null} onClick={() => void clore()}>
          <Icone n="signature" s={15} />
          Clore le procès-verbal
        </button>
      </div>
    </div>
  );
}

function Signer({ role, depart, valider }: { role: RolePv; depart: Signee; valider: (s: Signee) => void }) {
  const [nom, setNom] = useState(depart.nom);
  const [qualite, setQualite] = useState(depart.qualite);
  const [refus, setRefus] = useState(depart.refus);
  const [motif, setMotif] = useState(depart.motif ?? "");
  const [image, setImage] = useState<Blob | null>(null);
  const pret = nom.trim().length >= 2 && qualite.trim().length >= 2 && (refus || image !== null);
  return (
    <div className="tr-clo">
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
      {role === "etablissement" ? (
        <label className="check">
          <input type="checkbox" checked={refus} onChange={(x) => setRefus(x.target.checked)} />
          <span>Le représentant refuse de signer</span>
        </label>
      ) : null}
      {refus ? (
        <textarea className="v-input" rows={2} value={motif} onChange={(x) => setMotif(x.target.value)} placeholder="Motif donné par le représentant (facultatif)" aria-label="Motif du refus" />
      ) : (
        <PaveSignature onChange={setImage} />
      )}
      <div className="tr-a">
        <button
          type="button"
          className="v-btn sm"
          disabled={!pret}
          onClick={() => valider({ role, nom: nom.trim(), qualite: qualite.trim(), refus, motif: refus ? motif.trim() || null : null, image: refus ? null : image, le: new Date().toISOString() })}
        >
          {refus ? "Consigner le refus" : `Valider la signature`}
        </button>
      </div>
    </div>
  );
}

function Apercu({ image }: { image: Blob }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let vivant = true;
    const r = new FileReader();
    r.onload = () => {
      if (vivant) setUrl(String(r.result));
    };
    r.readAsDataURL(image);
    return () => {
      vivant = false;
    };
  }, [image]);
  // eslint-disable-next-line @next/next/no-img-element -- signature tracée sur la tablette (blob:), hors de next/image
  return url ? <img src={url} alt="" /> : null;
}
