import type { ValeursFormulaire } from "@/modules/homologation/depot-regles";

// Saisie d'une demande d'homologation dans un formulaire HTML : les noms des
// champs, la lecture d'un envoi (FormData → ce que contrôlent les règles du
// dépôt) et le préremplissage depuis ce qui est enregistré. Le même formulaire
// sert au portail et, pour une demande reçue sur papier, à l'agent. Pur.

/** Lignes de substances proposées au moins (une de plus que celles déjà saisies). */
export const LIGNES_SUBSTANCES = 3;
/** Préfixe des champs propres au type, pour ne pas croiser ceux du produit. */
export const PREFIXE_CHAMP = "f_";

const t = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();

/** Nombre saisi à la française (« 0,5 », « 1 000 ») ; illisible : -1, que le contrôle refuse avec la bonne phrase. */
function nombre(s: string): number | null {
  if (!s) return null;
  const n = Number(s.replace(/[\s  ]/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : -1;
}

/** Identification du produit telle que saisie (les lignes de substances vides sont écartées). */
export function lireProduit(fd: FormData): unknown {
  const substances: { dci: string; dosage: number | null; unite: string }[] = [];
  for (let k = 1; fd.has(`dci_${k}`); k++) {
    const dci = t(fd, `dci_${k}`);
    const dosage = t(fd, `dosage_${k}`);
    const unite = t(fd, `unite_${k}`);
    if (!dci && !dosage && !unite) continue;
    substances.push({ dci, dosage: nombre(dosage), unite });
  }
  return {
    nom: t(fd, "nom"),
    forme: t(fd, "forme"),
    voie: t(fd, "voie"),
    substances,
    presentations: t(fd, "presentations").split(/\r?\n/).map((x) => x.trim()).filter(Boolean),
    code_atc: t(fd, "code_atc"),
    fabricant: { raison_sociale: t(fd, "fab_raison_sociale"), pays: t(fd, "fab_pays"), site: t(fd, "fab_site") },
  };
}

/** Champs propres au type (une case non cochée est absente : « non »). */
export function lireFormulaire(fd: FormData): Record<string, string> {
  const r: Record<string, string> = {};
  for (const [k, v] of fd.entries()) {
    if (k.startsWith(PREFIXE_CHAMP) && typeof v === "string") r[k.slice(PREFIXE_CHAMP.length)] = v;
  }
  return r;
}

const chaine = (x: unknown) => (typeof x === "string" ? x : typeof x === "number" ? String(x).replace(".", ",") : "");

/** Nombre de lignes de substances à proposer pour ce qui est enregistré. */
export function lignesSubstances(brut: unknown): number {
  const s = (brut as { substances?: unknown[] } | null)?.substances;
  return Math.max(LIGNES_SUBSTANCES, (Array.isArray(s) ? s.length : 0) + 1);
}

/** Valeurs du formulaire du produit, depuis ce qui est enregistré (même incomplet). */
export function valeursProduit(brut: unknown): Record<string, string> {
  const p = (brut ?? {}) as Record<string, unknown>;
  const fab = (p.fabricant ?? {}) as Record<string, unknown>;
  const v: Record<string, string> = {
    nom: chaine(p.nom),
    forme: chaine(p.forme),
    voie: chaine(p.voie),
    presentations: Array.isArray(p.presentations) ? p.presentations.map(chaine).join("\n") : "",
    code_atc: chaine(p.code_atc),
    fab_raison_sociale: chaine(fab.raison_sociale),
    fab_pays: chaine(fab.pays),
    fab_site: chaine(fab.site),
  };
  (Array.isArray(p.substances) ? p.substances : []).forEach((x, i) => {
    const s = (x ?? {}) as Record<string, unknown>;
    v[`dci_${i + 1}`] = chaine(s.dci);
    v[`dosage_${i + 1}`] = chaine(s.dosage);
    v[`unite_${i + 1}`] = chaine(s.unite);
  });
  return v;
}

/** Valeurs des champs du type, depuis ce qui est enregistré. */
export function valeursFormulaire(f: ValeursFormulaire): Record<string, string> {
  const v: Record<string, string> = {};
  for (const [k, x] of Object.entries(f)) {
    v[PREFIXE_CHAMP + k] = x === true ? "on" : x === false || x === null ? "" : chaine(x);
  }
  return v;
}
