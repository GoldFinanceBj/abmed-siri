import { Icone } from "@/composants/icones";

// Les quatre temps d'un dépôt, comme dans la maquette (« Nouvelle demande »).
const ETAPES = ["Type de demande", "Formulaire", "Pièces", "Paiement et dépôt"] as const;

export function EtapesDepot({ courant }: { courant: number }) {
  return (
    <ol className="pas pas-p" aria-label="Étapes du dépôt">
      {ETAPES.map((x, i) => (
        <li key={x} className={i < courant ? "f" : i === courant ? "c" : undefined} aria-current={i === courant ? "step" : undefined}>
          <span>{i < courant ? <Icone n="check" s={12} w={3} /> : i + 1}</span>
          {x}
        </li>
      ))}
    </ol>
  );
}
