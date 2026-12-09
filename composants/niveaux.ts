import type { NomIcone } from "@/composants/icones";
import type { Niveau } from "@/modules/notifications/notifications";

/** L'icône d'une notification selon son niveau (maquette : alerte, horloge, cloche). */
export const ICONE_NIVEAU: Record<Niveau, NomIcone> = { crit: "alerte", warn: "horloge", info: "cloche" };
