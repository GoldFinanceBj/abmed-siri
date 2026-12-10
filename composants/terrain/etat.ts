import type { BilanSynchronisation, ConstatServeur, Paquet } from "@/modules/inspection/releve";
import type { RolePv, TypeAlerte, TypeMesure } from "@/modules/inspection/mesures-regles";
import type { EtatDocumentSite, Jalon, PartiePresence, Reunion, StatutConstat, Synchronisation } from "@/modules/inspection/releve-regles";
import type { Gravite } from "@/modules/inspection/regles";

// État local d'une mission sur la tablette, et passage à la synchronisation :
// ce qui reste à envoyer, la charge envoyée, l'application de la réponse
// (révisions, conflits, arbitrages). Pur : testé seul.

export type SaisieLocale = {
  /** Révision du serveur sur laquelle la saisie a été faite. */
  base: number;
  statut: StatutConstat;
  gravite: Gravite | null;
  commentaire: string;
  saisi_le: string;
  par: string;
  aEnvoyer: boolean;
  resolution: "mienne" | "serveur" | null;
};

export type JalonLocal = {
  fait_le: string;
  par: string;
  position: { latitude: number; longitude: number; precision: number } | null;
  position_refusee: boolean;
  envoye: boolean;
};

export type FichierLocal = {
  id: string;
  nature: "photo" | "signature";
  etablissement: string;
  point: string | null;
  pris_le: string;
  sha256: string;
  envoye: boolean;
};

export type SignatureLocale = {
  id: string;
  etablissement: string;
  objet: "cloture" | "mesure";
  /** Procès-verbal d'une mesure : la mesure et la qualité du signataire. */
  mesure: string | null;
  role: RolePv | null;
  nom: string;
  qualite: string;
  refus: boolean;
  motif_refus: string | null;
  fichier: string | null;
  signee_le: string;
  envoyee: boolean;
};

export type AlerteLocale = {
  id: string;
  etablissement: string;
  type: TypeAlerte;
  description: string;
  donnee_le: string;
  envoyee: boolean;
};

/** Mesure conservatoire : inscrite à la clôture de son procès-verbal, avec ses signatures. */
export type MesureLocale = {
  id: string;
  etablissement: string;
  type: TypeMesure;
  objet: string;
  scelles: string | null;
  opj: boolean;
  prise_le: string;
  envoyee: boolean;
};

/** Un présent noté à une réunion (ouverture, clôture), avec son statut. */
export type PresenceLocale = {
  id: string;
  etablissement: string;
  reunion: Reunion;
  partie: PartiePresence;
  nom: string;
  qualite: string;
  notee_le: string;
  envoyee: boolean;
};

/** Un document demandé sur site ; son état est noté à part, en ajout seul. */
export type DocumentLocal = { id: string; etablissement: string; intitule: string; demande_le: string; par: string; envoye: boolean };
export type EtatDocumentLocal = { id: string; document: string; etat: EtatDocumentSite; observation: string | null; note_le: string; par: string; envoye: boolean };

export type EtatLocal = {
  slug: string;
  constats: Record<string, SaisieLocale>;
  /** Saisies concurrentes à trancher : ce que tient le serveur. */
  conflits: Record<string, ConstatServeur>;
  jalons: Record<string, JalonLocal>;
  fichiers: FichierLocal[];
  signatures: SignatureLocale[];
  alertes: AlerteLocale[];
  mesures: MesureLocale[];
  presences: PresenceLocale[];
  documents: DocumentLocal[];
  etatsDocuments: EtatDocumentLocal[];
  derniereSynchro: string | null;
};

/** Un état gardé par une version antérieure de la tablette, complété. */
export const complet = (e: EtatLocal): EtatLocal => ({
  ...e,
  alertes: e.alertes ?? [],
  mesures: e.mesures ?? [],
  presences: e.presences ?? [],
  documents: e.documents ?? [],
  etatsDocuments: e.etatsDocuments ?? [],
  signatures: e.signatures.map((g) => ({ ...g, mesure: g.mesure ?? null, role: g.role ?? null })),
});

export const cleConstat = (etablissement: string, point: string) => `${etablissement}|${point}`;
export const cleJalon = (etablissement: string, jalon: Jalon) => `${etablissement}|${jalon}`;
const partie = (cle: string) => {
  const [e, x] = cle.split("|");
  return { etablissement: e!, x: x! };
};

const depuisServeur = (k: ConstatServeur): SaisieLocale => ({
  base: k.revision,
  statut: k.statut,
  gravite: k.gravite,
  commentaire: k.commentaire,
  saisi_le: k.saisi_le,
  par: k.saisi_par,
  aEnvoyer: false,
  resolution: null,
});

export function etatInitial(p: Paquet): EtatLocal {
  return fusionnerPaquet(
    { slug: p.mission.slug, constats: {}, conflits: {}, jalons: {}, fichiers: [], signatures: [], alertes: [], mesures: [], presences: [], documents: [], etatsDocuments: [], derniereSynchro: null },
    p,
  );
}

/**
 * Nouveau paquet (préchargement repris, ou après une synchronisation) : ce que
 * tient le serveur remplace ce qui n'attend pas d'envoi ; une saisie en
 * attente garde sa révision de base (le serveur dira s'il y a conflit).
 */
export function fusionnerPaquet(e: EtatLocal, p: Paquet): EtatLocal {
  const x = complet(e);
  const constats = { ...e.constats };
  const jalons = { ...e.jalons };
  // Présents, documents et états : ce que tient le serveur, puis ce qui attend d'être envoyé.
  const presences: PresenceLocale[] = [];
  const documents: DocumentLocal[] = [];
  const etatsDocuments: EtatDocumentLocal[] = [];
  const cleP = (y: { etablissement: string; reunion: Reunion; nom: string }) => `${y.etablissement}|${y.reunion}|${y.nom.trim().toLowerCase()}`;
  for (const et of p.etablissements) {
    for (const y of et.releve.presences ?? []) presences.push({ ...y, etablissement: et.id, notee_le: "", envoyee: true });
    for (const d of et.releve.documents ?? []) {
      documents.push({ id: d.id, etablissement: et.id, intitule: d.intitule, demande_le: d.demande_le, par: d.par, envoye: true });
      if (d.etat) etatsDocuments.push({ id: d.etat.id, document: d.id, etat: d.etat.etat, observation: d.etat.observation, note_le: d.etat.note_le, par: d.etat.par, envoye: true });
    }
  }
  const connues = new Set(presences.map(cleP));
  presences.push(...x.presences.filter((y) => !y.envoyee && !connues.has(cleP(y))));
  documents.push(...x.documents.filter((d) => !d.envoye && !documents.some((z) => z.id === d.id)));
  etatsDocuments.push(...x.etatsDocuments.filter((y) => !y.envoye && !etatsDocuments.some((z) => z.id === y.id)));
  for (const et of p.etablissements) {
    for (const [point, k] of Object.entries(et.releve.constats)) {
      const c = cleConstat(et.id, point);
      if (!constats[c]?.aEnvoyer) constats[c] = depuisServeur(k);
    }
    for (const [j, x] of Object.entries(et.releve.jalons)) {
      const c = cleJalon(et.id, j as Jalon);
      if (!jalons[c] || jalons[c].envoye) jalons[c] = { fait_le: x.fait_le, par: x.par, position: null, position_refusee: false, envoye: true };
    }
  }
  return { ...x, constats, jalons, presences, documents, etatsDocuments };
}

export type Attente = {
  constats: number;
  jalons: number;
  photos: number;
  signatures: number;
  alertes: number;
  mesures: number;
  presences: number;
  documents: number;
  conflits: number;
  total: number;
};

export function enAttente(e: EtatLocal): Attente {
  // Un point en conflit attend d'être tranché : il est compté parmi les conflits, pas ici.
  const constats = Object.entries(e.constats).filter(([c, k]) => k.aEnvoyer && !e.conflits[c]).length;
  const jalons = Object.values(e.jalons).filter((j) => !j.envoye).length;
  const photos = e.fichiers.filter((f) => f.nature === "photo" && !f.envoye).length;
  // Les signatures d'un procès-verbal comptent avec leur mesure.
  const signatures = e.signatures.filter((s) => !s.envoyee && s.objet === "cloture").length;
  const alertes = (e.alertes ?? []).filter((a) => !a.envoyee).length;
  const mesures = (e.mesures ?? []).filter((m) => !m.envoyee).length;
  const presences = (e.presences ?? []).filter((x) => !x.envoyee).length;
  // Un document demandé et chacun de ses états comptent ensemble.
  // Un document compte une fois, qu'il attende d'être envoyé ou que seul son état soit nouveau.
  const documents = new Set([...(e.documents ?? []).filter((d) => !d.envoye).map((d) => d.id), ...(e.etatsDocuments ?? []).filter((x) => !x.envoye).map((x) => x.document)]).size;
  const conflits = Object.keys(e.conflits).length;
  return {
    constats,
    jalons,
    photos,
    signatures,
    alertes,
    mesures,
    presences,
    documents,
    conflits,
    total: constats + jalons + photos + signatures + alertes + mesures + presences + documents,
  };
}

/** Ce que la tablette envoie (les fichiers sont partis avant). Un conflit non tranché attend. */
export function chargeSynchro(e: EtatLocal): Synchronisation {
  const envoyes = new Set(e.fichiers.filter((f) => f.envoye).map((f) => f.id));
  // Une mesure part avec tout son procès-verbal, une fois les images de ses signatures arrivées.
  const mesures = new Set(
    (e.mesures ?? [])
      .filter((m) => !m.envoyee && e.signatures.filter((s) => s.mesure === m.id).every((s) => s.fichier === null || envoyes.has(s.fichier)))
      .map((m) => m.id),
  );
  return {
    jalons: Object.entries(e.jalons)
      .filter(([, j]) => !j.envoye)
      .map(([c, j]) => {
        const { etablissement, x } = partie(c);
        return { etablissement, jalon: x as Jalon, fait_le: j.fait_le, position: j.position, position_refusee: j.position_refusee };
      }),
    constats: Object.entries(e.constats)
      .filter(([c, k]) => k.aEnvoyer && !e.conflits[c])
      .map(([c, k]) => {
        const { etablissement, x } = partie(c);
        return { etablissement, point: x, base: k.base, statut: k.statut, gravite: k.gravite, commentaire: k.commentaire, saisi_le: k.saisi_le, resolution: k.resolution };
      }),
    signatures: e.signatures
      .filter((s) => !s.envoyee && (s.objet === "mesure" ? s.mesure !== null && mesures.has(s.mesure) : s.fichier === null || envoyes.has(s.fichier)))
      .map(({ envoyee: _, ...s }) => s),
    alertes: (e.alertes ?? []).filter((a) => !a.envoyee).map(({ envoyee: _, ...a }) => a),
    mesures: (e.mesures ?? []).filter((m) => mesures.has(m.id)).map(({ envoyee: _, ...m }) => m),
    presences: (e.presences ?? []).filter((x) => !x.envoyee).map(({ envoyee: _, ...x }) => x),
    documents: (e.documents ?? []).filter((d) => !d.envoye).map(({ envoye: _e, par: _p, ...d }) => d),
    etats_documents: (e.etatsDocuments ?? []).filter((x) => !x.envoye).map(({ envoye: _e, par: _p, ...x }) => x),
  };
}

/**
 * Applique la réponse du serveur à l'état courant. Une saisie refaite sur la
 * tablette pendant l'envoi reste à envoyer, sur la révision que le serveur
 * vient de donner.
 */
export function appliquerBilan(
  e: EtatLocal,
  envoye: Synchronisation,
  b: Pick<BilanSynchronisation, "constats"> & Partial<Omit<BilanSynchronisation, "documents">>,
  maintenant: string,
): EtatLocal {
  const constats = { ...e.constats };
  const conflits = { ...e.conflits };
  for (const r of b.constats) {
    const c = cleConstat(r.etablissement, r.point);
    const k = constats[c];
    if (!k) continue;
    const parti = envoye.constats.find((x) => x.etablissement === r.etablissement && x.point === r.point);
    const refaite = !parti || parti.saisi_le !== k.saisi_le;
    if (r.resultat === "conflit") {
      conflits[c] = r.serveur!;
    } else if (refaite) {
      constats[c] = { ...k, base: r.resultat === "ecarte" ? r.serveur!.revision : r.revision, resolution: null };
    } else if (r.resultat === "ecarte") {
      constats[c] = depuisServeur(r.serveur!);
    } else {
      constats[c] = { ...k, base: r.revision, aEnvoyer: false, resolution: null };
    }
  }
  const jalons = { ...e.jalons };
  for (const j of envoye.jalons) {
    const c = cleJalon(j.etablissement, j.jalon);
    if (jalons[c]) jalons[c] = { ...jalons[c], envoye: true };
  }
  const parties = new Set(
    [...envoye.signatures, ...envoye.alertes, ...envoye.mesures, ...(envoye.presences ?? []), ...(envoye.documents ?? []), ...(envoye.etats_documents ?? [])].map((s) => s.id),
  );
  return {
    ...e,
    constats,
    conflits,
    jalons,
    signatures: e.signatures.map((s) => (parties.has(s.id) ? { ...s, envoyee: true } : s)),
    alertes: (e.alertes ?? []).map((a) => (parties.has(a.id) ? { ...a, envoyee: true } : a)),
    mesures: (e.mesures ?? []).map((m) => (parties.has(m.id) ? { ...m, envoyee: true } : m)),
    presences: (e.presences ?? []).map((x) => (parties.has(x.id) ? { ...x, envoyee: true } : x)),
    documents: (e.documents ?? []).map((d) => (parties.has(d.id) ? { ...d, envoye: true } : d)),
    etatsDocuments: (e.etatsDocuments ?? []).map((x) => (parties.has(x.id) ? { ...x, envoye: true } : x)),
    derniereSynchro: maintenant,
  };
}

/** L'inspecteur tranche : sa saisie part sur la révision du serveur, gardée ou écartée. */
export function trancher(e: EtatLocal, c: string, choix: "mienne" | "serveur"): EtatLocal {
  const s = e.conflits[c];
  const k = e.constats[c];
  if (!s || !k) return e;
  const { [c]: _, ...conflits } = e.conflits;
  return { ...e, conflits, constats: { ...e.constats, [c]: { ...k, base: s.revision, resolution: choix, aEnvoyer: true } } };
}

/** Une nouvelle saisie sur un point : à envoyer, sur la révision déjà connue. */
export function saisir(e: EtatLocal, c: string, x: Pick<SaisieLocale, "statut" | "gravite" | "commentaire">, par: string, maintenant: string): EtatLocal {
  const avant = e.constats[c];
  // Un conflit en cours reste à trancher : une saisie de plus ne le fait pas disparaître.
  return {
    ...e,
    constats: { ...e.constats, [c]: { base: avant?.base ?? 0, ...x, saisi_le: maintenant, par, aEnvoyer: true, resolution: avant?.aEnvoyer ? avant.resolution : null } },
  };
}

/** Tout est-il parti, et chaque établissement clos ? La mission peut quitter la tablette. */
export function prete(e: EtatLocal, etablissements: string[]): boolean {
  return enAttente(e).total === 0 && !Object.keys(e.conflits).length && etablissements.every((id) => e.jalons[cleJalon(id, "cloture")]?.envoye);
}
