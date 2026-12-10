-- 0026 — Instruction des demandes d'homologation (lot 3, #53c).
--
-- Examen : un passage d'examen de complétude (chaque pièce attendue) ou
-- d'évaluation administrative (chaque critère), d'abord en brouillon, puis
-- conclu : conforme (complet ; recevable, avec la voie retenue et, s'il le
-- faut, la décision de référence), questions au demandeur (horloge arrêtée,
-- échéance de la réponse) ou rejet (insuffisances au dernier passage permis).
-- Une conclusion ne change plus ; seule la réponse du demandeur s'y inscrit,
-- une fois.
--
-- Échantillons : le rendez-vous de dépôt (date, lots annoncés), puis la
-- réception par l'agence (contrôles, conformes ou non, emplacement). Une
-- réception enregistrée ne change plus ; un refus appelle un nouveau
-- rendez-vous (nouvelle ligne).
--
-- Expertise : un expert désigné sur un dossier, son échéance (délai de la
-- voie), sa déclaration d'intérêts (un lien déclaré le récuse) et son rapport
-- (sections, conclusion proposée), brouillon jusqu'à sa transmission. Un
-- rapport transmis ne change plus ; un expert qui n'a pas transmis peut être
-- retiré, avec un motif.
--
-- designation_dossier : les comptes désignés sur un dossier. Un rôle tenu sur
-- désignation (profil expert, membre d'instance, partenaire) n'ouvre que ces
-- dossiers-là (lib/autorisation.ts, corbeille, liste, échéancier).

create table examen_homologation (
  id uuid primary key default gen_random_uuid(),
  dossier_id uuid not null references demande_homologation(dossier_id),
  nature text not null check (nature in ('completude', 'administrative')),
  passage integer not null check (passage between 1 and 9),
  -- [{code, libelle, version (pièce), statut, observation}]
  verdicts jsonb not null default '[]'::jsonb check (jsonb_typeof(verdicts) = 'array'),
  conclusion text check (conclusion in ('conforme', 'questions', 'rejet')),
  -- Questions au demandeur : [{motif, texte, piece}] et échéance de la réponse.
  questions jsonb check (questions is null or jsonb_typeof(questions) = 'array'),
  echeance date,
  -- Voie retenue (évaluation administrative recevable) et décision de référence.
  voie text check (voie is null or voie ~ '^[a-z0-9][a-z0-9_]{1,40}$'),
  reference jsonb check (reference is null or jsonb_typeof(reference) = 'object'),
  conclu_le timestamptz,
  jour date,
  conclu_par uuid references compte(id),
  -- Réponse du demandeur (portail), ou enregistrée par l'agence (demande sur papier).
  reponse text check (reponse is null or length(reponse) <= 8000),
  repondu_le timestamptz,
  jour_reponse date,
  repondu_par uuid references compte(id),
  cree_le timestamptz not null default now(),
  cree_par uuid not null references compte(id),
  modifie_le timestamptz not null default now(),
  check ((conclusion is null) = (conclu_le is null)),
  check ((conclu_le is null) = (jour is null) and (conclu_le is null) = (conclu_par is null)),
  check ((conclusion = 'questions') = (questions is not null and echeance is not null)),
  check (echeance is null or echeance >= jour),
  check (voie is null or (nature = 'administrative' and conclusion = 'conforme')),
  check (nature = 'completude' or conclusion is distinct from 'conforme' or voie is not null),
  check (reference is null or voie is not null),
  check ((repondu_le is null) = (jour_reponse is null) and (repondu_le is null) = (repondu_par is null)),
  check (repondu_le is null or conclusion = 'questions')
);
-- Un examen en cours (brouillon) par dossier.
create unique index examen_homologation_brouillon on examen_homologation (dossier_id) where conclu_le is null;
create index examen_homologation_dossier on examen_homologation (dossier_id, cree_le);

create function examen_homologation_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.conclu_le is null then return old; end if;
    raise exception 'Un examen conclu ne s''efface pas.';
  end if;
  if (new.id, new.dossier_id, new.nature, new.cree_le, new.cree_par)
     is distinct from (old.id, old.dossier_id, old.nature, old.cree_le, old.cree_par) then
    raise exception 'Un examen ne change ni de dossier ni de nature.';
  end if;
  if old.conclu_le is not null then
    if (new.passage, new.verdicts, new.conclusion, new.questions, new.echeance, new.voie, new.reference, new.conclu_le, new.jour, new.conclu_par, new.modifie_le)
       is distinct from (old.passage, old.verdicts, old.conclusion, old.questions, old.echeance, old.voie, old.reference, old.conclu_le, old.jour, old.conclu_par, old.modifie_le) then
      raise exception 'Un examen conclu ne change plus : un nouveau passage s''ouvre après la réponse du demandeur.';
    end if;
    if old.repondu_le is not null and (new.reponse, new.repondu_le, new.jour_reponse, new.repondu_par)
       is distinct from (old.reponse, old.repondu_le, old.jour_reponse, old.repondu_par) then
      raise exception 'La réponse du demandeur est déjà enregistrée.';
    end if;
  elsif new.repondu_le is not null then
    raise exception 'Pas de réponse à un examen en cours.';
  end if;
  return new;
end $$;
create trigger examen_homologation_controle before update or delete on examen_homologation
  for each row execute function examen_homologation_controle();

create table echantillon_homologation (
  id uuid primary key default gen_random_uuid(),
  dossier_id uuid not null references demande_homologation(dossier_id),
  rendez_vous date not null,
  -- Numéros des lots annoncés par le demandeur.
  lots text not null check (length(btrim(lots)) between 1 and 500),
  pris_le timestamptz not null default now(),
  jour_pris date not null,
  pris_par uuid not null references compte(id),
  -- Réception à l'agence : [{code, libelle, conforme}].
  recu_le date,
  controles jsonb check (controles is null or jsonb_typeof(controles) = 'array'),
  conforme boolean,
  emplacement text check (emplacement is null or length(btrim(emplacement)) between 2 and 120),
  observation text check (observation is null or length(observation) <= 2000),
  receptionne_le timestamptz,
  recu_par uuid references compte(id),
  check (rendez_vous >= jour_pris),
  check ((recu_le is null) = (conforme is null)
     and (recu_le is null) = (controles is null)
     and (recu_le is null) = (receptionne_le is null)
     and (recu_le is null) = (recu_par is null)),
  check (conforme is distinct from true or emplacement is not null),
  check (conforme is distinct from false or (observation is not null and length(btrim(observation)) >= 3))
);
-- Un rendez-vous en attente de réception par dossier.
create unique index echantillon_homologation_attente on echantillon_homologation (dossier_id) where recu_le is null;

create function echantillon_homologation_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Un dépôt d''échantillons ne s''efface pas.'; end if;
  if (new.id, new.dossier_id, new.rendez_vous, new.lots, new.pris_le, new.jour_pris, new.pris_par)
     is distinct from (old.id, old.dossier_id, old.rendez_vous, old.lots, old.pris_le, old.jour_pris, old.pris_par) then
    raise exception 'Un rendez-vous pris ne change pas.';
  end if;
  if old.recu_le is not null and row(new.*) is distinct from row(old.*) then
    raise exception 'Une réception d''échantillons enregistrée ne change plus.';
  end if;
  return new;
end $$;
create trigger echantillon_homologation_controle before update or delete on echantillon_homologation
  for each row execute function echantillon_homologation_controle();

create table expertise_homologation (
  id uuid primary key default gen_random_uuid(),
  dossier_id uuid not null references demande_homologation(dossier_id),
  expert_id uuid not null references compte(id),
  designe_le timestamptz not null default now(),
  jour date not null,
  echeance date not null,
  designe_par uuid not null references compte(id),
  -- Déclaration d'intérêts, à la première ouverture : un lien déclaré récuse l'expert.
  declare_le timestamptz,
  lien_interets boolean,
  declaration text check (declaration is null or length(declaration) <= 2000),
  -- Rapport : [{code, libelle, appreciation, observation}], brouillon jusqu'à la transmission.
  sections jsonb not null default '[]'::jsonb check (jsonb_typeof(sections) = 'array'),
  conclusion text check (conclusion in ('favorable', 'reserve', 'questions', 'defavorable')),
  synthese text check (synthese is null or length(synthese) <= 8000),
  transmis_le timestamptz,
  jour_transmission date,
  -- Retrait par le suivi (expert indisponible, remplacé).
  retire_le timestamptz,
  retire_par uuid references compte(id),
  motif_retrait text check (motif_retrait is null or length(btrim(motif_retrait)) between 3 and 500),
  check (echeance >= jour),
  check ((declare_le is null) = (lien_interets is null)),
  check (lien_interets is distinct from true or (declaration is not null and length(btrim(declaration)) >= 3)),
  check ((transmis_le is null) = (jour_transmission is null)),
  check (transmis_le is null or (conclusion is not null and lien_interets = false and synthese is not null)),
  check ((retire_le is null) = (retire_par is null) and (retire_le is null) = (motif_retrait is null)),
  check (retire_le is null or transmis_le is null)
);
-- Un expert n'est désigné qu'une fois à la fois sur un dossier.
create unique index expertise_homologation_active on expertise_homologation (dossier_id, expert_id)
  where retire_le is null and lien_interets is not true;
create index expertise_homologation_expert on expertise_homologation (expert_id) where retire_le is null;

create function expertise_homologation_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Une désignation d''expert ne s''efface pas : retirer l''expert.'; end if;
  if (new.id, new.dossier_id, new.expert_id, new.designe_le, new.jour, new.echeance, new.designe_par)
     is distinct from (old.id, old.dossier_id, old.expert_id, old.designe_le, old.jour, old.echeance, old.designe_par) then
    raise exception 'Une désignation ne se modifie pas : retirer l''expert et en désigner un autre.';
  end if;
  if old.transmis_le is not null or old.retire_le is not null or old.lien_interets then
    if row(new.*) is distinct from row(old.*) then
      raise exception 'Cette expertise est close : rapport transmis, expert récusé ou retiré.';
    end if;
  end if;
  if old.declare_le is not null and (new.declare_le, new.lien_interets, new.declaration)
     is distinct from (old.declare_le, old.lien_interets, old.declaration) then
    raise exception 'La déclaration d''intérêts est déjà signée.';
  end if;
  if new.declare_le is null and (new.sections <> '[]'::jsonb or new.conclusion is not null or new.synthese is not null) then
    raise exception 'Signer la déclaration d''intérêts avant le rapport.';
  end if;
  return new;
end $$;
create trigger expertise_homologation_controle before update or delete on expertise_homologation
  for each row execute function expertise_homologation_controle();

-- L'échéance d'une étape encore ouverte peut être fixée par le métier :
-- délai de réponse aux questions, date du rendez-vous, délai de la voie
-- retenue (modules/circuits/moteur.ts : fixerEcheanceTx, journalisé par le
-- geste). Une étape franchie reste figée, comme le reste de l'étape ouverte.
create or replace function etape_dossier_immuable() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Une étape de dossier ne s''efface pas.'; end if;
  if old.sortie_le is not null then raise exception 'Une étape franchie ne se modifie pas.'; end if;
  if (new.dossier_id, new.etape_code, new.role_code, new.acteur, new.entree_le, new.date_entree)
     is distinct from (old.dossier_id, old.etape_code, old.role_code, old.acteur, old.entree_le, old.date_entree) then
    raise exception 'Seuls l''attribution, l''échéance et la clôture d''une étape ouverte se modifient.';
  end if;
  if new.echeance is distinct from old.echeance and (new.echeance is null or new.echeance < old.date_entree or new.sortie_le is not null) then
    raise exception 'L''échéance d''une étape se fixe sur une étape ouverte, au plus tôt le jour de son entrée.';
  end if;
  return new;
end $$;

create view designation_dossier as
  select dossier_id, expert_id as compte_id
  from expertise_homologation
  where retire_le is null and lien_interets is not true;

create function instruction_sans_troncature() returns trigger language plpgsql as $$
begin
  raise exception 'L''instruction des demandes ne s''efface pas.';
end $$;
create trigger examen_homologation_sans_troncature before truncate on examen_homologation
  for each statement execute function instruction_sans_troncature();
create trigger echantillon_homologation_sans_troncature before truncate on echantillon_homologation
  for each statement execute function instruction_sans_troncature();
create trigger expertise_homologation_sans_troncature before truncate on expertise_homologation
  for each statement execute function instruction_sans_troncature();

alter table examen_homologation enable row level security;
alter table echantillon_homologation enable row level security;
alter table expertise_homologation enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on examen_homologation, echantillon_homologation, expertise_homologation, designation_dossier from anon, authenticated';
  end if;
end $$;
