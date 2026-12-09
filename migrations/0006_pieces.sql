-- 0006 — Pièces (GED générique) : une pièce est rattachée à un objet (un
-- dossier pour commencer ; d'autres types s'ajouteront par migration) et
-- porte des versions. Une version déposée ne change plus : on en dépose une
-- autre. Chaque version a son empreinte SHA-256 et passe par l'antivirus
-- avant de pouvoir être téléchargée.
--
-- L'envoi se fait par morceaux de 4 Mo au plus, reprenable après coupure :
-- tables envoi et envoi_morceau (état technique de l'envoi en cours).

create table piece (
  id uuid primary key default gen_random_uuid(),
  objet_type text not null check (objet_type in ('dossier')),
  objet_id uuid not null,
  libelle text not null check (length(btrim(libelle)) between 2 and 300),
  -- Qui l'a déposée (l'agence ou le demandeur) : seul ce côté en dépose les versions suivantes.
  origine text not null check (origine in ('agents', 'usagers')),
  -- « dossier » : le demandeur la voit ; « interne » : les seuls agents.
  visibilite text not null check (visibilite in ('dossier', 'interne')),
  cree_le timestamptz not null default now(),
  cree_par uuid not null references compte(id),
  retiree_le timestamptz,
  retiree_par uuid references compte(id),
  motif_retrait text,
  check (origine = 'agents' or visibilite = 'dossier'),
  check ((retiree_le is null) = (retiree_par is null))
);
create index piece_objet on piece (objet_type, objet_id);

create table piece_version (
  id uuid primary key default gen_random_uuid(),
  piece_id uuid not null references piece(id),
  numero integer not null check (numero > 0),
  nom_fichier text not null check (length(nom_fichier) between 1 and 255),
  type_mime text not null,
  taille bigint not null check (taille > 0),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  cle_stockage text not null unique,
  deposee_le timestamptz not null default now(),
  deposee_par uuid not null references compte(id),
  -- en_attente → saine | infectee ; non_analysee : antivirus volontairement
  -- absent (développement seulement, jamais en production).
  etat_analyse text not null default 'en_attente' check (etat_analyse in ('en_attente', 'saine', 'infectee', 'non_analysee')),
  analyse_le timestamptz,
  analyse_detail text,
  essais_analyse integer not null default 0,
  unique (piece_id, numero)
);
create index piece_version_attente on piece_version (deposee_le) where etat_analyse = 'en_attente';

-- Une pièce ne s'efface pas ; seul son retrait s'inscrit, une fois.
create function piece_immuable() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Une pièce ne s''efface pas : la retirer.'; end if;
  if old.retiree_le is not null then raise exception 'Une pièce retirée ne se modifie plus.'; end if;
  if (new.objet_type, new.objet_id, new.libelle, new.origine, new.visibilite, new.cree_le, new.cree_par)
     is distinct from (old.objet_type, old.objet_id, old.libelle, old.origine, old.visibilite, old.cree_le, old.cree_par) then
    raise exception 'Une pièce ne se modifie pas : en déposer une nouvelle version.';
  end if;
  return new;
end $$;
create trigger piece_immuable before update or delete on piece
  for each row execute function piece_immuable();

-- Une version déposée ne change plus ; seul le résultat de l'analyse s'inscrit,
-- tant qu'elle est en attente.
create function piece_version_immuable() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Une version de pièce ne s''efface pas.'; end if;
  if (new.piece_id, new.numero, new.nom_fichier, new.type_mime, new.taille, new.sha256, new.cle_stockage, new.deposee_le, new.deposee_par)
     is distinct from (old.piece_id, old.numero, old.nom_fichier, old.type_mime, old.taille, old.sha256, old.cle_stockage, old.deposee_le, old.deposee_par) then
    raise exception 'Une version déposée ne se modifie pas : en déposer une nouvelle.';
  end if;
  if old.etat_analyse <> 'en_attente' and (new.etat_analyse, new.analyse_le, new.analyse_detail, new.essais_analyse)
     is distinct from (old.etat_analyse, old.analyse_le, old.analyse_detail, old.essais_analyse) then
    raise exception 'Le résultat de l''analyse d''une version ne se modifie pas.';
  end if;
  return new;
end $$;
create trigger piece_version_immuable before update or delete on piece_version
  for each row execute function piece_version_immuable();

create function pieces_sans_troncature() returns trigger language plpgsql as $$
begin
  raise exception 'Les pièces ne s''effacent pas.';
end $$;
create trigger piece_sans_troncature before truncate on piece for each statement execute function pieces_sans_troncature();
create trigger piece_version_sans_troncature before truncate on piece_version for each statement execute function pieces_sans_troncature();

-- Envois en cours (par morceaux). État technique : un envoi abandonné ou
-- expiré est nettoyé par l'échéancier (morceaux effacés du stockage).
create table envoi (
  id uuid primary key default gen_random_uuid(),
  compte_id uuid not null references compte(id),
  objet_type text not null check (objet_type in ('dossier')),
  objet_id uuid not null,
  -- Nouvelle version d'une pièce existante, ou nouvelle pièce (libellé, visibilité).
  piece_id uuid references piece(id),
  libelle text check (libelle is null or length(btrim(libelle)) between 2 and 300),
  visibilite text check (visibilite is null or visibilite in ('dossier', 'interne')),
  nom_fichier text not null check (length(nom_fichier) between 1 and 255),
  type_mime text not null,
  taille bigint not null check (taille > 0),
  taille_morceau integer not null check (taille_morceau > 0),
  nb_morceaux integer not null check (nb_morceaux > 0),
  statut text not null default 'en_cours' check (statut in ('en_cours', 'termine', 'abandonne')),
  cree_le timestamptz not null default now(),
  expire_le timestamptz not null,
  version_id uuid references piece_version(id),
  check ((piece_id is null) = (libelle is not null)),
  check ((piece_id is null) = (visibilite is not null)),
  check ((statut = 'termine') = (version_id is not null))
);
create index envoi_en_cours on envoi (expire_le) where statut = 'en_cours';

create table envoi_morceau (
  envoi_id uuid not null references envoi(id),
  numero integer not null check (numero >= 0),
  taille integer not null check (taille > 0),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  recu_le timestamptz not null default now(),
  primary key (envoi_id, numero)
);

alter table piece enable row level security;
alter table piece_version enable row level security;
alter table envoi enable row level security;
alter table envoi_morceau enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on piece, piece_version, envoi, envoi_morceau from anon, authenticated';
  end if;
end $$;
