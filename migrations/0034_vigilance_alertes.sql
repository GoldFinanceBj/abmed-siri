-- 0034 — Alertes sur les produits de qualité inférieure ou falsifiés
-- (lot 4, #76e ; VIG-06, SUR-02, HOM-12, GBT-SR03.02, ERG-04).
--
-- Une alerte se rédige (brouillon : rien ne sort), puis se diffuse :
--   - au public, si l'agence le décide : la vue alertes_publiques, lue par
--     la page publique « Alertes » sans compte ;
--   - aux établissements des catégories visées (officines, grossistes…) :
--     une ligne destinataire_alerte par établissement ; les comptes du portail
--     qui représentent son organisation sont prévenus et accusent réception
--     au portail ; pour les autres, l'agence inscrit l'accusé reçu hors
--     plateforme (date, canal) ;
--   - aux partenaires (douanes, OMS…), inscrits à la main avec le canal et la
--     date de transmission, puis leur accusé.
-- Chaque accusé dit si l'établissement détient les lots (aucun, mis en
-- quarantaine, retournés) : c'est la vérification du retrait (SUR-02).
-- Une alerte diffusée ne change plus : on la complète (texte publié, daté)
-- ou on la lève (motif publié). Rien ne s'efface.

create table compteur_alerte (
  annee integer primary key check (annee between 2000 and 2999),
  dernier integer not null check (dernier > 0)
);

create table alerte_qualite (
  id uuid primary key default gen_random_uuid(),
  numero text not null unique check (numero ~ '^AL [0-9]{4}-[0-9]{2,}$'),
  -- Typologie de l'OMS : qualité inférieure, non autorisé (non enregistré), falsifié.
  nature text not null check (nature in ('qualite_inferieure', 'non_autorise', 'falsifie')),
  -- Ce que voit le public : un titre, le produit tel qu'il circule, les lots, ce qui est constaté, la conduite à tenir.
  titre text not null check (length(btrim(titre)) between 3 and 200),
  designation text not null check (length(btrim(designation)) between 2 and 300),
  produit_id uuid references produit(id),
  lots text[] not null default '{}' check (cardinality(lots) <= 100 and not ('' = any (lots))),
  fabricant_declare text check (fabricant_declare is null or length(btrim(fabricant_declare)) between 2 and 300),
  description text not null check (length(btrim(description)) between 3 and 4000),
  conseil text not null check (length(btrim(conseil)) between 3 and 2000),
  -- Jamais publiée.
  note_interne text check (note_interne is null or length(btrim(note_interne)) between 3 and 4000),
  -- Mesure demandée, telle que les réglages la nommaient.
  mesure_code text not null check (mesure_code ~ '^[a-z][a-z0-9_]{0,39}$'),
  mesure_libelle text not null check (length(btrim(mesure_libelle)) between 2 and 120),
  origine text not null check (origine in ('signal', 'cas', 'signalement', 'surveillance', 'autre_autorite', 'autre')),
  signal_id uuid references signal_vigilance(id),
  cas_id uuid references cas_vigilance(id),
  precision_origine text check (precision_origine is null or length(btrim(precision_origine)) between 3 and 300),
  parametre_id uuid references parametre_vigilance(id),
  redigee_le timestamptz not null default now(),
  redigee_par uuid not null references compte(id),
  etat text not null default 'brouillon' check (etat in ('brouillon', 'diffusee', 'levee', 'abandonnee')),
  -- Diffusion : au public ou non, catégories d'établissements et départements visés (null : tous).
  publique boolean,
  categories text[] check (categories is null or cardinality(categories) <= 40),
  departements text[] check (departements is null or cardinality(departements) between 1 and 40),
  diffusee_le timestamptz,
  diffusee_par uuid references compte(id),
  -- Accusés attendus avant ce jour ; dépassé, une relance part une fois, seule.
  accuses_avant date,
  relance_auto_le timestamptz,
  levee_le timestamptz,
  levee_par uuid references compte(id),
  motif_levee text check (motif_levee is null or length(btrim(motif_levee)) between 3 and 2000),
  abandonnee_le timestamptz,
  abandonnee_par uuid references compte(id),
  motif_abandon text check (motif_abandon is null or length(btrim(motif_abandon)) between 3 and 500),
  check ((origine = 'signal') = (signal_id is not null)),
  check ((origine = 'cas') = (cas_id is not null)),
  check ((etat in ('diffusee', 'levee')) = (diffusee_le is not null)),
  check ((diffusee_le is null) = (diffusee_par is null) and (diffusee_le is null) = (publique is null)
         and (diffusee_le is null) = (categories is null) and (diffusee_le is null) = (accuses_avant is null)),
  check (departements is null or diffusee_le is not null),
  check ((etat = 'levee') = (levee_le is not null)),
  check ((levee_le is null) = (levee_par is null) and (levee_le is null) = (motif_levee is null)),
  check ((etat = 'abandonnee') = (abandonnee_le is not null)),
  check ((abandonnee_le is null) = (abandonnee_par is null) and (abandonnee_le is null) = (motif_abandon is null)),
  check (relance_auto_le is null or diffusee_le is not null)
);
create index alerte_qualite_etat on alerte_qualite (etat, diffusee_le desc);
create index alerte_qualite_accuses on alerte_qualite (accuses_avant) where etat = 'diffusee' and relance_auto_le is null;
create index alerte_qualite_produit on alerte_qualite (produit_id) where produit_id is not null;
create index alerte_qualite_signal on alerte_qualite (signal_id) where signal_id is not null;

-- Un destinataire de l'alerte : un établissement du référentiel ou un partenaire nommé.
create table destinataire_alerte (
  id uuid primary key default gen_random_uuid(),
  alerte_id uuid not null references alerte_qualite(id),
  etablissement_id uuid references etablissement(id),
  partenaire text check (partenaire is null or length(btrim(partenaire)) between 2 and 200),
  transmis_le timestamptz not null default now(),
  transmis_par uuid not null references compte(id),
  -- plateforme : prévenu par SIRI (comptes du portail) ; sinon, comment l'agence l'a transmise.
  canal text not null check (canal in ('plateforme', 'courriel', 'courrier', 'telephone', 'visite', 'autre')),
  -- Comptes du portail prévenus à la diffusion (0 : à joindre hors plateforme).
  comptes_prevenus integer not null default 0 check (comptes_prevenus >= 0),
  relance_le timestamptz,
  relances integer not null default 0 check (relances >= 0),
  -- Accusé de réception : au portail (plateforme) ou reçu hors plateforme et inscrit par l'agence.
  accuse_le timestamptz,
  accuse_par uuid references compte(id),
  accuse_recu_le date,
  accuse_canal text check (accuse_canal is null or accuse_canal in ('plateforme', 'courriel', 'courrier', 'telephone', 'visite', 'autre')),
  -- Vérification du retrait : l'établissement détient-il les lots ?
  detention text check (detention is null or detention in ('aucun', 'quarantaine', 'retourne')),
  quantite integer check (quantite is null or quantite between 0 and 100000000),
  observation text check (observation is null or length(btrim(observation)) between 3 and 1000),
  check ((etablissement_id is null) <> (partenaire is null)),
  check (etablissement_id is not null or canal <> 'plateforme'),
  check ((accuse_le is null) = (accuse_par is null) and (accuse_le is null) = (accuse_recu_le is null) and (accuse_le is null) = (accuse_canal is null)),
  check (accuse_le is not null or (detention is null and quantite is null and observation is null)),
  check (quantite is null or detention in ('quarantaine', 'retourne')),
  check ((relance_le is null) = (relances = 0))
);
create unique index destinataire_alerte_etablissement on destinataire_alerte (alerte_id, etablissement_id) where etablissement_id is not null;
create unique index destinataire_alerte_partenaire on destinataire_alerte (alerte_id, lower(btrim(partenaire))) where partenaire is not null;
create index destinataire_alerte_attente on destinataire_alerte (alerte_id) where accuse_le is null;
create index destinataire_alerte_par_etablissement on destinataire_alerte (etablissement_id) where etablissement_id is not null;

-- Chaque geste de l'agence sur une alerte, dans l'ordre. Un complément (nature
-- « complement ») est publié avec l'alerte : son motif est le texte public.
create table geste_alerte (
  id uuid primary key default gen_random_uuid(),
  ordre bigint generated always as identity,
  alerte_id uuid not null references alerte_qualite(id),
  nature text not null check (nature in (
    'redaction', 'modification', 'abandon', 'diffusion', 'transmission', 'accuse', 'relance', 'relance_auto', 'complement', 'levee')),
  le timestamptz not null default now(),
  par uuid references compte(id),
  motif text check (motif is null or length(btrim(motif)) between 3 and 4000),
  details jsonb not null default '{}' check (jsonb_typeof(details) = 'object')
);
create index geste_alerte_alerte on geste_alerte (alerte_id, ordre);

create function alerte_qualite_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Une alerte ne s''efface pas : l''abandonner (brouillon) ou la lever.'; end if;
  if tg_op = 'INSERT' then
    if new.etat <> 'brouillon' or new.diffusee_le is not null or new.levee_le is not null or new.abandonnee_le is not null or new.relance_auto_le is not null then
      raise exception 'Une alerte naît en brouillon.';
    end if;
    return new;
  end if;
  if (new.id, new.numero, new.redigee_le, new.redigee_par) is distinct from (old.id, old.numero, old.redigee_le, old.redigee_par) then
    raise exception 'Le numéro et l''auteur d''une alerte ne changent pas.';
  end if;
  if old.etat in ('levee', 'abandonnee') then raise exception 'Une alerte levée ou abandonnée ne change plus.'; end if;
  if old.etat = 'diffusee' then
    if (new.nature, new.titre, new.designation, new.produit_id, new.lots, new.fabricant_declare, new.description, new.conseil, new.note_interne,
        new.mesure_code, new.mesure_libelle, new.origine, new.signal_id, new.cas_id, new.precision_origine, new.parametre_id,
        new.publique, new.categories, new.departements, new.diffusee_le, new.diffusee_par, new.accuses_avant)
       is distinct from
       (old.nature, old.titre, old.designation, old.produit_id, old.lots, old.fabricant_declare, old.description, old.conseil, old.note_interne,
        old.mesure_code, old.mesure_libelle, old.origine, old.signal_id, old.cas_id, old.precision_origine, old.parametre_id,
        old.publique, old.categories, old.departements, old.diffusee_le, old.diffusee_par, old.accuses_avant) then
      raise exception 'Une alerte diffusée ne se modifie pas : la compléter ou la lever.';
    end if;
    if new.etat not in ('diffusee', 'levee') then raise exception 'Une alerte diffusée ne peut qu''être levée.'; end if;
    if old.relance_auto_le is not null and new.relance_auto_le is distinct from old.relance_auto_le then
      raise exception 'La relance de cette alerte est déjà partie.';
    end if;
  end if;
  return new;
end $$;
create trigger alerte_qualite_controle before insert or update or delete on alerte_qualite
  for each row execute function alerte_qualite_controle();

create function destinataire_alerte_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Un destinataire d''alerte ne s''efface pas.'; end if;
  if tg_op = 'INSERT' then
    if not exists (select 1 from alerte_qualite where id = new.alerte_id and etat = 'diffusee') then
      raise exception 'Seule une alerte diffusée, non levée, reçoit des destinataires.';
    end if;
    if new.relance_le is not null or new.relances <> 0 then raise exception 'Un destinataire naît sans relance.'; end if;
    return new;
  end if;
  if (new.id, new.alerte_id, new.etablissement_id, new.partenaire, new.transmis_le, new.transmis_par, new.canal, new.comptes_prevenus)
     is distinct from (old.id, old.alerte_id, old.etablissement_id, old.partenaire, old.transmis_le, old.transmis_par, old.canal, old.comptes_prevenus) then
    raise exception 'La transmission d''une alerte ne se modifie pas.';
  end if;
  if old.accuse_le is not null and (new.accuse_le, new.accuse_par, new.accuse_recu_le, new.accuse_canal, new.detention, new.quantite, new.observation)
     is distinct from (old.accuse_le, old.accuse_par, old.accuse_recu_le, old.accuse_canal, old.detention, old.quantite, old.observation) then
    raise exception 'Cet accusé de réception est déjà inscrit.';
  end if;
  if new.relances < old.relances or (new.relance_le is distinct from old.relance_le and new.relances <> old.relances + 1) then
    raise exception 'Une relance s''ajoute aux précédentes.';
  end if;
  return new;
end $$;
create trigger destinataire_alerte_controle before insert or update or delete on destinataire_alerte
  for each row execute function destinataire_alerte_controle();

create trigger geste_alerte_ajout_seul before update or delete on geste_alerte
  for each row execute function vigilance_ajout_seul();
create trigger compteur_alerte_sans_troncature before truncate on compteur_alerte
  for each statement execute function vigilance_sans_troncature();
create trigger alerte_qualite_sans_troncature before truncate on alerte_qualite
  for each statement execute function vigilance_sans_troncature();
create trigger destinataire_alerte_sans_troncature before truncate on destinataire_alerte
  for each statement execute function vigilance_sans_troncature();
create trigger geste_alerte_sans_troncature before truncate on geste_alerte
  for each statement execute function vigilance_sans_troncature();

-- Ce que voit le public : les alertes diffusées au public (levées comprises), sans la note interne ni l'origine.
create view alertes_publiques as
  select a.id, a.numero, a.nature, a.titre, a.designation, a.lots, a.fabricant_declare, a.description, a.conseil,
         a.mesure_libelle, a.diffusee_le, a.levee_le, a.motif_levee
  from alerte_qualite a
  where a.publique and a.etat in ('diffusee', 'levee');

-- Les compléments publiés de ces alertes.
create view complements_alertes_publiques as
  select g.alerte_id, g.le, g.motif as texte
  from geste_alerte g join alerte_qualite a on a.id = g.alerte_id
  where g.nature = 'complement' and a.publique and a.etat in ('diffusee', 'levee');

alter table compteur_alerte enable row level security;
alter table alerte_qualite enable row level security;
alter table destinataire_alerte enable row level security;
alter table geste_alerte enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on compteur_alerte, alerte_qualite, destinataire_alerte, geste_alerte, alertes_publiques, complements_alertes_publiques from anon, authenticated';
  end if;
end $$;
