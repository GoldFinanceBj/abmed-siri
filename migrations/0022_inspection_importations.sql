-- 0022 — Contrôle technique à l'importation (lot 2, IP-POS-0002, étapes C3.1
-- à C3.6).
--
-- L'importateur demande le contrôle depuis son espace, au moins 72 heures
-- avant l'arrivée déclarée (réglages) ; une demande reçue par courriel, par
-- courrier ou à l'agence est saisie par un agent. Chaque demande reçoit un
-- numéro (IMP AAAA-nnnn) ; le préavis donné, la marge de péremption de chaque
-- lot et une priorité proposée sont calculés et figés au dépôt. La direction
-- de l'inspection programme le contrôle par le risque (priorité, inspecteur
-- désigné, seul admis, date) ; l'inspecteur contrôle sur site (documents,
-- examen physique, lots non conformes) ; la direction décide : mainlevée,
-- consignation des lots non conformes avec mainlevée du reste, ou
-- refoulement. La décision porte un code que la douane vérifie sans compte
-- avant l'enlèvement (/verifier).
--
-- Rien ne s'efface : la demande déposée ne change plus ; la programmation se
-- refait tant que le contrôle n'est pas inscrit ; contrôle et décision
-- s'inscrivent une fois.

create table compteur_controle_import (
  annee integer primary key check (annee between 2000 and 2999),
  dernier integer not null check (dernier > 0)
);

create table controle_import (
  id uuid primary key default gen_random_uuid(),
  numero text not null unique check (numero ~ '^IMP [0-9]{4}-[0-9]{4,}$'),
  depose_le timestamptz not null default now(),
  canal text not null check (canal in ('portail', 'courriel', 'courrier', 'sur_place')),
  -- Compte de l'importateur (dépôt en ligne) ou agent qui a saisi la demande reçue.
  demandeur_id uuid references compte(id),
  saisi_par uuid references compte(id),
  etablissement_id uuid not null references etablissement(id),
  -- Autorisation d'importation (visa) déclarée, et rattachée si le référentiel la connaît.
  autorisation_numero text check (length(btrim(autorisation_numero)) between 2 and 60),
  autorisation_id uuid references autorisation(id),
  provenance text not null check (length(btrim(provenance)) between 2 and 100),
  point_entree text not null check (point_entree in ('port', 'aeroport', 'frontiere')),
  lieu_controle text not null check (length(btrim(lieu_controle)) between 3 and 300),
  arrivee_prevue timestamptz not null,
  chaine_froid boolean not null default false,
  temperature text check (length(btrim(temperature)) between 2 and 60),
  observations text check (length(btrim(observations)) between 3 and 2000),
  -- Figés au dépôt : préavis donné et exigé, marges en vigueur, priorité proposée et ses raisons.
  preavis_heures integer not null,
  preavis_exige_heures integer not null check (preavis_exige_heures > 0),
  reglage jsonb not null,
  risque_propose text not null check (risque_propose in ('faible', 'moyen', 'eleve')),
  raisons_risque text[] not null default '{}',
  -- Programmation par le risque (C3.3) : se refait tant que le contrôle n'est pas inscrit.
  priorite text check (priorite in ('faible', 'moyen', 'eleve')),
  controle_prevu date,
  programme_le timestamptz,
  programme_par uuid references compte(id),
  -- Contrôle technique sur site (C3.4) et marges (C3.5).
  documentaire_conforme boolean,
  physique_conforme boolean,
  constats text check (length(btrim(constats)) between 3 and 4000),
  controle_le timestamptz,
  controle_par uuid references compte(id),
  -- Décision sur le lot importé (C3.6), vérifiable par la douane.
  decision text check (decision in ('mainlevee', 'consignation', 'refoulement')),
  motif_decision text check (length(btrim(motif_decision)) between 3 and 2000),
  decide_le timestamptz,
  decide_par uuid references compte(id),
  code_verification text unique check (code_verification ~ '^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$'),
  -- Arrivée passée sans contrôle programmé : la direction de l'inspection est prévenue, une fois.
  escalade_le timestamptz,
  check ((canal = 'portail') = (demandeur_id is not null)),
  check ((canal = 'portail') = (saisi_par is null)),
  check (not chaine_froid or temperature is not null),
  check (autorisation_id is null or autorisation_numero is not null),
  check ((programme_le is null) = (programme_par is null) and (programme_le is null) = (priorite is null)
         and (programme_le is null) = (controle_prevu is null)),
  check ((controle_le is null) = (controle_par is null) and (controle_le is null) = (documentaire_conforme is null)
         and (controle_le is null) = (physique_conforme is null) and (controle_le is null) = (constats is null)),
  check (controle_le is null or programme_le is not null),
  check ((decide_le is null) = (decide_par is null) and (decide_le is null) = (decision is null)
         and (decide_le is null) = (code_verification is null)),
  check (decide_le is null or controle_le is not null),
  check (decision is null or decision = 'mainlevee' or motif_decision is not null),
  check (decision is not null or motif_decision is null)
);
create index controle_import_a_traiter on controle_import (arrivee_prevue) where decide_le is null;
create index controle_import_etablissement on controle_import (etablissement_id, depose_le);
create index controle_import_demandeur on controle_import (demandeur_id) where demandeur_id is not null;

create table controle_import_lot (
  id uuid primary key default gen_random_uuid(),
  controle_id uuid not null references controle_import(id),
  rang smallint not null check (rang between 1 and 60),
  produit text not null check (length(btrim(produit)) between 2 and 300),
  produit_id uuid references produit(id),
  lot text not null check (length(btrim(lot)) between 1 and 60),
  -- Mois de péremption (premier jour du mois ; la péremption se lit à la fin du mois).
  peremption date not null check (extract(day from peremption) = 1),
  motif text not null check (motif in ('homologue', 'a_homologuer')),
  duree_vie_mois integer check (duree_vie_mois between 1 and 120),
  quantite text not null check (length(btrim(quantite)) between 1 and 120),
  -- Marge de péremption à l'arrivée, calculée au dépôt.
  marge_reste_mois integer not null,
  marge_min_mois integer not null check (marge_min_mois >= 0),
  marge_ok boolean not null,
  -- Résultat du contrôle, inscrit avec le contrôle : un lot hors marge n'est jamais conforme.
  conforme boolean,
  unique (controle_id, rang),
  check (motif = 'homologue' or duree_vie_mois is not null),
  check (marge_ok = (marge_reste_mois >= marge_min_mois)),
  check (conforme is null or marge_ok or not conforme)
);
create index controle_import_lot_produit on controle_import_lot (produit_id) where produit_id is not null;

-- Inspecteurs désignés (0 : celui qui conduit le contrôle). Se refait avec la programmation.
create table controle_import_inspecteur (
  controle_id uuid not null references controle_import(id),
  compte_id uuid not null references compte(id),
  ordre integer not null check (ordre between 0 and 9),
  primary key (controle_id, compte_id),
  unique (controle_id, ordre)
);
create index controle_import_inspecteur_compte on controle_import_inspecteur (compte_id);

create function controle_import_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Une demande de contrôle à l''importation ne s''efface pas.'; end if;
  if tg_op = 'INSERT' then
    if new.programme_le is not null or new.controle_le is not null or new.decide_le is not null or new.escalade_le is not null then
      raise exception 'Une demande de contrôle naît déposée, sans programmation ni décision.';
    end if;
    return new;
  end if;
  if (new.id, new.numero, new.depose_le, new.canal, new.demandeur_id, new.saisi_par, new.etablissement_id, new.autorisation_numero,
      new.autorisation_id, new.provenance, new.point_entree, new.lieu_controle, new.arrivee_prevue, new.chaine_froid, new.temperature,
      new.observations, new.preavis_heures, new.preavis_exige_heures, new.reglage, new.risque_propose, new.raisons_risque)
     is distinct from
     (old.id, old.numero, old.depose_le, old.canal, old.demandeur_id, old.saisi_par, old.etablissement_id, old.autorisation_numero,
      old.autorisation_id, old.provenance, old.point_entree, old.lieu_controle, old.arrivee_prevue, old.chaine_froid, old.temperature,
      old.observations, old.preavis_heures, old.preavis_exige_heures, old.reglage, old.risque_propose, old.raisons_risque) then
    raise exception 'Une demande de contrôle déposée ne se modifie pas.';
  end if;
  if (new.priorite, new.controle_prevu, new.programme_le, new.programme_par)
     is distinct from (old.priorite, old.controle_prevu, old.programme_le, old.programme_par)
     and (old.controle_le is not null or new.programme_le is null) then
    raise exception 'Le contrôle est inscrit : la programmation ne change plus.';
  end if;
  if (new.documentaire_conforme, new.physique_conforme, new.constats, new.controle_le, new.controle_par)
     is distinct from (old.documentaire_conforme, old.physique_conforme, old.constats, old.controle_le, old.controle_par)
     and old.controle_le is not null then
    raise exception 'Le contrôle de cette demande est déjà inscrit.';
  end if;
  if (new.decision, new.motif_decision, new.decide_le, new.decide_par, new.code_verification)
     is distinct from (old.decision, old.motif_decision, old.decide_le, old.decide_par, old.code_verification)
     and old.decide_le is not null then
    raise exception 'La décision sur ce lot importé est déjà rendue.';
  end if;
  if new.escalade_le is distinct from old.escalade_le and old.escalade_le is not null then
    raise exception 'L''escalade de cette demande est déjà inscrite.';
  end if;
  return new;
end $$;
create trigger controle_import_controle before insert or update or delete on controle_import
  for each row execute function controle_import_controle();

-- Les lots sont déclarés avec la demande ; seul le résultat du contrôle s'y inscrit, une fois.
create function controle_import_lot_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Un lot déclaré ne s''efface pas.'; end if;
  if tg_op = 'INSERT' then
    if new.conforme is not null then raise exception 'Un lot naît déclaré, sans résultat de contrôle.'; end if;
    if exists (select 1 from controle_import where id = new.controle_id and programme_le is not null) then
      raise exception 'Les lots se déclarent avec la demande.';
    end if;
    return new;
  end if;
  if (new.id, new.controle_id, new.rang, new.produit, new.produit_id, new.lot, new.peremption, new.motif, new.duree_vie_mois,
      new.quantite, new.marge_reste_mois, new.marge_min_mois, new.marge_ok)
     is distinct from
     (old.id, old.controle_id, old.rang, old.produit, old.produit_id, old.lot, old.peremption, old.motif, old.duree_vie_mois,
      old.quantite, old.marge_reste_mois, old.marge_min_mois, old.marge_ok) then
    raise exception 'Un lot déclaré ne se modifie pas.';
  end if;
  if new.conforme is distinct from old.conforme and old.conforme is not null then
    raise exception 'Le résultat du contrôle de ce lot est déjà inscrit.';
  end if;
  return new;
end $$;
create trigger controle_import_lot_controle before insert or update or delete on controle_import_lot
  for each row execute function controle_import_lot_controle();

-- La désignation se refait tant que le contrôle n'est pas inscrit.
create function controle_import_inspecteur_controle() returns trigger language plpgsql as $$
declare cible uuid;
begin
  cible := case when tg_op = 'DELETE' then old.controle_id else new.controle_id end;
  if tg_op = 'UPDATE' then raise exception 'Une désignation ne se modifie pas : programmer de nouveau.'; end if;
  if exists (select 1 from controle_import where id = cible and controle_le is not null) then
    raise exception 'Le contrôle est inscrit : les inspecteurs désignés ne changent plus.';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create trigger controle_import_inspecteur_controle before insert or update or delete on controle_import_inspecteur
  for each row execute function controle_import_inspecteur_controle();

create function controle_import_sans_troncature() returns trigger language plpgsql as $$
begin
  raise exception 'Les demandes de contrôle à l''importation ne s''effacent pas.';
end $$;
create trigger controle_import_sans_troncature before truncate on controle_import
  for each statement execute function controle_import_sans_troncature();
create trigger controle_import_lot_sans_troncature before truncate on controle_import_lot
  for each statement execute function controle_import_sans_troncature();
create trigger controle_import_inspecteur_sans_troncature before truncate on controle_import_inspecteur
  for each statement execute function controle_import_sans_troncature();

alter table compteur_controle_import enable row level security;
alter table controle_import enable row level security;
alter table controle_import_lot enable row level security;
alter table controle_import_inspecteur enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on compteur_controle_import, controle_import, controle_import_lot, controle_import_inspecteur from anon, authenticated';
  end if;
end $$;
