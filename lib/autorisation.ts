import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { base, type Sql } from "@/lib/base";
import { estDroit, type Droit } from "@/lib/droits";
import { aujourdhui } from "@/lib/format";
import { PAYS, type CodePays, type Espace } from "@/lib/pays";
import { lireSession } from "@/lib/session";
import { PROFILS_SUR_DESIGNATION, type Etape } from "@/modules/circuits/definition";
import { ECRANS, estFonctionDemarche, type FonctionDemarche } from "@/modules/demarches/regles";
import type { EtapeOuverte, EtatDossier } from "@/modules/circuits/moteur";

// Le point unique de contrôle des droits. Aucune route, aucune page ne lit la
// base sans être passée par une fonction d'ici. Le compte est relu à chaque
// requête : désactiver un compte ou retirer un rôle prend effet aussitôt.

export type Compte = {
  id: string;
  pays: CodePays;
  espace: Espace;
  courriel: string;
  nom: string;
  prenom: string | null;
  /** Rôles actifs aujourd'hui : les siens, et ceux des titulaires qu'il supplée. */
  roles: string[];
  /** Comptes dont il tient la place aujourd'hui (suppléance). */
  supplee: string[];
  droits: ReadonlySet<Droit>;
  profils: ReadonlySet<string>;
  /**
   * Rôles tenus sur désignation (expert, membre d'instance, partenaire :
   * PROFILS_SUR_DESIGNATION) : ils n'ouvrent que les dossiers où le compte
   * est désigné, jamais tous ceux du circuit.
   */
  restreints?: ReadonlySet<string>;
};

/** La session qui présente le compte : fermée (déconnexion, révocation par Keycloak), elle ne vaut plus. */
export type SessionPresentee = { sid: string | null; connecteLe: number };

export async function chargerCompte(
  sql: Sql,
  pays: CodePays,
  compteId: string,
  jour: string,
  session?: SessionPresentee,
): Promise<Compte | null> {
  const [c] = await sql<{ id: string; espace: Espace; courriel: string; nom: string; prenom: string | null; actif: boolean }[]>`
    select id, espace, courriel, nom, prenom, actif from compte where id = ${compteId}`;
  if (!c || !c.actif) return null;
  if (session) {
    const [fermee] = await sql`
      select 1 from fermeture_session f
      where f.compte_id = ${c.id}
        and f.fermee_le >= to_timestamp(${session.connecteLe})
        and (f.sid is null or ${session.sid}::text is null or f.sid = ${session.sid})
      limit 1`;
    if (fermee) return null;
  }
  const supplee = (
    await sql<{ titulaire_id: string }[]>`
      select titulaire_id from suppleance where suppleant_id = ${c.id} and debut <= ${jour} and fin >= ${jour}`
  ).map((x) => x.titulaire_id);
  const roles = await sql<{ code: string; profil: string; droits: string[] }[]>`
    select distinct r.code, r.profil, coalesce(array_agg(rd.droit) filter (where rd.droit is not null), '{}') as droits
    from affectation a
    join role r on r.id = a.role_id and r.actif and r.espace = ${c.espace}
    left join role_droit rd on rd.role_id = r.id
    where a.compte_id in ${sql([c.id, ...supplee])} and a.debut <= ${jour} and (a.fin is null or a.fin >= ${jour})
    group by r.code, r.profil`;
  return {
    id: c.id,
    pays,
    espace: c.espace,
    courriel: c.courriel,
    nom: c.nom,
    prenom: c.prenom,
    roles: roles.map((r) => r.code),
    supplee,
    droits: new Set(roles.flatMap((r) => r.droits).filter(estDroit)),
    profils: new Set(roles.map((r) => r.profil)),
    restreints: new Set(roles.filter((r) => (PROFILS_SUR_DESIGNATION as readonly string[]).includes(r.profil)).map((r) => r.code)),
  };
}

/** Le compte de la requête, ou null (pas de session, session d'un autre pays, compte désactivé). */
export const compteCourant = cache(async (): Promise<Compte | null> => {
  const s = await lireSession();
  if (!s) return null;
  const c = await chargerCompte(base(s.pays), s.pays, s.compteId, aujourdhui(new Date(), PAYS[s.pays].fuseau), s);
  return c && c.espace === s.espace ? c : null;
});

/** Pour une page : le compte, ou retour à la connexion. */
export async function exigerCompte(espace?: Espace): Promise<Compte> {
  const c = await compteCourant();
  if (!c) redirect("/connexion");
  if (espace && c.espace !== espace) redirect(c.espace === "agents" ? "/aujourdhui" : "/mon-espace");
  return c;
}

export function peut(c: Compte, droit: Droit): boolean {
  return c.droits.has(droit);
}

/** Programme et missions d'inspection : visibles de quiconque tient un droit de l'inspection. */
export function peutVoirInspection(c: Compte): boolean {
  return (
    c.espace === "agents" &&
    (["inspection.lire", "inspection.programmer", "inspection.inspecter", "inspection.relire", "inspection.valider", "inspection.signer", "inspection.penal"] as const).some((d) => peut(c, d))
  );
}

/** Préparer une mission (format, points de préparation) : l'inspection qui programme, le directeur, ou un membre de l'équipe. */
export function peutPreparerMission(c: Compte, equipe: readonly string[]): boolean {
  if (c.espace !== "agents") return false;
  return peut(c, "inspection.programmer") || peut(c, "inspection.valider") || (peut(c, "inspection.inspecter") && equipe.includes(c.id));
}

/**
 * Relever sur le terrain (précharger la mission sur la tablette, déposer les
 * constats, photos et signatures) : les seuls inspecteurs de l'équipe. Le
 * directeur et qui programme lisent le relevé sur la fiche de la mission.
 */
export function peutReleverMission(c: Compte, equipe: readonly string[]): boolean {
  return c.espace === "agents" && peut(c, "inspection.inspecter") && equipe.includes(c.id);
}

/**
 * Rapport d'inspection (un par établissement d'une mission validée) : les
 * inspecteurs de l'équipe le rédigent (écarts, observations, risque) ;
 * l'inspecteur principal remet le préliminaire et soumet ; le chef de
 * service relit (si les réglages le demandent) ; le directeur de
 * l'inspection approuve. Les autres droits de l'inspection le lisent.
 */
export function peutRedigerRapport(c: Compte, equipe: readonly string[]): boolean {
  return c.espace === "agents" && peut(c, "inspection.inspecter") && equipe.includes(c.id);
}

export function peutSoumettreRapport(c: Compte, equipe: readonly string[]): boolean {
  return peutRedigerRapport(c, equipe) && equipe[0] === c.id;
}

export function peutRelireRapport(c: Compte): boolean {
  return c.espace === "agents" && peut(c, "inspection.relire");
}

export function peutApprouverRapport(c: Compte): boolean {
  return c.espace === "agents" && peut(c, "inspection.valider");
}

/**
 * Suites d'un rapport approuvé (plan d'actions) : l'inspecteur principal ou
 * le directeur de l'inspection préparent les lettres, inscrivent leur envoi
 * et leur réception, relancent, accordent le délai supplémentaire et
 * désignent l'évaluateur. Les réponses de l'établissement (reçues hors
 * plateforme) sont saisies par l'équipe, l'évaluateur ou le directeur.
 */
export function peutConduireSuites(c: Compte, equipe: readonly string[]): boolean {
  return peutSoumettreRapport(c, equipe) || peutApprouverRapport(c);
}

export function peutSaisirReponsePlan(c: Compte, equipe: readonly string[], evaluateur: string): boolean {
  return peutRedigerRapport(c, equipe) || peutApprouverRapport(c) || peutEvaluerPlan(c, evaluateur);
}

/** Évaluer le plan d'actions, écart par écart : le seul évaluateur désigné. */
export function peutEvaluerPlan(c: Compte, evaluateur: string): boolean {
  return c.espace === "agents" && c.id === evaluateur && peut(c, "inspection.inspecter");
}

/** Attester la signature d'une lettre de l'inspection (transmission, clôture) : le directeur général. */
export function peutSignerCourrierInspection(c: Compte): boolean {
  return c.espace === "agents" && peut(c, "inspection.signer");
}

/**
 * Décisions et suites d'une inspection close (IP-POS-0010) : le directeur de
 * l'inspection prépare le certificat ou la décision, décide le suivi ou le
 * classement, inscrit la notification, les transmissions et les contrôles ;
 * le directeur général signe. Les suites pénales (et leurs pièces) ne se
 * voient et ne se proposent qu'avec l'habilitation dédiée.
 */
export function peutDeciderSuites(c: Compte): boolean {
  return c.espace === "agents" && peut(c, "inspection.valider");
}

export function peutSignerDecisionInspection(c: Compte): boolean {
  return c.espace === "agents" && peut(c, "inspection.signer");
}

/** L'ordre de mission se signe par le directeur général (maquette : « ordre au parapheur du DG »). */
export function peutSignerOrdreMission(c: Compte): boolean {
  return c.espace === "agents" && peut(c, "inspection.signer");
}

export function peutVoirSuitesPenales(c: Compte): boolean {
  return c.espace === "agents" && peut(c, "inspection.penal");
}

/** Alerte de risque immédiat : la direction de l'inspection l'évalue et en informe le directeur général. */
export function peutEvaluerAlerte(c: Compte): boolean {
  return c.espace === "agents" && peut(c, "inspection.valider");
}

/** Mesure conservatoire : le directeur général la maintient (décision réglementaire). */
export function peutMaintenirMesure(c: Compte): boolean {
  return c.espace === "agents" && peut(c, "inspection.signer");
}

/** Mesure conservatoire : la direction de l'inspection ou le directeur général la lèvent. */
export function peutLeverMesure(c: Compte): boolean {
  return c.espace === "agents" && (peut(c, "inspection.valider") || peut(c, "inspection.signer"));
}

/**
 * Signalements (IP-POS-0001) : l'inspection les voit et en enregistre un reçu
 * par un autre canal (guichet unique) ; les coordonnées du signalant ne se
 * lisent qu'avec le droit d'instruire ou celui du directeur de l'inspection.
 */
export function peutEnregistrerSignalement(c: Compte): boolean {
  return peutVoirInspection(c);
}
export function peutVoirSignalant(c: Compte): boolean {
  return c.espace === "agents" && (peut(c, "inspection.signalements") || peut(c, "inspection.valider"));
}
/** Lire un signalement : l'inspection, et les agents de la direction à qui ses résultats sont transmis. */
export function peutLireSignalement(c: Compte, destinataire: boolean): boolean {
  return peutVoirInspection(c) || (c.espace === "agents" && destinataire);
}
/** Le directeur de l'inspection désigne l'inspecteur qui dit la recevabilité. */
export function peutDesignerSignalement(c: Compte): boolean {
  return c.espace === "agents" && peut(c, "inspection.valider");
}
/** Instruire : le directeur de l'inspection, ou l'inspecteur désigné (n'importe quel instructeur tant que personne ne l'est). */
export function peutInstruireSignalement(c: Compte, designe: string | null): boolean {
  if (c.espace !== "agents") return false;
  return peut(c, "inspection.valider") || (peut(c, "inspection.signalements") && (designe === null || designe === c.id));
}

/**
 * Vigilance (VIG-01 à VIG-04) : les cas se lisent avec un droit de la
 * vigilance ; les coordonnées du déclarant, seulement avec celui de trier ou
 * d'évaluer. Le trieur décide de la validité et désigne l'évaluateur ;
 * l'évaluateur désigné (n'importe quel évaluateur tant que personne ne l'est)
 * évalue et clôt.
 */
export function peutVoirVigilance(c: Compte): boolean {
  return c.espace === "agents" && (["vigilance.lire", "vigilance.saisir", "vigilance.trier", "vigilance.evaluer", "vigilance.signaux", "vigilance.psur", "vigilance.alertes", "vigilance.alertes.diffuser", "vigilance.echanges"] as const).some((d) => peut(c, d));
}
export function peutSaisirCas(c: Compte): boolean {
  return c.espace === "agents" && (peut(c, "vigilance.saisir") || peut(c, "vigilance.trier") || peut(c, "vigilance.evaluer"));
}
export function peutVoirDeclarant(c: Compte): boolean {
  return c.espace === "agents" && (peut(c, "vigilance.trier") || peut(c, "vigilance.evaluer"));
}
export function peutTrierCas(c: Compte): boolean {
  return c.espace === "agents" && peut(c, "vigilance.trier");
}
export function peutEvaluerCas(c: Compte, evaluateur: string | null): boolean {
  if (c.espace !== "agents" || !peut(c, "vigilance.evaluer")) return false;
  return evaluateur === null || evaluateur === c.id || c.supplee.includes(evaluateur);
}
/** Ouvrir, réattribuer ou annuler l'investigation d'une MAPI : qui trie, ou l'évaluateur du cas (0031). */
export function peutConduireInvestigation(c: Compte, evaluateur: string | null): boolean {
  return peutTrierCas(c) || peutEvaluerCas(c, evaluateur);
}
/** Rendre le rapport : l'enquêteur désigné (ou son suppléé), ou qui conduit l'investigation. */
export function peutRendreInvestigation(c: Compte, evaluateur: string | null, enqueteur: string): boolean {
  if (c.espace !== "agents") return false;
  return enqueteur === c.id || c.supplee.includes(enqueteur) || peutConduireInvestigation(c, evaluateur);
}

/**
 * Signaux (0032, VIG-07) : se lisent avec un droit de la vigilance ; s'ouvrent
 * avec le droit des signaux. Le pilote désigné (ou son suppléé) les conduit ;
 * un autre agent qui tient le droit peut se désigner ou désigner un autre
 * pilote (journalisé).
 */
export function peutOuvrirSignal(c: Compte): boolean {
  return c.espace === "agents" && peut(c, "vigilance.signaux");
}
export function peutPiloterSignal(c: Compte, pilote: string): boolean {
  return peutOuvrirSignal(c) && (pilote === c.id || c.supplee.includes(pilote));
}
/** Rattacher un cas à un signal ouvert, depuis le cas : son évaluateur, ou qui tient le droit des signaux. */
export function peutRattacherCas(c: Compte, evaluateur: string | null): boolean {
  return peutOuvrirSignal(c) || peutEvaluerCas(c, evaluateur);
}

/**
 * Rapports périodiques de sécurité (0033, VIG-09) : se lisent avec un droit
 * de la vigilance ; s'enregistrent (reçus hors plateforme) avec celui des
 * PSUR ou de la saisie ; s'évaluent avec celui des PSUR — l'évaluateur
 * désigné (ou son suppléé), n'importe quel évaluateur tant que personne ne
 * l'est. Au renouvellement, un agent qui intervient sur le dossier transmet
 * le dernier PSUR à la vigilance. Le titulaire, au portail, dépose et suit
 * les rapports des AMM que couvre sa représentation.
 */
export function peutEnregistrerPsur(c: Compte): boolean {
  return c.espace === "agents" && (peut(c, "vigilance.psur") || peut(c, "vigilance.saisir"));
}
export function peutEvaluerPsur(c: Compte, evaluateur: string | null): boolean {
  if (c.espace !== "agents" || !peut(c, "vigilance.psur")) return false;
  return evaluateur === null || evaluateur === c.id || c.supplee.includes(evaluateur);
}
/** Désigner l'évaluateur d'un rapport (ou se désigner) : qui tient le droit des PSUR. */
export function peutDesignerEvaluateurPsur(c: Compte): boolean {
  return c.espace === "agents" && peut(c, "vigilance.psur");
}
/** Transmettre le dernier PSUR d'un dossier de renouvellement à la vigilance : un agent qui y dépose. */
export function peutTransmettrePsur(c: Compte, d: PorteeDossier): boolean {
  return c.espace === "agents" && peutDeposerSurDossier(c, d);
}

/**
 * Alertes qualité (0034, VIG-06, SUR-02) : se lisent avec un droit de la
 * vigilance ou de l'inspection (signalements, importations, programme) ; se
 * rédigent, se transmettent aux partenaires et reçoivent les accusés hors
 * plateforme avec le droit des alertes ; se diffusent, se complètent et se
 * lèvent avec celui de diffuser. Au portail, un compte ne voit que les
 * alertes adressées aux établissements des organisations qu'il représente ;
 * le public, celles que l'agence a publiées (vue alertes_publiques).
 */
export function peutVoirAlertes(c: Compte): boolean {
  if (c.espace !== "agents") return false;
  return peutVoirVigilance(c) || (["inspection.lire", "inspection.signalements", "inspection.importations"] as const).some((d) => peut(c, d));
}
export function peutRedigerAlerte(c: Compte): boolean {
  return c.espace === "agents" && (peut(c, "vigilance.alertes") || peut(c, "vigilance.alertes.diffuser"));
}
export function peutDiffuserAlerte(c: Compte): boolean {
  return c.espace === "agents" && peut(c, "vigilance.alertes.diffuser");
}

/**
 * Échanges E2B(R3) avec VigiFlow (0035, VIG-08) : les messages et leurs
 * fichiers se lisent avec un droit de la vigilance (ils portent des cas) ;
 * préparer un envoi, importer un lot ou un accusé demande le droit des
 * échanges. Un import crée ou complète des cas : il vaut saisie.
 */
export function peutEchangerE2B(c: Compte): boolean {
  return c.espace === "agents" && peut(c, "vigilance.echanges");
}

/**
 * Pilotage (TRA-05, INS-13, OF-12) : délais, volumes et retards de toutes les
 * procédures, par service et par agent, avec l'objet des dossiers. Les
 * tableaux de la tutelle (ACC-12) montrent les mêmes chiffres, sans nom
 * d'agent ni objet : ils se lisent avec le droit de la tutelle, ou avec celui
 * du pilotage (pour voir ce que voit la tutelle).
 */
export function peutPiloter(c: Compte): boolean {
  return c.espace === "agents" && peut(c, "pilotage.lire");
}
export function peutVoirTutelle(c: Compte): boolean {
  return c.espace === "agents" && (peut(c, "pilotage.tutelle") || peut(c, "pilotage.lire"));
}
/**
 * Preuves GBT : qui pilote les voit (avec les pièces versées, internes à
 * l'agence) ; verser une preuve demande en plus le droit des preuves.
 */
export function peutVerserPreuveGbt(c: Compte): boolean {
  return peutPiloter(c) && peut(c, "pilotage.preuves");
}

/** Console des interfaces : connecteurs, jetons des partenaires, suivi des appels. */
export function peutGererInterfaces(c: Compte): boolean {
  return c.espace === "agents" && peut(c, "administration.interfaces");
}

/** Reprise des données (REF-08) : analyser et reprendre un fichier du stock, lire les rapports et les fichiers sources. */
export function peutReprendreDonnees(c: Compte): boolean {
  return c.espace === "agents" && peut(c, "administration.reprise");
}

/** Support et usages (EXP-02, OF-11, TEC-16, DON-02) : demandes de tous, adoption, satisfaction, audience, registre. */
export function peutGererSupport(c: Compte): boolean {
  return c.espace === "agents" && peut(c, "administration.support");
}

/**
 * Contrôle technique à l'importation (IP-POS-0002) : l'inspection voit les
 * demandes et saisit celles reçues hors ligne ; la direction de l'inspection
 * (ou qui programme les missions) programme par le risque ; l'inspecteur
 * désigné contrôle sur site ; la direction de l'inspection décide.
 * L'importateur dépose depuis son espace et ne lit que ses demandes.
 */
export function peutEnregistrerImport(c: Compte): boolean {
  return peutVoirInspection(c);
}
export function peutProgrammerImport(c: Compte): boolean {
  return c.espace === "agents" && (peut(c, "inspection.valider") || peut(c, "inspection.programmer"));
}
export function peutControlerImport(c: Compte, designes: readonly string[]): boolean {
  return c.espace === "agents" && peut(c, "inspection.importations") && designes.some((d) => d === c.id || c.supplee.includes(d));
}
export function peutDeciderImport(c: Compte): boolean {
  return c.espace === "agents" && peut(c, "inspection.valider");
}
export function peutDemanderControleImport(c: Compte): boolean {
  return c.espace === "usagers";
}
/** Représentation telle que les écrans et les contrôles la lisent. */
export type PorteeRepresentation = { compte_id: string; qualite: "responsable" | "collaborateur" | "mandataire"; debut: Date; fin: Date | null };

/** Une représentation vaut-elle à cet instant ? */
export function representationEnCours(r: Pick<PorteeRepresentation, "debut" | "fin">, maintenant: Date): boolean {
  return r.debut.getTime() <= maintenant.getTime() && (r.fin === null || r.fin.getTime() > maintenant.getTime());
}

/** Ouvrir une demande d'homologation au portail : le compte agit sous une représentation en cours qui est la sienne. */
export function peutDeposerPourTitulaire(c: Compte, r: PorteeRepresentation, maintenant: Date): boolean {
  return c.espace === "usagers" && r.compte_id === c.id && representationEnCours(r, maintenant);
}

/** Ajouter un collaborateur au titulaire, ou mettre fin à sa représentation : le responsable du titulaire (portail). */
export function peutGererCollaborateurs(c: Compte, r: PorteeRepresentation, maintenant: Date): boolean {
  return peutDeposerPourTitulaire(c, r, maintenant) && r.qualite === "responsable";
}

/**
 * Répondre à une analyse pour un laboratoire partenaire (lot 6, #6c) : un
 * compte du portail qui représente, à cet instant, le laboratoire à qui
 * l'analyse est confiée. Les autres analyses n'existent pas pour lui.
 */
export function peutRepondrePourLaboratoire(c: Compte, r: Pick<PorteeRepresentation, "compte_id" | "debut" | "fin">, maintenant: Date): boolean {
  return c.espace === "usagers" && r.compte_id === c.id && representationEnCours(r, maintenant);
}

/** Enregistrer un représentant sur la foi d'un mandat, ou y mettre fin : un agent qui en a le droit. */
export function peutEnregistrerRepresentants(c: Compte): boolean {
  return c.espace === "agents" && peut(c, "homologation.representants");
}

/** Enregistrer une quittance de redevance réglée à l'agence : un agent qui en a le droit et voit le dossier. */
export function peutEnregistrerQuittance(c: Compte, d: PorteeDossier): boolean {
  return c.espace === "agents" && peut(c, "homologation.quittances") && peutLireDossier(c, d);
}

/**
 * Compléter une demande d'homologation avant son dépôt (formulaire, pièces,
 * paiement) : au portail, qui agit pour le titulaire ; une demande reçue hors
 * plateforme, l'agent qui ouvre ces demandes et voit le dossier.
 */
/** D'où vient une demande d'homologation : le portail, le guichet (papier), ou l'agence elle-même (mesure d'office). */
export type CanalDemande = "portail" | "hors_plateforme" | "office";

export function peutPreparerDemande(c: Compte, d: PorteeDossier, canal: CanalDemande): boolean {
  // Une demande reçue sur papier se complète à l'agence ; le titulaire la suit au portail.
  if (c.espace === "usagers") return canal === "portail" && peutDeposerSurDossier(c, d);
  return canal === "hors_plateforme" && d.statut === "en_cours" && peut(c, "dossiers.ouvrir") && peutLireDossier(c, d);
}

/**
 * Agir pour le demandeur sur une demande déposée (répondre aux questions,
 * prendre rendez-vous pour les échantillons) : la même règle qu'avant le
 * dépôt. Au portail, qui agit pour le titulaire ; une demande reçue sur
 * papier, l'agent qui ouvre ces demandes saisit ce que le titulaire a remis.
 */
export function peutAgirPourDemandeur(c: Compte, d: PorteeDossier, canal: CanalDemande): boolean {
  // Mesure ouverte d'office : le titulaire répond au portail, si le circuit lui donne la parole (phase contradictoire).
  return peutPreparerDemande(c, d, canal === "office" ? "portail" : canal);
}

/** Évaluer un dossier comme expert : y être désigné (désignation en cours, ni récusée ni retirée). */
export function peutEvaluerDossier(c: Compte, d: PorteeDossier): boolean {
  return c.espace === "agents" && estDesigne(c, d);
}

/** Instances (commissions, comités) et mandats de leurs membres : Administration → Instances et mandats. */
export function peutGererInstances(c: Compte): boolean {
  return c.espace === "agents" && peut(c, "administration.instances");
}

/**
 * Tenir les séances d'une instance (ordre du jour, convocations, présences,
 * avis, clôture) : un agent du rôle de son secrétariat, celui de l'étape du
 * circuit où elle rend son avis.
 */
export function peutTenirSeances(c: Compte, i: { roleSecretariat: string }): boolean {
  return c.espace === "agents" && rolesOuverts(c).includes(i.roleSecretariat);
}

/**
 * Actes de l'homologation (modules/homologation/actes.ts) : l'agent de
 * l'étape prépare l'acte et le publie ; le signataire le signe, ou le renvoie
 * au rédacteur — il faut le droit de signer **et** l'étape des signatures du
 * circuit (rôle, attribution, suppléance).
 */
export function peutSignerActeHomologation(c: Compte): boolean {
  return c.espace === "agents" && peut(c, "homologation.signer");
}

/** Suspendre, retirer une autorisation de produit, ou lever sa suspension : préparer la mesure (elle se signe ensuite). */
export function peutPrendreMesureAutorisation(c: Compte): boolean {
  return c.espace === "agents" && peut(c, "homologation.mesures");
}

/** Ce qu'il faut savoir d'une séance pour dire si un compte y siège. */
export type PorteeSeance = {
  date: string;
  convoquee: boolean;
  annulee: boolean;
  /** Le mandat du compte dans l'instance, s'il est convoqué à la séance. */
  mandat: { compteId: string; debut: string; fin: string } | null;
};

/**
 * Siéger à une séance : être le membre convoqué (son propre compte, pas un
 * suppléant), sous un mandat qui couvre la date de la séance, une fois les
 * convocations envoyées et tant qu'elle n'est pas annulée. ACC-03.
 */
export function peutSieger(c: Compte, s: PorteeSeance): boolean {
  if (c.espace !== "agents" || !s.convoquee || s.annulee || !s.mandat) return false;
  return s.mandat.compteId === c.id && s.mandat.debut <= s.date && s.date <= s.mandat.fin;
}

/** Ouvrir une demande reçue hors plateforme (papier, courriel) pour le compte du titulaire. */
export function peutOuvrirDemandeHorsPlateforme(c: Compte): boolean {
  return c.espace === "agents" && peut(c, "dossiers.ouvrir");
}

export function peutLireImport(c: Compte, demandeurId: string | null): boolean {
  return peutVoirInspection(c) || (c.espace === "usagers" && demandeurId !== null && demandeurId === c.id);
}

/** Annuler une mission pas encore validée : qui programme, ou le directeur. */
export function peutAnnulerMission(c: Compte): boolean {
  return c.espace === "agents" && (peut(c, "inspection.programmer") || peut(c, "inspection.valider"));
}

/** Ce qu'il faut savoir d'un document produit pour décider qui le voit. */
export type PorteeDocument = {
  visibilite: "dossier" | "interne";
  etat: "en_preparation" | "pret" | "echec";
  annule: boolean;
  /**
   * Document d'un acte de l'homologation (modules/homologation/actes.ts) :
   * « retenu » tant que l'acte n'est pas notifié et publié (le demandeur ne
   * lit pas un projet) ; il ne s'annule que par le retrait de l'acte.
   */
  acte?: "retenu" | "publie" | null;
};

/** Voir un document : qui lit le dossier ; le demandeur, seulement ceux qui lui sont destinés, une fois prêts (un acte, une fois publié). */
export function peutVoirDocument(c: Compte, d: PorteeDossier, doc: PorteeDocument): boolean {
  if (!peutLireDossier(c, d)) return false;
  if (c.espace === "usagers") return doc.visibilite === "dossier" && doc.etat === "pret" && doc.acte !== "retenu";
  return true;
}

export function peutTelechargerDocument(c: Compte, d: PorteeDossier, doc: PorteeDocument): boolean {
  return peutVoirDocument(c, d, doc) && doc.etat === "pret";
}

/** Produire un document hors circuit (attestation, lettre) : un agent qui voit le dossier et en a le droit. */
export function peutProduireDocument(c: Compte, d: PorteeDossier): boolean {
  return c.espace === "agents" && peut(c, "documents.produire") && peutLireDossier(c, d);
}

/** Annuler un document émis : un agent qui voit le dossier et en a le droit ; une fois. */
export function peutAnnulerDocument(c: Compte, d: PorteeDossier, doc: PorteeDocument): boolean {
  return c.espace === "agents" && peut(c, "documents.annuler") && peutLireDossier(c, d) && doc.etat === "pret" && !doc.annule && !doc.acte;
}

/** Ce qu'il faut savoir d'un dossier pour décider qui le voit. */
export type PorteeDossier = {
  demandeur_id: string | null;
  statut: "en_cours" | "clos" | "abandonne";
  /** Rôles qui agissent dans son circuit (étapes et escalades). */
  rolesCircuit: ReadonlySet<string>;
  /** Comptes qui ont agi sur le dossier ou à qui une étape a été attribuée. */
  intervenants: ReadonlySet<string>;
  /** Comptes désignés sur le dossier (experts) : seuls à y agir au titre d'un rôle tenu sur désignation. */
  designes?: ReadonlySet<string>;
  /** Fonction GBT du dossier (ri : mission d'inspection). */
  fonction?: string;
  /**
   * Demande d'un titulaire (homologation, ouverte au dépôt ; FONCTIONS_A_TITULAIRE) :
   * les comptes du portail qui agissent pour lui à cet instant (représentation en cours,
   * périmètre compris ; qui a ouvert la demande la suit tant que sa
   * représentation court). Défini, il est seul à compter : le demandeur dont
   * la représentation a pris fin ne voit plus rien. Absent : autres dossiers.
   */
  representants?: ReadonlySet<string>;
};

/** Fonctions où le titulaire est le demandeur : ses représentants suivent ses dossiers. */
export const FONCTIONS_A_TITULAIRE: ReadonlySet<string> = new Set(["rs", "li", "mc", "lt", "ct", "lr", "nrs"]);

/** Le compte agit-il comme le demandeur : il l'est ou, pour le dossier d'un titulaire, il le représente à cet instant ? */
function agitCommeDemandeur(c: Compte, d: { demandeur_id: string | null; representants?: ReadonlySet<string> }): boolean {
  if (c.espace !== "usagers") return false;
  if (d.representants) return d.representants.has(c.id);
  return d.demandeur_id !== null && d.demandeur_id === c.id;
}

/** Rôles qui ouvrent tous les dossiers de leur circuit : ceux qui ne sont pas tenus sur désignation. */
export function rolesOuverts(c: Compte): string[] {
  return c.restreints?.size ? c.roles.filter((r) => !c.restreints!.has(r)) : c.roles;
}

function estDesigne(c: Compte, d: { designes?: ReadonlySet<string> }): boolean {
  return !!d.designes && [c.id, ...c.supplee].some((x) => d.designes!.has(x));
}

/**
 * Le compte n'atteint ce dossier que par une désignation (expert, membre
 * d'instance, partenaire) : il le lit et y fait son geste, sans le travail
 * interne de l'agence (journal, pièces internes, examens) ni échange direct
 * avec le demandeur.
 */
export function accesParDesignation(c: Compte, d: PorteeDossier): boolean {
  if (c.espace !== "agents" || peut(c, "dossiers.lire_tous")) return false;
  if (rolesOuverts(c).some((r) => d.rolesCircuit.has(r))) return false;
  // Expert (rôle de l'évaluation technique) ou membre d'instance (sans rôle
  // dans le circuit : convoqué à la séance où le dossier est inscrit).
  return estDesigne(c, d);
}

function intervient(c: Compte, d: PorteeDossier): boolean {
  return rolesOuverts(c).some((r) => d.rolesCircuit.has(r)) || [c.id, ...c.supplee].some((x) => d.intervenants.has(x)) || estDesigne(c, d);
}

/**
 * Qui voit un dossier : son demandeur ; un agent qui tient un rôle du circuit,
 * y est intervenu ou supplée quelqu'un qui y est intervenu ; un agent qui a le
 * droit de lire tous les dossiers ; pour une mission d'inspection, quiconque
 * voit l'inspection. Pour les autres, le dossier n'existe pas.
 */
export function peutLireDossier(c: Compte, d: PorteeDossier): boolean {
  if (c.espace === "usagers") return agitCommeDemandeur(c, d);
  // Une mission d'inspection (fonction ri) se lit comme son écran : de quiconque
  // tient un droit de l'inspection (le directeur général y lit les lettres à signer).
  return (
    peut(c, "dossiers.lire_tous") ||
    intervient(c, d) ||
    (d.fonction === "ri" && peutVoirInspection(c)) ||
    (!!d.fonction && estFonctionDemarche(d.fonction) && peutVoirFonction(c, d.fonction))
  );
}

/** Droit de lecture ou d'ouverture des démarches d'une fonction (licences.lire, marche.ouvrir…). */
export function droitDeFonction(f: FonctionDemarche, geste: "lire" | "ouvrir"): Droit {
  return `${ECRANS[f].droits}.${geste}` as Droit;
}

/** L'écran d'une fonction (lot 6) et tous ses dossiers : qui en a la lecture ou l'ouverture. */
export function peutVoirFonction(c: Compte, f: FonctionDemarche): boolean {
  return c.espace === "agents" && (peut(c, droitDeFonction(f, "lire")) || peut(c, droitDeFonction(f, "ouvrir")));
}

/** Ouvrir une démarche à l'agence (reçue hors plateforme, ou d'office) : le droit d'ouverture de la fonction. */
export function peutOuvrirDemarche(c: Compte, f: FonctionDemarche): boolean {
  return c.espace === "agents" && peut(c, droitDeFonction(f, "ouvrir"));
}

/**
 * Tenir le registre des essais cliniques (lot 6, #6d) : suspendre, reprendre
 * ou retirer un essai, rattacher ses événements indésirables graves (cas de
 * vigilance) ou les détacher. La lecture du registre suit celle de la fonction.
 */
export function peutTenirRegistreEssais(c: Compte): boolean {
  return c.espace === "agents" && peut(c, "essais.registre");
}

/** Régler les types de démarches des six fonctions (Paramétrage → Démarches). */
export function peutParametrerDemarches(c: Compte): boolean {
  return c.espace === "agents" && peut(c, "parametrage.demarches");
}

/**
 * Compléter une démarche avant son dépôt (formulaire, pièces, dépôt). Au
 * portail, qui agit pour le demandeur ; reçue sur papier, l'agent qui ouvre
 * les démarches de la fonction saisit ce que le demandeur a remis.
 */
export function peutPreparerDemarche(c: Compte, d: PorteeDossier, canal: CanalDemande, f: FonctionDemarche): boolean {
  if (c.espace === "usagers") return canal === "portail" && peutDeposerSurDossier(c, d);
  return canal === "hors_plateforme" && d.statut === "en_cours" && peutOuvrirDemarche(c, f) && peutLireDossier(c, d);
}

/** Écrire au demandeur : un agent du circuit (pas un simple lecteur) ; le demandeur écrit à l'agence. */
export function peutEcrireSurDossier(c: Compte, d: PorteeDossier): boolean {
  if (d.representants ? d.representants.size === 0 : d.demandeur_id === null) return false;
  if (c.espace === "usagers") return agitCommeDemandeur(c, d);
  return intervient(c, d) && !accesParDesignation(c, d);
}

/**
 * Attribution de l'étape ouverte : avec le droit d'attribuer, à tout agent du
 * rôle ; sinon, un agent du rôle prend une étape libre, ou rend la sienne.
 */
export function peutAttribuer(c: Compte, e: Etape, o: EtapeOuverte, a: string | null): boolean {
  if (c.espace !== "agents" || e.acteur !== "agence" || !e.role) return false;
  if (peut(c, "dossiers.attribuer")) return true;
  // Un rôle tenu sur désignation (expert) ne fait pas prendre l'étape : elle est commune aux désignés.
  if (!rolesOuverts(c).includes(e.role)) return false;
  const moi = [c.id, ...c.supplee];
  return (a === c.id && o.attribue_a === null) || (a === null && o.attribue_a !== null && moi.includes(o.attribue_a));
}

/**
 * Peut-il agir sur l'étape ouverte d'un dossier ? Étape de l'agence : il en a
 * le rôle (ou le supplée), et elle lui est attribuée ou à personne. Étape du
 * demandeur : il est le demandeur. Étape du système : personne.
 */
export function peutAgirSurEtape(
  c: Compte,
  d: Pick<EtatDossier, "demandeur_id"> & { representants?: ReadonlySet<string>; designes?: ReadonlySet<string> },
  e: Etape,
  o: EtapeOuverte,
): boolean {
  if (e.acteur === "systeme") return false;
  if (e.acteur === "demandeur") return agitCommeDemandeur(c, d);
  if (c.espace !== "agents" || !e.role || !c.roles.includes(e.role)) return false;
  // Un rôle tenu sur désignation n'agit que sur les dossiers où le compte est désigné.
  if (c.restreints?.has(e.role) && !estDesigne(c, d)) return false;
  return o.attribue_a === null || o.attribue_a === c.id || c.supplee.includes(o.attribue_a);
}

/** Ce qu'il faut savoir d'une pièce pour décider qui la voit et qui la complète. */
export type PorteePiece = {
  origine: "agents" | "usagers";
  visibilite: "dossier" | "interne";
  retiree: boolean;
};

/** Déposer sur un dossier en cours : son demandeur, ou un agent qui y intervient. */
export function peutDeposerSurDossier(c: Compte, d: PorteeDossier): boolean {
  if (d.statut !== "en_cours") return false;
  if (c.espace === "usagers") return agitCommeDemandeur(c, d);
  return intervient(c, d) && !accesParDesignation(c, d);
}

/** Voir une pièce : lire le dossier ; une pièce interne n'existe ni pour le demandeur, ni pour un expert désigné. */
export function peutVoirPiece(c: Compte, d: PorteeDossier, p: PorteePiece): boolean {
  if (!peutLireDossier(c, d)) return false;
  return (c.espace === "agents" && !accesParDesignation(c, d)) || p.visibilite === "dossier";
}

/** Nouvelle version d'une pièce : seul le côté qui l'a déposée la complète, tant qu'elle n'est pas retirée. */
export function peutVersionnerPiece(c: Compte, d: PorteeDossier, p: PorteePiece): boolean {
  return !p.retiree && p.origine === c.espace && peutDeposerSurDossier(c, d) && peutVoirPiece(c, d, p);
}

/** Télécharger une version : la voir, et l'antivirus l'a déclarée saine (ou absent, en développement). */
export function peutTelechargerVersion(
  c: Compte,
  d: PorteeDossier,
  p: PorteePiece,
  analyse: "en_attente" | "saine" | "infectee" | "non_analysee",
): boolean {
  return peutVoirPiece(c, d, p) && (analyse === "saine" || analyse === "non_analysee");
}
