// Pilotage (lot 5, #5b) : ce que montre l'écran pour des filtres donnés.
// Pur, sans base : la page, l'export tableur et le rapport mensuel partent
// de la même vue. Quatre niveaux : par fonction, par procédure d'une
// fonction, étape par étape d'une procédure, puis les dossiers passés par
// une étape. La tutelle voit les mêmes chiffres, sans nom ni objet.

import { FONCTIONS, LIBELLES_FONCTIONS } from "@/modules/circuits/definition";
import {
  cibleEtape,
  choisir,
  dossierEnRetard,
  dossierTenu,
  duree,
  ecart,
  etapesDe,
  FAMILLES,
  grouper,
  libelleFamille,
  mesurer,
  parEtape,
  passages,
  periode,
  periodesProposees,
  retards,
  serie,
  temps,
  type Barreau,
  type Contexte,
  type Famille,
  type Filtres,
  type Groupe,
  type Mesure,
  type Passage,
  type Periode,
  type Procedure,
  type Retard,
  type Temps,
  type Trajet,
} from "@/modules/pilotage/regles";

export type Option = { v: string; l: string; g?: string };

export type Ligne = {
  cle: string;
  titre: string;
  sous: string;
  /** null : rien à mesurer (fonction sans procédure suivie). */
  mesure: Mesure | null;
  cible: number | null;
  /** Niveau étape : qui tient l'étape (une seule couleur de barre). */
  famille: Famille | null;
  vers: Partial<Filtres> | null;
};

export type LigneDetail = { trajet: Trajet; passage: Passage; enCours: boolean; jours: number; cible: number | null };

export type Vue = {
  f: Filtres;
  tutelle: boolean;
  agence: string;
  per: Periode;
  niveau: 0 | 1 | 2 | 3;
  parEtape: boolean;
  options: Record<"per" | "fn" | "pr" | "et" | "voie" | "svc" | "ag", Option[]>;
  m: Mesure;
  /** Le délai moyen n'a de sens que pour une seule procédure. */
  delaiMoyen: boolean;
  ecarts: { entres: number | null; sortis: number | null; delais: number | null; moyen: number | null };
  titre: string;
  aide: string;
  lignes: Ligne[];
  echelle: number;
  legende: Famille[];
  serie: Barreau[];
  haut: number;
  personnes: Groupe[];
  services: Groupe[];
  tempsServices: number;
  retards: Retard[];
  detail: LigneDetail[];
  /** Un filtre autre que la période est posé. */
  filtre: boolean;
  /** Trajets et passages derrière la vue (export). */
  trajets: Trajet[];
};

const FONCTIONS_GBT = FONCTIONS.filter((f) => f !== "transverse");
const libelleFonction = (f: string) => (LIBELLES_FONCTIONS as Record<string, string>)[f] ?? f;
const nb = (n: number) => n.toLocaleString("fr-FR").replace(/ /g, " ");

/** Procédures d'une fonction : le catalogue, puis celles qu'on ne trouve que dans les trajets. */
function proceduresDe(fn: string, cat: readonly Procedure[], l: readonly Trajet[]): Procedure[] {
  const r = cat.filter((p) => p.fonction === fn);
  const vues = new Set(r.map((p) => p.code));
  for (const t of l)
    if (t.fonction === fn && !vues.has(t.procedure)) {
      vues.add(t.procedure);
      r.push({ code: t.procedure, fonction: fn, libelle: t.procedureLibelle, etapes: [] });
    }
  return r;
}

/** Le service le plus fréquent d'une étape. */
function serviceDe(l: readonly Trajet[], etape: string): string {
  const n = new Map<string, number>();
  for (const t of l) for (const p of t.passages) if (p.etape === etape) n.set(p.service, (n.get(p.service) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "fr"))[0]?.[0] ?? "";
}

/**
 * Les filtres ramenés à ce qui existe : une fonction inconnue, une procédure
 * hors de sa fonction ou une étape hors de sa procédure sont oubliées (et ce
 * qui en dépend avec elles). L'agent n'est jamais retenu pour la tutelle.
 */
export function assainir(f: Filtres, l: readonly Trajet[], cat: readonly Procedure[], tutelle: boolean): Filtres {
  const r = { ...f, ag: tutelle ? "" : f.ag };
  if (!(FONCTIONS_GBT as readonly string[]).includes(r.fn)) r.fn = "";
  const procs = r.fn ? proceduresDe(r.fn, cat, l) : [];
  if (!procs.some((p) => p.code === r.pr)) r.pr = "";
  if (!r.pr || !etapesDe(procs.find((p) => p.code === r.pr), l.filter((t) => t.procedure === r.pr)).some((e) => e.code === r.et)) r.et = "";
  return r;
}

export function construireVue(l: readonly Trajet[], cat: readonly Procedure[], f0: Filtres, c: Contexte, o: { tutelle: boolean; agence: string }): Vue {
  const { tutelle, agence } = o;
  const f = assainir(f0, l, cat, tutelle);
  const per = periode(f.per, c.jour);
  const pe = parEtape(f);
  const scope = choisir(l, f);
  const m = mesurer(scope, f, per, c);
  const niveau: Vue["niveau"] = f.pr ? (f.et ? 3 : 2) : f.fn ? 1 : 0;
  const procs = f.fn ? proceduresDe(f.fn, cat, l) : [];
  const proc = procs.find((p) => p.code === f.pr);

  // ─── Options des filtres, tirées de ce qui existe ───
  const options: Vue["options"] = { per: [], fn: [], pr: [], et: [], voie: [], svc: [], ag: [] };
  options.per = periodesProposees(c.jour).map(([v, lib]) => ({ v, l: lib }));
  if (!options.per.some((x) => x.v === per.code)) options.per.push({ v: per.code, l: per.libelle });
  const avecProc = FONCTIONS_GBT.filter((k) => proceduresDe(k, cat, l).length);
  options.fn = [{ v: "", l: "Toutes les fonctions" }, ...avecProc.map((k) => ({ v: k, l: libelleFonction(k) }))];
  if (f.fn) options.pr = [{ v: "", l: "Toutes les procédures" }, ...procs.map((p) => ({ v: p.code, l: p.libelle }))];
  if (f.pr) options.et = [{ v: "", l: "Toutes les étapes" }, ...etapesDe(proc, scope).map((e) => ({ v: e.code, l: e.libelle }))];
  const voies = [...new Set(choisir(l, { ...f, voie: "" }).map((t) => t.voie).filter((v): v is string => !!v))].sort((a, b) => a.localeCompare(b, "fr"));
  if (f.voie && !voies.includes(f.voie)) voies.push(f.voie);
  if (voies.length) options.voie = [{ v: "", l: "Toutes les voies" }, ...voies.map((v) => ({ v, l: v }))];
  const ps = passages(scope, { ...f, svc: "", ag: "" });
  const interne = new Set(ps.filter((p) => p.famille === "abm" || p.famille === "sig").map((p) => p.service));
  const svcs = [...new Set(ps.map((p) => p.service))].sort((a, b) => a.localeCompare(b, "fr"));
  if (f.svc && !svcs.includes(f.svc)) svcs.push(f.svc);
  options.svc = [
    { v: "", l: "Tous les services" },
    ...svcs.filter((s) => interne.has(s)).map((s) => ({ v: s, l: s, g: agence })),
    ...svcs.filter((s) => !interne.has(s)).map((s) => ({ v: s, l: s, g: `Hors ${agence}` })),
  ];
  if (!tutelle) {
    const ags = new Map<string, Famille>();
    for (const p of ps) if (p.agent && (p.famille === "abm" || p.famille === "ins") && !ags.has(p.agent)) ags.set(p.agent, p.famille);
    if (f.ag && !ags.has(f.ag)) ags.set(f.ag, "abm");
    const tri = [...ags.entries()].sort((a, b) => a[0].localeCompare(b[0], "fr"));
    if (tri.length)
      options.ag = [
        { v: "", l: "Tous les agents" },
        ...tri.filter(([, k]) => k === "abm").map(([a]) => ({ v: a, l: a, g: agence })),
        ...tri.filter(([, k]) => k === "ins").map(([a]) => ({ v: a, l: a, g: "Experts et instances" })),
      ];
  }

  // ─── Lignes du tableau principal ───
  const resume = (x: Mesure) => (pe ? `${nb(x.sortis)} sorties` : `${nb(x.entres)} reçus · ${nb(x.sortis)} clos`) + (x.cours ? ` · ${nb(x.cours)} en cours` : "");
  let lignes: Ligne[] = [];
  if (niveau === 0) {
    lignes = FONCTIONS_GBT.map((k) => {
      if (!avecProc.includes(k)) return { cle: k, titre: libelleFonction(k), sous: "Pas encore de procédure suivie dans SIRI", mesure: null, cible: null, famille: null, vers: null };
      const x = mesurer(scope.filter((t) => t.fonction === k), f, per, c);
      return { cle: k, titre: libelleFonction(k), sous: resume(x), mesure: x, cible: x.cible, famille: null, vers: { fn: k, pr: "", et: "", voie: "" } };
    });
  } else if (niveau === 1) {
    lignes = procs.map((p) => {
      const x = mesurer(scope.filter((t) => t.procedure === p.code), f, per, c);
      return { cle: p.code, titre: p.libelle, sous: resume(x), mesure: x, cible: x.cible, famille: null, vers: { pr: p.code, et: "" } };
    });
  } else if (niveau === 2) {
    lignes = etapesDe(proc, scope).map((e) => {
      const x = mesurer(scope, { ...f, et: e.code }, per, c);
      const svc = serviceDe(scope, e.code);
      return {
        cle: e.code,
        titre: e.libelle,
        sous: [svc, x.cible != null ? `cible ${x.cible} j` : e.famille === "dem" ? "horloge arrêtée" : "sans délai fixé"].filter(Boolean).join(" · "),
        mesure: x,
        cible: x.cible,
        famille: e.famille,
        vers: { et: e.code },
      };
    });
  }
  const avecDem = niveau < 2 && !pe;
  const echelle = Math.max(1, ...lignes.filter((x) => x.mesure?.sortis).map((x) => Math.max(x.mesure!.moyen + (avecDem ? x.mesure!.familles.dem : 0), x.cible ?? 0)));
  const legende =
    niveau === 2 ? FAMILLES.map(([k]) => k).filter((k) => lignes.some((x) => x.famille === k)) : FAMILLES.map(([k]) => k).filter((k) => (k !== "dem" || avecDem) && (!pe || m.familles[k] > 0));

  const titre = niveau === 0 ? "Par fonction" : niveau === 1 ? `${libelleFonction(f.fn)} · par procédure` : niveau === 2 ? "Étape par étape" : etapesDe(proc, scope).find((e) => e.code === f.et)!.libelle;
  const aide =
    niveau === 3
      ? `${nb(m.sortis)} ${m.sortis > 1 ? "sorties" : "sortie"} · ${nb(m.cours)} en attente`
      : niveau === 2
        ? "Temps moyen par étape · repère : la cible"
        : `${pe ? "Temps moyen aux étapes retenues" : `Délai moyen de l'${agence}`} · repère : la cible`;

  // ─── Dernier niveau : les dossiers passés par l'étape, les plus longs d'abord ───
  let detail: LigneDetail[] = [];
  if (niveau === 3) {
    const ici = passages(scope, f);
    const ligne = (p: (typeof ici)[number]): LigneDetail => ({ trajet: p.t, passage: p, enCours: !p.sortie, jours: duree(p, c.jour, c.feries), cible: cibleEtape(p, c.feries) });
    detail = [
      ...ici.filter((p) => !p.sortie).map(ligne).sort((a, b) => b.jours - a.jours),
      ...ici.filter((p) => p.sortie && p.sortie >= per.du && p.sortie < per.au).map(ligne).sort((a, b) => b.jours - a.jours),
    ];
  }

  const services = grouper(scope, f, "svc", per, c);
  const s = serie(scope, f, per);
  return {
    f,
    tutelle,
    agence,
    per,
    niveau,
    parEtape: pe,
    options,
    m,
    delaiMoyen: (!!f.pr || procs.length === 1) && m.sortis > 0,
    ecarts: {
      entres: ecart(m.entres, m.entresP),
      sortis: ecart(m.sortis, m.sortisP),
      delais: ecart(m.delais, m.delaisP, true),
      moyen: m.sortis && m.sortisP ? m.moyen - m.moyenP : null,
    },
    titre,
    aide,
    lignes,
    echelle,
    legende,
    serie: s,
    haut: Math.max(1, ...s.map((b) => Math.max(b.entres, b.sortis))),
    personnes: tutelle ? [] : grouper(scope, f, "ag", per, c),
    services,
    tempsServices: services.reduce((a, g) => a + g.temps, 0),
    retards: niveau < 3 ? retards(scope, f, c) : [],
    detail,
    filtre: !!(f.fn || f.pr || f.et || f.voie || f.svc || f.ag),
    trajets: scope,
  };
}

// ─── Adresses ────────────────────────────────────────────────────────────

/** Adresse de la vue avec d'autres filtres (les valeurs par défaut ne s'écrivent pas). */
export function lienVue(base: string, f: Filtres, o: Partial<Filtres> & { vue?: string; d?: string } = {}): string {
  const x = { ...f, ...o };
  const q = new URLSearchParams();
  if (x.per && x.per !== "12m") q.set("per", x.per);
  for (const k of ["fn", "pr", "et", "voie", "svc", "ag"] as const) if (x[k]) q.set(k, x[k]);
  if (o.vue) q.set("vue", o.vue);
  if (o.d) q.set("d", o.d);
  const s = q.toString();
  return s ? `${base}?${s}` : base;
}

// ─── Fiche d'un trajet ───────────────────────────────────────────────────

export type FicheTrajet = {
  temps: Temps;
  /** true : hors délai ; false : dans les délais ; null : sans délai fixé. */
  horsDelai: boolean | null;
  etapes: { p: Passage; jours: number; cible: number | null; depasse: boolean }[];
};

export function ficheTrajet(t: Trajet, c: Contexte): FicheTrajet {
  const tenu = t.fin ? dossierTenu(t, c.jour, c.feries) : null;
  const avecDelai = t.cible != null || t.passages.some((p) => p.limite != null);
  return {
    temps: temps(t, c.jour, c.feries),
    horsDelai: t.fin ? (tenu == null ? null : !tenu) : avecDelai ? dossierEnRetard(t, c.jour, c.maintenant, c.feries) : null,
    etapes: t.passages.map((p) => {
      const jours = duree(p, c.jour, c.feries);
      const cible = cibleEtape(p, c.feries);
      return { p, jours, cible, depasse: p.limite != null && (p.sortieLe != null ? p.sortieLe > p.limite : c.maintenant > p.limite) };
    }),
  };
}

// ─── Export tableur ──────────────────────────────────────────────────────

const ouiNon = (v: boolean | null) => (v == null ? "" : v ? "oui" : "non");

/**
 * Lignes de l'export : un dossier par ligne, ou un passage par ligne quand
 * la vue porte sur des étapes ; ce qui est entré, sorti ou encore en cours
 * sur la période. Ni objet ni nom d'agent pour la tutelle.
 */
export function lignesExport(v: Vue, c: Contexte, formatDate: (j: string) => string): { entete: string[]; lignes: (string | number)[][] } {
  const dans = (j: string | null) => !!j && j >= v.per.du && j < v.per.au;
  const fn = (t: Trajet) => libelleFonction(t.fonction);
  const d = (j: string | null) => (j ? formatDate(j) : "");
  if (v.parEtape) {
    const ps = passages(v.trajets, v.f).filter((p) => dans(p.entree) || dans(p.sortie) || !p.sortie);
    return {
      entete: ["Numéro", "Fonction", "Procédure", "Étape", "Tenue par", "Service", ...(v.tutelle ? [] : ["Agent"]), "Entrée le", "Sortie le", "Jours ouvrés", "Cible (jours)", "Dans les délais", "En retard"],
      lignes: ps.map((p) => {
        const tenu = p.limite != null && p.sortieLe != null ? p.sortieLe <= p.limite : null;
        return [
          p.t.numero,
          fn(p.t),
          p.t.procedureLibelle,
          p.libelle,
          libelleFamille(p.famille, v.agence),
          p.service,
          ...(v.tutelle ? [] : [p.agent ?? ""]),
          d(p.entree),
          d(p.sortie),
          duree(p, c.jour, c.feries),
          cibleEtape(p, c.feries) ?? "",
          ouiNon(tenu),
          ouiNon(!p.sortie && p.famille !== "dem" && p.limite != null ? c.maintenant > p.limite : null),
        ];
      }),
    };
  }
  const ts = v.trajets.filter((t) => dans(t.depot) || dans(t.fin) || !t.fin);
  return {
    entete: ["Numéro", "Fonction", "Procédure", ...(v.tutelle ? [] : ["Objet"]), "Voie", "Reçu le", "Clos le", "Issue", `Délai de l'${v.agence} (jours ouvrés)`, "Horloge arrêtée (jours)", "Cible (jours)", "Dans les délais", "En retard"],
    lignes: ts.map((t) => {
      const x = temps(t, c.jour, c.feries);
      return [
        t.numero,
        fn(t),
        t.procedureLibelle,
        ...(v.tutelle ? [] : [t.objet]),
        t.voie ?? "",
        d(t.depot),
        d(t.fin),
        t.issue ?? "",
        x.agence,
        x.dem,
        t.cible ?? "",
        t.fin ? ouiNon(dossierTenu(t, c.jour, c.feries)) : "",
        t.fin ? "" : ouiNon(dossierEnRetard(t, c.jour, c.maintenant, c.feries)),
      ];
    }),
  };
}
