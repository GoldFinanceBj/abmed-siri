// Coffre de la tablette : IndexedDB, tout chiffré (AES-GCM 256) par une clé
// tirée du code de déverrouillage de l'inspecteur (PBKDF2-SHA-256). La clé
// n'est jamais écrite : elle ne vit qu'en mémoire, le temps de la session de
// travail. Code oublié : on efface la tablette. Navigateur seulement, sans
// dépendance (WebCrypto, IndexedDB).

const BASE = "siri-terrain";
const VERSION = 1;
const ITERATIONS = 310_000;
const TEMOIN = "siri-terrain/1";
/** Au-delà, le coffre s'efface : un appareil perdu ne se force pas code après code. */
export const ESSAIS_MAX = 10;

export type Proprietaire = { id: string; nom: string };
type Chiffre = { iv: Uint8Array<ArrayBuffer>; donnees: ArrayBuffer };
type Entete = { sel: Uint8Array<ArrayBuffer>; iterations: number; temoin: Chiffre; proprietaire: Proprietaire; essais: number; cree_le: string };

function ouvrirBase(): Promise<IDBDatabase> {
  return new Promise((ok, ko) => {
    const r = indexedDB.open(BASE, VERSION);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains("entete")) db.createObjectStore("entete");
      if (!db.objectStoreNames.contains("donnees")) db.createObjectStore("donnees");
      if (!db.objectStoreNames.contains("fichiers")) db.createObjectStore("fichiers");
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => ko(r.error);
  });
}

type Magasin = "entete" | "donnees" | "fichiers";

async function operation<T>(magasin: Magasin, mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await ouvrirBase();
  try {
    return await new Promise<T | undefined>((ok, ko) => {
      const tx = db.transaction(magasin, mode);
      const r = f(tx.objectStore(magasin));
      let v: T | undefined;
      if (r) r.onsuccess = () => (v = r.result);
      tx.oncomplete = () => ok(v);
      tx.onerror = () => ko(tx.error);
      tx.onabort = () => ko(tx.error ?? new Error("Écriture sur la tablette interrompue."));
    });
  } finally {
    db.close();
  }
}

const lireBrut = <T>(m: Magasin, cle: string) => operation<T>(m, "readonly", (s) => s.get(cle) as IDBRequest<T>);
const ecrireBrut = (m: Magasin, cle: string, v: unknown) => operation(m, "readwrite", (s) => void s.put(v, cle));
const effacerBrut = (m: Magasin, cle: string) => operation(m, "readwrite", (s) => void s.delete(cle));
const clesBrutes = (m: Magasin) => operation<IDBValidKey[]>(m, "readonly", (s) => s.getAllKeys());

async function deriver(code: string, sel: Uint8Array<ArrayBuffer>, iterations: number): Promise<CryptoKey> {
  const brut = await crypto.subtle.importKey("raw", new TextEncoder().encode(code), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: sel, iterations }, brut, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

async function chiffrer(cle: CryptoKey, clair: ArrayBuffer | Uint8Array<ArrayBuffer>): Promise<Chiffre> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return { iv, donnees: await crypto.subtle.encrypt({ name: "AES-GCM", iv }, cle, clair) };
}

const dechiffrer = (cle: CryptoKey, c: Chiffre) => crypto.subtle.decrypt({ name: "AES-GCM", iv: c.iv }, cle, c.donnees);

/** Normalise un code saisi : espaces retirés, casse ignorée. */
export const normaliserCode = (c: string) => c.replace(/\s+/g, "").toUpperCase();

export type EtatCoffre = { existe: false } | { existe: true; proprietaire: Proprietaire; essais: number };

export async function etatCoffre(): Promise<EtatCoffre> {
  const e = await lireBrut<Entete>("entete", "entete");
  return e ? { existe: true, proprietaire: e.proprietaire, essais: e.essais } : { existe: false };
}

export class Coffre {
  private constructor(
    private readonly cle: CryptoKey,
    readonly proprietaire: Proprietaire,
  ) {}

  /** Crée le coffre (tablette vide) avec le code choisi. */
  static async creer(code: string, proprietaire: Proprietaire): Promise<Coffre> {
    const sel = crypto.getRandomValues(new Uint8Array(16));
    const cle = await deriver(normaliserCode(code), sel, ITERATIONS);
    const temoin = await chiffrer(cle, new TextEncoder().encode(TEMOIN));
    const e: Entete = { sel, iterations: ITERATIONS, temoin, proprietaire, essais: 0, cree_le: new Date().toISOString() };
    await ecrireBrut("entete", "entete", e);
    return new Coffre(cle, proprietaire);
  }

  /** Ouvre le coffre ; un mauvais code compte un essai, le dixième efface la tablette. */
  static async ouvrir(code: string): Promise<{ ok: true; coffre: Coffre } | { ok: false; essaisRestants: number }> {
    const e = await lireBrut<Entete>("entete", "entete");
    if (!e) throw new Error("Aucune donnée sur cette tablette.");
    const cle = await deriver(normaliserCode(code), e.sel, e.iterations);
    try {
      const t = new TextDecoder().decode(await dechiffrer(cle, e.temoin));
      if (t !== TEMOIN) throw new Error();
    } catch {
      const essais = e.essais + 1;
      if (essais >= ESSAIS_MAX) {
        await effacerTout();
        return { ok: false, essaisRestants: 0 };
      }
      await ecrireBrut("entete", "entete", { ...e, essais });
      return { ok: false, essaisRestants: ESSAIS_MAX - essais };
    }
    if (e.essais) await ecrireBrut("entete", "entete", { ...e, essais: 0 });
    return { ok: true, coffre: new Coffre(cle, e.proprietaire) };
  }

  async lire<T>(cle: string): Promise<T | null> {
    const c = await lireBrut<Chiffre>("donnees", cle);
    if (!c) return null;
    return JSON.parse(new TextDecoder().decode(await dechiffrer(this.cle, c))) as T;
  }

  async ecrire(cle: string, valeur: unknown): Promise<void> {
    await ecrireBrut("donnees", cle, await chiffrer(this.cle, new TextEncoder().encode(JSON.stringify(valeur))));
  }

  async effacer(cle: string): Promise<void> {
    await effacerBrut("donnees", cle);
  }

  async cles(prefixe: string): Promise<string[]> {
    return ((await clesBrutes("donnees")) ?? []).map(String).filter((k) => k.startsWith(prefixe));
  }

  async lireFichier(id: string): Promise<Blob | null> {
    const c = await lireBrut<Chiffre & { type: string }>("fichiers", id);
    if (!c) return null;
    return new Blob([await dechiffrer(this.cle, c)], { type: c.type });
  }

  async ecrireFichier(id: string, b: Blob): Promise<void> {
    await ecrireBrut("fichiers", id, { ...(await chiffrer(this.cle, await b.arrayBuffer())), type: b.type });
  }

  async effacerFichier(id: string): Promise<void> {
    await effacerBrut("fichiers", id);
  }
}

/** Efface tout le contenu SIRI de la tablette (coffre, relevés, photos). */
export async function effacerTout(): Promise<void> {
  await new Promise<void>((ok, ko) => {
    const r = indexedDB.deleteDatabase(BASE);
    r.onsuccess = () => ok();
    r.onerror = () => ko(r.error);
    r.onblocked = () => ok();
  });
}
