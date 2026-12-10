import Link from "next/link";
import { notFound } from "next/navigation";
import { ouvrirSignalAction } from "@/app/actions/vigilance-signaux";
import { Coquille } from "@/composants/coquille";
import { Formulaire, type Champ } from "@/composants/formulaire";
import { exigerCompte, peutOuvrirSignal } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { numeroDeSaisie } from "@/modules/vigilance/cas-regles";
import { pilotesAuChoix, produitsAuChoix } from "@/modules/vigilance/signaux";
import { LIBELLES_ORIGINE_SIGNAL, ORIGINES_SIGNAL } from "@/modules/vigilance/signaux-regles";

// Ouvrir un signal (VIG-07) : le produit du référentiel, l'effet, d'où vient
// le signal et les cas qui le fondent ; l'agent en est le pilote, sauf s'il
// en désigne un autre. Depuis la fiche d'un cas, ce cas est déjà repris.

export const metadata = { title: "Ouvrir un signal · SIRI" };

export default async function OuvrirUnSignal({ searchParams }: { searchParams: Promise<{ cas?: string }> }) {
  const compte = await exigerCompte("agents");
  if (!peutOuvrirSignal(compte)) notFound();
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const [produits, pilotes] = await Promise.all([produitsAuChoix(sql), pilotesAuChoix(sql, aujourdhui(new Date(), infos.fuseau))]);
  const q = await searchParams;
  const cas = q.cas ? numeroDeSaisie(q.cas) : null;
  const champs: Champ[] = [
    { titre: "Le signal" },
    {
      nom: "produit",
      libelle: "Produit",
      type: "choix",
      requis: true,
      vide: "Choisir au référentiel…",
      options: produits.map((p) => ({ code: p.id, libelle: p.libelle })),
      large: true,
      aide: "Le produit tel qu'il est au référentiel : ses AMM portent les mesures.",
    },
    { nom: "effet", libelle: "Effet", requis: true, max: 300, exemple: "Nécrolyse épidermique toxique", span: 8 },
    { nom: "code_meddra", libelle: "Terme MedDRA (code)", max: 8, exemple: "10044223", span: 4 },
    { nom: "titre", libelle: "Intitulé (facultatif)", max: 200, large: true, aide: "Par défaut : « produit · effet »." },
    { titre: "D'où il vient" },
    { nom: "origine", libelle: "Origine", type: "choix", requis: true, vide: "Choisir…", options: ORIGINES_SIGNAL.map((o) => ({ code: o, libelle: LIBELLES_ORIGINE_SIGNAL[o] })) },
    { nom: "precision_origine", libelle: "Précision (facultatif)", max: 300, exemple: "Revue, autorité, rapport…" },
    {
      nom: "cas",
      libelle: "Cas qui le fondent (facultatif)",
      type: "zone",
      large: true,
      max: 2000,
      exemple: "VIG 2026-0003, VIG 2026-0007",
      aide: "Numéros des cas valides, séparés par des virgules. D'autres cas se rattachent ensuite depuis le signal ou depuis leur fiche.",
    },
    { nom: "constat", libelle: "Premier constat (facultatif)", type: "zone", large: true, max: 8000 },
    { titre: "Pilote" },
    {
      nom: "pilote",
      libelle: "Pilote du signal",
      type: "choix",
      vide: "Moi-même",
      options: pilotes.filter((p) => p.id !== compte.id).map((p) => ({ code: p.id, libelle: p.nom })),
      aide: "Il valide le signal, le mène et en est prévenu.",
    },
  ];
  return (
    <Coquille compte={compte} pays={infos} actif="/vigilance/signaux" groupe="Vigilance" titre="Ouvrir un signal">
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/vigilance/signaux" className="lien">
              Signaux et mesures
            </Link>
          </div>
          <h1 className="titre">Ouvrir un signal</h1>
        </div>
      </div>
      <section className="v-card boite">
        <Formulaire action={ouvrirSignalAction} champs={champs} valeurs={cas ? { cas } : undefined} envoyer="Ouvrir le signal" annuler="/vigilance/signaux" />
      </section>
    </Coquille>
  );
}
