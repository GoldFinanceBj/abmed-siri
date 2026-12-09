-- 0001 — Socle : directions, rôles et droits, comptes, affectations,
-- suppléances, journal chaîné en ajout seul.
--
-- Une base par pays. Noms en français, comme le domaine. Pas de suppression
-- physique : on désactive (actif) ou on clôt (fin). RLS activée sur toutes les
-- tables, sans aucune policy : l'application se connecte avec le rôle
-- propriétaire ; sur Supabase, les rôles anon et authenticated n'atteignent rien.

create extension if not exists pgcrypto;

-- ── Organisation interne ────────────────────────────────────────────────

create table direction (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[a-z0-9][a-z0-9-]{1,40}$'),
  libelle text not null check (length(libelle) between 2 and 200),
  parent_id uuid references direction(id),
  actif boolean not null default true,
  cree_le timestamptz not null default now()
);

-- Onze profils d'intervenants (docs/exigences/profils.csv) ; un rôle en porte un.
create table role (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[a-z0-9][a-z0-9_-]{1,40}$'),
  libelle text not null check (length(libelle) between 2 and 200),
  profil text not null check (profil in (
    'agent', 'signataire', 'membre_instance', 'expert', 'partenaire',
    'usager_pro', 'declarant', 'terrain', 'public', 'tutelle', 'administration')),
  espace text not null check (espace in ('agents', 'usagers')),
  description text,
  actif boolean not null default true,
  cree_le timestamptz not null default now()
);

-- Droits d'un rôle : les codes valides sont définis dans lib/droits.ts.
create table role_droit (
  role_id uuid not null references role(id),
  droit text not null check (droit ~ '^[a-z_]+(\.[a-z_]+)*$'),
  primary key (role_id, droit)
);

-- ── Comptes ─────────────────────────────────────────────────────────────
-- L'identité (mot de passe, double facteur, révocation) vit dans Keycloak ;
-- SIRI garde le compte, ses rôles et ses droits. Un agent est ouvert par
-- l'administration (courriel), puis rattaché à son identité Keycloak à la
-- première connexion (oidc_sub). Un usager naît à sa première connexion.

create table compte (
  id uuid primary key default gen_random_uuid(),
  espace text not null check (espace in ('agents', 'usagers')),
  oidc_sub text,
  courriel text not null check (courriel = lower(courriel) and courriel ~ '^[^@\s]+@[^@\s]+$'),
  nom text not null check (length(nom) between 1 and 200),
  prenom text,
  actif boolean not null default true,
  cree_le timestamptz not null default now(),
  cree_par uuid references compte(id),
  derniere_connexion_le timestamptz,
  unique (espace, oidc_sub),
  unique (espace, courriel)
);

create table affectation (
  id uuid primary key default gen_random_uuid(),
  compte_id uuid not null references compte(id),
  role_id uuid not null references role(id),
  direction_id uuid references direction(id),
  debut date not null default current_date,
  fin date,
  cree_le timestamptz not null default now(),
  cree_par uuid references compte(id),
  check (fin is null or fin >= debut)
);
create index affectation_compte on affectation (compte_id);

-- Un suppléant reçoit, pendant la période, les tâches et les droits d'étape du titulaire.
create table suppleance (
  id uuid primary key default gen_random_uuid(),
  titulaire_id uuid not null references compte(id),
  suppleant_id uuid not null references compte(id),
  debut date not null,
  fin date not null,
  motif text,
  cree_le timestamptz not null default now(),
  cree_par uuid references compte(id),
  check (titulaire_id <> suppleant_id),
  check (fin >= debut)
);
create index suppleance_suppleant on suppleance (suppleant_id, debut, fin);

-- ── Journal chaîné ──────────────────────────────────────────────────────
-- Chaque événement porte l'empreinte du précédent : effacer, modifier ou
-- intercaler un événement rompt la chaîne, ce que verifier_journal() montre.
-- Le numéro, l'heure et les empreintes sont posés par la base, sous un verrou
-- tenu jusqu'à la fin de la transaction : l'ordre des numéros est l'ordre de
-- la chaîne. L'adresse IP est hors empreinte : elle s'efface après douze mois.

create sequence evenement_id_seq;

create table evenement (
  id bigint primary key,
  survenu_le timestamptz not null,
  compte_id uuid references compte(id),
  action text not null check (action ~ '^[a-z_]+$'),
  entite text,
  entite_id text,
  details jsonb not null default '{}'::jsonb,
  adresse_ip inet,
  precedente bytea,
  empreinte bytea not null
);
create index evenement_entite on evenement (entite, entite_id);
create index evenement_compte on evenement (compte_id, survenu_le);

create function evenement_contenu(
  p_id bigint, p_survenu timestamptz, p_compte uuid, p_action text,
  p_entite text, p_entite_id text, p_details jsonb
) returns bytea language sql stable as $$
  select convert_to(concat_ws(E'\x1f',
    p_id::text,
    to_char(p_survenu at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    coalesce(p_compte::text, ''),
    p_action,
    coalesce(p_entite, ''),
    coalesce(p_entite_id, ''),
    p_details::text), 'UTF8')
$$;

create function evenement_chainer() returns trigger language plpgsql as $$
declare
  v_prec bytea;
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'Le journal s''écrit en isolation « read committed ».';
  end if;
  perform pg_advisory_xact_lock(hashtext('siri.evenement'));
  new.id := nextval('evenement_id_seq');
  new.survenu_le := clock_timestamp();
  select e.empreinte into v_prec from evenement e order by e.id desc limit 1;
  new.precedente := v_prec;
  new.empreinte := digest(coalesce(v_prec, ''::bytea) || evenement_contenu(
    new.id, new.survenu_le, new.compte_id, new.action, new.entite, new.entite_id, new.details), 'sha256');
  return new;
end $$;

create trigger evenement_chainer before insert on evenement
  for each row execute function evenement_chainer();

create function evenement_immuable() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    -- Seul l'effacement de l'adresse IP (purge à douze mois) est permis.
    if (new.id, new.survenu_le, new.compte_id, new.action, new.entite, new.entite_id,
        new.details, new.precedente, new.empreinte)
       is distinct from
       (old.id, old.survenu_le, old.compte_id, old.action, old.entite, old.entite_id,
        old.details, old.precedente, old.empreinte)
       or (new.adresse_ip is not null and new.adresse_ip is distinct from old.adresse_ip) then
      raise exception 'Le journal ne se modifie pas.';
    end if;
    return new;
  end if;
  raise exception 'Le journal ne s''efface pas.';
end $$;

create trigger evenement_immuable before update or delete on evenement
  for each row execute function evenement_immuable();
create trigger evenement_non_vide before truncate on evenement
  for each statement execute function evenement_immuable();

-- Rend chaque événement dont le maillon ou le contenu ne correspond plus.
create function verifier_journal()
returns table (evenement_id bigint, anomalie text) language plpgsql stable as $$
declare
  r record;
  v_prec bytea := null;
begin
  for r in select * from evenement order by id loop
    if r.precedente is distinct from v_prec then
      evenement_id := r.id; anomalie := 'maillon précédent rompu'; return next;
    end if;
    if digest(coalesce(r.precedente, ''::bytea) || evenement_contenu(
         r.id, r.survenu_le, r.compte_id, r.action, r.entite, r.entite_id, r.details), 'sha256')
       <> r.empreinte then
      evenement_id := r.id; anomalie := 'contenu modifié'; return next;
    end if;
    v_prec := r.empreinte;
  end loop;
end $$;

-- Tête de la chaîne : à recopier hors de la base (export, courriel à
-- l'administrateur) pour qu'une réécriture complète reste décelable.
create function tete_journal() returns table (evenement_id bigint, empreinte text)
language sql stable as $$
  select id, encode(empreinte, 'hex') from evenement order by id desc limit 1
$$;

create function purger_adresses_ip() returns integer language sql as $$
  with m as (
    update evenement set adresse_ip = null
    where adresse_ip is not null and survenu_le < now() - interval '12 months'
    returning 1)
  select count(*)::integer from m
$$;

-- ── Défense en profondeur ───────────────────────────────────────────────

do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table %I enable row level security', t);
  end loop;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on all tables in schema public from anon, authenticated';
    execute 'revoke all on all sequences in schema public from anon, authenticated';
    execute 'revoke execute on all functions in schema public from anon, authenticated, public';
  end if;
end $$;
