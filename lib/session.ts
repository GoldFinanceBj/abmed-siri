import "server-only";
import { cookies } from "next/headers";
import { lireJeton, NOM_COOKIE, optionsCookie, signerJeton, type ContenuJeton } from "@/lib/jeton";
import { configPays, type CodePays } from "@/lib/pays";
import { paysCourant } from "@/lib/requete-pays";

export async function ouvrirSession(contenu: ContenuJeton): Promise<void> {
  const jeton = await signerJeton(contenu, configPays(contenu.pays).sessionSecret);
  (await cookies()).set(NOM_COOKIE, jeton, optionsCookie);
}

/** Session de la requête, valable seulement pour le pays de l'hôte. */
export async function lireSession(): Promise<ContenuJeton | null> {
  const { pays } = await paysCourant();
  return lireSessionPour(pays);
}

export async function lireSessionPour(pays: CodePays): Promise<ContenuJeton | null> {
  return lireJeton((await cookies()).get(NOM_COOKIE)?.value, configPays(pays).sessionSecret, pays);
}

export async function fermerSession(): Promise<void> {
  (await cookies()).delete(NOM_COOKIE);
}
