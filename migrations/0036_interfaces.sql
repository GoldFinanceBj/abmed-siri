-- 0036 — Passerelle d'interfaces et API v1 (lot 5, #5a ; TEC-06, TEC-07, PAR-06, REF-09).
--
-- Les systèmes tiers (douanes, traçabilité, laboratoire national, Agence
-- africaine du médicament, plateforme des services publics, VigiFlow) passent
-- par des connecteurs que l'administrateur ouvre, règle et coupe depuis la
-- console des interfaces. Un connecteur « api » est appelé par le partenaire
-- sur /api/v1 avec un jeton qui lui est propre ; un connecteur « fichiers »
-- échange des fichiers déposés par un agent (VigiFlow aujourd'hui) ; un
-- connecteur « service » est un service que SIRI appelle (PNSP, à venir).
--
-- Coupure sélective : un connecteur coupé refuse aussitôt tous ses jetons
-- (et, pour VigiFlow, la préparation des envois et l'import des lots), sans
-- toucher aux autres. Le réglage d'un connecteur prend effet tout de suite et
-- s'inscrit au journal : c'est de l'exploitation, pas une règle métier, et une
-- coupure ne peut pas attendre la publication d'un brouillon.
--
-- Un jeton ne se garde jamais en clair : son empreinte SHA-256 seulement, et
-- un préfixe lisible pour le reconnaître. Il porte des portées, bornées à
-- celles du connecteur au moment de l'appel. Il ne s'efface pas : il expire
-- ou se révoque, une fois. Le renouveler en crée un nouveau et laisse
-- l'ancien valable 24 heures, le temps que le partenaire bascule.
--
-- Chaque appel s'inscrit dans `appel_api`, accepté ou refusé, en ajout seul
-- (l'adresse IP s'efface à douze mois, comme celles du journal).

create table connecteur (
  code text primary key check (code ~ '^[a-z][a-z0-9_]{1,39}$'),
  libelle text not null check (length(btrim(libelle)) between 2 and 160),
  -- Ce qui est échangé, en une phrase.
  objet text not null check (length(btrim(objet)) between 2 and 300),
  -- Vu de SIRI : sortant (SIRI fournit), entrant (SIRI reçoit), deux sens.
  sens text not null check (sens in ('sortant', 'entrant', 'deux_sens')),
  mode text not null check (mode in ('api', 'fichiers', 'service')),
  etat text not null default 'prevu' check (etat in ('prevu', 'ouvert', 'coupe')),
  environnement text not null default 'recette' check (environnement in ('recette', 'production')),
  adresse text check (adresse is null or adresse ~ '^https://[^\s/?#]+[^\s]*$' and length(adresse) <= 500),
  authentification text not null default 'jeton' check (authentification in ('jeton', 'certificat', 'oauth2')),
  frequence text not null default 'temps_reel' check (frequence in ('temps_reel', 'horaire', 'nuit')),
  -- Portées que les jetons de ce connecteur peuvent porter (connecteurs « api »).
  portees text[] not null default '{}' check (portees <@ array['repertoire.lire', 'referentiels.lire', 'alertes.lire']),
  -- Appels permis par minute et par jeton.
  limite_minute integer not null default 120 check (limite_minute between 1 and 6000),
  coupe_le timestamptz,
  coupe_par uuid references compte(id),
  motif_coupure text check (length(btrim(motif_coupure)) between 3 and 500),
  modifie_le timestamptz not null default now(),
  modifie_par uuid references compte(id),
  check ((etat = 'coupe') = (coupe_le is not null)),
  check ((coupe_le is null) = (motif_coupure is null)),
  check (mode = 'api' or cardinality(portees) = 0)
);

create table jeton_api (
  id uuid primary key default gen_random_uuid(),
  connecteur text not null references connecteur(code),
  libelle text not null check (length(btrim(libelle)) between 2 and 160),
  -- Le début du jeton, affiché pour le reconnaître (« siri_bj_k3J9x2Qa »).
  prefixe text not null unique check (prefixe ~ '^siri_[a-z]{2}_[A-Za-z0-9]{8}$'),
  empreinte bytea not null unique check (octet_length(empreinte) = 32),
  portees text[] not null check (cardinality(portees) > 0 and portees <@ array['repertoire.lire', 'referentiels.lire', 'alertes.lire']),
  cree_le timestamptz not null default now(),
  cree_par uuid not null references compte(id),
  expire_le timestamptz not null,
  remplace_id uuid references jeton_api(id),
  revoque_le timestamptz,
  revoque_par uuid references compte(id),
  motif_revocation text check (length(btrim(motif_revocation)) between 3 and 500),
  dernier_appel_le timestamptz,
  check (expire_le > cree_le),
  check (num_nulls(revoque_le, revoque_par, motif_revocation) in (0, 3))
);
create index jeton_api_connecteur on jeton_api (connecteur, cree_le desc);

create table appel_api (
  id bigint generated always as identity primary key,
  le timestamptz not null default now(),
  connecteur text references connecteur(code),
  jeton_id uuid references jeton_api(id),
  methode text not null check (methode ~ '^[A-Z]{3,7}$'),
  chemin text not null check (length(chemin) between 1 and 500),
  statut smallint not null check (statut between 100 and 599),
  duree_ms integer not null check (duree_ms >= 0),
  -- Éléments rendus (listes) ; nul pour un refus.
  elements integer check (elements >= 0),
  -- Raison d'un refus.
  motif text check (motif in (
    'jeton_absent', 'jeton_inconnu', 'jeton_expire', 'jeton_revoque', 'connecteur_prevu', 'connecteur_coupe',
    'portee', 'limite', 'requete', 'introuvable', 'erreur')),
  adresse_ip inet,
  check (jeton_id is null or connecteur is not null)
);
create index appel_api_recents on appel_api (le desc);
create index appel_api_connecteur on appel_api (connecteur, le desc);
create index appel_api_jeton on appel_api (jeton_id, le desc) where jeton_id is not null;

-- Un connecteur ne s'efface pas et garde son code.
create function connecteur_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Un connecteur ne s''efface pas : il se coupe.'; end if;
  if new.code is distinct from old.code or new.mode is distinct from old.mode then
    raise exception 'Le code et le mode d''un connecteur ne changent pas.';
  end if;
  return new;
end $$;
create trigger connecteur_controle before update or delete on connecteur
  for each row execute function connecteur_controle();

-- Un jeton ne change plus : seuls s'inscrivent la révocation (une fois),
-- l'avancement de l'expiration (renouvellement) et l'heure du dernier appel.
create function jeton_api_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Un jeton ne s''efface pas : il se révoque.'; end if;
  if (new.id, new.connecteur, new.libelle, new.prefixe, new.empreinte, new.portees, new.cree_le, new.cree_par, new.remplace_id)
     is distinct from
     (old.id, old.connecteur, old.libelle, old.prefixe, old.empreinte, old.portees, old.cree_le, old.cree_par, old.remplace_id) then
    raise exception 'Un jeton ne change plus : il se révoque ou se renouvelle.';
  end if;
  if old.revoque_le is not null
     and (new.revoque_le, new.revoque_par, new.motif_revocation) is distinct from (old.revoque_le, old.revoque_par, old.motif_revocation) then
    raise exception 'Ce jeton est déjà révoqué.';
  end if;
  if new.expire_le > old.expire_le then
    raise exception 'L''expiration d''un jeton ne se repousse pas : créez-en un nouveau.';
  end if;
  if old.dernier_appel_le is not null and (new.dernier_appel_le is null or new.dernier_appel_le < old.dernier_appel_le) then
    raise exception 'L''heure du dernier appel ne recule pas.';
  end if;
  return new;
end $$;
create trigger jeton_api_controle before update or delete on jeton_api
  for each row execute function jeton_api_controle();

-- Le suivi des appels est en ajout seul, sauf la purge des adresses IP.
create function appel_api_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE'
     and (new.id, new.le, new.connecteur, new.jeton_id, new.methode, new.chemin, new.statut, new.duree_ms, new.elements, new.motif)
         is not distinct from
         (old.id, old.le, old.connecteur, old.jeton_id, old.methode, old.chemin, old.statut, old.duree_ms, old.elements, old.motif)
     and new.adresse_ip is null then
    return new;
  end if;
  raise exception 'Le suivi des appels ne se modifie pas.';
end $$;
create trigger appel_api_controle before update or delete on appel_api
  for each row execute function appel_api_controle();

create function interfaces_sans_troncature() returns trigger language plpgsql as $$
begin
  raise exception 'Les connecteurs, jetons et appels ne s''effacent pas.';
end $$;
create trigger connecteur_sans_troncature before truncate on connecteur
  for each statement execute function interfaces_sans_troncature();
create trigger jeton_api_sans_troncature before truncate on jeton_api
  for each statement execute function interfaces_sans_troncature();
create trigger appel_api_sans_troncature before truncate on appel_api
  for each statement execute function interfaces_sans_troncature();

-- Les adresses IP des appels s'effacent à douze mois, comme celles du journal.
create or replace function purger_adresses_ip() returns integer language sql as $$
  with m as (
    update evenement set adresse_ip = null
    where adresse_ip is not null and survenu_le < now() - interval '12 months'
    returning 1),
  a as (
    update appel_api set adresse_ip = null
    where adresse_ip is not null and le < now() - interval '12 months'
    returning 1)
  select ((select count(*) from m) + (select count(*) from a))::integer
$$;

-- Les connecteurs prévus par le cahier des charges. Tous fermés, sauf
-- VigiFlow, dont l'échange par fichiers est en service (en recette tant que
-- les identifiants E2B restent des hypothèses).
insert into connecteur (code, libelle, objet, sens, mode, etat, environnement, authentification, frequence, portees) values
  ('pnsp', 'Plateforme nationale des services publics (PNSP)', 'Dépôts des demandes et paiements des redevances', 'entrant', 'service', 'prevu', 'recette', 'oauth2', 'temps_reel', '{}'),
  ('vigiflow', 'VigiFlow (OMS), E2B(R3)', 'Rapports de cas de vigilance, envoyés et reçus par fichiers', 'deux_sens', 'fichiers', 'ouvert', 'recette', 'certificat', 'temps_reel', '{}'),
  ('ancq', 'ANCQ (laboratoire de contrôle de qualité)', 'Consultation des produits, présentations et autorisations', 'sortant', 'api', 'prevu', 'recette', 'jeton', 'temps_reel', '{referentiels.lire}'),
  ('douanes', 'Douanes (vérification des autorisations)', 'Consultation des AMM et des autorisations d''importation', 'sortant', 'api', 'prevu', 'recette', 'jeton', 'temps_reel', '{repertoire.lire,referentiels.lire}'),
  ('tracabilite', 'Traçabilité nationale', 'Référentiel des produits et des présentations (GTIN) : l''ABMed fait foi', 'sortant', 'api', 'prevu', 'recette', 'jeton', 'nuit', '{referentiels.lire}'),
  ('ama', 'Agence africaine du médicament', 'Répertoire des AMM publiées et alertes qualité', 'sortant', 'api', 'prevu', 'recette', 'jeton', 'horaire', '{repertoire.lire,alertes.lire}');

alter table connecteur enable row level security;
alter table jeton_api enable row level security;
alter table appel_api enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on connecteur, jeton_api, appel_api from anon, authenticated';
  end if;
end $$;
