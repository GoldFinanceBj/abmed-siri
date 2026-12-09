import { redirect } from "next/navigation";
import { compteCourant } from "@/lib/autorisation";

export default async function Racine() {
  const c = await compteCourant();
  redirect(!c ? "/connexion" : c.espace === "agents" ? "/aujourdhui" : "/mon-espace");
}
