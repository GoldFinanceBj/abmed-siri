-- 0014 — Relevé de l'inspection sur le terrain (lot 2), saisi hors connexion
-- sur la tablette de l'inspecteur puis synchronisé.
--
-- Tout s'inscrit en ajout seul, à l'heure de la tablette (saisi_le, pris_le,
-- fait_le) et à l'heure de réception par SIRI (recu_le). Rien ne s'efface,
-- rien ne se modifie : une nouvelle saisie d'un point est une nouvelle
-- révision ; deux saisies concurrentes (deux inspecteurs hors connexion)
-- donnent un conflit que l'inspecteur tranche, la version écartée restant
-- dans l'historique (revision nulle).
--
-- On ne relève que sur une mission validée, et sur un des établissements de
-- la mission.

-- Jalons de la journée sur site (le premier arrivé fait foi) ; à l'ouverture,
-- la position de la tablette, ou son refus.
create table visite_jalon (
  mission_id uuid not null,
  etablissement_id uuid not null,
  jalon text not null check (jalon in ('ouverture', 'visite', 'retour', 'huis_clos', 'cloture')),
  fait_le timestamptz not null,
  fait_par uuid not null references compte(id),
  recu_le timestamptz not null default now(),
  latitude numeric(9, 6) check (latitude between -90 and 90),
  longitude numeric(9, 6) check (longitude between -180 and 180),
  precision_m integer check (precision_m >= 0),
  position_refusee boolean not null default false,
  primary key (mission_id, etablissement_id, jalon),
  foreign key (mission_id, etablissement_id) references mission_etablissement(mission_id, etablissement_id),
  check ((latitude is null) = (longitude is null)),
  check (jalon = 'ouverture' or (latitude is null and not position_refusee)),
  check (not (position_refusee and latitude is not null))
);

-- Constat sur un point de la grille (code du point dans les réglages de la mission).
create table constat (
  id uuid primary key default gen_random_uuid(),
  mission_id uuid not null,
  etablissement_id uuid not null,
  point text not null check (point ~ '^[a-z0-9][a-z0-9_]{0,40}$'),
  -- 1, 2, 3… pour les versions retenues ; nulle pour une version écartée lors d'un conflit.
  revision integer check (revision > 0),
  statut text not null check (statut in ('conforme', 'ecart', 'sans_objet')),
  gravite text check (gravite in ('critique', 'majeur', 'mineur')),
  commentaire text check (length(commentaire) <= 4000),
  saisi_le timestamptz not null,
  saisi_par uuid not null references compte(id),
  recu_le timestamptz not null default now(),
  -- Conflit tranché sur la tablette : la saisie de l'inspecteur gardée, ou écartée au profit de celle du serveur.
  arbitrage text check (arbitrage in ('mienne', 'serveur')),
  foreign key (mission_id, etablissement_id) references mission_etablissement(mission_id, etablissement_id),
  check ((statut = 'ecart') = (gravite is not null)),
  check (revision is not null or arbitrage = 'serveur')
);
create unique index constat_revision on constat (mission_id, etablissement_id, point, revision) where revision is not null;

-- Fichiers du relevé : photos d'un point, image de la signature de l'inspecté.
-- L'identifiant vient de la tablette : un envoi repris ne crée pas de doublon.
-- Comme une pièce, un fichier passe par l'antivirus avant d'être montré.
create table releve_fichier (
  id uuid primary key,
  mission_id uuid not null,
  etablissement_id uuid not null,
  nature text not null check (nature in ('photo', 'signature')),
  point text check (point ~ '^[a-z0-9][a-z0-9_]{0,40}$'),
  type_mime text not null check (type_mime in ('image/jpeg', 'image/png')),
  taille integer not null check (taille > 0),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  cle_stockage text not null unique,
  pris_le timestamptz not null,
  depose_par uuid not null references compte(id),
  recu_le timestamptz not null default now(),
  etat_analyse text not null default 'en_attente' check (etat_analyse in ('en_attente', 'saine', 'infectee', 'non_analysee')),
  analyse_le timestamptz,
  analyse_detail text,
  essais_analyse integer not null default 0,
  foreign key (mission_id, etablissement_id) references mission_etablissement(mission_id, etablissement_id),
  check ((nature = 'photo') = (point is not null))
);
create index releve_fichier_objet on releve_fichier (mission_id, etablissement_id);
create index releve_fichier_attente on releve_fichier (recu_le) where etat_analyse = 'en_attente';

-- Signature de l'inspecté (intervenant sans compte) sur la tablette : à la
-- clôture, la liste des écarts lue. Un refus de signer s'inscrit aussi.
create table visite_signature (
  id uuid primary key,
  mission_id uuid not null,
  etablissement_id uuid not null,
  objet text not null check (objet in ('cloture')),
  nom text not null check (length(btrim(nom)) between 2 and 200),
  qualite text not null check (length(btrim(qualite)) between 2 and 200),
  refus boolean not null default false,
  motif_refus text check (length(motif_refus) <= 1000),
  fichier_id uuid unique references releve_fichier(id),
  signee_le timestamptz not null,
  recueillie_par uuid not null references compte(id),
  recue_le timestamptz not null default now(),
  foreign key (mission_id, etablissement_id) references mission_etablissement(mission_id, etablissement_id),
  check (refus = (fichier_id is null)),
  check (refus or motif_refus is null)
);
create index visite_signature_objet on visite_signature (mission_id, etablissement_id);

-- On ne relève que sur une mission validée.
create function releve_mission_validee() returns trigger language plpgsql as $$
begin
  if (select statut from mission where id = new.mission_id) is distinct from 'validee' then
    raise exception 'On ne relève que sur une mission validée.';
  end if;
  return new;
end $$;

-- Ajout seul.
create function releve_ajout_seul() returns trigger language plpgsql as $$
begin
  raise exception 'Le relevé de terrain ne se modifie pas et ne s''efface pas : saisir à nouveau.';
end $$;

-- Un fichier déposé ne change plus ; seul le résultat de l'analyse s'inscrit, tant qu'il est en attente.
create function releve_fichier_immuable() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Un fichier du relevé ne s''efface pas.'; end if;
  if (new.id, new.mission_id, new.etablissement_id, new.nature, new.point, new.type_mime, new.taille, new.sha256,
      new.cle_stockage, new.pris_le, new.depose_par, new.recu_le)
     is distinct from (old.id, old.mission_id, old.etablissement_id, old.nature, old.point, old.type_mime, old.taille, old.sha256,
      old.cle_stockage, old.pris_le, old.depose_par, old.recu_le) then
    raise exception 'Un fichier du relevé ne se modifie pas.';
  end if;
  if old.etat_analyse <> 'en_attente' and (new.etat_analyse, new.analyse_le, new.analyse_detail, new.essais_analyse)
     is distinct from (old.etat_analyse, old.analyse_le, old.analyse_detail, old.essais_analyse) then
    raise exception 'Le résultat de l''analyse d''un fichier ne se modifie pas.';
  end if;
  return new;
end $$;

create function releve_sans_troncature() returns trigger language plpgsql as $$
begin
  raise exception 'Le relevé de terrain ne s''efface pas.';
end $$;

do $$
declare t text;
begin
  foreach t in array array['visite_jalon', 'constat', 'releve_fichier', 'visite_signature'] loop
    execute format('create trigger %I before insert on %I for each row execute function releve_mission_validee()', t || '_mission_validee', t);
    execute format('create trigger %I before truncate on %I for each statement execute function releve_sans_troncature()', t || '_sans_troncature', t);
    execute format('alter table %I enable row level security', t);
  end loop;
  foreach t in array array['visite_jalon', 'constat', 'visite_signature'] loop
    execute format('create trigger %I before update or delete on %I for each row execute function releve_ajout_seul()', t || '_ajout_seul', t);
  end loop;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on visite_jalon, constat, releve_fichier, visite_signature from anon, authenticated';
  end if;
end $$;

create trigger releve_fichier_immuable before update or delete on releve_fichier
  for each row execute function releve_fichier_immuable();
