import { redirect } from "next/navigation";
import { Icone } from "@/composants/icones";
import { paysCourant } from "@/lib/requete-pays";
import { normaliserCode } from "@/modules/documents/gabarit";

// Page publique « Vérifier un document » : sans compte. Le code (ou le QR
// code) imprimé sur un document mène à /verifier/<code>.

export const metadata = { title: "Vérifier un document · SIRI" };

export default async function Verifier({ searchParams }: { searchParams: Promise<{ code?: string }> }) {
  const { infos } = await paysCourant();
  const { code } = await searchParams;
  const normalise = code ? normaliserCode(code) : null;
  if (normalise) redirect(`/verifier/${normalise}`);
  return (
    <main className="connexion verif">
      <div className="v-card">
        <div>
          <div className="v-kicker">
            {infos.agence} · {infos.nom}
          </div>
          <h1 className="titre">Vérifier un document</h1>
          <p className="v-help">
            Chaque décision, lettre ou attestation émise par l&apos;{infos.agence} dans SIRI porte, en bas de page, un code de vérification et un QR
            code. Saisissez le code pour savoir si le document est authentique et toujours en vigueur.
          </p>
        </div>
        {code ? (
          <p className="erreur" role="alert">
            Ce code n&apos;a pas la bonne forme : douze caractères (lettres et chiffres, sans 0, O, 1, I ni L), par exemple ABCD-EFGH-JKMN.
          </p>
        ) : null}
        <form method="get" action="/verifier" className="verif-f">
          <label htmlFor="code">Code de vérification</label>
          <div className="verif-s">
            <input
              id="code"
              name="code"
              className="v-input"
              required
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              placeholder="XXXX-XXXX-XXXX"
              defaultValue={code ?? ""}
              maxLength={20}
            />
            <button type="submit" className="v-btn">
              <Icone n="recherche" s={17} w={2} />
              Vérifier
            </button>
          </div>
        </form>
        <p className="v-help">Avec un téléphone, scannez simplement le QR code du document : il ouvre directement le résultat.</p>
      </div>
    </main>
  );
}
