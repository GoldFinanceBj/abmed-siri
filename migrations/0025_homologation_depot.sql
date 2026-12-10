-- 0025 — Dépôt des demandes d'homologation (lot 3, #53b).
--
-- Représentation : un compte du portail agit pour une organisation (le
-- titulaire) — responsable, collaborateur ou mandataire, sur tous ses
-- produits ou certains seulement. L'agence l'enregistre sur la foi du mandat ;
-- un responsable y ajoute ses collaborateurs. Elle ne s'efface pas : elle
-- prend fin (date de fin avancée, jamais repoussée).
--
-- Demande d'homologation : le complément d'un dossier de la fonction rs
-- (1:1). Elle garde la version des réglages sous laquelle elle a été ouverte,
-- le type de demande, le canal, l'autorisation visée (renouvellement,
-- variation, prix), l'identification du produit et le formulaire déclarés.
-- Ce que le demandeur a déposé ne change plus une fois la demande déposée.
--
-- Paiement : la redevance (puis les pénalités), réglée par la plateforme
-- nationale des services publics ou à l'agence (quittance). Un paiement
-- reçu ne change plus ; un paiement attendu aboutit, échoue ou est annulé.

create table representation (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references organisation(id),
  compte_id uuid not null references compte(id),
  qualite text not null check (qualite in ('responsable', 'collaborateur', 'mandataire')),
  -- Périmètre : tous les produits du titulaire (null) ou ceux-ci, plus les
  -- demandes que le compte a lui-même déposées.
  produits uuid[] check (produits is null or cardinality(produits) between 1 and 500),
  -- Mandat ou lettre qui fonde la représentation (référence, date).
  reference text check (reference is null or length(btrim(reference)) between 2 and 300),
  debut timestamptz not null default now(),
  fin timestamptz,
  cree_le timestamptz not null default now(),
  cree_par uuid not null references compte(id),
  fin_par uuid references compte(id),
  check (fin is null or fin >= debut),
  check ((fin_par is null) or (fin is not null))
);
-- Une seule représentation sans fin par compte et par organisation.
create unique index representation_ouverte on representation (organisation_id, compte_id) where fin is null;
create index representation_compte on representation (compte_id);

create function representation_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Une représentation ne s''efface pas : y mettre fin.'; end if;
  if tg_op = 'INSERT' then
    if not exists (select 1 from compte where id = new.compte_id and espace = 'usagers') then
      raise exception 'Seul un compte du portail représente une organisation.';
    end if;
    return new;
  end if;
  if (new.id, new.organisation_id, new.compte_id, new.qualite, new.produits, new.reference, new.debut, new.cree_le, new.cree_par)
     is distinct from (old.id, old.organisation_id, old.compte_id, old.qualite, old.produits, old.reference, old.debut, old.cree_le, old.cree_par) then
    raise exception 'Une représentation ne se modifie pas : y mettre fin et en enregistrer une nouvelle.';
  end if;
  -- La fin s'avance, elle ne se repousse ni ne s'efface.
  if old.fin is not null and (new.fin is null or new.fin > old.fin) then
    raise exception 'La fin d''une représentation ne se repousse pas : en enregistrer une nouvelle.';
  end if;
  return new;
end $$;
create trigger representation_controle before insert or update or delete on representation
  for each row execute function representation_controle();

create table demande_homologation (
  dossier_id uuid primary key references dossier(id),
  parametre_id uuid not null references parametre_homologation(id),
  type_code text not null check (type_code ~ '^[a-z0-9][a-z0-9_]{1,40}$'),
  famille text not null check (famille in ('initiale', 'renouvellement', 'variation', 'prix', 'temporaire')),
  canal text not null check (canal in ('portail', 'hors_plateforme')),
  -- Au portail : la représentation sous laquelle le compte a ouvert la demande.
  representation_id uuid references representation(id),
  -- Renouvellement, variation, prix : l'autorisation visée.
  autorisation_id uuid references autorisation(id),
  -- Identification du produit déclarée (nom, forme, voie, substances, fabricant).
  produit jsonb not null default '{}'::jsonb,
  -- Champs du formulaire propres au type (code → valeur).
  formulaire jsonb not null default '{}'::jsonb,
  -- Nature d'une variation : fixée à l'examen par l'agence.
  nature_variation text,
  -- Redevance due, figée à l'ouverture (FCFA).
  redevance integer not null check (redevance >= 0),
  -- Jour du dépôt : pièces obligatoires jointes et redevance réglée.
  depose_le date,
  cree_le timestamptz not null default now(),
  check ((canal = 'portail') = (representation_id is not null)),
  check ((famille in ('renouvellement', 'variation', 'prix')) = (autorisation_id is not null)),
  check (nature_variation is null or famille = 'variation')
);
create index demande_homologation_autorisation on demande_homologation (autorisation_id) where autorisation_id is not null;

create function demande_homologation_immuable() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Une demande d''homologation ne s''efface pas : abandonner le dossier.'; end if;
  if (new.dossier_id, new.parametre_id, new.type_code, new.famille, new.canal, new.representation_id, new.autorisation_id,
      new.redevance, new.cree_le)
     is distinct from (old.dossier_id, old.parametre_id, old.type_code, old.famille, old.canal, old.representation_id,
      old.autorisation_id, old.redevance, old.cree_le) then
    raise exception 'Le type, le titulaire et la redevance d''une demande ne changent pas : en ouvrir une autre.';
  end if;
  if old.depose_le is not null then
    if new.depose_le is distinct from old.depose_le or new.produit is distinct from old.produit or new.formulaire is distinct from old.formulaire then
      raise exception 'Une demande déposée ne se modifie plus : ce qui change passe par les échanges et les pièces.';
    end if;
  end if;
  -- La nature d'une variation se fixe une fois.
  if old.nature_variation is not null and new.nature_variation is distinct from old.nature_variation then
    raise exception 'La nature de la variation est déjà fixée.';
  end if;
  return new;
end $$;
create trigger demande_homologation_immuable before update or delete on demande_homologation
  for each row execute function demande_homologation_immuable();

create table paiement (
  id uuid primary key default gen_random_uuid(),
  dossier_id uuid not null references dossier(id),
  objet text not null check (objet in ('redevance', 'penalite')),
  montant integer not null check (montant > 0),
  -- Référence donnée par SIRI (numéro du dossier, objet, essai).
  reference text not null unique check (reference ~ '^[A-Z0-9-]{4,60}$'),
  canal text not null check (canal in ('pnsp', 'hors_plateforme', 'simulation')),
  statut text not null default 'attendu' check (statut in ('attendu', 'paye', 'echec', 'annule')),
  cree_le timestamptz not null default now(),
  cree_par uuid not null references compte(id),
  paye_le timestamptz,
  -- Identifiant de la transaction à la plateforme, ou numéro de quittance.
  transaction text check (transaction is null or length(btrim(transaction)) between 2 and 120),
  -- Agent qui a enregistré une quittance.
  saisi_par uuid references compte(id),
  check ((statut = 'paye') = (paye_le is not null)),
  check (statut <> 'paye' or transaction is not null),
  check ((canal = 'hors_plateforme') = (saisi_par is not null))
);
-- Un paiement en cours ou reçu par objet : un essai échoué ou annulé se refait.
create unique index paiement_vivant on paiement (dossier_id, objet) where statut in ('attendu', 'paye');

create function paiement_immuable() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Un paiement ne s''efface pas.'; end if;
  if (new.id, new.dossier_id, new.objet, new.montant, new.reference, new.canal, new.cree_le, new.cree_par, new.saisi_par)
     is distinct from (old.id, old.dossier_id, old.objet, old.montant, old.reference, old.canal, old.cree_le, old.cree_par, old.saisi_par) then
    raise exception 'Un paiement ne se modifie pas.';
  end if;
  if old.statut <> 'attendu' and row(new.*) is distinct from row(old.*) then
    raise exception 'Un paiement reçu, échoué ou annulé ne change plus.';
  end if;
  return new;
end $$;
create trigger paiement_immuable before update or delete on paiement
  for each row execute function paiement_immuable();

create function depot_sans_troncature() returns trigger language plpgsql as $$
begin
  raise exception 'Les représentations, demandes et paiements ne s''effacent pas.';
end $$;
create trigger representation_sans_troncature before truncate on representation
  for each statement execute function depot_sans_troncature();
create trigger demande_homologation_sans_troncature before truncate on demande_homologation
  for each statement execute function depot_sans_troncature();
create trigger paiement_sans_troncature before truncate on paiement
  for each statement execute function depot_sans_troncature();

alter table representation enable row level security;
alter table demande_homologation enable row level security;
alter table paiement enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on representation, demande_homologation, paiement from anon, authenticated';
  end if;
end $$;
