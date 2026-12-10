"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icone } from "@/composants/icones";

// « Signaler un problème » dans l'en-tête : la demande garde l'écran d'où
// elle part (son gabarit seulement, sans identifiant), pour que le support
// sache où regarder.

export function LienAide({ base }: { base: string }) {
  const chemin = usePathname();
  const ici = chemin.startsWith(base) ? "" : `?depuis=${encodeURIComponent(chemin)}`;
  return (
    <Link href={`${base}/nouvelle${ici}`} className="ico" title="Signaler un problème ou poser une question" aria-label="Signaler un problème ou poser une question">
      <Icone n="message" s={19} />
    </Link>
  );
}
