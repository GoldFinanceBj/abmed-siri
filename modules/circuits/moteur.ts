import "server-only";
import type postgres from "postgres";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { journaliser, type Evenement } from "@/lib/journal";
import {
  actionsDe,
  controlerDefinition,
  etapeDe,
  planifier,
  PROFILS_SUR_DESIGNATION,
  schemaDefinition,
  type Definition,
  type Etape,
} from "@/modules/circuits/definition";
import { echeance, joursOuvresEntre } from "@/modules/circuits/jours-ouvres";
import { demanderDocument, modelesAbsents } from "@/modules/documents/documents";
import type { CodePays } from "@/lib/pays";

// Le moteur : publier une version de circuit, ouvrir un dossier, franchir une
// étape, traiter l'échéancier. Tout se passe dans une transaction, dossier
// verrouillé ; les règles de droits viennent de lib/autorisation.ts, évaluées
// sous le même verrou (rappel `autoriser`).

type Tx = postgres.TransactionSql<{ dateSeule: string }>;

async function lireFeries(tx: Tx): Promise<Set<string>> {
  const l = await tx<{ jour: string }[]>`select jour::text as jour from calendrier_ferie`;
  return new Set(l.map((x) => x.jour));
}

// ── Paramétrage ─────────────────────────────────────────────────────────

/** Crée le circuit s'il n'existe pas et publie une nouvelle version ; l'ancienne est retirée. */
export async function publierCircuit(
  sql: Sql,
  p: { code: string; fonction: string; libelle: string; definition: unknown; compteId: string | null },
): Promise<{ circuitId: string; versionId: string; numero: number }> {
  const c = controlerDefinition(p.definition);
  if (!c.ok) throw new ErreurMetier(`Circuit refusé : ${c.erreurs.join(" ")}`);
  const absents = await modelesAbsents(sql, c.definition.transitions.flatMap((t) => t.documents));
  if (absents.length) {
    throw new ErreurMetier(`Circuit refusé : modèle(s) de document inconnu(s) ou inactif(s) : ${absents.join(", ")} (Paramétrage → Modèles).`);
  }
  return sql.begin(async (tx) => {
    const [circuit] = await tx<{ id: string }[]>`
      insert into circuit (code, fonction, libelle, cree_par)
      values (${p.code}, ${p.fonction}, ${p.libelle}, ${p.compteId})
      on conflict (code) do update set libelle = excluded.libelle
      returning id`;
    const circuitId = circuit!.id;
    await tx`select pg_advisory_xact_lock(hashtext(${"circuit:" + circuitId}))`;
    await tx`update circuit_version set statut = 'retiree' where circuit_id = ${circuitId} and statut = 'publiee'`;
    const [v] = await tx<{ id: string; numero: number }[]>`
      insert into circuit_version (circuit_id, numero, statut, definition, cree_par, publiee_le, publiee_par)
      select ${circuitId}, coalesce(max(numero), 0) + 1, 'publiee', ${tx.json(c.definition as postgres.JSONValue)},
             ${p.compteId}, now(), ${p.compteId}
      from circuit_version where circuit_id = ${circuitId}
      returning id, numero`;
    await journaliser(tx, {
      action: "parametrage",
      compteId: p.compteId,
      entite: "circuit",
      entiteId: circuitId,
      details: { code: p.code, version: v!.numero },
    });
    return { circuitId, versionId: v!.id, numero: v!.numero };
  });
}

// ── Dossiers ────────────────────────────────────────────────────────────

async function entrerEtape(tx: Tx, dossierId: string, e: Etape, jour: string, feries: Set<string>, compteId: string | null) {
  if (e.finale) {
    await tx`
      insert into etape_dossier (dossier_id, etape_code, role_code, acteur, date_entree, sortie_le, date_sortie, action, par_compte_id)
      values (${dossierId}, ${e.code}, ${e.role ?? null}, ${e.acteur}, ${jour}, now(), ${jour}, 'fin', ${compteId})`;
    return;
  }
  const plan = planifier(e, jour, feries);
  const [et] = await tx<{ id: string }[]>`
    insert into etape_dossier (dossier_id, etape_code, role_code, acteur, date_entree, echeance)
    values (${dossierId}, ${e.code}, ${e.role ?? null}, ${e.acteur}, ${jour}, ${plan.echeance})
    returning id`;
  for (const t of plan.taches) {
    await tx`
      insert into tache_planifiee (type, dossier_id, etape_dossier_id, du_le, destinataire_role)
      values (${t.type}, ${dossierId}, ${et!.id}, ${t.du_le}, ${t.destinataire_role})`;
  }
}

export type OuvertureDossier = {
  circuitCode: string;
  objet: string;
  donnees?: Record<string, unknown>;
  demandeurId?: string | null;
  organisationId?: string | null;
  produitId?: string | null;
  etablissementId?: string | null;
  /** Date de dépôt (AAAA-MM-JJ) : point de départ des délais. */
  dateDepot: string;
  compteId: string | null;
  adresseIp?: string | null;
};

export async function ouvrirDossier(sql: Sql, p: OuvertureDossier): Promise<{ id: string; numero: string }> {
  return sql.begin(async (tx) => {
    const d = await preparerDossier(tx, p);
    await journaliser(tx, d.evenement);
    return { id: d.id, numero: d.numero };
  });
}

/**
 * Ouvre le dossier dans une transaction en cours, sans journaliser : l'appelant
 * écrit l'événement rendu avec les siens, en dernier (une mission validée, par
 * exemple, ouvre son dossier dans la même transaction).
 */
export async function preparerDossier(tx: Tx, p: OuvertureDossier): Promise<{ id: string; numero: string; evenement: Evenement }> {
  const [v] = await tx<{ id: string; definition: unknown; fonction: string }[]>`
    select cv.id, cv.definition, c.fonction
    from circuit_version cv join circuit c on c.id = cv.circuit_id
    where c.code = ${p.circuitCode} and cv.statut = 'publiee'`;
  if (!v) throw new ErreurMetier("Ce circuit n'a pas de version en vigueur : le publier d'abord (Paramétrage → Circuits).");
  const def = schemaDefinition.parse(v.definition);
  const annee = Number(p.dateDepot.slice(0, 4));
  const [cpt] = await tx<{ dernier: number }[]>`
    insert into compteur_dossier (fonction, annee, dernier) values (${v.fonction}, ${annee}, 1)
    on conflict (fonction, annee) do update set dernier = compteur_dossier.dernier + 1
    returning dernier`;
  const numero = `${v.fonction.toUpperCase()}-${annee}-${String(cpt!.dernier).padStart(5, "0")}`;
  const feries = await lireFeries(tx);
  const initiale = etapeDe(def, def.initiale);
  const [d] = await tx<{ id: string }[]>`
    insert into dossier (numero, fonction, circuit_version_id, etape_code, objet, donnees, demandeur_id,
                         organisation_id, produit_id, etablissement_id, date_depot, delai_global_jours,
                         echeance_globale, cree_par)
    values (${numero}, ${v.fonction}, ${v.id}, ${initiale.code}, ${p.objet},
            ${tx.json((p.donnees ?? {}) as postgres.JSONValue)}, ${p.demandeurId ?? null},
            ${p.organisationId ?? null}, ${p.produitId ?? null}, ${p.etablissementId ?? null}, ${p.dateDepot},
            ${def.delai_global?.jours ?? null},
            ${def.delai_global ? echeance(p.dateDepot, def.delai_global, feries) : null}, ${p.compteId})
    returning id`;
  await entrerEtape(tx, d!.id, initiale, p.dateDepot, feries, p.compteId);
  return {
    id: d!.id,
    numero,
    evenement: {
      action: "creation",
      compteId: p.compteId,
      entite: "dossier",
      entiteId: d!.id,
      adresseIp: p.adresseIp,
      details: { numero, circuit: p.circuitCode, etape: initiale.code },
    },
  };
}

export type EtatDossier = {
  id: string;
  numero: string;
  statut: "en_cours" | "clos" | "abandonne";
  etape_code: string;
  demandeur_id: string | null;
  date_depot: string;
  jours_arret: number;
  delai_global_jours: number | null;
};

export type EtapeOuverte = { id: string; etape_code: string; role_code: string | null; acteur: string; attribue_a: string | null; date_entree: string };

export type Franchissement = {
  dossierId: string;
  action: string;
  motif?: string | null;
  compteId: string | null;
  /** Étape affichée à la personne quand elle a agi : si le dossier a bougé depuis, on refuse. */
  etapeLue?: string;
  /** Jour de l'action (AAAA-MM-JJ) ; aujourd'hui dans le fuseau du pays. */
  jour: string;
  adresseIp?: string | null;
  /** Contrôle des droits, sous le verrou du dossier (lib/autorisation.ts). */
  autoriser: (c: { dossier: EtatDossier; etape: Etape; ouverte: EtapeOuverte }) => boolean | Promise<boolean>;
  /** Pays et adresse publique : nécessaires si l'action produit des documents (lien de vérification). */
  pays?: CodePays;
  origine?: string;
};

export async function franchir(sql: Sql, p: Franchissement): Promise<{ etape: string; statut: string; documents: string[] }> {
  return sql.begin(async (tx) => {
    const { evenements, ...r } = await franchirTx(tx, p);
    await journaliser(tx, evenements);
    return r;
  });
}

/**
 * Franchissement dans la transaction de l'appelant, qui écrit les événements
 * rendus avec les siens, en dernier. `declencheur` : franchi par SIRI parce
 * que le travail métier a atteint ce stade (seule voie pour une suite qui
 * suit un déclencheur) ; à une date antérieure à l'entrée dans l'étape, la
 * sortie se date de l'entrée.
 */
export async function franchirTx(
  tx: Tx,
  p: Franchissement & { declencheur?: string },
): Promise<{ etape: string; statut: string; documents: string[]; evenements: Evenement[] }> {
  {
    const [d] = await tx<(EtatDossier & { definition: unknown })[]>`
      select d.id, d.numero, d.statut, d.etape_code, d.demandeur_id, d.date_depot, d.jours_arret,
             d.delai_global_jours, cv.definition
      from dossier d join circuit_version cv on cv.id = d.circuit_version_id
      where d.id = ${p.dossierId}
      for update of d`;
    if (!d) throw new Introuvable();
    const [ouverte] = await tx<EtapeOuverte[]>`
      select id, etape_code, role_code, acteur, attribue_a, date_entree
      from etape_dossier where dossier_id = ${d.id} and sortie_le is null`;
    const def: Definition = schemaDefinition.parse(d.definition);
    const etape = d.statut === "en_cours" && ouverte ? etapeDe(def, d.etape_code) : null;
    if (!etape || !ouverte || !(await p.autoriser({ dossier: d, etape, ouverte }))) throw new Introuvable();
    if (p.etapeLue && p.etapeLue !== d.etape_code) {
      throw new ErreurMetier("Le dossier a changé d'étape entre-temps : rechargez la page avant d'agir.");
    }
    const t = actionsDe(def, d.etape_code).find((x) => x.action === p.action);
    if (!t) throw new ErreurMetier("Cette action n'est pas possible à cette étape.");
    if (t.declencheur !== p.declencheur) {
      throw new ErreurMetier(t.declencheur ? `« ${t.libelle} » avance d'elle-même, au rythme du travail : rien à faire ici.` : "Cette action n'est pas possible à cette étape.");
    }
    if (p.declencheur && p.jour < ouverte.date_entree) p = { ...p, jour: ouverte.date_entree };
    const motif = p.motif?.trim() || null;
    if (t.motif === "obligatoire" && !motif) throw new ErreurMetier(`Indiquer le motif pour « ${t.libelle} ».`);
    if (t.motif === "interdit" && motif) throw new ErreurMetier(`« ${t.libelle} » ne prend pas de motif.`);
    if (p.jour < ouverte.date_entree) throw new ErreurMetier("La date de l'action précède l'entrée dans l'étape.");

    const feries = await lireFeries(tx);
    await tx`
      update etape_dossier set sortie_le = now(), date_sortie = ${p.jour}, action = ${t.action}, motif = ${motif},
        par_compte_id = ${p.compteId}
      where id = ${ouverte.id}`;
    await tx`
      update tache_planifiee set traitee_le = now(), resultat = 'sans_objet'
      where etape_dossier_id = ${ouverte.id} and traitee_le is null`;

    // Horloge arrêtée pendant les étapes du demandeur : le délai global s'allonge d'autant.
    let joursArret = d.jours_arret;
    if (ouverte.acteur === "demandeur" && def.delai_global) {
      joursArret +=
        def.delai_global.unite === "calendaires"
          ? Math.round((Date.parse(p.jour) - Date.parse(ouverte.date_entree)) / 86_400_000)
          : joursOuvresEntre(ouverte.date_entree, p.jour, feries);
    }
    const echeanceGlobale = def.delai_global
      ? echeance(d.date_depot, { jours: def.delai_global.jours + joursArret, unite: def.delai_global.unite }, feries)
      : null;
    const suivante = etapeDe(def, t.vers);
    const statut = suivante.finale ? (suivante.issue ?? "clos") : "en_cours";
    await tx`
      update dossier set etape_code = ${suivante.code}, jours_arret = ${joursArret}, echeance_globale = ${echeanceGlobale},
        statut = ${statut}, clos_le = ${suivante.finale ? tx`now()` : null}
      where id = ${d.id}`;
    await entrerEtape(tx, d.id, suivante, p.jour, feries, p.compteId);
    // Le demandeur est prévenu quand le dossier attend quelque chose de lui, ou quand il est clos
    // (sans l'issue : un courriel ne dit pas si la décision accorde ou rejette).
    if (d.demandeur_id && d.demandeur_id !== p.compteId) {
      const avis = suivante.finale
        ? { type: "decision", titre: `${suivante.issue ? "Dossier clos" : "Décision rendue"} · ${d.numero}` }
        : suivante.acteur === "demandeur"
          ? { type: "action_demandeur", titre: `Action attendue de votre part · ${d.numero}` }
          : null;
      if (avis) {
        await tx`
          insert into notification (compte_id, dossier_id, type, titre)
          values (${d.demandeur_id}, ${d.id}, ${avis.type}, ${avis.titre})`;
      }
    }
    const documents: { id: string; evenement: Evenement }[] = [];
    if (t.documents.length && (!p.pays || !p.origine)) throw new Error("franchir : pays et origine requis pour produire des documents.");
    for (const code of t.documents) {
      documents.push(
        await demanderDocument(tx, {
          pays: p.pays!,
          origine: p.origine!,
          dossierId: d.id,
          modeleCode: code,
          compteId: p.compteId,
          jour: p.jour,
          etapeDossierId: ouverte.id,
          decision: t.libelle,
          motif,
        }),
      );
    }
    const evenements: Evenement[] = [
      {
        action: "transition",
        compteId: p.compteId,
        entite: "dossier",
        entiteId: d.id,
        adresseIp: p.adresseIp,
        details: { numero: d.numero, de: d.etape_code, vers: suivante.code, action: t.action, ...(motif ? { motif } : {}), ...(p.declencheur ? { declencheur: p.declencheur } : {}) },
      },
      ...documents.map((x) => ({ ...x.evenement, adresseIp: p.adresseIp })),
    ];
    return { etape: suivante.code, statut, documents: documents.map((x) => x.id), evenements };
  }
}

export type Attribution = {
  dossierId: string;
  /** Compte à qui l'étape revient ; null : rendue au rôle (à personne). */
  a: string | null;
  compteId: string;
  etapeLue?: string;
  jour: string;
  adresseIp?: string | null;
  /** Contrôle des droits, sous le verrou du dossier (lib/autorisation.ts). */
  autoriser: (c: { dossier: EtatDossier; etape: Etape; ouverte: EtapeOuverte }) => boolean | Promise<boolean>;
};

/**
 * Attribue l'étape ouverte d'un dossier à un agent qui en tient le rôle (ou le
 * supplée), ou la rend au rôle. La personne désignée est prévenue.
 */
export async function attribuer(sql: Sql, p: Attribution): Promise<void> {
  await sql.begin(async (tx) => {
    const [d] = await tx<(EtatDossier & { definition: unknown })[]>`
      select d.id, d.numero, d.statut, d.etape_code, d.demandeur_id, d.date_depot, d.jours_arret,
             d.delai_global_jours, cv.definition
      from dossier d join circuit_version cv on cv.id = d.circuit_version_id
      where d.id = ${p.dossierId}
      for update of d`;
    if (!d) throw new Introuvable();
    const [ouverte] = await tx<EtapeOuverte[]>`
      select id, etape_code, role_code, acteur, attribue_a, date_entree
      from etape_dossier where dossier_id = ${d.id} and sortie_le is null`;
    const def: Definition = schemaDefinition.parse(d.definition);
    const etape = d.statut === "en_cours" && ouverte ? etapeDe(def, d.etape_code) : null;
    if (!etape || !ouverte || !(await p.autoriser({ dossier: d, etape, ouverte }))) throw new Introuvable();
    if (p.etapeLue && p.etapeLue !== d.etape_code) {
      throw new ErreurMetier("Le dossier a changé d'étape entre-temps : rechargez la page avant d'agir.");
    }
    if (etape.acteur !== "agence" || !etape.role) throw new ErreurMetier("Cette étape ne s'attribue pas à un agent.");
    if (p.a === ouverte.attribue_a) return;
    if (p.a && !(await comptesDuRole(tx, etape.role, p.jour)).includes(p.a)) {
      throw new ErreurMetier("Cette personne ne tient pas le rôle de l'étape : choisir un autre agent.");
    }
    await tx`update etape_dossier set attribue_a = ${p.a} where id = ${ouverte.id}`;
    if (p.a && p.a !== p.compteId) {
      await tx`
        insert into notification (compte_id, dossier_id, type, titre)
        values (${p.a}, ${d.id}, 'attribution', ${`Dossier attribué · ${d.numero}`})`;
    }
    await journaliser(tx, {
      action: "attribution",
      compteId: p.compteId,
      entite: "dossier",
      entiteId: d.id,
      adresseIp: p.adresseIp,
      details: { numero: d.numero, etape: d.etape_code, de: ouverte.attribue_a, a: p.a },
    });
  });
}

/**
 * Impose à l'étape ouverte du dossier une échéance fixée par le métier (délai
 * de réponse laissé au demandeur, délai d'évaluation de la voie retenue) : les
 * tâches de l'échéancier encore dues sont replanifiées sur cette échéance.
 * Dans la transaction du geste ; sans effet sur une étape finale.
 */
export async function fixerEcheanceTx(tx: Tx, dossierId: string, fin: string): Promise<void> {
  const [o] = await tx<{ id: string; etape_code: string; date_entree: string; definition: unknown }[]>`
    select e.id, e.etape_code, e.date_entree, cv.definition
    from etape_dossier e join dossier d on d.id = e.dossier_id join circuit_version cv on cv.id = d.circuit_version_id
    where e.dossier_id = ${dossierId} and e.sortie_le is null`;
  if (!o) return;
  const etape = etapeDe(schemaDefinition.parse(o.definition), o.etape_code);
  if (etape.finale) return;
  if (fin < o.date_entree) throw new Error("fixerEcheanceTx : l'échéance précède l'entrée dans l'étape.");
  const plan = planifier(etape, o.date_entree, await lireFeries(tx), fin);
  await tx`update etape_dossier set echeance = ${plan.echeance} where id = ${o.id}`;
  // Les tâches encore dues qui ne tombent plus au même jour deviennent sans objet ;
  // une tâche déjà replanifiée puis écartée (même type, même jour) redevient due.
  const cles = plan.taches.map((t) => `${t.type}|${t.du_le}`);
  await tx`
    update tache_planifiee set traitee_le = now(), resultat = 'sans_objet'
    where etape_dossier_id = ${o.id} and traitee_le is null and not ((type || '|' || du_le::text) = any(${cles}::text[]))`;
  for (const t of plan.taches) {
    await tx`
      insert into tache_planifiee (type, dossier_id, etape_dossier_id, du_le, destinataire_role)
      values (${t.type}, ${dossierId}, ${o.id}, ${t.du_le}, ${t.destinataire_role})
      on conflict (etape_dossier_id, type, du_le) do update
        set traitee_le = null, resultat = null, destinataire_role = excluded.destinataire_role
        where tache_planifiee.resultat = 'sans_objet'`;
  }
}

// ── Échéancier ──────────────────────────────────────────────────────────

/** Comptes qui reçoivent une tâche de rôle : affectations actives au jour dit, et leurs suppléants. */
export async function comptesDuRole(tx: Tx | Sql, role: string, jour: string): Promise<string[]> {
  const l = await tx<{ id: string }[]>`
    with titulaires as (
      select a.compte_id from affectation a join role r on r.id = a.role_id join compte c on c.id = a.compte_id
      where r.code = ${role} and r.actif and c.actif and a.debut <= ${jour} and (a.fin is null or a.fin >= ${jour}))
    select compte_id as id from titulaires
    union
    select s.suppleant_id from suppleance s join compte c on c.id = s.suppleant_id
    where s.titulaire_id in (select compte_id from titulaires) and c.actif and s.debut <= ${jour} and s.fin >= ${jour}`;
  return l.map((x) => x.id);
}

const TITRES = {
  relance: "Échéance proche",
  depassement: "Délai dépassé",
  escalade: "Dossier en retard signalé",
} as const;

/**
 * Traite les tâches dues au jour dit : une tâche dont l'étape est franchie est
 * sans objet ; sinon elle notifie la personne attribuée (ou les titulaires du
 * rôle et leurs suppléants) et s'inscrit au journal. Rejouable sans doublon.
 */
export async function traiterEcheancier(sql: Sql, jour: string): Promise<{ faites: number; sansObjet: number }> {
  return sql.begin(async (tx) => {
    const dues = await tx<{
      id: string; type: "relance" | "depassement" | "escalade"; dossier_id: string; du_le: string;
      destinataire_role: string | null; ouverte: boolean; attribue_a: string | null; etape_code: string; numero: string; echeance: string | null;
      sur_designation: boolean;
    }[]>`
      select t.id, t.type, t.dossier_id, t.du_le, t.destinataire_role, (e.sortie_le is null) as ouverte,
             exists (select 1 from role r where r.code = t.destinataire_role and r.profil in ${tx(PROFILS_SUR_DESIGNATION)}) as sur_designation,
             e.attribue_a, e.etape_code, d.numero, e.echeance
      from tache_planifiee t
      join etape_dossier e on e.id = t.etape_dossier_id
      join dossier d on d.id = t.dossier_id
      where t.traitee_le is null and t.du_le <= ${jour}
      order by t.du_le
      for update of t skip locked`;
    let faites = 0;
    let sansObjet = 0;
    for (const t of dues) {
      if (!t.ouverte) {
        await tx`update tache_planifiee set traitee_le = now(), resultat = 'sans_objet' where id = ${t.id}`;
        sansObjet++;
        continue;
      }
      let destinataires =
        t.type !== "escalade" && t.attribue_a
          ? [t.attribue_a]
          : t.destinataire_role
            ? await comptesDuRole(tx, t.destinataire_role, jour)
            : [];
      // Un rôle tenu sur désignation (expert, membre d'instance) ne vaut que pour les dossiers où l'on est désigné.
      if (t.sur_designation) {
        const designes = new Set((await tx<{ compte_id: string }[]>`
          select compte_id from designation_dossier where dossier_id = ${t.dossier_id}`).map((x) => x.compte_id));
        destinataires = destinataires.filter((x) => designes.has(x));
      }
      for (const compte of destinataires) {
        await tx`
          insert into notification (compte_id, dossier_id, type, titre)
          values (${compte}, ${t.dossier_id}, ${t.type}, ${`${TITRES[t.type]} · ${t.numero}`})`;
      }
      await tx`update tache_planifiee set traitee_le = now(), resultat = 'faite' where id = ${t.id}`;
      await journaliser(tx, {
        action: t.type,
        entite: "dossier",
        entiteId: t.dossier_id,
        details: { numero: t.numero, etape: t.etape_code, echeance: t.echeance, destinataires: destinataires.length },
      });
      faites++;
    }
    return { faites, sansObjet };
  });
}
