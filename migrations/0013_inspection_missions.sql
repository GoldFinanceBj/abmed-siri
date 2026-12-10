-- 0013 — Programme annuel d'inspection et missions (lot 2).
--
-- Programme annuel : versionné. Une version de travail à la fois par année
-- (brouillon, soumise, visée), une version validée en vigueur ; une version
-- validée ne change plus, une nouvelle version la remplace quand elle est
-- signée à son tour. Circuit : soumise par l'inspection, visée par le
-- directeur de l'inspection, signée par le directeur général ; renvoyée avec
-- un motif.
--
-- Mission : une visite d'un ou plusieurs établissements (un rapport par
-- établissement), par une équipe, à des dates données. Elle garde la version
-- des réglages d'inspection sous laquelle elle a été programmée. À valider
-- (ou à revoir) tant que le directeur ne l'a pas validée ; validée, elle
-- devient un dossier (fonction ri, circuit des réglages) et ne se supprime
-- plus ; non validée, elle peut être annulée (jamais effacée).

create table programme_inspection (
  id uuid primary key default gen_random_uuid(),
  annee integer not null check (annee between 2000 and 2100),
  version integer not null check (version > 0),
  statut text not null default 'brouillon' check (statut in ('brouillon', 'soumis', 'vise', 'valide', 'remplace')),
  objectifs text not null default '' check (length(objectifs) <= 4000),
  equipes text not null default '' check (length(equipes) <= 4000),
  -- Inspections prévues par trimestre.
  prevus integer[] not null default '{0,0,0,0}' check (array_length(prevus, 1) = 4 and 0 <= all (prevus) and 5000 >= all (prevus)),
  motif_renvoi text check (length(motif_renvoi) <= 2000),
  cree_le timestamptz not null default now(),
  cree_par uuid references compte(id),
  soumis_le timestamptz,
  soumis_par uuid references compte(id),
  vise_le timestamptz,
  vise_par uuid references compte(id),
  signe_le timestamptz,
  signe_par uuid references compte(id),
  unique (annee, version),
  check ((statut in ('valide', 'remplace')) = (signe_le is not null))
);
create unique index programme_inspection_en_cours on programme_inspection (annee) where statut in ('brouillon', 'soumis', 'vise');
create unique index programme_inspection_valide on programme_inspection (annee) where statut = 'valide';

create function programme_inspection_immuable() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    -- Seul un brouillon de nouvelle version s'abandonne ; la première version reste.
    if old.statut <> 'brouillon' or old.version = 1 then
      raise exception 'Une version du programme d''inspection ne s''efface pas.';
    end if;
    return old;
  end if;
  if (new.annee, new.version, new.cree_le, new.cree_par) is distinct from (old.annee, old.version, old.cree_le, old.cree_par) then
    raise exception 'L''année et le numéro d''une version du programme ne changent pas.';
  end if;
  if old.statut <> 'brouillon' and (new.objectifs, new.equipes, new.prevus) is distinct from (old.objectifs, old.equipes, old.prevus) then
    raise exception 'Seul un brouillon du programme se modifie : en ouvrir une nouvelle version.';
  end if;
  if old.statut in ('valide', 'remplace') and (new.statut, new.signe_le, new.signe_par, new.vise_le, new.vise_par, new.soumis_le, new.soumis_par)
       is distinct from (case when old.statut = 'valide' and new.statut = 'remplace' then 'remplace' else old.statut end,
                         old.signe_le, old.signe_par, old.vise_le, old.vise_par, old.soumis_le, old.soumis_par) then
    raise exception 'Un programme signé ne change plus : une nouvelle version le remplace.';
  end if;
  return new;
end $$;
create trigger programme_inspection_immuable before update or delete on programme_inspection
  for each row execute function programme_inspection_immuable();

create table compteur_mission (
  annee integer not null,
  trimestre integer not null check (trimestre between 1 and 4),
  dernier integer not null,
  primary key (annee, trimestre)
);

create table mission (
  id uuid primary key default gen_random_uuid(),
  -- MIS AAAA-Tn-NN : année et trimestre de la date de début.
  reference text not null unique check (reference ~ '^MIS [0-9]{4}-T[1-4]-[0-9]{2,}$'),
  annee integer not null,
  trimestre integer not null check (trimestre between 1 and 4),
  type text not null,
  format text check (format in ('sur_site', 'distance', 'documentaire')),
  debut date not null,
  fin date not null check (fin >= debut),
  statut text not null default 'a_valider' check (statut in ('a_valider', 'a_revoir', 'validee', 'annulee')),
  motif text check (length(motif) <= 2000),
  parametre_inspection_id uuid not null references parametre_inspection(id),
  dossier_id uuid unique references dossier(id),
  cree_le timestamptz not null default now(),
  cree_par uuid references compte(id),
  valide_le timestamptz,
  valide_par uuid references compte(id),
  check ((statut = 'validee') = (dossier_id is not null and valide_le is not null))
);
create index mission_dates on mission (debut, fin) where statut <> 'annulee';

create table mission_etablissement (
  mission_id uuid not null references mission(id),
  etablissement_id uuid not null references etablissement(id),
  ordre integer not null check (ordre >= 0),
  primary key (mission_id, etablissement_id)
);
create index mission_etablissement_etab on mission_etablissement (etablissement_id);

create table mission_equipe (
  mission_id uuid not null references mission(id),
  compte_id uuid not null references compte(id),
  -- 0 : inspecteur principal ; les suivants, co-inspecteurs.
  ordre integer not null check (ordre >= 0),
  primary key (mission_id, compte_id)
);
create index mission_equipe_compte on mission_equipe (compte_id);

-- Points de préparation faits (codes des réglages), horodatés ; ajout seul.
create table mission_preparation (
  mission_id uuid not null references mission(id),
  point text not null check (point ~ '^[a-z][a-z0-9_]{0,39}$'),
  fait_le timestamptz not null default now(),
  fait_par uuid references compte(id),
  primary key (mission_id, point)
);

create function mission_immuable() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Une mission ne s''efface pas : l''annuler.'; end if;
  if (new.reference, new.annee, new.trimestre, new.parametre_inspection_id, new.cree_le, new.cree_par)
     is distinct from (old.reference, old.annee, old.trimestre, old.parametre_inspection_id, old.cree_le, old.cree_par) then
    raise exception 'La référence et les réglages d''une mission ne changent pas.';
  end if;
  if old.statut in ('validee', 'annulee') and (new.statut, new.type, new.debut, new.fin, new.dossier_id, new.valide_le, new.valide_par, new.motif)
     is distinct from (old.statut, old.type, old.debut, old.fin, old.dossier_id, old.valide_le, old.valide_par, old.motif) then
    raise exception 'Une mission validée ou annulée ne se modifie plus (seul le format se choisit encore).';
  end if;
  if old.statut = 'annulee' and new.format is distinct from old.format then
    raise exception 'Une mission annulée ne se modifie plus.';
  end if;
  return new;
end $$;
create trigger mission_immuable before update or delete on mission
  for each row execute function mission_immuable();

-- Établissements et équipe : modifiables tant que la mission n'est pas validée.
create function mission_composition() returns trigger language plpgsql as $$
declare
  m uuid := coalesce(new.mission_id, old.mission_id);
begin
  if tg_op = 'UPDATE' and new.mission_id <> old.mission_id then raise exception 'Rattachement figé.'; end if;
  if (select statut from mission where id = m) not in ('a_valider', 'a_revoir') then
    raise exception 'Les établissements et l''équipe d''une mission validée ou annulée ne changent plus.';
  end if;
  return coalesce(new, old);
end $$;
create trigger mission_etablissement_composition before insert or update or delete on mission_etablissement
  for each row execute function mission_composition();
create trigger mission_equipe_composition before insert or update or delete on mission_equipe
  for each row execute function mission_composition();

create function mission_preparation_ajout_seul() returns trigger language plpgsql as $$
begin
  if tg_op <> 'INSERT' then raise exception 'Un point de préparation fait ne se défait pas.'; end if;
  if (select statut from mission where id = new.mission_id) = 'annulee' then
    raise exception 'Une mission annulée ne se prépare plus.';
  end if;
  return new;
end $$;
create trigger mission_preparation_ajout_seul before insert or update or delete on mission_preparation
  for each row execute function mission_preparation_ajout_seul();

create function inspection_sans_troncature() returns trigger language plpgsql as $$
begin
  raise exception 'Le programme et les missions d''inspection ne s''effacent pas.';
end $$;
create trigger programme_inspection_sans_troncature before truncate on programme_inspection
  for each statement execute function inspection_sans_troncature();
create trigger mission_sans_troncature before truncate on mission
  for each statement execute function inspection_sans_troncature();
create trigger mission_etablissement_sans_troncature before truncate on mission_etablissement
  for each statement execute function inspection_sans_troncature();
create trigger mission_equipe_sans_troncature before truncate on mission_equipe
  for each statement execute function inspection_sans_troncature();
create trigger mission_preparation_sans_troncature before truncate on mission_preparation
  for each statement execute function inspection_sans_troncature();

-- Niveau de risque d'un établissement (les trois niveaux des réglages) ; vide :
-- pas encore évalué.
alter table etablissement add column niveau_risque text check (niveau_risque in ('faible', 'moyen', 'eleve'));

alter table programme_inspection enable row level security;
alter table compteur_mission enable row level security;
alter table mission enable row level security;
alter table mission_etablissement enable row level security;
alter table mission_equipe enable row level security;
alter table mission_preparation enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on programme_inspection, compteur_mission, mission, mission_etablissement, mission_equipe,
      mission_preparation from anon, authenticated';
  end if;
end $$;
