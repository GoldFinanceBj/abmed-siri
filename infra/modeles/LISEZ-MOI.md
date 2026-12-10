# Modèles de documents d'exemple

Modèles **fictifs**, pour le développement et la recette : ils montrent la
mise en forme et les champs disponibles (`modules/documents/gabarit.ts`,
`CHAMPS`). Les modèles réels sont ceux de l'agence, saisis dans Paramétrage →
Modèles ; ceux-ci ne vont jamais en production.

Publier un modèle (nouvelle version s'il existe déjà) :

```bash
pnpm modele:publier -- --pays bj --code decision_amm --fonction rs --libelle "Décision d'AMM" --fichier infra/modeles/decision_amm.html
```

`--interne` réserve le document à l'agence (le demandeur ne le voit pas).

## Suites d'une inspection

SIRI attend ces cinq codes (fonction `ri`) pour les suites d'un rapport
approuvé (`modules/inspection/suites-regles.ts`, `MODELES_SUITES`) ; s'il en
manque un, le geste qui en a besoin est refusé avec un renvoi vers
Paramétrage → Modèles.

| Code | Libellé proposé | Fichier |
|---|---|---|
| `inspection_rapport` | Rapport d'inspection | `inspection_rapport.html` |
| `inspection_transmission` | Lettre de transmission du rapport | `inspection_transmission.html` |
| `inspection_relance` | Relance — plan d'actions attendu | `inspection_relance.html` |
| `inspection_complement` | Demande d'information complémentaire | `inspection_complement.html` |
| `inspection_cloture` | Lettre de clôture de l'inspection | `inspection_cloture.html` |

```bash
for m in "rapport:Rapport d'inspection" "transmission:Lettre de transmission du rapport" \
         "relance:Relance — plan d'actions attendu" "complement:Demande d'information complémentaire" \
         "cloture:Lettre de clôture de l'inspection"; do
  pnpm modele:publier -- --pays bj --code "inspection_${m%%:*}" --fonction ri --libelle "${m#*:}" --fichier "infra/modeles/inspection_${m%%:*}.html"
done
```

## Décisions et suites d'une inspection close

Trois codes de plus (fonction `ri`, `modules/inspection/decisions-regles.ts`,
`MODELES_DECISIONS`) : le certificat de conformité, la décision du directeur
général et la lettre de transmission d'une suite à un acteur extérieur
(procureur, ordre professionnel).

| Code | Libellé proposé | Fichier |
|---|---|---|
| `inspection_certificat` | Certificat de conformité | `inspection_certificat.html` |
| `inspection_decision` | Décision du directeur général | `inspection_decision.html` |
| `inspection_saisine` | Transmission d'une suite (procureur, ordre) | `inspection_saisine.html` |

```bash
for m in "certificat:Certificat de conformité" "decision:Décision du directeur général" \
         "saisine:Transmission d'une suite (procureur, ordre)"; do
  pnpm modele:publier -- --pays bj --code "inspection_${m%%:*}" --fonction ri --libelle "${m#*:}" --fichier "infra/modeles/inspection_${m%%:*}.html"
done
```

## Mesures conservatoires prises sur site

Un code de plus (fonction `ri`, `modules/inspection/mesures.ts`, `MODELE_PV`) :
le procès-verbal d'une mesure conservatoire (mise en quarantaine, arrêt
d'activité, apposition de scellés), signé sur la tablette et produit en PDF
à la synchronisation. S'il manque, la mesure s'inscrit quand même ; le PDF
se produit ensuite depuis Décisions et suites (« Produire le PDF du
procès-verbal »).

| Code | Libellé proposé | Fichier |
|---|---|---|
| `inspection_pv` | Procès-verbal de mesure conservatoire | `inspection_pv.html` |

```bash
pnpm modele:publier -- --pays bj --code inspection_pv --fonction ri --libelle "Procès-verbal de mesure conservatoire" --fichier infra/modeles/inspection_pv.html
```

## Ordre de mission

Un code de plus (fonction `ri`, `modules/inspection/ordre-mission.ts`,
`MODELE_ORDRE`) : l'ordre de mission d'une inspection validée, généré par
l'équipe qui prépare la mission et signé par le directeur général au
parapheur. Sans lui, la génération est refusée avec un message clair.

| Code | Libellé proposé | Fichier |
|---|---|---|
| `inspection_ordre_mission` | Ordre de mission | `inspection_ordre_mission.html` |

```bash
pnpm modele:publier -- --pays bj --code inspection_ordre_mission --fonction ri --libelle "Ordre de mission" --fichier infra/modeles/inspection_ordre_mission.html
```

## Actes de l'homologation

Sept codes (fonction `rs`, `modules/homologation/actes-regles.ts`,
`MODELES_ACTES`) : l'acte qui conclut une demande accordée ou une mesure sur
une AMM, préparé depuis le dossier à l'étape d'édition, signé au parapheur,
puis notifié et publié. Les champs `acte.*` sont remplis par SIRI (numéro
réservé, validité, avis de l'instance, nature de la variation, prix retenu ;
pour une mesure : son origine `acte.origine`, les faits `acte.objet`, la durée
de la suspension `acte.mesure_duree`, la motivation `acte.observations`) ;
rien n'est ressaisi.

| Code | Libellé proposé | Fichier |
|---|---|---|
| `decision_amm` | Décision de délivrance de l'AMM | `decision_amm.html` |
| `decision_renouvellement` | Décision de renouvellement de l'AMM | `decision_renouvellement.html` |
| `decision_variation` | Décision d'approbation d'une variation | `decision_variation.html` |
| `decision_prix` | Décision fixant le prix grossiste hors taxe | `decision_prix.html` |
| `decision_suspension` | Décision de suspension d'une autorisation | `decision_suspension.html` |
| `decision_retrait` | Décision de retrait d'une autorisation | `decision_retrait.html` |
| `decision_levee` | Décision de levée d'une suspension | `decision_levee.html` |

```bash
for m in "amm:Décision de délivrance de l'AMM" "renouvellement:Décision de renouvellement de l'AMM" \
         "variation:Décision d'approbation d'une variation" "prix:Décision fixant le prix grossiste hors taxe" \
         "suspension:Décision de suspension d'une autorisation" "retrait:Décision de retrait d'une autorisation" \
         "levee:Décision de levée d'une suspension"; do
  pnpm modele:publier -- --pays bj --code "decision_${m%%:*}" --fonction rs --libelle "${m#*:}" --fichier "infra/modeles/decision_${m%%:*}.html"
done
```
