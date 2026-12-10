-- 0017 — Décisions et suites d'une inspection close (lot 2, IP-POS-0010).
--
-- Une fois l'inspection close (plan d'actions clos), sa conclusion appelle,
-- selon les réglages de la mission :
--   - un certificat de conformité, préparé par le directeur de l'inspection,
--     signé par le directeur général, notifié à l'établissement ; sa validité
--     court de la signature ;
--   - une inspection de suivi, décidée par le directeur de l'inspection, à
--     programmer à partir d'une date (elle rejoint la liste « À programmer ») ;
--   - une décision du directeur général : fondement et motivation, suites
--     administratives, pénales ou disciplinaires prises dans la bibliothèque
--     des réglages (certaines ne se cumulent pas), signée, notifiée ; chaque
--     suite devient un objet suivi, avec son échéance de contrôle, et, pour
--     celles qui vont à un acteur extérieur (procureur, ordre professionnel),
--     sa transmission tracée avec les pièces communiquées ;
--   - ou rien : le classement, motivé.
--
-- Une décision préparée mais pas encore signée peut être retirée (motif) ; une
-- autre la remplace. Rien ne s'efface ; ce qui est signé, notifié, transmis ou
-- contrôlé s'inscrit une fois.

create table decision_inspection (
  id uuid primary key default gen_random_uuid(),
  rapport_id uuid not null references rapport_inspection(id),
  nature text not null check (nature in ('certificat', 'suivi', 'decision', 'classement')),
  -- Conclusion du rapport (code des réglages de la mission), reprise telle quelle.
  conclusion text not null check (conclusion ~ '^[a-z0-9][a-z0-9_]{0,40}$'),
  -- preparee : au parapheur du directeur général ; signee ; notifiee : envoyée
  -- à l'établissement ; decidee : suivi ou classement, sans signature ;
  -- retiree : retirée avant signature.
  statut text not null check (statut in ('preparee', 'signee', 'notifiee', 'decidee', 'retiree')),
  -- Décision : fondement et motivation ; classement : motif.
  motivation text not null default '' check (length(motivation) <= 4000),
  -- Certificat : activités couvertes.
  perimetre text not null default '' check (length(perimetre) <= 1000),
  document_id uuid unique references document(id),
  signee_le date,
  signee_par uuid references compte(id),
  notifiee_le date,
  canal text check (canal in ('courrier', 'main_propre', 'courriel')),
  notifiee_par uuid references compte(id),
  valide_du date,
  valide_au date,
  -- Inspection de suivi : à programmer à partir de cette date.
  suivi_le date,
  cree_le timestamptz not null default now(),
  cree_par uuid not null references compte(id),
  retiree_le timestamptz,
  retiree_par uuid references compte(id),
  motif_retrait text check (length(btrim(motif_retrait)) between 3 and 2000),
  check ((nature in ('certificat', 'decision')) = (document_id is not null)),
  check ((nature in ('suivi', 'classement')) = (statut = 'decidee')),
  check ((nature = 'suivi') = (suivi_le is not null)),
  check (nature <> 'decision' or length(btrim(motivation)) >= 10),
  check (nature <> 'classement' or length(btrim(motivation)) >= 3),
  check ((signee_le is null) = (signee_par is null)),
  check ((statut in ('signee', 'notifiee')) = (signee_le is not null)),
  check ((notifiee_le is null) = (canal is null) and (notifiee_le is null) = (notifiee_par is null)),
  check ((statut = 'notifiee') = (notifiee_le is not null)),
  check (notifiee_le is null or notifiee_le >= signee_le),
  check ((valide_du is null) = (valide_au is null) and (valide_du is null) = (nature <> 'certificat' or signee_le is null)),
  check (valide_au is null or valide_au > valide_du),
  check ((statut = 'retiree') = (retiree_le is not null)
         and (retiree_le is null) = (retiree_par is null) and (retiree_le is null) = (motif_retrait is null))
);
-- Une décision en vigueur par rapport ; une décision retirée laisse la place.
create unique index decision_inspection_unique on decision_inspection (rapport_id) where statut <> 'retiree';

create table suite_decision (
  id uuid primary key default gen_random_uuid(),
  decision_id uuid not null references decision_inspection(id),
  -- Code et libellés du type de suite des réglages, repris tels quels.
  code text not null check (code ~ '^[a-z0-9][a-z0-9_]{0,40}$'),
  famille text not null check (famille in ('administrative', 'penale', 'disciplinaire')),
  libelle text not null check (length(btrim(libelle)) between 2 and 120),
  destinataire text not null default '' check (length(destinataire) <= 200),
  duree_jours integer check (duree_jours between 1 and 3650),
  montant bigint check (montant > 0),
  verification boolean not null,
  controle_jours integer not null check (controle_jours between 1 and 3650),
  -- Fixée à la notification de la décision.
  echeance_controle date,
  -- Transmission à l'acteur extérieur (lettre de saisine, pièces communiquées).
  transmise_le date,
  transmise_par uuid references compte(id),
  document_id uuid unique references document(id),
  pieces uuid[] not null default '{}',
  -- Contrôle de la mise en œuvre.
  controle_le date,
  controle_par uuid references compte(id),
  resultat text check (resultat in ('executee', 'non_executee')),
  observation text check (length(btrim(observation)) between 3 and 2000),
  unique (decision_id, code),
  check ((transmise_le is null) = (transmise_par is null) and (transmise_le is null) = (document_id is null)),
  check (transmise_le is null or destinataire <> ''),
  check ((controle_le is null) = (controle_par is null) and (controle_le is null) = (resultat is null)),
  check (controle_le is null or echeance_controle is not null),
  check (resultat is distinct from 'non_executee' or observation is not null)
);
create index suite_decision_echeance on suite_decision (echeance_controle) where controle_le is null;

-- Une décision suit une inspection close ; son rapport est celui du plan clos.
create function decision_inspection_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Une décision ne s''efface pas.'; end if;
  if tg_op = 'INSERT' then
    if (select statut from plan_actions where rapport_id = new.rapport_id) is distinct from 'cloture' then
      raise exception 'La décision suit une inspection close.';
    end if;
    if new.statut not in ('preparee', 'decidee') then
      raise exception 'Une décision naît préparée (ou décidée, pour un suivi ou un classement).';
    end if;
    return new;
  end if;
  if (new.rapport_id, new.nature, new.conclusion, new.motivation, new.perimetre, new.document_id, new.suivi_le, new.cree_le, new.cree_par)
     is distinct from (old.rapport_id, old.nature, old.conclusion, old.motivation, old.perimetre, old.document_id, old.suivi_le, old.cree_le, old.cree_par) then
    raise exception 'Une décision préparée ne se modifie pas : la retirer et en préparer une autre.';
  end if;
  if new.statut is distinct from old.statut
     and not ((old.statut, new.statut) in (('preparee', 'signee'), ('preparee', 'retiree'), ('signee', 'notifiee'))) then
    raise exception 'Cette décision ne peut pas passer de « % » à « % ».', old.statut, new.statut;
  end if;
  if old.signee_le is not null and (new.signee_le, new.signee_par, new.valide_du, new.valide_au) is distinct from (old.signee_le, old.signee_par, old.valide_du, old.valide_au) then
    raise exception 'La signature de la décision est déjà inscrite.';
  end if;
  if old.notifiee_le is not null and (new.notifiee_le, new.canal, new.notifiee_par) is distinct from (old.notifiee_le, old.canal, old.notifiee_par) then
    raise exception 'La notification de la décision est déjà inscrite.';
  end if;
  if old.retiree_le is not null and (new.retiree_le, new.retiree_par, new.motif_retrait) is distinct from (old.retiree_le, old.retiree_par, old.motif_retrait) then
    raise exception 'Le retrait de la décision est déjà inscrit.';
  end if;
  return new;
end $$;
create trigger decision_inspection_controle before insert or update or delete on decision_inspection
  for each row execute function decision_inspection_controle();

-- Une suite naît avec sa décision préparée ; son échéance s'inscrit à la
-- notification, sa transmission une fois la décision signée, son contrôle à
-- l'échéance fixée ; chacune une fois.
create function suite_decision_controle() returns trigger language plpgsql as $$
declare
  d record;
begin
  if tg_op = 'DELETE' then raise exception 'Une suite décidée ne s''efface pas.'; end if;
  select nature, statut into d from decision_inspection where id = new.decision_id;
  if tg_op = 'INSERT' then
    if d.nature is distinct from 'decision' or d.statut is distinct from 'preparee' then
      raise exception 'Une suite s''ajoute à une décision préparée, pas encore signée.';
    end if;
    if new.echeance_controle is not null or new.transmise_le is not null or new.controle_le is not null then
      raise exception 'Une suite naît sans échéance, transmission ni contrôle.';
    end if;
    return new;
  end if;
  if (new.decision_id, new.code, new.famille, new.libelle, new.destinataire, new.duree_jours, new.montant, new.verification, new.controle_jours)
     is distinct from (old.decision_id, old.code, old.famille, old.libelle, old.destinataire, old.duree_jours, old.montant, old.verification, old.controle_jours) then
    raise exception 'Une suite décidée ne se modifie pas.';
  end if;
  if new.echeance_controle is distinct from old.echeance_controle
     and (old.echeance_controle is not null or d.statut is distinct from 'notifiee') then
    raise exception 'L''échéance de contrôle s''inscrit une fois, à la notification de la décision.';
  end if;
  if (new.transmise_le, new.transmise_par, new.document_id, new.pieces) is distinct from (old.transmise_le, old.transmise_par, old.document_id, old.pieces)
     and (old.transmise_le is not null or d.statut not in ('signee', 'notifiee')) then
    raise exception 'La transmission s''inscrit une fois, la décision signée.';
  end if;
  if (new.controle_le, new.controle_par, new.resultat, new.observation) is distinct from (old.controle_le, old.controle_par, old.resultat, old.observation)
     and old.controle_le is not null then
    raise exception 'Le contrôle de cette suite est déjà inscrit.';
  end if;
  return new;
end $$;
create trigger suite_decision_controle before insert or update or delete on suite_decision
  for each row execute function suite_decision_controle();

create function decisions_sans_troncature() returns trigger language plpgsql as $$
begin
  raise exception 'Les décisions d''une inspection ne s''effacent pas.';
end $$;

do $$
declare t text;
begin
  foreach t in array array['decision_inspection', 'suite_decision'] loop
    execute format('create trigger %I before truncate on %I for each statement execute function decisions_sans_troncature()', t || '_sans_troncature', t);
    execute format('alter table %I enable row level security', t);
  end loop;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on decision_inspection, suite_decision from anon, authenticated';
  end if;
end $$;
