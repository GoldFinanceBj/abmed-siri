# Exigences de SIRI ABMed

Matrice de traçabilité des exigences, du cahier des charges au code. Elle est
produite par `outils/exigences.py` à partir des sources ci-dessous, et vit dans
`docs/exigences/` :

| Fichier | Contenu |
|---|---|
| `matrice.csv` | une exigence par ligne : identifiant, source, niveau, fonction, texte, lot, écrans et profils, statut |
| `acteurs.csv` | toute personne ou organisation qui intervient dans une procédure, avec son profil d'accès |
| `profils.csv` | les onze profils d'accès : comment on se connecte, ce qu'on voit |

Le statut d'une exigence avance ainsi : *à maquetter* → *maquettée* (écran
validé) → *développée* (PR fusionnée) → *recettée* (test rejouable qui la
vérifie) → *en service*.

## Sources

| Préfixe | Source |
|---|---|
| `TEC` `REF` `PAR` `TRA` `INS` `HOM` `SEC` `DON` `ERG` `EXP` | Cahier des charges détaillé (livrable 3 de la phase 1), O = obligatoire, S = souhaitée |
| `VIG` | DAJ_M003 (OS2) et offre technique : les vigilances, hors du livrable 3 mais dans le marché |
| `LIC` `SUR` `LAB` `ESS` `LOT` `NRS` `FON` | Six autres fonctions GBT, demandées par l'utilisateur le 08/12/2026 (lots ultérieurs) |
| `OF` | Engagements de l'offre technique A M Conseil |
| `GBT` `STR` | Sous-indicateurs GBT visés et stratégie de transformation (livrable 4) |
| `ACC` | Accès de tous les intervenants (utilisateur, 08/12/2026) et couloirs des cartographies |
| `EX-RS` `EX-RI` | Cartographies ABMed : homologation (HO-PC-0001 à 0012) et inspection (IP-PC-0001, IP-POS-0001 à 0011) — attentes par procédure (`P`), par étape (`E`), règles (`R`), objets de données (`O`) |
| `ARB` | Points à trancher avec l'ABMed ; paramétrables en attendant, jamais tranchés par défaut dans le code |

## Principe d'accès

**Toute personne qui intervient, de près ou de loin, dans une procédure a son
accès à SIRI.** Chaque couloir de chaque logigramme cartographié reçoit un
profil et ses écrans ; un couloir sans profil fait échouer la production de la
matrice. Chacun ne voit que ce qui le concerne, et ce contrôle se fait sur le
serveur.

| Profil | Qui | Accès |
|---|---|---|
| Agent | Collaborateurs, chefs de service, chargé du suivi, inspecteurs, DAF, secrétariats, autres directions (DIRP, DLVS, DDN) | Compte de l'ABMed, rôles par direction, suppléances |
| Signataire | DHE, directeur général, directeur des inspections, délégataires | Parapheur, double facteur, délégation datée |
| Membre d'instance | Comité d'experts, CNHPS, commission tarifaire, CTVPS, comité MAPI, comité d'éthique | Séances où il est convoqué, déclaration d'intérêts par séance, avis, PV ; fin de mandat = fin d'accès |
| Expert externe ou observateur | Experts sous contrat, observateurs d'inspection | Dossiers ou missions affectés, du début de l'affectation au rendu |
| Organisme partenaire | ANCQ, Direction du commerce intérieur, douanes, ordre, tribunal et police, conseil de surveillance | Demandes qui lui sont adressées, réponses et pièces ; ou API |
| Usager professionnel | Titulaires, laboratoires, agences de promotion (par mandat), établissements inspectés, importateurs, promoteurs d'essais | Compte d'organisation à plusieurs utilisateurs |
| Déclarant | Professionnels de santé, patients, tout signalant | Formulaire sans compte, numéro de suivi |
| Intervenant de terrain | Représentants de l'établissement, officier de police judiciaire | Signature sur la tablette de l'inspecteur, copie du PV |
| Public | Tous | Répertoires publiés, sans compte |
| Tutelle et suivi | Ministère, comité ad hoc, bailleur | Tableaux agrégés en lecture |
| Administration | DDN de l'ABMed (A M Conseil pendant le marché) | Paramétrage, comptes, journal |

## État au 08/12/2026

396 exigences, 38 acteurs. Cartographies intégrées : homologation et
inspection de l'ABMed. À venir : vigilances de l'ABMed (à cartographier), six
autres fonctions. Le cahier des charges (livrable 3 de la phase 1) est la
source principale ; la feuille de route (livrable 2) serait un complément.
