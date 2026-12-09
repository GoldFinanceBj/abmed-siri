import Link from "next/link";
import type { Compte } from "@/lib/autorisation";
import { peut } from "@/lib/autorisation";
import type { Pays } from "@/lib/pays";
import { Icone, type NomIcone } from "@/composants/icones";

// La coque de la maquette validée : rail sombre à gauche (menu par groupes),
// barre du haut (fil, titre), page. Rendue sur le serveur ; le menu ne montre
// que ce que les droits du compte ouvrent.

type Entree = { href: string; libelle: string; icone: NomIcone; nombre?: number };

export function menuDe(c: Compte, nombres: { taches?: number } = {}): [string, Entree[]][] {
  if (c.espace === "usagers") {
    return [["Mon espace", [{ href: "/mon-espace", libelle: "Mes dossiers", icone: "dossiers" }]]];
  }
  const groupes: [string, Entree[]][] = [
    [
      "Mon travail",
      [
        { href: "/aujourdhui", libelle: "Mes tâches", icone: "taches", nombre: nombres.taches },
        { href: "/dossiers", libelle: "Dossiers", icone: "dossiers" },
      ],
    ],
  ];
  const admin: Entree[] = [];
  if (peut(c, "journal.lire")) admin.push({ href: "/administration/journal", libelle: "Journal d'audit", icone: "verrou" });
  if (admin.length) groupes.push(["Administration", admin]);
  return groupes;
}

function initiales(nom: string): string {
  return nom.split(/\s+/).filter(Boolean).slice(0, 2).map((m) => m[0]!.toUpperCase()).join("");
}

export function Coquille({
  compte,
  pays,
  actif,
  groupe,
  titre,
  nombres,
  children,
}: {
  compte: Compte;
  pays: Pays;
  actif: string;
  groupe: string;
  titre: string;
  nombres?: { taches?: number };
  children: React.ReactNode;
}) {
  const nomComplet = [compte.prenom, compte.nom].filter(Boolean).join(" ");
  return (
    <div className="coque">
      <nav className="rail" aria-label="Menu SIRI">
        <div className="marque">
          <span className="sceau" aria-hidden="true">S</span>
          <span className="lb">
            <b>SIRI</b>
            <small>
              {pays.agence} · instance {pays.nom}
            </small>
          </span>
        </div>
        <div className="rail-m">
          {menuDe(compte, nombres).map(([g, l]) => (
            <div className="grp" key={g}>
              <div className="grp-t">{g}</div>
              {l.map((e) => (
                <Link key={e.href} href={e.href} className="nb" aria-current={actif === e.href ? "page" : undefined}>
                  <Icone n={e.icone} s={19} />
                  <span className="lb">{e.libelle}</span>
                  {e.nombre ? <span className="nb-n">{e.nombre}</span> : null}
                </Link>
              ))}
            </div>
          ))}
        </div>
        <div className="pied">
          <span className="v-av" aria-hidden="true">{initiales(nomComplet || compte.courriel)}</span>
          <span className="lb">
            <b>{nomComplet || compte.courriel}</b>
            <small>{compte.espace === "agents" ? compte.roles.join(", ") || "Aucun rôle actif" : "Usager"}</small>
          </span>
        </div>
      </nav>
      <header className="haut">
        <div className="fil">
          <div className="fil-g">{groupe}</div>
          <div className="fil-t">{titre}</div>
        </div>
        <span className="esp" />
        <form action="/api/auth/deconnexion" method="post">
          <button type="submit" className="v-btn ghost deconnexion">
            Se déconnecter
          </button>
        </form>
      </header>
      <main className="page">{children}</main>
    </div>
  );
}
