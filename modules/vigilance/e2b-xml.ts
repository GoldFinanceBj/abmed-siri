import { CRITERES_GRAVITE, type CritereGravite } from "@/modules/vigilance/cas-regles";
import { attribut, chemin, chemins, el, enfant, enfants, ecrireXml, nul, texteDe, XmlIllisible, type Element, type Noeud } from "@/lib/xml";

// Les messages ICH E2B(R3) (HL7 v3) : le lot de rapports de cas
// (MCCI_IN200100UV01, un PORR_IN049016UV par rapport) et l'accusé de
// réception (MCCI_IN200101UV01). Ce module ne connaît que l'E2B : il écrit
// un rapport et le relit tel quel, sans rien perdre (relire ce qu'il a écrit
// rend le même rapport) ; la traduction depuis et vers un cas SIRI est dans
// e2b-regles.ts.
//
// Rubriques écrites et relues : N.1 et N.2 (lot, messages), C.1 (identifiants,
// dates, type, annulation ou modification), C.2.r (qualification et pays de
// la source, jamais son nom ni ses coordonnées), C.3 (expéditeur), D
// (patient), E.i (effets), G.k (médicaments, posologies, autorisation,
// indication, mesure prise, rôle, imputabilité), H.1 (récit) et H.4
// (commentaires de l'expéditeur). Les autres rubriques d'un fichier reçu
// restent dans le fichier, conservé tel quel avec son empreinte.
//
// Les identifiants d'objets (OID) et les codes des listes de l'ICH sont
// réunis ci-dessous : la conformité au guide d'implémentation s'éprouvera
// sur un fichier d'essai de VigiFlow dès que l'accès sera ouvert.

export const OID = {
  lot: "2.16.840.1.113883.3.989.2.1.3.22",
  expediteurLot: "2.16.840.1.113883.3.989.2.1.3.13",
  destinataireLot: "2.16.840.1.113883.3.989.2.1.3.14",
  message: "2.16.840.1.113883.3.989.2.1.3.1",
  expediteurMessage: "2.16.840.1.113883.3.989.2.1.3.11",
  destinataireMessage: "2.16.840.1.113883.3.989.2.1.3.12",
  rapport: "2.16.840.1.113883.3.989.2.1.3.1",
  mondial: "2.16.840.1.113883.3.989.2.1.3.2",
  autorisation: "2.16.840.1.113883.3.989.2.1.3.4",
  local: "2.16.840.1.113883.3.989.2.1.3.6",
  accuseLot: "2.16.840.1.113883.3.989.2.1.3.24",
  accuseMessage: "2.16.840.1.113883.3.989.2.1.3.25",
  interaction: "2.16.840.1.113883.1.6",
  declencheur: "2.16.840.1.113883.1.18",
  typeLot: "2.16.840.1.113883.3.989.2.1.1.1",
  typeRapport: "2.16.840.1.113883.3.989.2.1.1.2",
  modification: "2.16.840.1.113883.3.989.2.1.1.5",
  qualification: "2.16.840.1.113883.3.989.2.1.1.6",
  typeExpediteur: "2.16.840.1.113883.3.989.2.1.1.7",
  issue: "2.16.840.1.113883.3.989.2.1.1.11",
  role: "2.16.840.1.113883.3.989.2.1.1.13",
  action: "2.16.840.1.113883.3.989.2.1.1.15",
  observation: "2.16.840.1.113883.3.989.2.1.1.19",
  organiseur: "2.16.840.1.113883.3.989.2.1.1.20",
  auteurCommentaire: "2.16.840.1.113883.3.989.2.1.1.21",
  investigationLiee: "2.16.840.1.113883.3.989.2.1.1.22",
  caracteristique: "2.16.840.1.113883.3.989.2.1.1.23",
  meddra: "2.16.840.1.113883.6.163",
  pays: "1.0.3166.1.2.2",
  sexe: "1.0.5218",
} as const;

/** Codes de la liste des observations de l'ICH. */
const OBS = {
  age: "3", poids: "7", commentaire: "10", antecedents: "18", indication: "19", role: "20", reaction: "29", traduction: "30", issue: "27", imputabilite: "39",
} as const;
/** Critères de gravité (E.i.3.2a à f), dans l'ordre de l'ICH E2A. */
export const OBS_GRAVITE: Record<CritereGravite, string> = {
  deces: "34", vie: "21", hospitalisation: "33", incapacite: "35", anomalie_congenitale: "12", medical: "26",
};
const ORG = { antecedents: "1", medicaments: "4" } as const;
const CARACT = { typeRapport: "1", modification: "3", motifModification: "4" } as const;

// ─── Ce que porte un rapport ───────────────────────────────────────────────

/** Une date E2B telle qu'écrite : AAAA, AAAAMM, AAAAMMJJ, éventuellement suivie de l'heure. */
export type DateE2B = string;

export type EffetE2B = {
  id: string;
  /** E.i.1.1a et b : l'effet dit par la source, et sa langue. */
  texte: string | null;
  langue: string | null;
  /** E.i.1.2 : le terme retenu au codage. */
  traduction: string | null;
  /** E.i.2.1a et b : version et code MedDRA. */
  version: string | null;
  meddra: string | null;
  /** E.i.4, E.i.5. */
  debut: DateE2B | null;
  fin: DateE2B | null;
  /** E.i.3.2a à f. */
  gravite: CritereGravite[];
  /** E.i.7. */
  issue: string | null;
  /** E.i.9. */
  pays: string | null;
};

export type PosologieE2B = {
  /** G.k.4.r.8, G.k.4.r.4, G.k.4.r.5, G.k.4.r.10.1, G.k.4.r.7. */
  texte: string | null;
  debut: DateE2B | null;
  fin: DateE2B | null;
  voie: string | null;
  lot: string | null;
};

export type ProduitE2B = {
  id: string;
  /** G.k.1. */
  role: string | null;
  /** G.k.2.2, G.k.2.3.r.1. */
  nom: string | null;
  substances: string[];
  /** G.k.3.1 à 3 : numéro d'autorisation, pays, titulaire. */
  autorisation: string | null;
  paysAutorisation: string | null;
  titulaire: string | null;
  posologies: PosologieE2B[];
  /** G.k.7.r.1. */
  indications: string[];
  /** G.k.8. */
  action: string | null;
};

export type ImputabiliteE2B = {
  produit: string;
  effet: string;
  /** G.k.9.i.2.r.1 à 3. */
  source: string | null;
  methode: string | null;
  resultat: string | null;
};

export type RapportE2B = {
  /** N.2.r.1. */
  message: string;
  /** C.1.1, C.1.8.1. */
  identifiant: string;
  mondial: string | null;
  /** C.1.2. */
  creation: DateE2B | null;
  /** C.1.3. */
  typeRapport: string | null;
  /** C.1.4, C.1.5. */
  premiereReception: DateE2B | null;
  derniereInformation: DateE2B | null;
  /** C.1.11.1 (1 annulation, 2 modification) et C.1.11.2. */
  modification: { code: string; motif: string | null } | null;
  /** C.2.r.4 et C.2.r.3 de la source principale. */
  source: { qualification: string | null; pays: string | null } | null;
  /** C.3.1, C.3.2. */
  expediteur: { type: string | null; organisation: string | null };
  /** D.1, D.5, D.2.1, D.2.2a et b, D.3, D.7.2. */
  patient: {
    nom: string | null;
    sexe: string | null;
    naissance: DateE2B | null;
    age: { valeur: string; unite: string } | null;
    poids: string | null;
    antecedents: string | null;
  };
  effets: EffetE2B[];
  produits: ProduitE2B[];
  imputabilite: ImputabiliteE2B[];
  /** H.1, H.4. */
  recit: string | null;
  commentaire: string | null;
};

export type LotE2B = { lot: string; creation: DateE2B; expediteur: string; destinataire: string; rapports: RapportE2B[] };

export type CodeAccuseLot = "AA" | "AE" | "AR";
export type CodeAccuseRapport = "CA" | "CR";
export type AccuseE2B = {
  /** Identifiant de l'accusé, et le lot qu'il accuse (N.1.2). */
  lot: string;
  cible: string;
  creation: DateE2B;
  expediteur: string;
  destinataire: string;
  /** AA : tout est accepté ; AE : accepté avec des erreurs ; AR : lot refusé. */
  code: CodeAccuseLot;
  detail: string | null;
  rapports: { message: string; identifiant: string | null; local: string | null; code: CodeAccuseRapport; erreur: string | null }[];
};

/** Horodatage E2B (AAAAMMJJHHMMSS+0000). */
export function horodatageE2B(d: Date): string {
  return d.toISOString().replace(/[-:T]/g, "").slice(0, 14) + "+0000";
}

// ─── Écriture ──────────────────────────────────────────────────────────────

const XSI = "xsi:type";
const ident = (extension: string | null, root: string) => (extension ? el("id", { extension, root }) : null);
const appareil = (role: "receiver" | "sender", extension: string, root: string) =>
  el(role, { typeCode: role === "receiver" ? "RCV" : "SND" }, el("device", { classCode: "DEV", determinerCode: "INSTANCE" }, el("id", { extension, root })));
const codeObs = (code: string) => el("code", { code, codeSystem: OID.observation });
const observation = (code: string, ...reste: (Element | null)[]) => el("observation", { classCode: "OBS", moodCode: "EVN" }, codeObs(code), ...reste);
const texteVal = (t: string | null) => (t === null ? null : el("value", { [XSI]: "ED" }, t));
const quand = (t: DateE2B | null) => (t ? { value: t } : { nullFlavor: "UNK" });
const intervalle = (debut: DateE2B | null, fin: DateE2B | null, type: string) =>
  debut || fin ? el("effectiveTime", { [XSI]: type }, debut ? el("low", { value: debut }) : null, fin ? el("high", { value: fin }) : null) : null;
const paysCode = (p: string | null, nom = "code") => (p ? el(nom, { code: p, codeSystem: OID.pays }) : null);

function ecrireEffet(e: EffetE2B): Element {
  return el(
    "subjectOf2",
    { typeCode: "SBJ" },
    el(
      "observation",
      { classCode: "OBS", moodCode: "EVN" },
      el("id", { root: e.id }),
      codeObs(OBS.reaction),
      intervalle(e.debut, e.fin, "IVL_TS"),
      el(
        "value",
        e.meddra ? { [XSI]: "CE", code: e.meddra, codeSystem: OID.meddra, codeSystemVersion: e.version } : { [XSI]: "CE", nullFlavor: "NI", codeSystemVersion: e.version },
        e.texte === null ? null : el("originalText", { language: e.langue }, e.texte),
      ),
      e.pays
        ? el("location", { typeCode: "LOC" }, el("locatedEntity", { classCode: "LOCE" }, el("locatedPlace", { classCode: "COUNTRY", determinerCode: "INSTANCE" }, paysCode(e.pays))))
        : null,
      e.traduction === null ? null : el("outboundRelationship2", { typeCode: "PERT" }, observation(OBS.traduction, texteVal(e.traduction))),
      CRITERES_GRAVITE.map((k) =>
        el("outboundRelationship2", { typeCode: "PERT" }, observation(OBS_GRAVITE[k], el("value", e.gravite.includes(k) ? { [XSI]: "BL", value: "true" } : { [XSI]: "BL", nullFlavor: "NI" }))),
      ),
      e.issue === null ? null : el("outboundRelationship2", { typeCode: "PERT" }, observation(OBS.issue, el("value", { [XSI]: "CE", code: e.issue, codeSystem: OID.issue }))),
    ),
  );
}

function ecrireProduit(p: ProduitE2B): Element {
  const autorisation =
    p.autorisation || p.titulaire || p.paysAutorisation
      ? el(
          "asManufacturedProduct",
          { classCode: "MANU" },
          el(
            "subjectOf",
            { typeCode: "SBJ" },
            el(
              "approval",
              { classCode: "CNTRCT", moodCode: "EVN" },
              ident(p.autorisation, OID.autorisation),
              p.titulaire
                ? el("holder", { typeCode: "HLD" }, el("role", { classCode: "HLD" }, el("playingOrganization", { classCode: "ORG", determinerCode: "INSTANCE" }, el("name", {}, p.titulaire))))
                : null,
              p.paysAutorisation
                ? el("author", { typeCode: "AUT" }, el("territorialAuthority", { classCode: "TERR" }, el("territory", { classCode: "NAT", determinerCode: "INSTANCE" }, paysCode(p.paysAutorisation))))
                : null,
            ),
          ),
        )
      : null;
  return el(
    "component",
    { typeCode: "COMP" },
    el(
      "substanceAdministration",
      { classCode: "SBADM", moodCode: "EVN" },
      el("id", { root: p.id }),
      el(
        "consumable",
        { typeCode: "CSM" },
        el(
          "instanceOfKind",
          { classCode: "INST" },
          el(
            "kindOfProduct",
            { classCode: "MMAT", determinerCode: "KIND" },
            p.nom === null ? el("name", { nullFlavor: "UNK" }) : el("name", {}, p.nom),
            autorisation,
            p.substances.map((s) =>
              el("ingredient", { classCode: "ACTI" }, el("ingredientSubstance", { classCode: "MMAT", determinerCode: "KIND" }, el("name", {}, s))),
            ),
          ),
        ),
      ),
      p.posologies.map((x) =>
        el(
          "outboundRelationship2",
          { typeCode: "COMP" },
          el(
            "substanceAdministration",
            { classCode: "SBADM", moodCode: "EVN" },
            x.texte === null ? null : el("text", {}, x.texte),
            x.debut || x.fin
              ? el("effectiveTime", { [XSI]: "SXPR_TS" }, el("comp", { [XSI]: "IVL_TS", operator: "A" }, x.debut ? el("low", { value: x.debut }) : null, x.fin ? el("high", { value: x.fin }) : null))
              : null,
            x.voie === null ? null : el("routeCode", {}, el("originalText", {}, x.voie)),
            x.lot === null
              ? null
              : el(
                  "consumable",
                  { typeCode: "CSM" },
                  el(
                    "instanceOfKind",
                    { classCode: "INST" },
                    el("productInstanceInstance", { classCode: "MMAT", determinerCode: "INSTANCE" }, el("lotNumberText", {}, x.lot)),
                    el("kindOfProduct", { classCode: "MMAT", determinerCode: "KIND" }),
                  ),
                ),
          ),
        ),
      ),
      p.indications.map((t) =>
        el("inboundRelationship", { typeCode: "RSON" }, observation(OBS.indication, el("value", { [XSI]: "CE" }, el("originalText", {}, t)))),
      ),
      p.action === null ? null : el("inboundRelationship", { typeCode: "CAUS" }, el("act", { classCode: "ACT", moodCode: "EVN" }, el("code", { code: p.action, codeSystem: OID.action }))),
    ),
  );
}

const reference = (nom: "productUseReference" | "adverseEffectReference", id: string) =>
  el(nom, { classCode: nom === "productUseReference" ? "SBADM" : "OBS", moodCode: "EVN" }, el("id", { root: id }));

function ecrireRapport(r: RapportE2B, l: LotE2B): Element {
  const pt = r.patient;
  const caracteristique = (code: string, valeur: Element) =>
    el("subjectOf2", { typeCode: "SUBJ" }, el("investigationCharacteristic", { classCode: "OBS", moodCode: "EVN" }, el("code", { code, codeSystem: OID.caracteristique }), valeur));
  const investigation = el(
    "investigationEvent",
    { classCode: "INVSTG", moodCode: "EVN" },
    el("id", { extension: r.identifiant, root: OID.rapport }),
    ident(r.mondial, OID.mondial),
    el("code", { code: "PAT_ADV_EVNT", codeSystem: "2.16.840.1.113883.5.4" }),
    r.recit === null ? null : el("text", {}, r.recit),
    el("statusCode", { code: "active" }),
    el("effectiveTime", {}, el("low", quand(r.premiereReception))),
    el("availabilityTime", quand(r.derniereInformation)),
    el(
      "component",
      { typeCode: "COMP" },
      el(
        "adverseEventAssessment",
        { classCode: "INVSTG", moodCode: "EVN" },
        el(
          "subject1",
          { typeCode: "SBJ" },
          el(
            "primaryRole",
            { classCode: "INVSBJ" },
            el(
              "player1",
              { classCode: "PSN", determinerCode: "INSTANCE" },
              pt.nom === null ? el("name", { nullFlavor: "UNK" }) : el("name", {}, pt.nom),
              pt.sexe === null ? el("administrativeGenderCode", { nullFlavor: "UNK" }) : el("administrativeGenderCode", { code: pt.sexe, codeSystem: OID.sexe }),
              pt.naissance === null ? null : el("birthTime", { value: pt.naissance }),
            ),
            pt.age === null ? null : el("subjectOf2", { typeCode: "SBJ" }, observation(OBS.age, el("value", { [XSI]: "PQ", value: pt.age.valeur, unit: pt.age.unite }))),
            pt.poids === null ? null : el("subjectOf2", { typeCode: "SBJ" }, observation(OBS.poids, el("value", { [XSI]: "PQ", value: pt.poids, unit: "kg" }))),
            pt.antecedents === null
              ? null
              : el(
                  "subjectOf2",
                  { typeCode: "SBJ" },
                  el(
                    "organizer",
                    { classCode: "CATEGORY", moodCode: "EVN" },
                    el("code", { code: ORG.antecedents, codeSystem: OID.organiseur }),
                    el("component", { typeCode: "COMP" }, observation(OBS.antecedents, texteVal(pt.antecedents))),
                  ),
                ),
            r.effets.map(ecrireEffet),
            r.produits.length
              ? el(
                  "subjectOf2",
                  { typeCode: "SBJ" },
                  el("organizer", { classCode: "CATEGORY", moodCode: "EVN" }, el("code", { code: ORG.medicaments, codeSystem: OID.organiseur }), r.produits.map(ecrireProduit)),
                )
              : null,
          ),
        ),
        r.produits
          .filter((p) => p.role !== null)
          .map((p) =>
            el(
              "component",
              { typeCode: "COMP" },
              el(
                "causalityAssessment",
                { classCode: "OBS", moodCode: "EVN" },
                codeObs(OBS.role),
                el("value", { [XSI]: "CE", code: p.role, codeSystem: OID.role }),
                el("subject2", { typeCode: "SUBJ" }, reference("productUseReference", p.id)),
              ),
            ),
          ),
        r.imputabilite.map((x) =>
          el(
            "component",
            { typeCode: "COMP" },
            el(
              "causalityAssessment",
              { classCode: "OBS", moodCode: "EVN" },
              codeObs(OBS.imputabilite),
              x.resultat === null ? null : el("value", { [XSI]: "ST" }, x.resultat),
              x.methode === null ? null : el("methodCode", {}, el("originalText", {}, x.methode)),
              x.source === null ? null : el("author", { typeCode: "AUT" }, el("assignedEntity", { classCode: "ASSIGNED" }, el("code", {}, el("originalText", {}, x.source)))),
              el("subject1", { typeCode: "SUBJ" }, reference("adverseEffectReference", x.effet)),
              el("subject2", { typeCode: "SUBJ" }, reference("productUseReference", x.produit)),
            ),
          ),
        ),
        r.commentaire === null
          ? null
          : el(
              "component1",
              { typeCode: "COMP" },
              el(
                "observationEvent",
                { classCode: "OBS", moodCode: "EVN" },
                codeObs(OBS.commentaire),
                texteVal(r.commentaire),
                el("author", { typeCode: "AUT" }, el("assignedEntity", { classCode: "ASSIGNED" }, el("code", { code: "1", codeSystem: OID.auteurCommentaire }))),
              ),
            ),
      ),
    ),
    r.source
      ? el(
          "outboundRelationship",
          { typeCode: "SPRT" },
          el("priorityNumber", { value: "1" }),
          el(
            "relatedInvestigation",
            { classCode: "INVSTG", moodCode: "EVN" },
            el("code", { code: "2", codeSystem: OID.investigationLiee }),
            el(
              "subjectOf2",
              { typeCode: "SUBJ" },
              el(
                "controlActEvent",
                { classCode: "CACT", moodCode: "EVN" },
                el(
                  "author",
                  { typeCode: "AUT" },
                  el(
                    "assignedEntity",
                    { classCode: "ASSIGNED" },
                    r.source.qualification === null ? el("code", { nullFlavor: "UNK" }) : el("code", { code: r.source.qualification, codeSystem: OID.qualification }),
                    r.source.pays
                      ? el("asLocatedEntity", { classCode: "LOCE" }, el("location", { classCode: "COUNTRY", determinerCode: "INSTANCE" }, paysCode(r.source.pays)))
                      : null,
                  ),
                ),
              ),
            ),
          ),
        )
      : null,
    el(
      "subjectOf1",
      { typeCode: "SUBJ" },
      el(
        "controlActEvent",
        { classCode: "CACT", moodCode: "EVN" },
        el(
          "author",
          { typeCode: "AUT" },
          el(
            "assignedEntity",
            { classCode: "ASSIGNED" },
            r.expediteur.type === null ? el("code", { nullFlavor: "UNK" }) : el("code", { code: r.expediteur.type, codeSystem: OID.typeExpediteur }),
            r.expediteur.organisation === null
              ? null
              : el("representedOrganization", { classCode: "ORG", determinerCode: "INSTANCE" }, el("name", {}, r.expediteur.organisation)),
          ),
        ),
      ),
    ),
    r.typeRapport === null ? null : caracteristique(CARACT.typeRapport, el("value", { [XSI]: "CE", code: r.typeRapport, codeSystem: OID.typeRapport })),
    r.modification ? caracteristique(CARACT.modification, el("value", { [XSI]: "CE", code: r.modification.code, codeSystem: OID.modification })) : null,
    r.modification?.motif ? caracteristique(CARACT.motifModification, el("value", { [XSI]: "CE" }, el("originalText", {}, r.modification.motif))) : null,
  );
  return el(
    "PORR_IN049016UV",
    {},
    el("id", { extension: r.message, root: OID.message }),
    el("creationTime", { value: l.creation }),
    el("interactionId", { extension: "PORR_IN049016UV", root: OID.interaction }),
    el("processingCode", { code: "P" }),
    el("processingModeCode", { code: "T" }),
    el("acceptAckCode", { code: "AL" }),
    appareil("receiver", l.destinataire, OID.destinataireMessage),
    appareil("sender", l.expediteur, OID.expediteurMessage),
    el(
      "controlActProcess",
      { classCode: "CACT", moodCode: "EVN" },
      el("code", { code: "PORR_TE049016UV", codeSystem: OID.declencheur }),
      el("effectiveTime", quand(r.creation)),
      el("subject", { typeCode: "SUBJ" }, investigation),
    ),
  );
}

const RACINE = { ITSVersion: "XML_1.0", xmlns: "urn:hl7-org:v3", "xmlns:xsi": "http://www.w3.org/2001/XMLSchema-instance" };

/** Le fichier d'un lot de rapports de cas. */
export function ecrireLot(l: LotE2B): string {
  return ecrireXml(
    el(
      "MCCI_IN200100UV01",
      RACINE,
      el("id", { extension: l.lot, root: OID.lot }),
      el("creationTime", { value: l.creation }),
      el("responseModeCode", { code: "D" }),
      el("interactionId", { extension: "MCCI_IN200100UV01", root: OID.interaction }),
      el("name", { code: "1", codeSystem: OID.typeLot }),
      l.rapports.map((r) => ecrireRapport(r, l)),
      appareil("receiver", l.destinataire, OID.destinataireLot),
      appareil("sender", l.expediteur, OID.expediteurLot),
    ),
  );
}

/** Le fichier d'un accusé de réception. */
export function ecrireAccuse(a: AccuseE2B): string {
  return ecrireXml(
    el(
      "MCCI_IN200101UV01",
      RACINE,
      el("id", { extension: a.lot, root: OID.accuseLot }),
      el("creationTime", { value: a.creation }),
      el("responseModeCode", { code: "D" }),
      el("interactionId", { extension: "MCCI_IN200101UV01", root: OID.interaction }),
      a.rapports.map((r, i) =>
        el(
          "MCCI_IN000002UV01",
          {},
          el("id", { extension: `${a.lot}-${i + 1}`, root: OID.accuseMessage }),
          el("creationTime", { value: a.creation }),
          el("interactionId", { extension: "MCCI_IN000002UV01", root: OID.interaction }),
          el("processingCode", { code: "P" }),
          el("processingModeCode", { code: "T" }),
          el("acceptAckCode", { code: "NE" }),
          appareil("receiver", a.destinataire, OID.destinataireMessage),
          appareil("sender", a.expediteur, OID.expediteurMessage),
          el(
            "acknowledgement",
            { typeCode: r.code },
            el("targetMessage", {}, el("id", { extension: r.message, root: OID.message })),
            r.erreur === null ? null : el("acknowledgementDetail", { typeCode: "E" }, el("text", {}, r.erreur)),
          ),
          r.identifiant || r.local
            ? el(
                "controlActProcess",
                { classCode: "CACT", moodCode: "EVN" },
                el("subject", { typeCode: "SUBJ" }, el("investigationEvent", { classCode: "INVSTG", moodCode: "EVN" }, ident(r.identifiant, OID.rapport), ident(r.local, OID.local))),
              )
            : null,
        ),
      ),
      appareil("receiver", a.destinataire, OID.destinataireLot),
      appareil("sender", a.expediteur, OID.expediteurLot),
      el(
        "acknowledgement",
        { typeCode: a.code },
        el("targetBatch", {}, el("id", { extension: a.cible, root: OID.lot })),
        a.detail === null ? null : el("acknowledgementDetail", {}, el("text", {}, a.detail)),
      ),
    ),
  );
}

// ─── Lecture ───────────────────────────────────────────────────────────────

export type NatureFichier = "lot" | "accuse";
export function natureDuFichier(racine: Noeud): NatureFichier | null {
  if (racine.nom === "MCCI_IN200100UV01") return "lot";
  if (racine.nom === "MCCI_IN200101UV01") return "accuse";
  return null;
}

const idDe = (n: Noeud | null, root: string): string | null => {
  const x = enfants(n, "id").find((i) => i.attributs.root === root && !nul(i));
  return x?.attributs.extension?.trim() || null;
};
const appareilDe = (n: Noeud | null, role: "receiver" | "sender") => attribut(chemin(n, `${role}/device/id`), "extension");
const codeDe = (n: Noeud | null) => attribut(enfant(n, "code"), "code");
const valeurDe = (n: Noeud | null) => enfant(n, "value");
const tsDe = (n: Noeud | null) => attribut(n, "value");
const observations = (n: Noeud | null, nom: string, code: string) => chemins(n, nom).filter((o) => codeDe(o) === code);

function lireEffet(o: Noeud): EffetE2B {
  const v = valeurDe(o);
  const rel = chemins(o, "outboundRelationship2/observation");
  const relVal = (code: string) => valeurDe(rel.find((x) => codeDe(x) === code) ?? null);
  const t = enfant(o, "effectiveTime");
  return {
    id: attribut(enfant(o, "id"), "root") ?? "",
    texte: texteDe(enfant(v, "originalText")),
    langue: enfant(v, "originalText")?.attributs.language ?? null,
    traduction: texteDe(relVal(OBS.traduction)),
    version: v?.attributs.codeSystemVersion ?? null,
    meddra: attribut(v, "code"),
    debut: tsDe(enfant(t, "low")),
    fin: tsDe(enfant(t, "high")),
    gravite: CRITERES_GRAVITE.filter((k) => attribut(relVal(OBS_GRAVITE[k]), "value") === "true"),
    issue: attribut(relVal(OBS.issue), "code"),
    pays: attribut(chemin(o, "location/locatedEntity/locatedPlace/code"), "code"),
  };
}

function lirePosologie(s: Noeud): PosologieE2B {
  const t = enfant(s, "effectiveTime");
  const intervalleLu = enfant(t, "comp") ?? t;
  return {
    texte: texteDe(enfant(s, "text")),
    debut: tsDe(enfant(intervalleLu, "low")),
    fin: tsDe(enfant(intervalleLu, "high")),
    voie: texteDe(chemin(s, "routeCode/originalText")),
    lot: texteDe(chemin(s, "consumable/instanceOfKind/productInstanceInstance/lotNumberText")),
  };
}

function lireProduit(s: Noeud): Omit<ProduitE2B, "role"> {
  const k = chemin(s, "consumable/instanceOfKind/kindOfProduct");
  const ap = chemin(k, "asManufacturedProduct/subjectOf/approval");
  return {
    id: attribut(enfant(s, "id"), "root") ?? "",
    nom: texteDe(enfant(k, "name")),
    substances: chemins(k, "ingredient/ingredientSubstance/name").map(texteDe).filter((x): x is string => x !== null),
    autorisation: idDe(ap, OID.autorisation),
    paysAutorisation: attribut(chemin(ap, "author/territorialAuthority/territory/code"), "code"),
    titulaire: texteDe(chemin(ap, "holder/role/playingOrganization/name")),
    posologies: chemins(s, "outboundRelationship2/substanceAdministration").map(lirePosologie),
    indications: chemins(s, "inboundRelationship")
      .filter((r) => r.attributs.typeCode === "RSON")
      .map((r) => enfant(r, "observation"))
      .filter((o) => codeDe(o) === OBS.indication)
      .map((o) => texteDe(chemin(o, "value/originalText")))
      .filter((x): x is string => x !== null),
    action: attribut(chemin(chemins(s, "inboundRelationship").find((r) => r.attributs.typeCode === "CAUS") ?? null, "act/code"), "code"),
  };
}

function lireRapport(m: Noeud): RapportE2B {
  const message = idDe(m, OID.message);
  const ie = chemin(m, "controlActProcess/subject/investigationEvent");
  const identifiant = idDe(ie, OID.rapport);
  if (!message) throw new XmlIllisible("Message sans identifiant (N.2.r.1).");
  if (!ie) throw new XmlIllisible("Message sans rapport de cas.");
  if (!identifiant) throw new XmlIllisible("Rapport sans identifiant (C.1.1).");
  const aea = chemin(ie, "component/adverseEventAssessment");
  const pr = chemin(aea, "subject1/primaryRole");
  const pl = enfant(pr, "player1");
  const age = valeurDe(observations(pr, "subjectOf2/observation", OBS.age)[0] ?? null);
  const poids = valeurDe(observations(pr, "subjectOf2/observation", OBS.poids)[0] ?? null);
  const organiseurs = chemins(pr, "subjectOf2/organizer");
  const organiseur = (code: string) => organiseurs.filter((o) => codeDe(o) === code);
  const antecedents = organiseur(ORG.antecedents).flatMap((o) => observations(o, "component/observation", OBS.antecedents));
  const evaluations = chemins(aea, "component/causalityAssessment");
  const roles = new Map(
    evaluations.filter((c) => codeDe(c) === OBS.role).map((c) => [attribut(chemin(c, "subject2/productUseReference/id"), "root"), attribut(valeurDe(c), "code")]),
  );
  const source = chemins(ie, "outboundRelationship")
    .map((o) => ({ o, r: enfant(o, "relatedInvestigation") }))
    .filter((x) => codeDe(x.r) === "2")
    .sort((a, b) => Number(attribut(enfant(a.o, "priorityNumber"), "value") ?? 9) - Number(attribut(enfant(b.o, "priorityNumber"), "value") ?? 9))[0];
  const auteurSource = chemin(source?.r ?? null, "subjectOf2/controlActEvent/author/assignedEntity");
  const expediteur = chemin(ie, "subjectOf1/controlActEvent/author/assignedEntity");
  const caract = chemins(ie, "subjectOf2/investigationCharacteristic");
  const caractVal = (code: string) => valeurDe(caract.find((c) => codeDe(c) === code) ?? null);
  const modification = attribut(caractVal(CARACT.modification), "code");
  const commentaire = chemins(aea, "component1/observationEvent").find((o) => codeDe(o) === OBS.commentaire);
  return {
    message,
    identifiant,
    mondial: idDe(ie, OID.mondial),
    creation: tsDe(chemin(m, "controlActProcess/effectiveTime")),
    typeRapport: attribut(caractVal(CARACT.typeRapport), "code"),
    premiereReception: tsDe(chemin(ie, "effectiveTime/low")),
    derniereInformation: tsDe(enfant(ie, "availabilityTime")),
    modification: modification ? { code: modification, motif: texteDe(enfant(caractVal(CARACT.motifModification), "originalText")) } : null,
    source: source ? { qualification: attribut(enfant(auteurSource, "code"), "code"), pays: attribut(chemin(auteurSource, "asLocatedEntity/location/code"), "code") } : null,
    expediteur: { type: attribut(enfant(expediteur, "code"), "code"), organisation: texteDe(chemin(expediteur, "representedOrganization/name")) },
    patient: {
      nom: texteDe(enfant(pl, "name")),
      sexe: attribut(enfant(pl, "administrativeGenderCode"), "code"),
      naissance: tsDe(enfant(pl, "birthTime")),
      age: attribut(age, "value") ? { valeur: attribut(age, "value")!, unite: attribut(age, "unit") ?? "" } : null,
      poids: attribut(poids, "value"),
      antecedents: antecedents.length ? antecedents.map((o) => texteDe(valeurDe(o)) ?? "").join("\n") : null,
    },
    effets: observations(pr, "subjectOf2/observation", OBS.reaction).map(lireEffet),
    produits: organiseur(ORG.medicaments)
      .flatMap((o) => chemins(o, "component/substanceAdministration"))
      .map((s) => {
        const p = lireProduit(s);
        return { ...p, role: roles.get(p.id) ?? null };
      }),
    imputabilite: evaluations
      .filter((c) => codeDe(c) === OBS.imputabilite)
      .map((c) => ({
        produit: attribut(chemin(c, "subject2/productUseReference/id"), "root") ?? "",
        effet: attribut(chemin(c, "subject1/adverseEffectReference/id"), "root") ?? "",
        source: texteDe(chemin(c, "author/assignedEntity/code/originalText")),
        methode: texteDe(chemin(c, "methodCode/originalText")),
        resultat: texteDe(valeurDe(c)),
      })),
    recit: texteDe(enfant(ie, "text")),
    commentaire: texteDe(valeurDe(commentaire ?? null)),
  };
}

export type RapportLu = { ok: true; rapport: RapportE2B } | { ok: false; message: string | null; identifiant: string | null; erreur: string };
export type LotLu = Omit<LotE2B, "rapports"> & { rapports: RapportLu[] };

/** Lit un lot : chaque rapport lu, ou la raison pour laquelle il ne se lit pas. Lève XmlIllisible si le lot lui-même ne se lit pas. */
export function lireLot(racine: Noeud): LotLu {
  if (natureDuFichier(racine) !== "lot") throw new XmlIllisible("Ce fichier n'est pas un lot de rapports de cas E2B(R3) (MCCI_IN200100UV01).");
  const lot = idDe(racine, OID.lot);
  if (!lot) throw new XmlIllisible("Lot sans identifiant (N.1.2).");
  const messages = enfants(racine, "PORR_IN049016UV");
  if (!messages.length) throw new XmlIllisible("Lot sans rapport de cas.");
  return {
    lot,
    creation: tsDe(enfant(racine, "creationTime")) ?? "",
    expediteur: appareilDe(racine, "sender") ?? "",
    destinataire: appareilDe(racine, "receiver") ?? "",
    rapports: messages.map((m): RapportLu => {
      try {
        return { ok: true, rapport: lireRapport(m) };
      } catch (e) {
        if (!(e instanceof XmlIllisible)) throw e;
        return {
          ok: false,
          message: idDe(m, OID.message),
          identifiant: idDe(chemin(m, "controlActProcess/subject/investigationEvent"), OID.rapport),
          erreur: e.message,
        };
      }
    }),
  };
}

const CODES_LOT: readonly string[] = ["AA", "AE", "AR"];
const CODES_RAPPORT: readonly string[] = ["CA", "CR"];

/** Lit un accusé de réception. */
export function lireAccuse(racine: Noeud): AccuseE2B {
  if (natureDuFichier(racine) !== "accuse") throw new XmlIllisible("Ce fichier n'est pas un accusé de réception E2B(R3) (MCCI_IN200101UV01).");
  const ack = enfant(racine, "acknowledgement");
  const code = ack?.attributs.typeCode ?? "";
  if (!CODES_LOT.includes(code)) throw new XmlIllisible("Accusé sans code de réception (AA, AE ou AR).");
  const cible = idDe(enfant(ack, "targetBatch"), OID.lot) ?? attribut(chemin(ack, "targetBatch/id"), "extension");
  if (!cible) throw new XmlIllisible("Accusé sans le numéro du lot accusé (N.1.2).");
  return {
    lot: idDe(racine, OID.accuseLot) ?? attribut(enfant(racine, "id"), "extension") ?? "",
    cible,
    creation: tsDe(enfant(racine, "creationTime")) ?? "",
    expediteur: appareilDe(racine, "sender") ?? "",
    destinataire: appareilDe(racine, "receiver") ?? "",
    code: code as CodeAccuseLot,
    detail: texteDe(chemin(ack, "acknowledgementDetail/text")),
    rapports: enfants(racine, "MCCI_IN000002UV01").map((m) => {
      const a = enfant(m, "acknowledgement");
      const c = a?.attributs.typeCode ?? "";
      if (!CODES_RAPPORT.includes(c)) throw new XmlIllisible("Accusé d'un rapport sans code (CA ou CR).");
      const message = attribut(chemin(a, "targetMessage/id"), "extension");
      if (!message) throw new XmlIllisible("Accusé d'un rapport sans le message accusé (N.2.r.1).");
      const ie = chemin(m, "controlActProcess/subject/investigationEvent");
      return {
        message,
        identifiant: idDe(ie, OID.rapport),
        local: idDe(ie, OID.local),
        code: c as CodeAccuseRapport,
        erreur: chemins(a, "acknowledgementDetail/text").map(texteDe).filter((x): x is string => x !== null).join(" ; ") || null,
      };
    }),
  };
}
