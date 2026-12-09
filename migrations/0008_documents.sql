-- 0008 — Documents produits par SIRI (AMM, lettres, rapports, attestations).
-- Un modèle se paramètre sans code (Paramétrage → Modèles) ; chacune de ses
-- versions est immuable, et un document garde la version qui l'a produit et
-- les valeurs reprises du dossier : il se reconstitue à l'identique.
-- Le PDF est produit par Gotenberg, en tâche de fond, puis ne change plus.
-- Chaque document porte un code de vérification, lisible par tous sur la page
-- publique « Vérifier un document » ; une erreur se corrige en annulant le
-- document (la vérification le dit) et en en produisant un autre.

create table modele_document (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[a-z0-9][a-z0-9_]{1,40}$'),
  libelle text not null check (length(libelle) between 2 and 200),
  fonction text not null check (fonction in ('nrs', 'rs', 'ri', 'li', 'mc', 'vl', 'ct', 'lt', 'lr', 'transverse')),
  -- Partagé avec le demandeur (lettre, AMM) ou interne à l'agence (rapport).
  visibilite text not null default 'dossier' check (visibilite in ('dossier', 'interne')),
  actif boolean not null default true,
  cree_le timestamptz not null default now(),
  cree_par uuid references compte(id)
);

create table modele_version (
  id uuid primary key default gen_random_uuid(),
  modele_id uuid not null references modele_document(id),
  numero integer not null check (numero > 0),
  -- HTML, champs entre doubles accolades : {{dossier.numero}}. Contrôlé par
  -- modules/documents/gabarit.ts (champs connus, ni script ni ressource externe).
  gabarit text not null check (length(gabarit) between 1 and 200000),
  cree_le timestamptz not null default now(),
  cree_par uuid references compte(id),
  unique (modele_id, numero)
);

create function modele_version_immuable() returns trigger language plpgsql as $$
begin
  raise exception 'Une version de modèle ne se modifie ni ne s''efface : en créer une nouvelle.';
end $$;
create trigger modele_version_immuable before update or delete on modele_version
  for each row execute function modele_version_immuable();
create trigger modele_version_sans_troncature before truncate on modele_version
  for each statement execute function modele_version_immuable();

-- Numéros de document : DOC-2027-00042, par année.
create table compteur_document (
  annee integer primary key,
  dernier integer not null default 0
);

create table document (
  id uuid primary key default gen_random_uuid(),
  numero text not null unique,
  modele_version_id uuid not null references modele_version(id),
  objet_type text not null check (objet_type in ('dossier')),
  objet_id uuid not null,
  -- Étape franchie qui l'a produit (circuit), ou nul (production à la demande).
  etape_dossier_id uuid references etape_dossier(id),
  titre text not null check (length(titre) between 2 and 200),
  visibilite text not null check (visibilite in ('dossier', 'interne')),
  code_verification text not null unique check (code_verification ~ '^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$'),
  -- Valeurs reprises du dossier au moment de la demande : le PDF en découle.
  donnees jsonb not null,
  etat text not null default 'en_preparation' check (etat in ('en_preparation', 'pret', 'echec')),
  essais integer not null default 0 check (essais >= 0),
  erreur text,
  cle_stockage text unique,
  nom_fichier text,
  taille bigint check (taille is null or taille > 0),
  sha256 text check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  produit_le timestamptz,
  cree_le timestamptz not null default now(),
  cree_par uuid references compte(id),
  annule_le timestamptz,
  annule_par uuid references compte(id),
  motif_annulation text check (motif_annulation is null or length(btrim(motif_annulation)) between 3 and 2000),
  check ((etat = 'pret') = (cle_stockage is not null and sha256 is not null and taille is not null and produit_le is not null)),
  check ((annule_le is null) = (motif_annulation is null)),
  check (annule_le is null or etat = 'pret')
);
create index document_objet on document (objet_type, objet_id, cree_le);
create index document_a_produire on document (cree_le) where etat = 'en_preparation';

-- Ce qui peut changer, et une seule fois : la production (en préparation →
-- prêt ou échec, avec ses essais), puis l'annulation d'un document prêt.
create function document_immuable() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Un document ne s''efface pas : l''annuler.'; end if;
  if (new.id, new.numero, new.modele_version_id, new.objet_type, new.objet_id, new.etape_dossier_id, new.titre,
      new.visibilite, new.code_verification, new.donnees, new.cree_le, new.cree_par)
     is distinct from (old.id, old.numero, old.modele_version_id, old.objet_type, old.objet_id, old.etape_dossier_id,
      old.titre, old.visibilite, old.code_verification, old.donnees, old.cree_le, old.cree_par) then
    raise exception 'Un document produit ne se modifie pas.';
  end if;
  if old.etat = 'en_preparation' then
    if new.annule_le is not null then raise exception 'Un document en préparation ne s''annule pas.'; end if;
    return new;
  end if;
  -- Prêt ou en échec : le fichier ne change plus ; seule l'annulation s'inscrit, une fois.
  if (new.etat, new.essais, new.erreur, new.cle_stockage, new.nom_fichier, new.taille, new.sha256, new.produit_le)
     is distinct from (old.etat, old.essais, old.erreur, old.cle_stockage, old.nom_fichier, old.taille, old.sha256, old.produit_le)
     or old.annule_le is not null then
    raise exception 'Un document produit ne se modifie pas.';
  end if;
  return new;
end $$;
create trigger document_immuable before update or delete on document
  for each row execute function document_immuable();
create function document_sans_troncature() returns trigger language plpgsql as $$
begin
  raise exception 'Un document ne s''efface pas : l''annuler.';
end $$;
create trigger document_sans_troncature before truncate on document
  for each statement execute function document_sans_troncature();

alter table modele_document enable row level security;
alter table modele_version enable row level security;
alter table compteur_document enable row level security;
alter table document enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on modele_document, modele_version, compteur_document, document from anon, authenticated';
  end if;
end $$;
