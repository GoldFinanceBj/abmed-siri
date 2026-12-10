-- 0038 — Reprise des données (lot 5, #5c ; REF-08, TEC-12, OF-15).
--
-- Le stock d'AMM et d'établissements tenu hors de SIRI entre par un fichier
-- CSV. Chaque reprise est un lot : le fichier source (gardé dans le stockage,
-- avec son empreinte SHA-256), puis une ligne par ligne du fichier, avec son
-- sort (reprise, déjà dans SIRI, écartée), ses anomalies et l'autorisation
-- qu'elle a créée ou retrouvée. C'est le rapport de reprise : il se relit à
-- tout moment et ne change plus.
--
-- Une ligne écartée ne crée rien ; une ligne qui contredit SIRI est écartée,
-- jamais écrite par-dessus. Le taux de réconciliation compte les lignes que
-- SIRI tient, après la reprise, avec les mêmes valeurs que le fichier.

create table lot_reprise (
  id uuid primary key default gen_random_uuid(),
  nature text not null check (nature in ('amm', 'etablissements')),
  fichier_nom text not null check (length(btrim(fichier_nom)) between 1 and 200),
  fichier_cle text not null check (fichier_cle ~ '^reprise/[0-9a-f-]{36}/[^/]+$'),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  taille integer not null check (taille > 0),
  encodage text not null check (encodage in ('utf-8', 'windows-1252')),
  lignes integer not null check (lignes > 0),
  reprises integer not null check (reprises >= 0),
  deja integer not null check (deja >= 0),
  ecartees integer not null check (ecartees >= 0),
  -- Lignes reprises ou déjà présentes qui portent un avertissement.
  avertissements integer not null check (avertissements >= 0),
  -- Lignes que SIRI tient, relues après la reprise, avec les valeurs du fichier.
  concordantes integer not null check (concordantes >= 0),
  organisations_creees integer not null default 0 check (organisations_creees >= 0),
  cree_le timestamptz not null default now(),
  cree_par uuid not null references compte(id),
  check (reprises + deja + ecartees = lignes),
  check (concordantes <= reprises + deja),
  check (avertissements <= reprises + deja)
);
create index lot_reprise_nature on lot_reprise (nature, cree_le desc);

create table ligne_reprise (
  lot_id uuid not null references lot_reprise(id),
  -- Numéro de la ligne dans le tableur (l'en-tête est la ligne 1).
  ligne integer not null check (ligne > 1),
  cle text check (cle is null or length(cle) <= 200),
  libelle text check (libelle is null or length(libelle) <= 400),
  sort text not null check (sort in ('reprise', 'deja', 'ecartee')),
  -- L'autorisation créée (reprise) ou retrouvée (déjà dans SIRI).
  autorisation_id uuid references autorisation(id),
  -- La ligne source, colonne par colonne, telle que lue.
  valeurs jsonb not null default '{}' check (jsonb_typeof(valeurs) = 'object'),
  -- [{ gravite: bloquante | avertissement, message }]
  anomalies jsonb not null default '[]' check (jsonb_typeof(anomalies) = 'array'),
  concordante boolean not null default false,
  primary key (lot_id, ligne),
  check ((sort = 'ecartee') = (autorisation_id is null)),
  check (not concordante or sort <> 'ecartee')
);
create index ligne_reprise_cle on ligne_reprise (cle);
create index ligne_reprise_autorisation on ligne_reprise (autorisation_id) where autorisation_id is not null;

-- Le rapport de reprise ne change plus : ni modification, ni effacement.
create function reprise_ajout_seul() returns trigger language plpgsql as $$
begin
  raise exception 'Un lot de reprise et son rapport ne se modifient pas et ne s''effacent pas.';
end $$;
create trigger lot_reprise_ajout_seul before update or delete on lot_reprise
  for each row execute function reprise_ajout_seul();
create trigger ligne_reprise_ajout_seul before update or delete on ligne_reprise
  for each row execute function reprise_ajout_seul();
create trigger lot_reprise_sans_troncature before truncate on lot_reprise
  for each statement execute function reprise_ajout_seul();
create trigger ligne_reprise_sans_troncature before truncate on ligne_reprise
  for each statement execute function reprise_ajout_seul();

alter table lot_reprise enable row level security;
alter table ligne_reprise enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on lot_reprise, ligne_reprise from anon, authenticated';
  end if;
end $$;
