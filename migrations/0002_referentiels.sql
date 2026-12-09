-- 0002 — Référentiels : nomenclatures, organisations, établissements,
-- produits, présentations, autorisations (AMM, licences, agréments…).
-- Conçus pour les neuf fonctions GBT. Le référentiel produits de l'agence fait
-- foi (traçabilité) ; les champs suivent le format d'échange de l'Agence
-- africaine du médicament là où il est fixé.

-- Listes paramétrables sans code (formes, voies, catégories…).
create table nomenclature (
  liste text not null check (liste ~ '^[a-z_]{2,40}$'),
  code text not null check (code ~ '^[A-Za-z0-9_.-]{1,40}$'),
  libelle text not null,
  ordre integer not null default 0,
  actif boolean not null default true,
  primary key (liste, code)
);

-- Personnes morales : titulaires, fabricants, distributeurs, laboratoires, partenaires.
create table organisation (
  id uuid primary key default gen_random_uuid(),
  types text[] not null check (
    cardinality(types) > 0
    and types <@ array['titulaire', 'fabricant', 'distributeur', 'exploitant', 'laboratoire', 'promoteur', 'partenaire', 'autre']),
  raison_sociale text not null check (length(raison_sociale) between 2 and 300),
  sigle text,
  pays text not null default 'BJ' check (pays ~ '^[A-Z]{2}$'),
  identifiant_national text,
  adresse text,
  ville text,
  courriel text check (courriel is null or courriel = lower(courriel)),
  telephone text,
  actif boolean not null default true,
  cree_le timestamptz not null default now(),
  cree_par uuid references compte(id)
);
create index organisation_nom on organisation (lower(raison_sociale));

-- Établissements soumis à autorisation ou à inspection (sites).
create table etablissement (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid references organisation(id),
  nom text not null check (length(nom) between 2 and 300),
  categorie text not null,
  adresse text,
  commune text,
  departement text,
  latitude numeric(9, 6) check (latitude between -90 and 90),
  longitude numeric(9, 6) check (longitude between -180 and 180),
  responsable_nom text,
  responsable_qualite text,
  statut text not null default 'actif' check (statut in ('actif', 'suspendu', 'ferme')),
  cree_le timestamptz not null default now(),
  cree_par uuid references compte(id)
);
create index etablissement_nom on etablissement (lower(nom));

create table produit (
  id uuid primary key default gen_random_uuid(),
  nom text not null check (length(nom) between 1 and 300),
  categorie text not null default 'medicament' check (categorie in (
    'medicament', 'vaccin', 'dispositif', 'reactif', 'complement', 'cosmetique', 'autre')),
  titulaire_id uuid references organisation(id),
  forme text,
  voie text,
  -- Code ATC, à n'importe quel niveau (A, A10, A10B, A10BA, A10BA02).
  code_atc text check (code_atc is null or code_atc ~ '^[A-Z]([0-9]{2}([A-Z]([A-Z]([0-9]{2})?)?)?)?$'),
  cree_le timestamptz not null default now(),
  cree_par uuid references compte(id)
);
create index produit_nom on produit (lower(nom));

create table produit_substance (
  produit_id uuid not null references produit(id),
  rang smallint not null check (rang > 0),
  dci text not null,
  dosage numeric check (dosage is null or dosage > 0),
  unite text,
  primary key (produit_id, rang)
);
create index produit_substance_dci on produit_substance (lower(dci));

create table produit_fabricant (
  produit_id uuid not null references produit(id),
  organisation_id uuid not null references organisation(id),
  operation text not null check (operation in ('fabrication', 'conditionnement', 'controle', 'liberation')),
  primary key (produit_id, organisation_id, operation)
);

create table presentation (
  id uuid primary key default gen_random_uuid(),
  produit_id uuid not null references produit(id),
  libelle text not null,
  code_gtin text check (code_gtin is null or code_gtin ~ '^[0-9]{8,14}$'),
  statut text not null default 'active' check (statut in ('active', 'retiree')),
  cree_le timestamptz not null default now()
);

-- AMM, licences, agréments, autorisations d'importation ou d'essai.
-- Rattachée à un produit, à un établissement, ou à l'organisation seule.
create table autorisation (
  id uuid primary key default gen_random_uuid(),
  type text not null check (type in (
    'amm', 'licence', 'agrement', 'autorisation_importation', 'autorisation_essai', 'autre')),
  numero text not null,
  organisation_id uuid references organisation(id),
  produit_id uuid references produit(id),
  etablissement_id uuid references etablissement(id),
  statut text not null default 'valide' check (statut in ('valide', 'suspendue', 'retiree', 'expiree', 'refusee')),
  delivree_le date,
  expire_le date,
  conditions text,
  cree_le timestamptz not null default now(),
  cree_par uuid references compte(id),
  unique (type, numero),
  check (num_nonnulls(produit_id, etablissement_id) <= 1),
  check (expire_le is null or delivree_le is null or expire_le >= delivree_le)
);

do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table %I enable row level security', t);
  end loop;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on all tables in schema public from anon, authenticated';
  end if;
end $$;
