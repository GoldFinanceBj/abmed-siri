// Lecture et écriture XML, sans dépendance, pour les échanges ICH E2B(R3).
//
// La lecture est volontairement étroite : aucune DTD (une déclaration
// DOCTYPE fait refuser le fichier : ni entité externe, ni expansion
// d'entités en cascade), les cinq entités prédéfinies et les références
// numériques seulement, profondeur bornée. Les espaces de noms ne sont pas
// résolus : un élément se lit par son nom local (« hl7:id » → « id ») ; les
// attributs gardent leur nom complet (« xsi:type »). Les fins de ligne sont
// normalisées comme le veut XML 1.0 ; l'écriture protège « \r » pour qu'un
// texte relu soit identique, octet pour octet, à celui qui a été écrit.

export type Noeud = { nom: string; attributs: Record<string, string>; enfants: Noeud[]; texte: string };

export class XmlIllisible extends Error {}

const PROFONDEUR_MAX = 200;
const ENTITES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

function caractereAdmis(cp: number): boolean {
  return cp === 0x9 || cp === 0xa || cp === 0xd || (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0x10ffff);
}

function decoder(t: string): string {
  return t.replace(/&([^;&\s]{0,12});?/g, (brut, nom: string) => {
    if (!brut.endsWith(";")) throw new XmlIllisible("Caractère « & » isolé : il s'écrit &amp;.");
    if (nom in ENTITES) return ENTITES[nom]!;
    const m = /^#(x[0-9a-fA-F]{1,6}|[0-9]{1,7})$/.exec(nom);
    if (!m) throw new XmlIllisible(`Entité « &${nom}; » inconnue : seules les entités prédéfinies sont admises.`);
    const cp = m[1]!.startsWith("x") ? parseInt(m[1]!.slice(1), 16) : parseInt(m[1]!, 10);
    if (!caractereAdmis(cp)) throw new XmlIllisible(`Référence de caractère « &${nom}; » non admise.`);
    return String.fromCodePoint(cp);
  });
}

const local = (nom: string) => nom.slice(nom.indexOf(":") + 1);

/** Lit un document XML ; lève XmlIllisible, avec la raison, s'il n'est pas bien formé ou s'il déclare une DTD. */
export function lireXml(source: string): Noeud {
  const s = source.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  let i = 0;
  const fin = (motif: string, quoi: string) => {
    const j = s.indexOf(motif, i);
    if (j < 0) throw new XmlIllisible(`${quoi} non refermé.`);
    return j;
  };
  const blancs = () => {
    while (i < s.length && /\s/.test(s[i]!)) i++;
  };
  const annexes = () => {
    for (;;) {
      blancs();
      if (s.startsWith("<?", i)) i = fin("?>", "Instruction de traitement") + 2;
      else if (s.startsWith("<!--", i)) i = fin("-->", "Commentaire") + 3;
      else if (/^<!doctype/i.test(s.slice(i, i + 9))) throw new XmlIllisible("Déclaration DOCTYPE refusée : un fichier E2B n'en contient pas.");
      else return;
    }
  };
  const nom = () => {
    const m = /^[A-Za-z_][\w.:-]*/.exec(s.slice(i, i + 200));
    if (!m) throw new XmlIllisible(`Nom d'élément attendu (position ${i}).`);
    i += m[0].length;
    return m[0];
  };
  const element = (profondeur: number): Noeud => {
    if (profondeur > PROFONDEUR_MAX) throw new XmlIllisible("Document trop profond.");
    if (s[i] !== "<") throw new XmlIllisible(`Élément attendu (position ${i}).`);
    i++;
    const brut = nom();
    const n: Noeud = { nom: local(brut), attributs: {}, enfants: [], texte: "" };
    for (;;) {
      const avant = i;
      blancs();
      if (s.startsWith("/>", i)) {
        i += 2;
        return n;
      }
      if (s[i] === ">") {
        i++;
        break;
      }
      if (i === avant) throw new XmlIllisible(`Attribut mal formé dans « ${brut} ».`);
      const a = nom();
      blancs();
      if (s[i] !== "=") throw new XmlIllisible(`« = » attendu après l'attribut « ${a} ».`);
      i++;
      blancs();
      const q = s[i];
      if (q !== '"' && q !== "'") throw new XmlIllisible(`Valeur de l'attribut « ${a} » sans guillemets.`);
      i++;
      const j = fin(q, `Attribut « ${a} »`);
      const valeur = s.slice(i, j);
      if (valeur.includes("<")) throw new XmlIllisible(`« < » dans la valeur de l'attribut « ${a} ».`);
      if (Object.hasOwn(n.attributs, a)) throw new XmlIllisible(`Attribut « ${a} » répété dans « ${brut} ».`);
      n.attributs[a] = decoder(valeur.replace(/[\n\t]/g, " "));
      i = j + 1;
    }
    for (;;) {
      if (i >= s.length) throw new XmlIllisible(`Élément « ${brut} » non refermé.`);
      if (s.startsWith("</", i)) {
        i += 2;
        const f = nom();
        if (f !== brut) throw new XmlIllisible(`« </${f}> » ferme « <${brut}> ».`);
        blancs();
        if (s[i] !== ">") throw new XmlIllisible(`« > » attendu après « </${f} ».`);
        i++;
        return n;
      }
      if (s.startsWith("<!--", i)) i = fin("-->", "Commentaire") + 3;
      else if (s.startsWith("<![CDATA[", i)) {
        const j = fin("]]>", "Section CDATA");
        n.texte += s.slice(i + 9, j);
        i = j + 3;
      } else if (s.startsWith("<?", i)) i = fin("?>", "Instruction de traitement") + 2;
      else if (s.startsWith("<!", i)) throw new XmlIllisible("Déclaration refusée à l'intérieur du document.");
      else if (s[i] === "<") n.enfants.push(element(profondeur + 1));
      else {
        const j = s.indexOf("<", i);
        if (j < 0) throw new XmlIllisible(`Élément « ${brut} » non refermé.`);
        n.texte += decoder(s.slice(i, j));
        i = j;
      }
    }
  };
  annexes();
  const racine = element(0);
  annexes();
  if (i < s.length) throw new XmlIllisible("Contenu après l'élément racine.");
  for (const ch of s) {
    if (!caractereAdmis(ch.codePointAt(0)!)) throw new XmlIllisible("Caractère non admis en XML.");
  }
  return racine;
}

// ─── Parcours ──────────────────────────────────────────────────────────────

export const enfants = (n: Noeud | null | undefined, nom: string): Noeud[] => (n ? n.enfants.filter((e) => e.nom === nom) : []);
export const enfant = (n: Noeud | null | undefined, nom: string): Noeud | null => enfants(n, nom)[0] ?? null;
/** Le premier descendant au bout du chemin « a/b/c ». */
export function chemin(n: Noeud | null | undefined, p: string): Noeud | null {
  let x = n ?? null;
  for (const e of p.split("/")) x = enfant(x, e);
  return x;
}
/** Tous les nœuds au bout du chemin (chaque étape peut se répéter). */
export function chemins(n: Noeud | null | undefined, p: string): Noeud[] {
  let l = n ? [n] : [];
  for (const e of p.split("/")) l = l.flatMap((x) => enfants(x, e));
  return l;
}
/** Un nœud marqué « nullFlavor » ne porte pas de valeur. */
export const nul = (n: Noeud | null | undefined) => !n || "nullFlavor" in n.attributs;
export const attribut = (n: Noeud | null | undefined, a: string): string | null => (n && !nul(n) ? (n.attributs[a] ?? null) : null);
export const texteDe = (n: Noeud | null | undefined): string | null => (n && !nul(n) && n.texte !== "" ? n.texte : null);

// ─── Écriture ──────────────────────────────────────────────────────────────

export type Element = { nom: string; attributs: Record<string, string>; enfants: (Element | string)[] };
type Enfant = Element | string | null | undefined | false | Enfant[];

/** Un élément ; les attributs nuls ou indéfinis sont omis, les enfants vides aussi. */
export function el(nom: string, attributs: Record<string, string | number | null | undefined> = {}, ...enfants: Enfant[]): Element {
  const a: Record<string, string> = {};
  for (const [k, v] of Object.entries(attributs)) if (v !== null && v !== undefined) a[k] = String(v);
  const aplatir = (l: Enfant[]): (Element | string)[] =>
    l.flatMap((x) => (Array.isArray(x) ? aplatir(x) : x === null || x === undefined || x === false || x === "" ? [] : [x]));
  return { nom, attributs: a, enfants: aplatir(enfants) };
}

function controler(t: string): string {
  for (const ch of t) if (!caractereAdmis(ch.codePointAt(0)!)) throw new XmlIllisible("Caractère non admis en XML dans un texte à écrire.");
  return t;
}
const echapperTexte = (t: string) => controler(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r/g, "&#13;");
const echapperAttribut = (t: string) =>
  echapperTexte(t).replace(/"/g, "&quot;").replace(/\n/g, "&#10;").replace(/\t/g, "&#9;");

/** Le document, indenté : un élément qui porte du texte reste sur une ligne, son texte tel quel. */
export function ecrireXml(racine: Element): string {
  const ecrire = (e: Element, retrait: string): string => {
    const a = Object.entries(e.attributs).map(([k, v]) => ` ${k}="${echapperAttribut(v)}"`).join("");
    if (!e.enfants.length) return `${retrait}<${e.nom}${a}/>`;
    if (e.enfants.some((x) => typeof x === "string")) {
      return `${retrait}<${e.nom}${a}>${e.enfants.map((x) => (typeof x === "string" ? echapperTexte(x) : ecrire(x, ""))).join("")}</${e.nom}>`;
    }
    return `${retrait}<${e.nom}${a}>\n${e.enfants.map((x) => ecrire(x as Element, `${retrait}  `)).join("\n")}\n${retrait}</${e.nom}>`;
  };
  return `<?xml version="1.0" encoding="UTF-8"?>\n${ecrire(racine, "")}\n`;
}
