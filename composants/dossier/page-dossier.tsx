import "server-only";
import { notFound } from "next/navigation";
import { Coquille } from "@/composants/coquille";
import { EncartEssai } from "@/composants/demarches/essai";
import { EncartAnalyse, EncartCampagne, EncartLot } from "@/composants/demarches/laboratoire";
import { EncartDemarche } from "@/composants/demarches/encart";
import { FicheDossier, type Vue } from "@/composants/dossier/fiche";
import { champsDuType, listesDuType } from "@/composants/homologation/champs";
import { EncartDemande } from "@/composants/homologation/encart";
import { Instruction } from "@/composants/homologation/instruction";
import { EncartPsur } from "@/composants/vigilance/encart-psur";
import { accesParDesignation, exigerCompte, peutDeposerSurDossier, peutEnregistrerQuittance } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { aujourdhui } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { feriesDuPays } from "@/modules/circuits/corbeille";
import { decisionDeLaDemarche } from "@/modules/demarches/decisions";
import { essaiDeLaDemarche } from "@/modules/demarches/essais";
import { analyseDeLaDemarche, campagneDeLaDemarche, lotDeLaDemarche } from "@/modules/demarches/laboratoire";
import { demarcheDeLaFiche } from "@/modules/demarches/demarches";
import { ECRANS } from "@/modules/demarches/regles";
import { libellesModeles } from "@/modules/documents/documents";
import { documentsVisibles, modelesProductibles } from "@/modules/documents/gestes";
import { ficheLisible, journalDuDossier, messagesDuDossier, porteursDuRole } from "@/modules/dossiers/fiche";
import { piecesDuDossier } from "@/modules/ged/pieces";
import { etatDemande } from "@/modules/homologation/depot";
import { etatActes } from "@/modules/homologation/actes";
import { etatCommission } from "@/modules/homologation/commission";
import { etatInstruction } from "@/modules/homologation/instruction";
import { nomenclatures } from "@/modules/referentiels/referentiels";
import { psurDuDossier } from "@/modules/vigilance/psur";

// La page d'un dossier, pour un agent (/dossiers/…) ou pour son demandeur
// (/mon-espace/…). Hors de ses droits, le dossier n'existe pas : 404.

const NUMERO = /^[A-Z]{2,10}-\d{4}-\d{5,}$/;

export async function PageDossier({ vue, numero, onglet, fait }: { vue: Vue; numero: string; onglet?: string; fait?: string }) {
  const compte = await exigerCompte(vue === "agent" ? "agents" : "usagers");
  const { pays, infos } = await paysCourant();
  if (!NUMERO.test(numero)) notFound();
  const sql = base(pays);
  const fiche = await ficheLisible(sql, compte, numero);
  if (!fiche) notFound();
  const jour = aujourdhui(new Date(), infos.fuseau);
  const o = fiche.ouverte;
  // Un expert ou un membre d'instance n'entre que par sa désignation : ni journal, ni pièces internes.
  const designation = accesParDesignation(compte, fiche.portee);
  const sansDemande = (x: unknown) => {
    if (x instanceof Introuvable) return null;
    throw x;
  };
  const [feries, messages, journal, porteurs, pieces, documents, modeles, libelles, demande, instruction, commission, actes, psur, demarche] = await Promise.all([
    feriesDuPays(sql),
    messagesDuDossier(sql, fiche.id),
    vue === "agent" && !designation ? journalDuDossier(sql, fiche.id) : Promise.resolve([]),
    vue === "agent" && o?.etape.role && compte.droits.has("dossiers.attribuer") ? porteursDuRole(sql, o.etape.role, jour) : Promise.resolve([]),
    piecesDuDossier(sql, compte, fiche),
    documentsVisibles(sql, compte, fiche),
    modelesProductibles(sql, compte, fiche),
    vue === "agent" && o ? libellesModeles(sql, o.transitions.flatMap((t) => t.documents)) : Promise.resolve(new Map<string, string>()),
    // Un dossier d'homologation porte sa demande (sauf un dossier ouvert avant le lot 3, sans demande).
    vue === "agent" && fiche.fonction === "rs" && !designation ? etatDemande(sql, compte, fiche.numero, jour).catch(sansDemande) : Promise.resolve(null),
    fiche.fonction === "rs" ? etatInstruction(sql, compte, fiche.numero, jour).catch(sansDemande) : Promise.resolve(null),
    fiche.fonction === "rs" ? etatCommission(sql, compte, fiche, designation) : Promise.resolve(null),
    vue === "agent" && fiche.fonction === "rs" ? etatActes(sql, compte, fiche, jour) : Promise.resolve(null),
    // Renouvellement : le rapport demandé à la vigilance sur le dernier PSUR.
    vue === "agent" && fiche.fonction === "rs" && !designation ? psurDuDossier(sql, compte, fiche, jour) : Promise.resolve(null),
    // Les six autres fonctions : la démarche du dossier (type, parties, formulaire, pièces attendues).
    demarcheDeLaFiche(sql, compte, fiche),
  ]);
  const champsDemarche = demarche?.modifiable && demarche.type.champs.length ? champsDuType(demarche.type, await nomenclatures(sql, listesDuType(demarche.type))) : [];
  // Décision d'une démarche dont l'effet s'applique par SIRI (licences : établissement, autorisations).
  const decision = demarche ? await decisionDeLaDemarche(sql, compte, demarche, jour) : null;
  const categories =
    decision?.possible && decision.effet === "ouverture_etablissement"
      ? ((await nomenclatures(sql, ["categorie_etablissement"])).categorie_etablissement ?? []).filter((x) => x.actif).map((x) => ({ code: x.code, libelle: x.libelle }))
      : [];
  // Surveillance du marché et laboratoire : prélèvements d'une campagne, analyse d'une demande au laboratoire.
  const [campagne, analyse] =
    demarche && vue === "agent"
      ? await Promise.all([campagneDeLaDemarche(sql, compte, demarche), analyseDeLaDemarche(sql, compte, demarche, jour)])
      : [null, null];
  // Essais cliniques et libération des lots : l'essai du dossier (registre), l'analyse du lot.
  const [essai, lot] = demarche
    ? await Promise.all([essaiDeLaDemarche(sql, compte, demarche), vue === "agent" ? lotDeLaDemarche(sql, compte, demarche, jour) : null])
    : [null, null];
  const etablissements = campagne?.saisie
    ? (await sql<{ id: string; nom: string; commune: string | null }[]>`
        select id, nom, commune from etablissement where statut <> 'ferme' order by nom limit 2000`).map((x) => ({
        code: x.id,
        libelle: x.commune ? `${x.nom} (${x.commune})` : x.nom,
      }))
    : [];
  const ecran = demarche ? ECRANS[demarche.fonction] : null;
  const adresse = vue === "agent" ? `/dossiers/${fiche.numero}` : `/mon-espace/${fiche.numero}`;
  return (
    <Coquille
      compte={compte}
      pays={infos}
      actif={vue === "agent" ? (ecran ? `/fonctions/${ecran.slug}` : "/dossiers") : "/mon-espace"}
      groupe={vue === "agent" ? (ecran ? "Autres fonctions" : "Dossiers") : "Mes dossiers"}
      titre={fiche.numero}
    >
      <FicheDossier
        compte={compte}
        pays={infos}
        fiche={fiche}
        jour={jour}
        feries={feries}
        vue={vue}
        onglet={onglet === "journal" || onglet === "pieces" || onglet === "documents" ? onglet : "processus"}
        adresse={adresse}
        messages={messages}
        journal={journal}
        porteurs={porteurs}
        pieces={pieces}
        peutDeposer={peutDeposerSurDossier(compte, fiche.portee)}
        documents={documents}
        modeles={modeles}
        libellesModeles={libelles}
        sansJournal={designation}
        encart={
          <>
            {demarche ? <EncartDemarche
                e={demarche}
                agent={vue === "agent"}
                champs={champsDemarche}
                fuseau={infos.fuseau}
                fait={fait}
                decision={decision}
                categories={categories}
              /> : null}
            {campagne ? <EncartCampagne numero={fiche.numero} c={campagne} etablissements={etablissements} /> : null}
            {analyse ? <EncartAnalyse numero={fiche.numero} a={analyse} pays={infos} /> : null}
            {essai ? <EncartEssai numero={fiche.numero} e={essai} agent={vue === "agent"} pays={infos} /> : null}
            {lot ? <EncartLot numero={fiche.numero} l={lot} /> : null}
            {demande ? <EncartDemande e={demande} fuseau={infos.fuseau} quittance={peutEnregistrerQuittance(compte, fiche.portee)} /> : null}
            {psur ? <EncartPsur e={psur} numero={fiche.numero} jour={jour} fuseau={infos.fuseau} fait={fait === "psur"} /> : null}
            {instruction ? (
              <Instruction
                e={instruction}
                compte={compte}
                agent={vue === "agent"}
                interne={vue === "agent" && !designation}
                pieces={pieces}
                adresse={adresse}
                fuseau={infos.fuseau}
                jour={jour}
                commission={commission}
                actes={actes}
              />
            ) : null}
          </>
        }
      />
    </Coquille>
  );
}
