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
