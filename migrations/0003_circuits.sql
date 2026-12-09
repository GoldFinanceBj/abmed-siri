-- 0003 — Moteur de circuits : calendrier des jours fériés, circuits
-- versionnés, dossiers, étapes franchies, échéancier (relances, dépassements,
-- escalades). Commun aux neuf fonctions GBT.
--
-- Un circuit se paramètre sans code : sa définition (étapes, rôles, délais,
-- transitions) est un document JSON contrôlé par modules/circuits/definition.ts.
-- Une version publiée ne change plus ; un dossier reste attaché à la version
-- sous laquelle il a été ouvert.

create table calendrier_ferie (
  jour date primary key,
  libelle text not null
);

create table circuit (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[a-z0-9][a-z0-9_-]{1,60}$'),
  fonction text not null check (fonction in ('nrs', 'rs', 'ri', 'li', 'mc', 'vl', 'ct', 'lt', 'lr', 'transverse')),
  libelle text not null,
  cree_le timestamptz not null default now(),
  cree_par uuid references compte(id)
);

create table circuit_version (
  id uuid primary key default gen_random_uuid(),
  circuit_id uuid not null references circuit(id),
  numero integer not null check (numero > 0),
  statut text not null default 'brouillon' check (statut in ('brouillon', 'publiee', 'retiree')),
  definition jsonb not null,
  cree_le timestamptz not null default now(),
  cree_par uuid references compte(id),
  publiee_le timestamptz,
  publiee_par uuid references compte(id),
  unique (circuit_id, numero)
);
-- Une seule version en vigueur par circuit.
create unique index circuit_version_en_vigueur on circuit_version (circuit_id) where statut = 'publiee';

create function circuit_version_immuable() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.statut <> 'brouillon' then raise exception 'Une version publiée ne s''efface pas.'; end if;
    return old;
  end if;
  if old.statut = 'brouillon' then return new; end if;
  -- Publiée ou retirée : seul le retrait d'une version publiée s'inscrit.
  if (new.circuit_id, new.numero, new.definition, new.publiee_le, new.publiee_par)
     is distinct from (old.circuit_id, old.numero, old.definition, old.publiee_le, old.publiee_par)
     or not (new.statut = old.statut or (old.statut = 'publiee' and new.statut = 'retiree')) then
    raise exception 'Une version publiée ne se modifie pas : en créer une nouvelle.';
  end if;
  return new;
end $$;
create trigger circuit_version_immuable before update or delete on circuit_version
  for each row execute function circuit_version_immuable();

-- Numéros de dossier : RS-2027-00042, par fonction et par année.
create table compteur_dossier (
  fonction text not null,
  annee integer not null,
  dernier integer not null default 0,
  primary key (fonction, annee)
);

create table dossier (
  id uuid primary key default gen_random_uuid(),
  numero text not null unique,
  fonction text not null,
  circuit_version_id uuid not null references circuit_version(id),
  etape_code text not null,
  statut text not null default 'en_cours' check (statut in ('en_cours', 'clos', 'abandonne')),
  objet text not null check (length(objet) between 2 and 500),
  donnees jsonb not null default '{}'::jsonb,
  demandeur_id uuid references compte(id),
  organisation_id uuid references organisation(id),
  produit_id uuid references produit(id),
  etablissement_id uuid references etablissement(id),
  date_depot date not null,
  -- Délai réglementaire global, en jours ouvrés, et jours d'horloge arrêtée
  -- (étapes à la main du demandeur) qui le prolongent.
  delai_global_jours integer check (delai_global_jours is null or delai_global_jours > 0),
  jours_arret integer not null default 0 check (jours_arret >= 0),
  echeance_globale date,
  ouvert_le timestamptz not null default now(),
  cree_par uuid references compte(id),
  clos_le timestamptz
);
create index dossier_fonction on dossier (fonction, statut);
create index dossier_demandeur on dossier (demandeur_id);

create table etape_dossier (
  id uuid primary key default gen_random_uuid(),
  dossier_id uuid not null references dossier(id),
  etape_code text not null,
  role_code text,
  acteur text not null check (acteur in ('agence', 'demandeur', 'systeme')),
  attribue_a uuid references compte(id),
  entree_le timestamptz not null default now(),
  date_entree date not null,
  echeance date,
  sortie_le timestamptz,
  date_sortie date,
  action text,
  motif text,
  par_compte_id uuid references compte(id),
  check ((sortie_le is null) = (action is null))
);
-- Une seule étape ouverte par dossier (circuits séquentiels en V1).
create unique index etape_dossier_ouverte on etape_dossier (dossier_id) where sortie_le is null;
create index etape_dossier_corbeille on etape_dossier (role_code, attribue_a) where sortie_le is null;

-- Une étape franchie ne se réécrit pas : seule sa clôture s'inscrit, une fois.
create function etape_dossier_immuable() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Une étape de dossier ne s''efface pas.'; end if;
  if old.sortie_le is not null then raise exception 'Une étape franchie ne se modifie pas.'; end if;
  if (new.dossier_id, new.etape_code, new.role_code, new.acteur, new.entree_le, new.date_entree, new.echeance)
     is distinct from (old.dossier_id, old.etape_code, old.role_code, old.acteur, old.entree_le, old.date_entree, old.echeance) then
    raise exception 'Seuls l''attribution et la clôture d''une étape se modifient.';
  end if;
  return new;
end $$;
create trigger etape_dossier_immuable before update or delete on etape_dossier
  for each row execute function etape_dossier_immuable();

-- Échéancier : relances avant l'échéance, dépassement, escalade. Traité par
-- un point d'entrée appelé chaque jour (cron) : modules/circuits/echeancier.ts.
create table tache_planifiee (
  id uuid primary key default gen_random_uuid(),
  type text not null check (type in ('relance', 'depassement', 'escalade')),
  dossier_id uuid not null references dossier(id),
  etape_dossier_id uuid not null references etape_dossier(id),
  du_le date not null,
  destinataire_role text,
  traitee_le timestamptz,
  resultat text check (resultat is null or resultat in ('faite', 'sans_objet')),
  unique (etape_dossier_id, type, du_le)
);
create index tache_planifiee_due on tache_planifiee (du_le) where traitee_le is null;

alter table autorisation add column dossier_id uuid references dossier(id);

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
