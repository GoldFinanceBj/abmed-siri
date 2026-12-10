-- 0040 — Six autres fonctions GBT (lot 6 : licences, surveillance du marché,
-- laboratoire, essais cliniques, libération de lots, système réglementaire) :
-- les types de démarches se règlent sans code (FON-01, PAR-09) et suivent le
-- même cœur que les autres fonctions (dossier, circuit, pièces, documents).
--
-- Un type de démarche : sa fonction, son circuit, s'il se dépose en ligne,
-- sur quoi il porte (organisation, établissement, produit), son formulaire
-- (champs), ses pièces attendues et ce que sa décision produit (effet, lu par
-- le module de la fonction). Un document JSON contrôlé par
-- modules/demarches/regles.ts, versionné comme les réglages de
-- l'homologation (0024) : un brouillon à la fois, une version en vigueur, une
-- version publiée ne change plus. Une démarche garde la version sous laquelle
-- elle a été ouverte.

create table parametre_demarches (
  id uuid primary key default gen_random_uuid(),
  numero integer not null unique check (numero > 0),
  statut text not null default 'brouillon' check (statut in ('brouillon', 'publiee', 'retiree')),
  contenu jsonb not null,
  cree_le timestamptz not null default now(),
  cree_par uuid references compte(id),
  publiee_le timestamptz,
  publiee_par uuid references compte(id),
  check ((statut = 'brouillon') = (publiee_le is null))
);
create unique index parametre_demarches_en_vigueur on parametre_demarches ((true)) where statut = 'publiee';
create unique index parametre_demarches_brouillon on parametre_demarches ((true)) where statut = 'brouillon';

create function parametre_demarches_immuable() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.statut <> 'brouillon' then raise exception 'Une version publiée des types de démarches ne s''efface pas.'; end if;
    return old;
  end if;
  if old.statut = 'brouillon' then return new; end if;
  if (new.numero, new.contenu, new.publiee_le, new.publiee_par, new.cree_le, new.cree_par)
     is distinct from (old.numero, old.contenu, old.publiee_le, old.publiee_par, old.cree_le, old.cree_par)
     or not (new.statut = old.statut or (old.statut = 'publiee' and new.statut = 'retiree')) then
    raise exception 'Une version publiée des types de démarches ne se modifie pas : en publier une nouvelle.';
  end if;
  return new;
end $$;
create trigger parametre_demarches_immuable before update or delete on parametre_demarches
  for each row execute function parametre_demarches_immuable();

create function parametre_demarches_sans_troncature() returns trigger language plpgsql as $$
begin
  raise exception 'Les types de démarches ne s''effacent pas.';
end $$;
create trigger parametre_demarches_sans_troncature before truncate on parametre_demarches
  for each statement execute function parametre_demarches_sans_troncature();

-- La démarche portée par un dossier de l'une des six fonctions : son type,
-- la version des réglages, le canal, le formulaire rempli. Au portail ou
-- reçue hors plateforme, elle se prépare puis se dépose (étape initiale au
-- demandeur) ; ouverte d'office par l'agence, elle part aussitôt.
create table demarche (
  dossier_id uuid primary key references dossier(id),
  parametre_id uuid not null references parametre_demarches(id),
  type_code text not null check (type_code ~ '^[a-z0-9][a-z0-9_]{0,40}$'),
  fonction text not null check (fonction in ('nrs', 'li', 'mc', 'ct', 'lt', 'lr')),
  canal text not null check (canal in ('portail', 'hors_plateforme', 'office')),
  -- Au portail, pour une organisation : la représentation sous laquelle le
  -- compte a ouvert la démarche (nulle pour une personne qui agit en son nom).
  representation_id uuid references representation(id),
  formulaire jsonb not null default '{}'::jsonb,
  -- Dépôt : formulaire complet, pièces obligatoires jointes. D'office : à l'ouverture.
  deposee_le timestamptz,
  cree_le timestamptz not null default now(),
  check (representation_id is null or canal = 'portail'),
  check (canal <> 'office' or deposee_le is not null)
);
create index demarche_type on demarche (fonction, type_code);

-- Une démarche ne s'efface pas ; son identité ne change pas ; le formulaire
-- ne change plus une fois la démarche déposée, et le dépôt ne s'inscrit qu'une fois.
create function demarche_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Une démarche ne s''efface pas : abandonner le dossier.'; end if;
  if (new.dossier_id, new.parametre_id, new.type_code, new.fonction, new.canal, new.representation_id, new.cree_le)
     is distinct from (old.dossier_id, old.parametre_id, old.type_code, old.fonction, old.canal, old.representation_id, old.cree_le) then
    raise exception 'Le type, la version et le canal d''une démarche ne changent pas.';
  end if;
  if old.deposee_le is not null and (new.formulaire is distinct from old.formulaire or new.deposee_le is distinct from old.deposee_le) then
    raise exception 'Une démarche déposée ne se modifie plus.';
  end if;
  return new;
end $$;
create trigger demarche_controle before update or delete on demarche
  for each row execute function demarche_controle();

create function demarche_sans_troncature() returns trigger language plpgsql as $$
begin
  raise exception 'Les démarches ne s''effacent pas.';
end $$;
create trigger demarche_sans_troncature before truncate on demarche
  for each statement execute function demarche_sans_troncature();

-- Registre des traitements (0039) : les démarches portent des données
-- personnelles (pharmaciens responsables, investigateurs, réclamants).
insert into traitement_donnees (code, ordre, libelle, finalite, personnes, donnees, destinataires, securite) values
  ('demarches', 55, 'Démarches des autres fonctions',
   'Instruire les licences et autorisations, la surveillance du marché, les analyses, les essais cliniques, la libération des lots, les textes et les réclamations.',
   'Demandeurs et représentants des organisations ; pharmaciens responsables ; investigateurs ; réclamants.',
   'Identité et qualité des personnes citées, diplômes et inscriptions à l''Ordre, pièces jointes aux démarches, réponses de l''agence.',
   'Agents habilités de la fonction ; organisme partenaire désigné pour une analyse.',
   'Droits par fonction, pièces analysées par l''antivirus, journal d''audit chaîné.');

alter table parametre_demarches enable row level security;
alter table demarche enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on parametre_demarches, demarche from anon, authenticated';
  end if;
end $$;
