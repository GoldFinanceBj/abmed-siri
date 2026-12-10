import "server-only";

// Pilotage : les trajets lus en base. Trois sources aujourd'hui :
//  - les dossiers des circuits (homologation, inspection, mesures…), étape par
//    étape (etape_dossier) ;
//  - les cas de vigilance, rejoués depuis leurs gestes (tri, complément,
//    évaluation) ;
//  - les signalements de l'inspection (recevabilité, cotation, transmission).
// Le service d'un passage est la direction de l'agent qui l'a tenu (son
// affectation au rôle de l'étape, sinon la première qui porte une direction) ;
// une étape encore sans agent prend le service le plus fréquent de cette étape.
// Un cas fusionné (doublon) n'est pas compté : il vit dans le cas principal.
// Une demande d'homologation n'entre qu'une fois déposée (un brouillon du
// portail n'est pas reçu) ; l'étape de dépôt qui ouvre un dossier, tenue par
// le demandeur avant que l'agence ait rien reçu, n'est pas un passage.

import type { Sql } from "@/lib/base";
import { slugSignalement } from "@/modules/inspection/signalements-regles";
import { LIBELLES_ETAT_CAS, LIBELLES_NATURE_CAS, slugCas, type EtatCas, type NatureCas } from "@/modules/vigilance/cas-regles";
import { passagesCas, type Famille, type GesteCas, type Passage, type Procedure, type Trajet } from "@/modules/pilotage/regles";

const SANS_DIRECTION = "Sans direction";
const DEMANDEUR = "Demandeur";

type Personnes = {
  /** Nom de l'agent et sa direction (pour un rôle donné, de préférence). */
  nom: (compte: string | null, role?: string | null) => { agent: string | null; service: string };
};

async function personnes(sql: Sql): Promise<Personnes> {
  const comptes = await sql<{ id: string; nom: string; prenom: string | null }[]>`select id, nom, prenom from compte`;
  const aff = await sql<{ compte_id: string; role: string; direction: string | null }[]>`
    select a.compte_id, r.code as role, d.libelle as direction
      from affectation a join role r on r.id = a.role_id left join direction d on d.id = a.direction_id
     order by a.debut desc, a.cree_le desc`;
  const noms = new Map(comptes.map((c) => [c.id, [c.prenom, c.nom].filter(Boolean).join(" ")]));
  return {
    nom(compte, role) {
      if (!compte) return { agent: null, service: "" };
      const l = aff.filter((a) => a.compte_id === compte && a.direction);
      const d = (role ? l.find((a) => a.role === role) : undefined) ?? l[0];
      return { agent: noms.get(compte) ?? null, service: d?.direction ?? SANS_DIRECTION };
    },
  };
}

/** Une étape encore sans agent prend le service le plus fréquent de la même étape (sinon « Non attribuée »). */
function completerServices(l: Trajet[]): void {
  const freq = new Map<string, Map<string, number>>();
  for (const t of l)
    for (const p of t.passages) {
      if (!p.service) continue;
      const k = `${t.procedure}|${p.etape}`;
      const m = freq.get(k) ?? new Map<string, number>();
      m.set(p.service, (m.get(p.service) ?? 0) + 1);
      freq.set(k, m);
    }
  for (const t of l)
    for (const p of t.passages) {
      if (p.service) continue;
      const m = freq.get(`${t.procedure}|${p.etape}`);
      p.service = m ? [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]![0] : "Non attribuée";
    }
}

const PROFILS_INSTANCE: Record<string, string> = {
  expert: "Experts externes",
  membre_instance: "Instances et commissions",
  partenaire: "Organismes partenaires",
};

/** Qui tient une étape : le demandeur, une instance (expert, membre, partenaire), un signataire, sinon l'agence. */
function familleDe(acteur: string, profil: string | undefined): Famille {
  return acteur === "demandeur" ? "dem" : profil && PROFILS_INSTANCE[profil] ? "ins" : profil === "signataire" ? "sig" : "abm";
}

async function profilsDesRoles(sql: Sql): Promise<Map<string, string>> {
  return new Map((await sql<{ code: string; profil: string }[]>`select code, profil from role`).map((r) => [r.code, r.profil]));
}

// ─── Dossiers des circuits ───────────────────────────────────────────────

async function dossiers(sql: Sql, fuseau: string, gens: Personnes): Promise<Trajet[]> {
  const ds = await sql<
    {
      id: string;
      numero: string;
      fonction: string;
      procedure: string;
      procedure_libelle: string;
      objet: string;
      depot: string;
      fin: string | null;
      statut: string;
      cible: number | null;
      etapes: { code: string; libelle: string }[];
      voie: string | null;
      voies: { code: string; libelle: string; reference?: boolean }[] | null;
    }[]
  >`
    select d.id, d.numero, d.fonction, c.code as procedure, c.libelle as procedure_libelle, d.objet,
           coalesce(dh.depose_le, d.date_depot) as depot, (d.clos_le at time zone ${fuseau})::date as fin, d.statut,
           d.delai_global_jours as cible,
           coalesce((select jsonb_agg(jsonb_build_object('code', e->>'code', 'libelle', e->>'libelle'))
                       from jsonb_array_elements(v.definition->'etapes') e), '[]'::jsonb) as etapes,
           (select x.voie from examen_homologation x
             where x.dossier_id = d.id and x.voie is not null order by x.conclu_le desc nulls last limit 1) as voie,
           ph.contenu->'voies' as voies
      from dossier d
      join circuit_version v on v.id = d.circuit_version_id
      join circuit c on c.id = v.circuit_id
      left join demande_homologation dh on dh.dossier_id = d.id
      left join parametre_homologation ph on ph.id = dh.parametre_id
     where dh.dossier_id is null or dh.depose_le is not null`;
  if (!ds.length) return [];
  const profils = await profilsDesRoles(sql);
  const es = await sql<
    {
      dossier_id: string;
      etape_code: string;
      role_code: string | null;
      acteur: "agence" | "demandeur" | "systeme";
      agent: string | null;
      entree: string;
      sortie: string | null;
      echeance: string | null;
      limite: number | null;
      sortie_le: number | null;
    }[]
  >`
    select e.dossier_id, e.etape_code, e.role_code, e.acteur, coalesce(e.par_compte_id, e.attribue_a) as agent,
           e.date_entree as entree, e.date_sortie as sortie, e.echeance,
           (extract(epoch from ((e.echeance + 1)::timestamp at time zone ${fuseau})) * 1000)::float8 as limite,
           (extract(epoch from e.sortie_le) * 1000)::float8 as sortie_le
      from etape_dossier e
     order by e.dossier_id, e.entree_le, e.sortie_le nulls last, e.id`;
  const parDossier = new Map<string, (typeof es)[number][]>();
  for (const e of es) parDossier.set(e.dossier_id, [...(parDossier.get(e.dossier_id) ?? []), e]);

  return ds.map((d) => {
    const libelles = new Map(d.etapes.map((e) => [e.code, e.libelle]));
    const toutes = parDossier.get(d.id) ?? [];
    // L'issue : l'étape finale (système) atteinte ; elle n'est pas un passage.
    const finale = toutes.filter((e) => e.acteur === "systeme").at(-1);
    const lignes = toutes.filter((e) => e.acteur !== "systeme");
    // Le dépôt qui ouvre le dossier (première étape, au demandeur) n'est pas un passage.
    if (lignes[0]?.acteur === "demandeur") lignes.shift();
    const passages: Passage[] = lignes.map((e) => {
      const profil = e.role_code ? profils.get(e.role_code) : undefined;
      const famille = familleDe(e.acteur, profil);
      const qui =
        famille === "dem"
          ? { agent: null, service: DEMANDEUR }
          : famille === "ins"
            ? { agent: gens.nom(e.agent, e.role_code).agent, service: PROFILS_INSTANCE[profil!]! }
            : gens.nom(e.agent, e.role_code);
      return {
        etape: e.etape_code,
        libelle: libelles.get(e.etape_code) ?? e.etape_code,
        famille,
        ...qui,
        entree: e.entree,
        sortie: e.sortie,
        echeance: e.echeance,
        limite: e.echeance ? e.limite : null,
        sortieLe: e.sortie_le,
      };
    });
    const v = d.voie ? d.voies?.find((x) => x.code === d.voie) : undefined;
    const voie = d.voie ? (v?.libelle ?? d.voie) : null;
    return {
      id: d.id,
      numero: d.numero,
      lien: `/dossiers/${encodeURIComponent(d.numero)}`,
      fonction: d.fonction,
      procedure: d.procedure,
      procedureLibelle: d.procedure_libelle,
      objet: d.objet,
      voie,
      confiance: v?.reference === true,
      depot: d.depot,
      fin: d.statut === "en_cours" ? null : (d.fin ?? d.depot),
      issue: d.statut === "en_cours" ? null : ((finale && libelles.get(finale.etape_code)) ?? (d.statut === "abandonne" ? "Abandonné" : "Clos")),
      cible: d.cible,
      passages,
    };
  });
}

// ─── Cas de vigilance ────────────────────────────────────────────────────

async function casVigilance(sql: Sql, fuseau: string, gens: Personnes): Promise<Trajet[]> {
  const cas = await sql<
    {
      id: string;
      numero: string;
      nature: NatureCas;
      etat: string;
      grave: boolean | null;
      recu: number;
      recu_jour: string;
      trier_avant: number;
      trier_avant_jour: string;
      evaluer_avant: number | null;
      evaluer_avant_jour: string | null;
    }[]
  >`
    select id, numero, nature, etat, grave,
           (extract(epoch from recu_le) * 1000)::float8 as recu, (recu_le at time zone ${fuseau})::date as recu_jour,
           (extract(epoch from trier_avant) * 1000)::float8 as trier_avant, (trier_avant at time zone ${fuseau})::date as trier_avant_jour,
           (extract(epoch from evaluer_avant) * 1000)::float8 as evaluer_avant, (evaluer_avant at time zone ${fuseau})::date as evaluer_avant_jour
      from cas_vigilance where etat <> 'fusionne'`;
  if (!cas.length) return [];
  const gs = await sql<{ cas_id: string; nature: string; le: number; jour: string; par: string | null; details: Record<string, unknown> }[]>`
    select g.cas_id, g.nature, (extract(epoch from g.le) * 1000)::float8 as le, (g.le at time zone ${fuseau})::date as jour, g.par, g.details
      from geste_cas g join cas_vigilance c on c.id = g.cas_id
     where c.etat <> 'fusionne'
     order by g.le, g.ordre`;
  const parCas = new Map<string, GesteCas[]>();
  for (const g of gs) parCas.set(g.cas_id, [...(parCas.get(g.cas_id) ?? []), g]);
  return cas.map((c) => {
    const passages = passagesCas(
      { recu: c.recu, recuJour: c.recu_jour, trierAvant: c.trier_avant, trierAvantJour: c.trier_avant_jour, evaluerAvant: c.evaluer_avant, evaluerAvantJour: c.evaluer_avant_jour },
      parCas.get(c.id) ?? [],
      (compte) => gens.nom(compte),
    );
    const enCours = ["a_trier", "complement", "evaluation"].includes(c.etat);
    const dernier = passages.at(-1);
    return {
      id: c.id,
      numero: c.numero,
      lien: `/vigilance/cas/${slugCas(c.numero)}`,
      fonction: "vl",
      procedure: "cas-vigilance",
      procedureLibelle: "Cas de vigilance",
      objet: `${LIBELLES_NATURE_CAS[c.nature]}${c.grave ? " grave" : ""}`,
      voie: null,
      depot: c.recu_jour,
      fin: enCours ? null : (dernier?.sortie ?? c.recu_jour),
      issue: enCours ? null : LIBELLES_ETAT_CAS[c.etat as EtatCas],
      cible: null,
      passages,
    };
  });
}

// ─── Signalements de l'inspection ────────────────────────────────────────

async function signalements(sql: Sql, fuseau: string, gens: Personnes): Promise<Trajet[]> {
  const ss = await sql<
    {
      id: string;
      numero: string;
      objet: string;
      designe: string | null;
      recevable: boolean | null;
      recu_jour: string;
      rec_avant: number;
      rec_avant_jour: string;
      rec_le: number | null;
      rec_jour: string | null;
      rec_par: string | null;
      cote_le: number | null;
      cote_jour: string | null;
      cote_par: string | null;
      tr_avant: number | null;
      tr_avant_jour: string | null;
      tr_le: number | null;
      tr_jour: string | null;
      tr_par: string | null;
    }[]
  >`
    select id, numero, objet, designe_id as designe, recevable,
           (recu_le at time zone ${fuseau})::date as recu_jour,
           (extract(epoch from recevabilite_avant) * 1000)::float8 as rec_avant, (recevabilite_avant at time zone ${fuseau})::date as rec_avant_jour,
           (extract(epoch from recevabilite_le) * 1000)::float8 as rec_le, (recevabilite_le at time zone ${fuseau})::date as rec_jour, recevabilite_par as rec_par,
           (extract(epoch from cote_le) * 1000)::float8 as cote_le, (cote_le at time zone ${fuseau})::date as cote_jour, cote_par,
           (extract(epoch from transmission_avant) * 1000)::float8 as tr_avant, (transmission_avant at time zone ${fuseau})::date as tr_avant_jour,
           (extract(epoch from transmis_le) * 1000)::float8 as tr_le, (transmis_le at time zone ${fuseau})::date as tr_jour, transmis_par as tr_par
      from signalement`;
  return ss.map((s) => {
    const p = (etape: string, libelle: string, entree: string, sortie: string | null, sortieLe: number | null, par: string | null, echeance: string | null, limite: number | null): Passage => ({
      etape,
      libelle,
      famille: "abm",
      ...gens.nom(par ?? s.designe),
      entree,
      sortie,
      sortieLe,
      echeance,
      limite,
    });
    const passages: Passage[] = [p("recevabilite", "Recevabilité", s.recu_jour, s.rec_jour, s.rec_le, s.rec_par, s.rec_avant_jour, s.rec_avant)];
    if (s.recevable && s.rec_jour) passages.push(p("cotation", "Cotation du risque", s.rec_jour, s.cote_jour, s.cote_le, s.cote_par, null, null));
    if (s.cote_jour) passages.push(p("transmission", "Investigation et transmission", s.cote_jour, s.tr_jour, s.tr_le, s.tr_par, s.tr_avant_jour, s.tr_avant));
    const fin = s.tr_jour ?? (s.recevable === false ? s.rec_jour : null);
    return {
      id: s.id,
      numero: s.numero,
      lien: `/inspection/signalements/${slugSignalement(s.numero)}`,
      fonction: "ri",
      procedure: "signalement",
      procedureLibelle: "Signalements",
      objet: s.objet,
      voie: null,
      depot: s.recu_jour,
      fin,
      issue: fin ? (s.recevable === false ? "Irrecevable" : "Transmis") : null,
      cible: null,
      passages,
    };
  });
}

/** Tous les trajets de l'instance (un seul pays : celui de la base reçue). */
export async function trajets(sql: Sql, fuseau: string): Promise<Trajet[]> {
  const gens = await personnes(sql);
  const l = [...(await dossiers(sql, fuseau, gens)), ...(await casVigilance(sql, fuseau, gens)), ...(await signalements(sql, fuseau, gens))];
  completerServices(l);
  return l;
}

// ─── Catalogue des procédures ────────────────────────────────────────────

/** Procédures suivies sans circuit : leurs étapes sont rejouées depuis les gestes. */
const SANS_CIRCUIT: Procedure[] = [
  {
    code: "signalement",
    fonction: "ri",
    libelle: "Signalements",
    etapes: [
      { code: "recevabilite", libelle: "Recevabilité", famille: "abm" },
      { code: "cotation", libelle: "Cotation du risque", famille: "abm" },
      { code: "transmission", libelle: "Investigation et transmission", famille: "abm" },
    ],
  },
  {
    code: "cas-vigilance",
    fonction: "vl",
    libelle: "Cas de vigilance",
    etapes: [
      { code: "tri", libelle: "Tri", famille: "abm" },
      { code: "complement", libelle: "Complément d'information", famille: "dem" },
      { code: "evaluation", libelle: "Évaluation", famille: "abm" },
    ],
  },
];

/**
 * Les procédures suivies et leurs étapes dans l'ordre : chaque circuit
 * (version en vigueur, sinon la dernière qui l'a été), sans ses étapes
 * finales ni le dépôt qui l'ouvre ; puis les sources sans circuit.
 */
export async function catalogue(sql: Sql): Promise<Procedure[]> {
  const cs = await sql<
    { code: string; fonction: string; libelle: string; definition: { initiale: string; etapes: { code: string; libelle: string; acteur: string; role?: string | null }[] } }[]
  >`
    select distinct on (c.id) c.code, c.fonction, c.libelle, v.definition
      from circuit c join circuit_version v on v.circuit_id = c.id
     where v.statut <> 'brouillon'
     order by c.id, (v.statut = 'publiee') desc, v.numero desc`;
  const profils = await profilsDesRoles(sql);
  const procs: Procedure[] = cs.map((c) => ({
    code: c.code,
    fonction: c.fonction,
    libelle: c.libelle,
    etapes: c.definition.etapes
      .filter((e) => e.acteur !== "systeme" && !(e.code === c.definition.initiale && e.acteur === "demandeur"))
      .map((e) => ({ code: e.code, libelle: e.libelle, famille: familleDe(e.acteur, e.role ? profils.get(e.role) : undefined) })),
  }));
  return [...procs.sort((a, b) => a.libelle.localeCompare(b.libelle, "fr")), ...SANS_CIRCUIT];
}
