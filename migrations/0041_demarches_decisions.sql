-- 0041 — Décision des démarches (lot 6, #6b : licences et autorisations).
--
-- La décision favorable d'une démarche s'applique au référentiel par un geste
-- de l'agent qui tient l'étape (« Délivrer ») : ouverture d'un établissement
-- (inscrit, licence délivrée), transfert (nouvelle adresse, licence
-- renouvelée), fermeture (établissement fermé, autorisations retirées),
-- licence du pharmacien responsable, autorisation d'importation. Le geste
-- fait franchir la suite du circuit qui suit le déclencheur
-- « decision_accordee ». La décision ne s'inscrit qu'une fois et ne change
-- plus ; l'histoire des autorisations qu'elle touche s'inscrit dans
-- vie_autorisation, avec la décision qui la fonde.
--
-- Autorisation d'importation : le demandeur déclare les produits à importer
-- (lignes) avant le dépôt ; chaque ligne est rapprochée d'une AMM du
-- référentiel. À la décision, l'agent retient ou écarte chaque ligne.

create table decision_demarche (
  dossier_id uuid primary key references demarche(dossier_id),
  effet text not null check (effet ~ '^[a-z][a-z_]{1,40}$'),
  -- Date d'effet de la décision.
  le date not null,
  -- Autorisation délivrée par la décision (licence, agrément, autorisation d'importation).
  autorisation_id uuid unique references autorisation(id),
  -- Établissement inscrit ou modifié par la décision.
  etablissement_id uuid references etablissement(id),
  -- Ce que la décision a changé (avant, après), lu par l'écran et le journal.
  details jsonb not null default '{}'::jsonb,
  cree_le timestamptz not null default now(),
  cree_par uuid not null references compte(id)
);
create index decision_demarche_etablissement on decision_demarche (etablissement_id) where etablissement_id is not null;

create function decision_demarche_immuable() returns trigger language plpgsql as $$
begin
  raise exception 'Une décision ne se modifie ni ne s''efface.';
end $$;
create trigger decision_demarche_immuable before update or delete or truncate on decision_demarche
  for each statement execute function decision_demarche_immuable();

-- L'histoire d'une autorisation s'inscrit avec l'acte d'homologation qui la
-- fonde, ou avec la décision d'une démarche.
alter table vie_autorisation add column decision_id uuid references decision_demarche(dossier_id);
alter table vie_autorisation drop constraint vie_autorisation_acte_check;
alter table vie_autorisation add constraint vie_autorisation_acte_check
  check (nature in ('saisie', 'fin_suspension', 'expiration') or acte_id is not null or decision_id is not null);
create index vie_autorisation_decision on vie_autorisation (decision_id) where decision_id is not null;

create table ligne_importation (
  id uuid primary key default gen_random_uuid(),
  dossier_id uuid not null references demarche(dossier_id),
  rang smallint not null check (rang between 1 and 100),
  designation text not null check (length(btrim(designation)) between 2 and 300),
  -- Numéro d'AMM déclaré, et l'AMM du référentiel qu'il désigne.
  amm_numero text check (amm_numero is null or length(btrim(amm_numero)) between 2 and 60),
  amm_id uuid references autorisation(id),
  quantite text not null check (length(btrim(quantite)) between 1 and 120),
  -- À la décision : ligne retenue, ou écartée avec un motif.
  retenue boolean,
  motif_ecart text check (motif_ecart is null or length(btrim(motif_ecart)) between 3 and 1000),
  unique (dossier_id, rang),
  check (amm_id is null or amm_numero is not null),
  check ((retenue is distinct from false) or motif_ecart is not null),
  check (retenue is not null or motif_ecart is null)
);

-- Avant le dépôt, la liste se prépare (brouillon : lignes ajoutées, retirées) ;
-- déposée, elle ne change plus, sauf la décision sur chaque ligne, inscrite une fois.
create function ligne_importation_controle() returns trigger language plpgsql as $$
declare
  deposee timestamptz;
begin
  if tg_op = 'INSERT' then
    select deposee_le into deposee from demarche where dossier_id = new.dossier_id;
    if deposee is not null then raise exception 'La démarche est déposée : ses produits ne changent plus.'; end if;
    if new.retenue is not null then raise exception 'Une ligne naît sans décision.'; end if;
    return new;
  end if;
  select deposee_le into deposee from demarche where dossier_id = old.dossier_id;
  if tg_op = 'DELETE' then
    if deposee is not null then raise exception 'La démarche est déposée : ses produits ne s''effacent pas.'; end if;
    return old;
  end if;
  if (new.id, new.dossier_id) is distinct from (old.id, old.dossier_id) then
    raise exception 'Une ligne ne change pas de démarche.';
  end if;
  if deposee is null then
    if new.retenue is not null then raise exception 'La décision sur une ligne suit le dépôt.'; end if;
    return new;
  end if;
  if (new.rang, new.designation, new.amm_numero, new.amm_id, new.quantite)
     is distinct from (old.rang, old.designation, old.amm_numero, old.amm_id, old.quantite)
     or old.retenue is not null then
    raise exception 'La démarche est déposée : seule la décision sur chaque ligne s''inscrit, une fois.';
  end if;
  return new;
end $$;
create trigger ligne_importation_controle before insert or update or delete on ligne_importation
  for each row execute function ligne_importation_controle();

create function ligne_importation_sans_troncature() returns trigger language plpgsql as $$
begin
  raise exception 'Les produits d''une démarche ne s''effacent pas.';
end $$;
create trigger ligne_importation_sans_troncature before truncate on ligne_importation
  for each statement execute function ligne_importation_sans_troncature();

alter table decision_demarche enable row level security;
alter table ligne_importation enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on decision_demarche, ligne_importation from anon, authenticated';
  end if;
end $$;
