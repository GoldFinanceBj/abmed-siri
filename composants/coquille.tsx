import Link from "next/link";
import { BarreBas, type EntreeMenu } from "@/composants/barre-bas";
import { Cloche } from "@/composants/cloche";
import { LienAide } from "@/composants/support/lien-aide";
import { Icone } from "@/composants/icones";
import { Palette } from "@/composants/palette";
import type { Compte } from "@/lib/autorisation";
import { ECRANS, FONCTIONS_DEMARCHES } from "@/modules/demarches/regles";
import { peut, peutGererInstances, peutGererInterfaces, peutGererSupport, peutPiloter, peutReprendreDonnees, peutSignerActeHomologation, peutSignerCourrierInspection, peutSignerDecisionInspection, peutSignerOrdreMission, peutVoirAlertes, peutVoirFonction, peutVoirInspection, peutVoirTutelle, peutVoirVigilance } from "@/lib/autorisation";
import { base } from "@/lib/base";
import type { Pays } from "@/lib/pays";
import { actionsEnAttente } from "@/modules/inspection/mesures";
import { importsAProgrammer } from "@/modules/inspection/importations";
import { signalementsAQualifier } from "@/modules/inspection/signalements";
import { aSignerParapheur } from "@/modules/inspection/parapheur";
import { resumeSeances } from "@/modules/homologation/commission";
import { resumePortail } from "@/modules/homologation/portail";
import { resumeNotifications } from "@/modules/notifications/notifications";
import { casAFaire } from "@/modules/vigilance/cas";
import { alertesAFaire, resumeAlertesPortail } from "@/modules/vigilance/alertes";
import { psurAFaire } from "@/modules/vigilance/psur";
import { resumeAnalysesPortail } from "@/modules/demarches/laboratoire";
import { signauxAFaire } from "@/modules/vigilance/signaux";
import { aujourdhui } from "@/lib/format";
import { sectionsPermises } from "@/modules/parametrage/transfert";

// La coque de la maquette validée : rail sombre à gauche (menu par groupes),
// barre du haut (fil, titre, cloche), page. Rendue sur le serveur ; le menu ne
// montre que ce que les droits du compte ouvrent, la cloche que les
// notifications du compte.

type Entree = EntreeMenu;

export function menuDe(
  c: Compte,
  nombres: {
    taches?: number;
    parapheur?: number;
    urgences?: number;
    signalements?: number;
    importations?: number;
    /** Cas de vigilance à trier (ou à évaluer, pour un évaluateur). */
    vigilance?: number;
    /** Signaux que l'agent pilote et rapports périodiques qu'il évalue, qui attendent un geste. */
    signaux?: number;
    demandes?: number;
    titulaire?: boolean;
    /** Alertes qualité : brouillons à diffuser (agence) ; au portail, accès et accusés à faire. */
    alertes?: number;
    alertesPortail?: { acces: boolean; aFaire: number };
    /** Laboratoire partenaire : demandes d'analyse reçues, et celles qui attendent sa réponse. */
    analysesPortail?: { acces: boolean; aFaire: number };
    /** Séances des instances : tenues ou siégées ; le nombre, celui des déclarations d'intérêts à signer. */
    seances?: { acces: boolean; aDeclarer: number };
  } = {},
): [string, Entree[]][] {
  if (c.espace === "usagers") {
    return [
      [
        "Mon espace",
        [
          { href: "/mon-espace", libelle: "Mes demandes", court: "Demandes", icone: "dossiers", nombre: nombres.demandes },
          // Ce qui se fait pour un titulaire (homologation) : seulement sous une représentation en cours.
          ...(nombres.titulaire
            ? [
                { href: "/mon-espace/produits", libelle: "Mes produits", court: "Produits", icone: "produits" as const },
                { href: "/mon-espace/paiements", libelle: "Paiements", icone: "carte" as const },
                { href: "/mon-espace/mandats", libelle: "Utilisateurs et mandats", court: "Mandats", icone: "equipe" as const },
                { href: "/mon-espace/vigilance", libelle: "Déclarations de vigilance", court: "Vigilance", icone: "activite" as const },
                { href: "/mon-espace/psur", libelle: "Rapports périodiques", court: "PSUR", icone: "fichier" as const },
              ]
            : []),
          { href: "/mon-espace/importations", libelle: "Mes importations", court: "Importations", icone: "boite" },
          { href: "/mon-espace/demarches", libelle: "Autres démarches", court: "Démarches", icone: "flux" },
          // Alertes adressées aux établissements que le compte représente.
          ...(nombres.alertesPortail?.acces
            ? [{ href: "/mon-espace/alertes", libelle: "Alertes qualité", court: "Alertes", icone: "alerte" as const, nombre: nombres.alertesPortail.aFaire || undefined }]
            : []),
          ...(nombres.analysesPortail?.acces
            ? [{ href: "/mon-espace/analyses", libelle: "Analyses demandées", court: "Analyses", icone: "echantillons" as const, nombre: nombres.analysesPortail.aFaire || undefined }]
            : []),
          { href: "/mon-espace/support", libelle: "Aide et support", court: "Support", icone: "message" },
        ],
      ],
    ];
  }
  const groupes: [string, Entree[]][] = [
    [
      "Mon travail",
      [
        { href: "/aujourdhui", libelle: "Mes tâches", court: "Tâches", icone: "taches", nombre: nombres.taches },
        { href: "/dossiers", libelle: "Dossiers", icone: "dossiers" },
        ...(c.espace === "agents" && (peutSignerCourrierInspection(c) || peutSignerDecisionInspection(c) || peutSignerOrdreMission(c) || peutSignerActeHomologation(c))
          ? [{ href: "/parapheur", libelle: "Parapheur", icone: "signature" as const, nombre: nombres.parapheur }]
          : []),
        ...(nombres.seances?.acces
          ? [{ href: "/seances", libelle: "Séances des instances", court: "Séances", icone: "seance" as const, nombre: nombres.seances.aDeclarer || undefined }]
          : []),
        { href: "/support", libelle: "Aide et support", court: "Support", icone: "message" },
      ],
    ],
  ];
  if (peutVoirInspection(c)) {
    groupes.push([
      "Inspection",
      [
        { href: "/inspection/programme", libelle: "Programme annuel", court: "Programme", icone: "seance" },
        { href: "/inspection/missions", libelle: "Missions", icone: "camion" },
        { href: "/inspection/signalements", libelle: "Signalements", icone: "drapeau", nombre: nombres.signalements },
        { href: "/inspection/importations", libelle: "Importations", icone: "boite", nombre: nombres.importations },
        { href: "/inspection/decisions", libelle: "Décisions et suites", court: "Décisions", icone: "tampon", nombre: nombres.urgences },
        ...(c.espace === "agents" && peut(c, "inspection.inspecter")
          ? [{ href: "/terrain", libelle: "Relevé de terrain", court: "Terrain", icone: "tablette" as const }]
          : []),
      ],
    ]);
  }
  if (peutVoirVigilance(c)) {
    groupes.push([
      "Vigilance",
      [
        { href: "/vigilance/cas", libelle: "Cas de vigilance", court: "Cas", icone: "activite", nombre: nombres.vigilance },
        { href: "/vigilance/signaux", libelle: "Signaux et mesures", court: "Signaux", icone: "cible", nombre: nombres.signaux },
        { href: "/vigilance/alertes", libelle: "Alertes qualité", court: "Alertes", icone: "alerte", nombre: nombres.alertes },
        { href: "/vigilance/e2b", libelle: "Échanges VigiFlow (E2B)", court: "E2B", icone: "flux" },
      ],
    ]);
  } else if (peutVoirAlertes(c)) {
    // L'inspection lit les alertes sans tenir de droit de la vigilance.
    groupes.push(["Vigilance", [{ href: "/vigilance/alertes", libelle: "Alertes qualité", court: "Alertes", icone: "alerte" }]]);
  }
  // Les six autres fonctions (lot 6) : l'écran de chacune, pour qui en tient la lecture ou l'ouverture.
  const fonctions = FONCTIONS_DEMARCHES.filter((f) => peutVoirFonction(c, f));
  if (fonctions.length) {
    groupes.push([
      "Autres fonctions",
      fonctions.map((f) => ({ href: `/fonctions/${ECRANS[f].slug}`, libelle: ECRANS[f].titre, court: ECRANS[f].court, icone: ECRANS[f].icone })),
    ]);
  }
  if (peutVoirTutelle(c)) {
    groupes.push([
      "Pilotage",
      [
        ...(peutPiloter(c)
          ? [
              { href: "/pilotage", libelle: "Pilotage", icone: "pilotage" as const },
              { href: "/pilotage/gbt", libelle: "Preuves GBT", court: "GBT", icone: "gbt" as const },
            ]
          : []),
        { href: "/pilotage/tutelle", libelle: "Tableaux de la tutelle", court: "Tutelle", icone: "globe" },
      ],
    ]);
  }
  if (peut(c, "referentiels.lire")) {
    groupes.push([
      "Référentiels",
      [
        { href: "/referentiels/produits", libelle: "Produits et AMM", court: "Produits", icone: "produits" },
        { href: "/referentiels/etablissements", libelle: "Établissements", court: "Sites", icone: "etab" },
        { href: "/referentiels/organisations", libelle: "Organisations", icone: "equipe" },
      ],
    ]);
  }
  const parametrage: Entree[] = [];
  if (peut(c, "parametrage.circuits")) {
    parametrage.push({ href: "/parametrage/circuits", libelle: "Circuits", icone: "flux" });
  }
  if (peut(c, "parametrage.modeles")) {
    parametrage.push({ href: "/parametrage/modeles", libelle: "Modèles de documents", court: "Modèles", icone: "fichier" });
  }
  if (peut(c, "parametrage.inspection")) {
    parametrage.push({ href: "/parametrage/inspection", libelle: "Grilles d'inspection", court: "Grilles", icone: "tablette" });
  }
  if (peut(c, "parametrage.homologation")) {
    parametrage.push({ href: "/parametrage/homologation", libelle: "Réglages d'homologation", court: "Homologation", icone: "produits" });
  }
  if (peut(c, "parametrage.vigilance")) {
    parametrage.push({ href: "/parametrage/vigilance", libelle: "Réglages de la vigilance", court: "Vigilance", icone: "activite" });
  }
  if (peut(c, "parametrage.demarches")) {
    parametrage.push({ href: "/parametrage/demarches", libelle: "Démarches des autres fonctions", court: "Démarches", icone: "flux" });
  }
  if (peut(c, "parametrage.referentiels")) {
    parametrage.push(
      { href: "/parametrage/nomenclatures", libelle: "Listes des formulaires", court: "Listes", icone: "liste" },
      { href: "/parametrage/calendrier", libelle: "Jours fériés", court: "Fériés", icone: "soleil" },
    );
  }
  if (sectionsPermises(c).length) {
    parametrage.push({ href: "/parametrage/transfert", libelle: "Export et import", court: "Transfert", icone: "telecharger" });
  }
  if (parametrage.length) groupes.push(["Paramétrage", parametrage]);
  const admin: Entree[] = [];
  if (peut(c, "administration.comptes")) {
    admin.push({ href: "/administration/comptes", libelle: "Comptes des agents", court: "Comptes", icone: "utilisateur" });
  }
  if (peut(c, "administration.roles")) {
    admin.push(
      { href: "/administration/directions", libelle: "Organigramme", court: "Directions", icone: "couches" },
      { href: "/administration/roles", libelle: "Rôles et droits", court: "Rôles", icone: "cle" },
    );
  }
  if (peutGererInstances(c)) admin.push({ href: "/administration/instances", libelle: "Instances et mandats", court: "Instances", icone: "equipe" });
  if (peutGererInterfaces(c)) admin.push({ href: "/administration/interfaces", libelle: "Interfaces", court: "Interfaces", icone: "prise" });
  if (peutReprendreDonnees(c)) admin.push({ href: "/administration/reprise", libelle: "Reprise des données", court: "Reprise", icone: "base" });
  if (peutGererSupport(c)) admin.push({ href: "/administration/support", libelle: "Support et usages", court: "Usages", icone: "message" });
  if (peut(c, "journal.lire")) admin.push({ href: "/administration/journal", libelle: "Journal d'audit", court: "Journal", icone: "verrou" });
  if (admin.length) groupes.push(["Administration", admin]);
  return groupes;
}

function initiales(nom: string): string {
  return nom.split(/\s+/).filter(Boolean).slice(0, 2).map((m) => m[0]!.toUpperCase()).join("");
}

export async function Coquille({
  compte,
  pays,
  actif,
  groupe,
  titre,
  nombres,
  children,
}: {
  compte: Compte;
  pays: Pays;
  actif: string;
  groupe: string;
  titre: string;
  nombres?: { taches?: number };
  children: React.ReactNode;
}) {
  const nomComplet = [compte.prenom, compte.nom].filter(Boolean).join(" ");
  const inspection = compte.espace === "agents" && peutVoirInspection(compte);
  const [notifications, parapheur, urgences, signalements, importations, portail, seances, vigilance, signaux, alertes, analyses] = await Promise.all([
    resumeNotifications(base(compte.pays), compte.id),
    compte.espace === "agents" ? aSignerParapheur(base(compte.pays), compte) : 0,
    // Alertes à évaluer et mesures conservatoires en vigueur.
    inspection ? actionsEnAttente(base(compte.pays)).then((x) => x.alertes + x.mesures) : 0,
    // Signalements dont la recevabilité reste à dire.
    inspection ? signalementsAQualifier(base(compte.pays)) : 0,
    // Demandes de contrôle à l'importation à programmer.
    inspection ? importsAProgrammer(base(compte.pays)) : 0,
    // Portail : demandes qui attendent le compte, et s'il agit pour un titulaire.
    compte.espace === "usagers" ? resumePortail(base(compte.pays), compte) : null,
    // Séances : instances tenues ou siégées, déclarations à signer.
    compte.espace === "agents" ? resumeSeances(base(compte.pays), compte) : undefined,
    // Vigilance : cas à trier, ou à évaluer.
    compte.espace === "agents" ? casAFaire(base(compte.pays), compte) : 0,
    // Signaux pilotés qui attendent un geste, et rapports périodiques à évaluer.
    compte.espace === "agents"
      ? Promise.all([signauxAFaire(base(compte.pays), compte, aujourdhui(new Date(), pays.fuseau)), psurAFaire(base(compte.pays), compte)]).then(([a, b]) => a + b)
      : 0,
    // Alertes qualité : brouillons à diffuser ; au portail, accusés de réception à faire.
    compte.espace === "agents" ? alertesAFaire(base(compte.pays), compte) : resumeAlertesPortail(base(compte.pays), compte),
    // Laboratoire partenaire : demandes d'analyse qui attendent sa réponse.
    compte.espace === "usagers" ? resumeAnalysesPortail(base(compte.pays), compte) : undefined,
  ]);
  const groupes = menuDe(compte, { ...nombres, parapheur: parapheur || undefined, urgences: urgences || undefined, signalements: signalements || undefined,
    importations: importations || undefined,
    vigilance: vigilance || undefined,
    signaux: signaux || undefined,
    demandes: portail?.aFaire || undefined,
    titulaire: portail?.titulaire,
    seances,
    ...(typeof alertes === "number" ? { alertes: alertes || undefined } : { alertesPortail: alertes }),
    analysesPortail: analyses,
  });
  const role = compte.espace === "agents" ? compte.roles.join(", ") || "Aucun rôle actif" : "Usager";
  return (
    <div className="coque">
      <nav className="rail" aria-label="Menu SIRI">
        <div className="marque">
          <span className="sceau" aria-hidden="true">S</span>
          <span className="lb">
            <b>SIRI</b>
            <small>
              {pays.agence} · instance {pays.nom}
            </small>
          </span>
        </div>
        <div className="rail-m">
          {groupes.map(([g, l]) => (
            <div className="grp" key={g}>
              <div className="grp-t">{g}</div>
              {l.map((e) => (
                <Link key={e.href} href={e.href} className="nb" aria-current={actif === e.href ? "page" : undefined}>
                  <Icone n={e.icone} s={19} />
                  <span className="lb">{e.libelle}</span>
                  {e.nombre ? <span className="nb-n">{e.nombre}</span> : null}
                </Link>
              ))}
            </div>
          ))}
        </div>
        <div className="pied">
          <span className="v-av" aria-hidden="true">{initiales(nomComplet || compte.courriel)}</span>
          <span className="lb">
            <b>{nomComplet || compte.courriel}</b>
            <small>{role}</small>
          </span>
        </div>
      </nav>
      <header className="haut">
        <span className="sceau" aria-hidden="true">
          S
        </span>
        <div className="fil">
          <div className="fil-g">{groupe}</div>
          <div className="fil-t">{titre}</div>
        </div>
        <span className="esp" />
        {compte.espace === "agents" ? (
          <Palette ecrans={groupes.flatMap(([g, l]) => l.map((e) => ({ href: e.href, libelle: e.libelle, groupe: g, icone: e.icone })))} />
        ) : null}
        <LienAide base={compte.espace === "usagers" ? "/mon-espace/support" : "/support"} />
        <Cloche nonLues={notifications.nonLues} dernieres={notifications.dernieres} />
        <form action="/api/auth/deconnexion" method="post">
          <button type="submit" className="v-btn ghost deconnexion">
            Se déconnecter
          </button>
        </form>
      </header>
      <main className="page">{children}</main>
      <BarreBas groupes={groupes} actif={actif} nom={nomComplet || compte.courriel} role={role} />
    </div>
  );
}
