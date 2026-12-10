"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Icone } from "@/composants/icones";
import { Coffre, effacerTout, ESSAIS_MAX, etatCoffre, type EtatCoffre } from "@/composants/terrain/coffre";
import { appliquerBilan, chargeSynchro, complet, enAttente, etatInitial, fusionnerPaquet, prete, type Attente, type EtatLocal } from "@/composants/terrain/etat";
import { ReleveMission } from "@/composants/terrain/mission";
import { appeler, date, jourHeure, pluriel } from "@/composants/terrain/outils";
import type { BilanSynchronisation, MissionTerrain, Paquet } from "@/modules/inspection/releve";

// Relevé de terrain (TEC-08, INS-03 à 05, OF-08, ACC-11) : application
// installable qui s'ouvre sans réseau. Le code de déverrouillage chiffre tout
// ce que la tablette garde ; on précharge la mission avec le réseau, on
// relève hors connexion, on synchronise au retour du réseau (conflits
// tranchés par l'inspecteur), puis la tablette s'efface.

type Moi = { id: string; nom: string; inspecteur: boolean };
type Locale = { paquet: Paquet; etat: EtatLocal };
type Avis = { texte: string; niveau: "ok" | "warn" | "crit" };
const INACTIVITE_MS = 15 * 60 * 1000;

export function Terrain({ production }: { production: boolean }) {
  const [coffreEtat, setCoffreEtat] = useState<EtatCoffre | null>(null);
  const [coffre, setCoffre] = useState<Coffre | null>(null);
  const [moi, setMoi] = useState<Moi | null>(null);
  const [sessionExpiree, setSessionExpiree] = useState(false);
  const [enLigne, setEnLigne] = useState(true);
  const [locales, setLocales] = useState<Record<string, Locale>>({});
  const [aPrecharger, setAPrecharger] = useState<MissionTerrain[] | null>(null);
  const [ouverte, setOuverte] = useState<string | null>(null);
  const [occupe, setOccupe] = useState<string | null>(null);
  const [avis, setAvis] = useState<Avis | null>(null);
  const ref = useRef(locales);
  const file = useRef<Promise<unknown>>(Promise.resolve());

  const signaler = useCallback((texte: string, niveau: Avis["niveau"] = "ok") => setAvis({ texte, niveau }), []);

  // Service worker : la page et ses fichiers s'ouvrent sans réseau (en production seulement).
  useEffect(() => {
    if (!production || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker
      .register("/sw.js", { scope: "/terrain" })
      .then(() => navigator.serviceWorker.ready)
      .then((r) => r.active?.postMessage({ type: "garder", urls: performance.getEntriesByType("resource").map((e) => e.name) }))
      .catch(() => {});
  }, [production]);

  useEffect(() => {
    const maj = () => setEnLigne(navigator.onLine);
    maj();
    window.addEventListener("online", maj);
    window.addEventListener("offline", maj);
    void etatCoffre().then(setCoffreEtat);
    return () => {
      window.removeEventListener("online", maj);
      window.removeEventListener("offline", maj);
    };
  }, []);

  useEffect(() => {
    if (!enLigne) return;
    void appeler<Moi>("/api/terrain/moi").then((r) => {
      if (r.ok) {
        setMoi(r.donnees);
        setSessionExpiree(false);
      } else if (r.statut === 401) setSessionExpiree(true);
      else if (r.statut === 0) setEnLigne(false);
    });
  }, [enLigne]);

  // SIRI injoignable alors que la tablette a du réseau : on réessaie de temps en temps.
  useEffect(() => {
    if (enLigne) return;
    const t = window.setInterval(() => {
      if (navigator.onLine) setEnLigne(true);
    }, 30_000);
    return () => window.clearInterval(t);
  }, [enLigne]);

  const recharger = useCallback(async (c: Coffre) => {
    const l: Record<string, Locale> = {};
    for (const k of await c.cles("paquet:")) {
      const slug = k.slice("paquet:".length);
      const paquet = await c.lire<Paquet>(k);
      const etat = await c.lire<EtatLocal>(`etat:${slug}`);
      if (paquet) l[slug] = { paquet, etat: etat ? complet(etat) : etatInitial(paquet) };
    }
    ref.current = l;
    setLocales(l);
  }, []);

  useEffect(() => {
    if (!coffre || !enLigne || !moi?.inspecteur) return;
    void appeler<MissionTerrain[]>("/api/terrain/missions").then((r) => setAPrecharger(r.ok ? r.donnees : null));
  }, [coffre, enLigne, moi]);

  // Verrouillage après un quart d'heure sans geste.
  useEffect(() => {
    if (!coffre) return;
    let t = window.setTimeout(verrouiller, INACTIVITE_MS);
    const geste = () => {
      window.clearTimeout(t);
      t = window.setTimeout(verrouiller, INACTIVITE_MS);
    };
    window.addEventListener("pointerdown", geste);
    window.addEventListener("keydown", geste);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("pointerdown", geste);
      window.removeEventListener("keydown", geste);
    };
  }, [coffre]);

  function verrouiller() {
    setCoffre(null);
    setOuverte(null);
    setLocales({});
    ref.current = {};
    void etatCoffre().then(setCoffreEtat);
  }

  /** Écritures en file : la dernière saisie l'emporte toujours. */
  const ecrire = (c: Coffre, cle: string, v: unknown) => {
    const p = file.current.then(() => c.ecrire(cle, v));
    file.current = p.catch(() => {});
    return p;
  };

  const poser = (slug: string, l: Locale) => {
    ref.current = { ...ref.current, [slug]: l };
    setLocales(ref.current);
  };

  const changer = (slug: string) => async (f: (e: EtatLocal) => EtatLocal) => {
    const l = ref.current[slug];
    if (!l || !coffre) return;
    const etat = f(l.etat);
    poser(slug, { ...l, etat });
    await ecrire(coffre, `etat:${slug}`, etat);
  };

  async function precharger(slug: string) {
    if (!coffre) return;
    setOccupe("Préchargement…");
    const r = await appeler<Paquet>(`/api/terrain/missions/${slug}`);
    setOccupe(null);
    if (!r.ok) return signaler(r.message, "crit");
    const avant = ref.current[slug];
    const etat = avant ? fusionnerPaquet(avant.etat, r.donnees) : etatInitial(r.donnees);
    await ecrire(coffre, `paquet:${slug}`, r.donnees);
    await ecrire(coffre, `etat:${slug}`, etat);
    poser(slug, { paquet: r.donnees, etat });
    signaler(`${r.donnees.mission.reference} préchargée : fiches, historique, grilles et ${pluriel(r.donnees.produits.length, "produit")}, chiffrés sur la tablette.`);
  }

  async function effacerMission(slug: string) {
    if (!coffre) return;
    const l = ref.current[slug];
    for (const f of l?.etat.fichiers ?? []) await coffre.effacerFichier(f.id);
    await file.current;
    await coffre.effacer(`paquet:${slug}`);
    await coffre.effacer(`etat:${slug}`);
    const { [slug]: _, ...reste } = ref.current;
    ref.current = reste;
    setLocales(reste);
    if (ouverte === slug) setOuverte(null);
  }

  async function synchroniser(slug: string) {
    if (!coffre) return;
    if (!moi) return signaler("Pas de réseau, ou session expirée : reconnectez-vous en ligne, puis synchronisez.", "warn");
    if (moi.id !== coffre.proprietaire.id) {
      return signaler(`Ce relevé est celui de ${coffre.proprietaire.nom} : connectez-vous avec son compte pour l'envoyer.`, "crit");
    }
    // Chaque étape s'applique à l'état le plus récent : une saisie faite
    // pendant l'envoi n'est pas écrasée, elle partira à la prochaine fois.
    const maj = async (f: (e: EtatLocal) => EtatLocal) => {
      const l = ref.current[slug]!;
      const etat = f(l.etat);
      poser(slug, { ...l, etat });
      await ecrire(coffre, `etat:${slug}`, etat);
      return etat;
    };
    try {
      const fichiers = ref.current[slug]!.etat.fichiers.filter((f) => !f.envoye);
      for (const [i, f] of fichiers.entries()) {
        setOccupe(`Envoi des photos et signatures (${i + 1} sur ${fichiers.length})…`);
        const b = await coffre.lireFichier(f.id);
        if (!b) continue;
        const fd = new FormData();
        fd.set("meta", JSON.stringify({ id: f.id, etablissement: f.etablissement, nature: f.nature, point: f.point, pris_le: f.pris_le, sha256: f.sha256 }));
        fd.set("fichier", b, `${f.id}.${f.nature === "photo" ? "jpg" : "png"}`);
        const r = await appeler<{ id: string; deja: boolean }>(`/api/terrain/missions/${slug}/fichiers`, { method: "POST", body: fd });
        if (!r.ok) {
          if (r.statut === 0 || r.statut === 401) return signaler(r.statut === 401 ? "Session expirée : reconnectez-vous, puis synchronisez." : r.message, "warn");
          signaler(r.message, "warn");
          continue;
        }
        // Reçu par SIRI : effacé de la tablette.
        await coffre.effacerFichier(f.id);
        await maj((e) => ({ ...e, fichiers: e.fichiers.map((x) => (x.id === f.id ? { ...x, envoye: true } : x)) }));
      }
      setOccupe("Envoi des constats…");
      const charge = chargeSynchro(ref.current[slug]!.etat);
      if (charge.jalons.length || charge.constats.length || charge.signatures.length || charge.alertes.length || charge.mesures.length) {
        const r = await appeler<Omit<BilanSynchronisation, "documents">>(`/api/terrain/missions/${slug}/synchroniser`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(charge),
        });
        if (!r.ok) return signaler(r.message, r.statut === 422 ? "crit" : "warn");
        const maintenant = new Date().toISOString();
        await maj((e) => appliquerBilan(e, charge, r.donnees, maintenant));
      }
      setOccupe("Mise à jour depuis SIRI…");
      const p = await appeler<Paquet>(`/api/terrain/missions/${slug}`);
      if (p.ok) {
        await ecrire(coffre, `paquet:${slug}`, p.donnees);
        const l = ref.current[slug]!;
        const etat = fusionnerPaquet(l.etat, p.donnees);
        poser(slug, { paquet: p.donnees, etat });
        await ecrire(coffre, `etat:${slug}`, etat);
      }
      const { paquet, etat } = ref.current[slug]!;
      const conflits = Object.keys(etat.conflits).length;
      if (prete(etat, paquet.etablissements.map((e) => e.id))) {
        await effacerMission(slug);
        signaler(`${paquet.mission.reference} : relevé synchronisé, données effacées de la tablette.`);
      } else if (conflits) {
        signaler(`${pluriel(conflits, "conflit")} à trancher : choisissez la version à garder, puis synchronisez.`, "warn");
      } else if (enAttente(etat).total) {
        signaler("Synchronisé. Des saisies faites pendant l'envoi partiront à la prochaine synchronisation.");
      } else {
        signaler("Synchronisé : tout est sur SIRI. Les photos envoyées sont effacées de la tablette.");
      }
    } finally {
      setOccupe(null);
    }
  }

  // ─── Écrans ──────────────────────────────────────────────────────────────

  if (coffreEtat === null) return <Cadre enLigne={enLigne}>{null}</Cadre>;

  if (!coffreEtat.existe) {
    return (
      <Cadre enLigne={enLigne}>
        {!enLigne && !moi ? (
          <Vide titre="Ouvrez cette page une première fois avec le réseau" texte="Connecté à SIRI, vous protégerez la tablette par un code, puis préchargerez vos missions." />
        ) : sessionExpiree ? (
          <Reconnexion />
        ) : !moi ? null : !moi.inspecteur ? (
          <Vide titre="Relevé réservé aux inspecteurs" texte="Le relevé de terrain sert aux inspecteurs désignés dans une mission." />
        ) : (
          <Creation
            moi={moi}
            creer={async (code) => {
              const c = await Coffre.creer(code, { id: moi.id, nom: moi.nom });
              setCoffre(c);
              setCoffreEtat({ existe: true, proprietaire: c.proprietaire, essais: 0 });
              ref.current = {};
              setLocales({});
            }}
          />
        )}
      </Cadre>
    );
  }

  if (!coffre) {
    return (
      <Cadre enLigne={enLigne}>
        <Verrou
          etat={coffreEtat}
          ouvrir={async (code) => {
            const r = await Coffre.ouvrir(code);
            if (r.ok) {
              setCoffre(r.coffre);
              await recharger(r.coffre);
              return null;
            }
            if (r.essaisRestants === 0) {
              setCoffreEtat({ existe: false });
              return "Dix codes erronés : le contenu de la tablette a été effacé.";
            }
            setCoffreEtat({ ...coffreEtat, essais: ESSAIS_MAX - r.essaisRestants });
            return `Code erroné. ${pluriel(r.essaisRestants, "essai restant", "essais restants")} avant l'effacement de la tablette.`;
          }}
          effacer={async () => {
            await effacerTout();
            setCoffreEtat({ existe: false });
          }}
        />
      </Cadre>
    );
  }

  const l = ouverte ? locales[ouverte] : null;
  const attente = l ? enAttente(l.etat) : Object.values(locales).reduce<Attente>((a, x) => somme(a, enAttente(x.etat)), ZERO);
  const proprietaireAutre = moi && moi.id !== coffre.proprietaire.id;

  return (
    <Cadre
      enLigne={enLigne}
      attente={attente}
      occupe={occupe}
      synchroniser={l && enLigne && (attente.total || attente.conflits) ? () => void synchroniser(ouverte!) : undefined}
      verrouiller={verrouiller}
      retour={l ? () => setOuverte(null) : undefined}
    >
      {avis ? (
        <div className={`tr-avis ${avis.niveau}`} role="status">
          <span>{avis.texte}</span>
          <button type="button" aria-label="Fermer" onClick={() => setAvis(null)}>
            <Icone n="croix" s={14} />
          </button>
        </div>
      ) : null}
      {proprietaireAutre ? (
        <p className="tr-avis warn">
          Ce relevé est celui de {coffre.proprietaire.nom}. Vous êtes connecté en tant que {moi.nom} : la synchronisation lui est réservée.
        </p>
      ) : null}
      {sessionExpiree ? <Reconnexion /> : null}
      {l ? (
        <ReleveMission paquet={l.paquet} etat={l.etat} moi={coffre.proprietaire.nom} coffre={coffre} changer={changer(ouverte!)} signaler={signaler} />
      ) : (
        <Accueil
          locales={locales}
          aPrecharger={aPrecharger}
          enLigne={enLigne}
          occupe={occupe !== null}
          ouvrir={setOuverte}
          precharger={(s) => void precharger(s)}
          synchroniser={(s) => void synchroniser(s)}
          effacer={(s) => void effacerMission(s).then(() => signaler("Mission effacée de la tablette."))}
        />
      )}
    </Cadre>
  );
}

const ZERO: Attente = { constats: 0, jalons: 0, photos: 0, signatures: 0, alertes: 0, mesures: 0, presences: 0, documents: 0, conflits: 0, total: 0 };
const somme = (a: Attente, b: Attente): Attente => ({
  constats: a.constats + b.constats,
  jalons: a.jalons + b.jalons,
  photos: a.photos + b.photos,
  signatures: a.signatures + b.signatures,
  alertes: a.alertes + b.alertes,
  mesures: a.mesures + b.mesures,
  presences: a.presences + b.presences,
  documents: a.documents + b.documents,
  conflits: a.conflits + b.conflits,
  total: a.total + b.total,
});

function resume(a: Attente): string {
  const l = [
    a.alertes ? pluriel(a.alertes, "alerte") : null,
    a.mesures ? pluriel(a.mesures, "mesure conservatoire", "mesures conservatoires") : null,
    a.constats ? pluriel(a.constats, "constat") : null,
    a.photos ? pluriel(a.photos, "photo") : null,
    a.signatures ? pluriel(a.signatures, "signature") : null,
    a.presences ? pluriel(a.presences, "présent") : null,
    a.documents ? pluriel(a.documents, "document demandé", "documents demandés") : null,
    a.jalons ? pluriel(a.jalons, "jalon") : null,
  ].filter(Boolean);
  return l.join(", ");
}

function Cadre({
  enLigne,
  attente,
  occupe,
  synchroniser,
  verrouiller,
  retour,
  children,
}: {
  enLigne: boolean;
  attente?: Attente;
  occupe?: string | null;
  synchroniser?: () => void;
  verrouiller?: () => void;
  retour?: () => void;
  children: React.ReactNode;
}) {
  const reste = attente ? resume(attente) : "";
  const etat = !enLigne
    ? `Hors connexion${reste ? ` · ${reste} en attente` : ""}`
    : attente && (attente.total || attente.conflits)
      ? `En ligne · ${[reste ? `${reste} à envoyer` : null, attente.conflits ? pluriel(attente.conflits, "conflit") + " à trancher" : null].filter(Boolean).join(" · ")}`
      : attente
        ? "En ligne · tout est synchronisé"
        : "En ligne";
  return (
    <div className="tr">
      <header className="tr-b">
        {retour ? (
          <button type="button" className="v-btn sm ghost" onClick={retour}>
            <Icone n="retour" s={15} />
            Missions
          </button>
        ) : (
          <a className="tr-m" href="/aujourdhui">
            <Icone n="tablette" s={18} />
            <b>SIRI · Terrain</b>
          </a>
        )}
        {verrouiller ? (
          <button type="button" className="v-btn sm ghost" onClick={verrouiller}>
            <Icone n="verrou" s={15} />
            Verrouiller
          </button>
        ) : null}
      </header>
      <div className={`tb-s ${!enLigne || (attente && (attente.total || attente.conflits)) ? "hors" : "ok"}`} role="status">
        <b>{occupe ?? etat}</b>
        {synchroniser && !occupe ? (
          <button type="button" className="v-btn sm" onClick={synchroniser}>
            <Icone n="rafraichir" s={15} />
            Synchroniser
          </button>
        ) : null}
      </div>
      <main className="tr-c">{children}</main>
    </div>
  );
}

function Vide({ titre, texte }: { titre: string; texte: string }) {
  return (
    <div className="vide-c">
      <Icone n="tablette" s={22} />
      <b>{titre}</b>
      <span className="v-help">{texte}</span>
    </div>
  );
}

function Reconnexion() {
  return (
    <p className="tr-avis warn">
      Votre session SIRI a expiré : le relevé reste sur la tablette.{" "}
      <a href="/connexion?suite=/terrain">Se reconnecter</a> pour synchroniser.
    </p>
  );
}

function Creation({ moi, creer }: { moi: Moi; creer: (code: string) => Promise<void> }) {
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [erreur, setErreur] = useState<string | null>(null);
  const [encours, setEncours] = useState(false);
  return (
    <form
      className="v-card boite tr-v"
      onSubmit={async (e) => {
        e.preventDefault();
        if (a.replace(/\s/g, "").length < 6) return setErreur("Six caractères au moins.");
        if (a !== b) return setErreur("Les deux saisies diffèrent : retapez le code.");
        setEncours(true);
        await creer(a);
      }}
    >
      <div className="v-kicker">Première ouverture · {moi.nom}</div>
      <h1 className="titre">Protéger le relevé sur cette tablette</h1>
      <p className="v-help">
        Choisissez un code de déverrouillage. Il chiffre tout ce que la tablette garde : fiches, constats, photos, signatures. SIRI ne le connaît pas : oublié, il faut effacer
        la tablette et perdre ce qui n&apos;est pas synchronisé.
      </p>
      <label className="tr-l">
        <span>Code (six caractères au moins)</span>
        <input className="v-input" type="password" inputMode="numeric" autoComplete="new-password" value={a} onChange={(e) => setA(e.target.value)} aria-invalid={!!erreur} />
      </label>
      <label className="tr-l">
        <span>Le même code, une seconde fois</span>
        <input className="v-input" type="password" inputMode="numeric" autoComplete="new-password" value={b} onChange={(e) => setB(e.target.value)} />
      </label>
      {erreur ? <p className="tr-err">{erreur}</p> : null}
      <button type="submit" className="v-btn" disabled={encours}>
        <Icone n="verrou" s={16} />
        Protéger la tablette
      </button>
    </form>
  );
}

function Verrou({ etat, ouvrir, effacer }: { etat: Extract<EtatCoffre, { existe: true }>; ouvrir: (code: string) => Promise<string | null>; effacer: () => Promise<void> }) {
  const [code, setCode] = useState("");
  const [erreur, setErreur] = useState<string | null>(etat.essais ? `${pluriel(ESSAIS_MAX - etat.essais, "essai restant", "essais restants")} avant l'effacement de la tablette.` : null);
  const [encours, setEncours] = useState(false);
  const [confirmer, setConfirmer] = useState(false);
  return (
    <form
      className="v-card boite tr-v"
      onSubmit={async (e) => {
        e.preventDefault();
        setEncours(true);
        const m = await ouvrir(code);
        setEncours(false);
        setCode("");
        setErreur(m);
      }}
    >
      <div className="v-kicker">Relevé de {etat.proprietaire.nom}</div>
      <h1 className="titre">Tablette verrouillée</h1>
      <label className="tr-l">
        <span>Code de déverrouillage</span>
        <input className="v-input" type="password" inputMode="numeric" autoComplete="current-password" autoFocus value={code} onChange={(e) => setCode(e.target.value)} aria-invalid={!!erreur} />
      </label>
      {erreur ? <p className="tr-err">{erreur}</p> : null}
      <button type="submit" className="v-btn" disabled={encours || !code}>
        <Icone n="cle" s={16} />
        {encours ? "Ouverture…" : "Déverrouiller"}
      </button>
      {confirmer ? (
        <div className="conflit">
          <b>Effacer la tablette ?</b>
          <p className="tr-cp">Tout ce qui n&apos;a pas été synchronisé sera perdu : constats, photos, signatures.</p>
          <div className="tr-a">
            <button type="button" className="v-btn sm ghost" onClick={() => setConfirmer(false)}>
              Annuler
            </button>
            <button type="button" className="v-btn sm crit" onClick={() => void effacer()}>
              <Icone n="corbeille" s={15} />
              Effacer la tablette
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className="tr-lien" onClick={() => setConfirmer(true)}>
          Code oublié : effacer la tablette
        </button>
      )}
    </form>
  );
}

function Accueil({
  locales,
  aPrecharger,
  enLigne,
  occupe,
  ouvrir,
  precharger,
  synchroniser,
  effacer,
}: {
  locales: Record<string, Locale>;
  aPrecharger: MissionTerrain[] | null;
  enLigne: boolean;
  occupe: boolean;
  ouvrir: (slug: string) => void;
  precharger: (slug: string) => void;
  synchroniser: (slug: string) => void;
  effacer: (slug: string) => void;
}) {
  const [aEffacer, setAEffacer] = useState<string | null>(null);
  const ici = Object.entries(locales).sort(([, a], [, b]) => a.paquet.mission.debut.localeCompare(b.paquet.mission.debut));
  const autres = (aPrecharger ?? []).filter((m) => !locales[m.slug]);
  return (
    <>
      <div>
        <div className="v-kicker">Inspection · relevé hors connexion</div>
        <h1 className="titre">Missions sur la tablette</h1>
      </div>
      {ici.length ? (
        <div className="tr-ms">
          {ici.map(([slug, { paquet, etat }]) => {
            const a = enAttente(etat);
            return (
              <div key={slug} className="v-card boite tr-mi">
                <button type="button" className="tr-mo" onClick={() => ouvrir(slug)}>
                  <span>
                    <b>{paquet.mission.reference}</b>
                    <small>
                      {paquet.mission.type} · {date(paquet.mission.debut)}
                      {paquet.mission.fin !== paquet.mission.debut ? ` → ${date(paquet.mission.fin)}` : ""}
                    </small>
                    <small>{paquet.etablissements.map((e) => e.nom).join(" · ")}</small>
                  </span>
                  <Icone n="chevron" s={18} />
                </button>
                <div className="tr-mf">
                  <span className="v-help">
                    {a.total || a.conflits
                      ? [resume(a) ? `${resume(a)} en attente` : null, a.conflits ? pluriel(a.conflits, "conflit") : null].filter(Boolean).join(" · ")
                      : etat.derniereSynchro
                        ? `Synchronisée le ${jourHeure(etat.derniereSynchro)}`
                        : `Préchargée le ${jourHeure(paquet.genere_le)}`}
                  </span>
                  <span className="tr-a">
                    {enLigne && (a.total || a.conflits) ? (
                      <button type="button" className="v-btn sm" disabled={occupe} onClick={() => synchroniser(slug)}>
                        Synchroniser
                      </button>
                    ) : null}
                    {enLigne && !a.total ? (
                      <button type="button" className="v-btn sm ghost" disabled={occupe} onClick={() => precharger(slug)}>
                        Actualiser
                      </button>
                    ) : null}
                    <button type="button" className="v-btn sm ghost" onClick={() => setAEffacer(slug)}>
                      Effacer
                    </button>
                  </span>
                </div>
                {aEffacer === slug ? (
                  <div className="conflit">
                    <b>Effacer {paquet.mission.reference} de la tablette ?</b>
                    <p className="tr-cp">
                      {a.total || a.conflits ? `Attention : ${resume(a) || "des conflits"} n'ont pas été envoyés à SIRI et seront perdus.` : "Tout est sur SIRI : rien ne sera perdu."}
                    </p>
                    <div className="tr-a">
                      <button type="button" className="v-btn sm ghost" onClick={() => setAEffacer(null)}>
                        Annuler
                      </button>
                      <button
                        type="button"
                        className="v-btn sm crit"
                        onClick={() => {
                          setAEffacer(null);
                          effacer(slug);
                        }}
                      >
                        Effacer
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="v-help">Aucune mission sur la tablette. Préchargez-en une avant de partir, avec le réseau.</p>
      )}
      <div>
        <div className="v-kicker">À précharger avant le départ</div>
        {!enLigne ? (
          <p className="v-help">Hors connexion : le préchargement attend le réseau.</p>
        ) : aPrecharger === null ? (
          <p className="v-help">Recherche de vos missions…</p>
        ) : autres.length ? (
          <div className="tr-ms">
            {autres.map((m) => (
              <div key={m.slug} className="v-card boite tr-mf">
                <span>
                  <b>{m.reference}</b>
                  <small className="v-help">
                    {m.type} · {date(m.debut)}
                    {m.fin !== m.debut ? ` → ${date(m.fin)}` : ""} · {m.etablissements.map((e) => e.nom).join(" · ")}
                  </small>
                </span>
                <button type="button" className="v-btn sm" disabled={occupe} onClick={() => precharger(m.slug)}>
                  <Icone n="telecharger" s={15} />
                  Précharger
                </button>
              </div>
            ))}
          </div>
        ) : (
          <p className="v-help">Aucune autre mission validée ne vous attend.</p>
        )}
      </div>
    </>
  );
}
