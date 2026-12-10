-- 0027 — Commission de l'homologation (lot 3, #53d) : instances, mandats,
-- séances, ordre du jour, déclarations d'intérêts, avis, procès-verbal.
--
-- Instance : une commission ou un comité (CNHPS, commission tarifaire…).
-- Son secrétariat est le rôle de l'étape du circuit où elle rend son avis :
-- les dossiers parvenus à cette étape lui sont présentés, les agents de ce
-- rôle tiennent ses séances. Le quorum reste un réglage (ARB-RS-06).
--
-- Mandat : un compte membre d'une instance, avec sa qualité et ses dates
-- (ACC-03). Un mandat ne change plus ; seule une fin anticipée, motivée,
-- s'y inscrit. Un renouvellement est un nouveau mandat.
--
-- Séance : préparée (ordre du jour, membres convoqués, invités, lieu), puis
-- convoquée, ouverte (présences, quorum atteint), close (procès-verbal arrêté :
-- contenu figé et empreinte), ou annulée. Une séance close ou annulée ne change plus.
--
-- Point de l'ordre du jour : un dossier, son rapporteur, la synthèse
-- présentée ; l'avis arrêté en séance (avis des réglages, motif), modifiable
-- jusqu'à la clôture, qui l'applique au dossier (suite du circuit). Un point
-- non examiné est reporté à la clôture ; un dossier n'est inscrit qu'à une
-- séance à la fois. La réponse du demandeur à une réserve ou à un
-- ajournement s'y inscrit, une fois.
--
-- Déclaration d'intérêts : par membre et par séance (chaque jour pour la
-- CNHPS) ; les dossiers vus et ceux où un lien est déclaré ne font que
-- s'ajouter. Un lien écarte le membre du dossier : il ne le voit pas, ne vote
-- pas. Vote : l'avis d'un membre présent sur un point, avant l'avis arrêté ;
-- il ne change plus.
--
-- designation_dossier s'élargit : un membre convoqué, sa déclaration signée,
-- lit les dossiers inscrits sans lien déclaré, jusqu'à la clôture.

create table instance (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[a-z0-9][a-z0-9_]{1,40}$'),
  libelle text not null check (length(btrim(libelle)) between 2 and 160),
  sigle text not null check (sigle ~ '^[A-Z][A-Za-z0-9-]{1,15}$'),
  -- Rôle de l'étape du circuit où l'instance rend son avis (son secrétariat).
  role_secretariat text not null references role(code),
  -- Membres présents exigés pour ouvrir la séance et pour arrêter un avis (ARB-RS-06).
  quorum integer not null check (quorum between 1 and 99),
  actif boolean not null default true,
  cree_le timestamptz not null default now(),
  cree_par uuid not null references compte(id),
  modifie_le timestamptz not null default now()
);

create table mandat_instance (
  id uuid primary key default gen_random_uuid(),
  instance_id uuid not null references instance(id),
  compte_id uuid not null references compte(id),
  qualite text not null check (qualite in ('president', 'vice_president', 'membre')),
  -- Discipline ou institution représentée (« Pharmacologie », « Ordre des pharmaciens »).
  discipline text not null check (length(btrim(discipline)) between 2 and 120),
  debut date not null,
  fin date not null,
  -- Acte de nomination (arrêté, décision).
  acte text check (acte is null or length(btrim(acte)) between 2 and 200),
  cree_le timestamptz not null default now(),
  cree_par uuid not null references compte(id),
  -- Fin anticipée : la date de fin avancée, motivée.
  termine_le timestamptz,
  termine_par uuid references compte(id),
  motif_fin text check (motif_fin is null or length(btrim(motif_fin)) between 3 and 500),
  check (fin >= debut),
  check ((termine_le is null) = (termine_par is null) and (termine_le is null) = (motif_fin is null))
);
create index mandat_instance_instance on mandat_instance (instance_id, fin);
create index mandat_instance_compte on mandat_instance (compte_id);

create function mandat_instance_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Un mandat ne s''efface pas : y mettre fin.'; end if;
  if tg_op = 'UPDATE' then
    if old.termine_le is not null then raise exception 'Il a déjà été mis fin à ce mandat.'; end if;
    if (new.id, new.instance_id, new.compte_id, new.qualite, new.discipline, new.debut, new.acte, new.cree_le, new.cree_par)
       is distinct from (old.id, old.instance_id, old.compte_id, old.qualite, old.discipline, old.debut, old.acte, old.cree_le, old.cree_par)
       or new.termine_le is null or new.fin > old.fin then
      raise exception 'Un mandat ne se modifie pas : seule une fin anticipée s''y inscrit ; un renouvellement est un nouveau mandat.';
    end if;
  end if;
  if exists (select 1 from mandat_instance m
             where m.instance_id = new.instance_id and m.compte_id = new.compte_id and m.id <> new.id
               and daterange(m.debut, m.fin, '[]') && daterange(new.debut, new.fin, '[]')) then
    raise exception 'Ce membre a déjà un mandat dans cette instance sur ces dates.';
  end if;
  return new;
end $$;
create trigger mandat_instance_controle before insert or update or delete on mandat_instance
  for each row execute function mandat_instance_controle();

create table seance (
  id uuid primary key default gen_random_uuid(),
  instance_id uuid not null references instance(id),
  libelle text not null check (length(btrim(libelle)) between 2 and 120),
  date date not null,
  debut time not null,
  fin time not null,
  forme text not null check (forme in ('sur_place', 'en_ligne', 'hybride')),
  salle text check (salle is null or length(btrim(salle)) between 2 and 120),
  adresse text check (adresse is null or length(btrim(adresse)) between 2 and 200),
  visio text check (visio is null or (visio ~ '^https://\S{3,}$' and length(visio) <= 300)),
  informations text check (informations is null or length(informations) <= 1000),
  extraordinaire boolean not null default false,
  cree_le timestamptz not null default now(),
  cree_par uuid not null references compte(id),
  modifie_le timestamptz not null default now(),
  convoquee_le timestamptz,
  convoquee_par uuid references compte(id),
  ouverte_le timestamptz,
  ouverte_par uuid references compte(id),
  close_le timestamptz,
  close_par uuid references compte(id),
  jour_cloture date,
  -- Procès-verbal arrêté à la clôture (contenu figé) et son empreinte SHA-256.
  proces_verbal jsonb check (proces_verbal is null or jsonb_typeof(proces_verbal) = 'object'),
  empreinte_pv text check (empreinte_pv is null or empreinte_pv ~ '^[0-9a-f]{64}$'),
  annulee_le timestamptz,
  annulee_par uuid references compte(id),
  motif_annulation text check (motif_annulation is null or length(btrim(motif_annulation)) between 3 and 500),
  check (fin > debut),
  check (forme = 'en_ligne' or (salle is not null and adresse is not null)),
  check (forme = 'sur_place' or visio is not null),
  check ((convoquee_le is null) = (convoquee_par is null)),
  check ((ouverte_le is null) = (ouverte_par is null) and (ouverte_le is null or convoquee_le is not null)),
  check ((close_le is null) = (close_par is null) and (close_le is null) = (jour_cloture is null)
     and (close_le is null) = (empreinte_pv is null) and (close_le is null) = (proces_verbal is null)
     and (close_le is null or ouverte_le is not null)),
  check ((annulee_le is null) = (annulee_par is null) and (annulee_le is null) = (motif_annulation is null)
     and (annulee_le is null or (ouverte_le is null and close_le is null)))
);
-- Une séance par instance et par jour.
create unique index seance_instance_jour on seance (instance_id, date) where annulee_le is null;

create function seance_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Une séance ne s''efface pas : l''annuler.'; end if;
  if old.close_le is not null or old.annulee_le is not null then
    raise exception 'Une séance close ou annulée ne change plus.';
  end if;
  if (new.id, new.instance_id, new.cree_le, new.cree_par) is distinct from (old.id, old.instance_id, old.cree_le, old.cree_par) then
    raise exception 'Une séance ne change pas d''instance.';
  end if;
  if old.convoquee_le is not null and (new.convoquee_le, new.convoquee_par) is distinct from (old.convoquee_le, old.convoquee_par) then
    raise exception 'La première convocation est déjà enregistrée.';
  end if;
  if old.ouverte_le is not null then
    if (new.libelle, new.date, new.debut, new.fin, new.forme, new.salle, new.adresse, new.visio, new.informations, new.extraordinaire, new.ouverte_le, new.ouverte_par)
       is distinct from (old.libelle, old.date, old.debut, old.fin, old.forme, old.salle, old.adresse, old.visio, old.informations, old.extraordinaire, old.ouverte_le, old.ouverte_par) then
      raise exception 'Une séance ouverte ne change plus que par sa clôture.';
    end if;
  end if;
  return new;
end $$;
create trigger seance_controle before update or delete on seance
  for each row execute function seance_controle();

-- État de la séance pour les lignes qui en dépendent : préparation, ouverte, close.
create function seance_figee(s uuid, ouverture_aussi boolean) returns boolean language sql stable as $$
  select exists (select 1 from seance where id = s
    and (close_le is not null or annulee_le is not null or (ouverture_aussi and ouverte_le is not null)));
$$;

create table convocation_seance (
  seance_id uuid not null references seance(id),
  mandat_id uuid not null references mandat_instance(id),
  ajoute_le timestamptz not null default now(),
  -- Relevée à l'ouverture de la séance.
  present boolean,
  primary key (seance_id, mandat_id)
);
create index convocation_seance_mandat on convocation_seance (mandat_id);

create function convocation_seance_controle() returns trigger language plpgsql as $$
declare
  s uuid := coalesce(new.seance_id, old.seance_id);
begin
  if seance_figee(s, false) then raise exception 'Une séance close ou annulée ne change plus.'; end if;
  if tg_op = 'UPDATE' then
    if (new.seance_id, new.mandat_id, new.ajoute_le) is distinct from (old.seance_id, old.mandat_id, old.ajoute_le) then
      raise exception 'Une convocation ne change pas de séance ni de membre.';
    end if;
    if old.present is not null and new.present is distinct from old.present then
      raise exception 'La présence est déjà relevée.';
    end if;
  elsif seance_figee(s, true) then
    raise exception 'La séance est ouverte : les membres convoqués ne changent plus.';
  end if;
  return coalesce(new, old);
end $$;
create trigger convocation_seance_controle before insert or update or delete on convocation_seance
  for each row execute function convocation_seance_controle();

create table invite_seance (
  id uuid primary key default gen_random_uuid(),
  seance_id uuid not null references seance(id),
  nom text not null check (length(btrim(nom)) between 3 and 120),
  qualite text not null check (length(btrim(qualite)) between 2 and 120),
  ajoute_le timestamptz not null default now(),
  ajoute_par uuid not null references compte(id),
  present boolean
);
create index invite_seance_seance on invite_seance (seance_id);

create function invite_seance_controle() returns trigger language plpgsql as $$
declare
  s uuid := coalesce(new.seance_id, old.seance_id);
begin
  if seance_figee(s, false) then raise exception 'Une séance close ou annulée ne change plus.'; end if;
  if tg_op = 'UPDATE' then
    if (new.id, new.seance_id, new.nom, new.qualite, new.ajoute_le, new.ajoute_par)
       is distinct from (old.id, old.seance_id, old.nom, old.qualite, old.ajoute_le, old.ajoute_par)
       or (old.present is not null and new.present is distinct from old.present) then
      raise exception 'Un invité ne change pas ; seule sa présence se relève, une fois.';
    end if;
  elsif seance_figee(s, true) then
    raise exception 'La séance est ouverte : les invités ne changent plus.';
  end if;
  return coalesce(new, old);
end $$;
create trigger invite_seance_controle before insert or update or delete on invite_seance
  for each row execute function invite_seance_controle();

create table point_seance (
  id uuid primary key default gen_random_uuid(),
  seance_id uuid not null references seance(id),
  dossier_id uuid not null references demande_homologation(dossier_id),
  rang integer not null check (rang between 1 and 500),
  rapporteur_id uuid references compte(id),
  -- Rapport consolidé présenté à l'instance (EX-RS-E6.3).
  synthese text check (synthese is null or length(synthese) <= 8000),
  inscrit_le timestamptz not null default now(),
  inscrit_par uuid not null references compte(id),
  -- Avis arrêté en séance (réglages de la demande : code, sens), modifiable jusqu'à la clôture.
  avis text check (avis is null or avis ~ '^[a-z0-9][a-z0-9_]{0,40}$'),
  issue text check (issue in ('favorable', 'reserve', 'ajourne', 'defavorable')),
  motif text check (motif is null or length(btrim(motif)) between 3 and 4000),
  avis_le timestamptz,
  avis_par uuid references compte(id),
  -- Clôture : l'avis appliqué au dossier, ou le point retiré (reporté, séance annulée).
  traite_le timestamptz,
  echeance_reponse date,
  retire_le timestamptz,
  retire_par uuid references compte(id),
  motif_retrait text check (motif_retrait is null or length(btrim(motif_retrait)) between 3 and 500),
  -- Réponse du demandeur à une réserve ou à un ajournement.
  reponse text check (reponse is null or length(reponse) <= 8000),
  repondu_le timestamptz,
  jour_reponse date,
  repondu_par uuid references compte(id),
  check ((avis is null) = (issue is null) and (avis is null) = (avis_le is null) and (avis is null) = (avis_par is null)),
  check (motif is null or avis is not null),
  check (traite_le is null or (avis is not null and retire_le is null)),
  check ((retire_le is null) = (retire_par is null) and (retire_le is null) = (motif_retrait is null)),
  check (echeance_reponse is null or issue in ('reserve', 'ajourne')),
  check ((repondu_le is null) = (jour_reponse is null) and (repondu_le is null) = (repondu_par is null) and (repondu_le is null) = (reponse is null)),
  check (repondu_le is null or (traite_le is not null and issue in ('reserve', 'ajourne')))
);
-- Un dossier n'attend l'avis que d'une séance à la fois.
create unique index point_seance_en_attente on point_seance (dossier_id) where traite_le is null and retire_le is null;
create index point_seance_seance on point_seance (seance_id);

create function point_seance_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    -- Retiré avant la convocation : un brouillon d'ordre du jour.
    if exists (select 1 from seance where id = old.seance_id and convoquee_le is null and annulee_le is null) then return old; end if;
    raise exception 'Un point d''une séance convoquée ne s''efface pas : le retirer, avec un motif.';
  end if;
  if tg_op = 'INSERT' then
    if seance_figee(new.seance_id, true) then raise exception 'La séance est ouverte : son ordre du jour ne change plus.'; end if;
    return new;
  end if;
  if (new.id, new.seance_id, new.dossier_id, new.inscrit_le, new.inscrit_par) is distinct from (old.id, old.seance_id, old.dossier_id, old.inscrit_le, old.inscrit_par) then
    raise exception 'Un point ne change ni de séance ni de dossier.';
  end if;
  if old.retire_le is not null then raise exception 'Un point retiré ne change plus.'; end if;
  if old.traite_le is not null then
    if (new.rang, new.rapporteur_id, new.synthese, new.avis, new.issue, new.motif, new.avis_le, new.avis_par, new.traite_le, new.echeance_reponse, new.retire_le)
       is distinct from (old.rang, old.rapporteur_id, old.synthese, old.avis, old.issue, old.motif, old.avis_le, old.avis_par, old.traite_le, old.echeance_reponse, old.retire_le) then
      raise exception 'L''avis appliqué au dossier ne change plus.';
    end if;
    if old.repondu_le is not null and row(new.*) is distinct from row(old.*) then
      raise exception 'La réponse du demandeur est déjà enregistrée.';
    end if;
    return new;
  end if;
  if new.repondu_le is not null then raise exception 'Pas de réponse avant l''application de l''avis.'; end if;
  if seance_figee(new.seance_id, false) and new.retire_le is null then
    raise exception 'Une séance close ou annulée ne change plus.';
  end if;
  if new.avis is distinct from old.avis or new.motif is distinct from old.motif then
    if not exists (select 1 from seance where id = new.seance_id and ouverte_le is not null) then
      raise exception 'Un avis s''arrête en séance, une fois la séance ouverte.';
    end if;
  end if;
  if seance_figee(new.seance_id, true) and (new.rang, new.rapporteur_id) is distinct from (old.rang, old.rapporteur_id) then
    raise exception 'La séance est ouverte : l''ordre du jour ne change plus.';
  end if;
  return new;
end $$;
create trigger point_seance_controle before insert or update or delete on point_seance
  for each row execute function point_seance_controle();

create table declaration_seance (
  seance_id uuid not null references seance(id),
  mandat_id uuid not null references mandat_instance(id),
  signee_le timestamptz not null default now(),
  jour date not null,
  -- Dossiers de l'ordre du jour au vu desquels la déclaration est signée, et ceux où un lien est déclaré.
  points_vus uuid[] not null default '{}',
  conflits uuid[] not null default '{}',
  precisions text check (precisions is null or length(precisions) <= 2000),
  modifiee_le timestamptz,
  primary key (seance_id, mandat_id),
  check (conflits <@ points_vus)
);

create function declaration_seance_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Une déclaration d''intérêts ne s''efface pas.'; end if;
  if seance_figee(coalesce(new.seance_id, old.seance_id), false) then raise exception 'Une séance close ou annulée ne change plus.'; end if;
  if tg_op = 'UPDATE' then
    if (new.seance_id, new.mandat_id, new.signee_le, new.jour) is distinct from (old.seance_id, old.mandat_id, old.signee_le, old.jour)
       or not (old.points_vus <@ new.points_vus and old.conflits <@ new.conflits)
       or (old.precisions is not null and new.precisions is distinct from old.precisions and position(old.precisions in coalesce(new.precisions, '')) <> 1) then
      raise exception 'Une déclaration d''intérêts signée ne se retire pas : elle ne fait que s''étendre aux nouveaux dossiers.';
    end if;
  end if;
  return new;
end $$;
create trigger declaration_seance_controle before update or delete on declaration_seance
  for each row execute function declaration_seance_controle();

create table vote_seance (
  point_id uuid not null references point_seance(id),
  mandat_id uuid not null references mandat_instance(id),
  avis text not null check (avis ~ '^[a-z0-9][a-z0-9_]{0,40}$'),
  motif text check (motif is null or length(btrim(motif)) between 3 and 2000),
  vote_le timestamptz not null default now(),
  primary key (point_id, mandat_id)
);

create function vote_seance_controle() returns trigger language plpgsql as $$
begin
  raise exception 'Un vote ne change plus.';
end $$;
create trigger vote_seance_controle before update or delete on vote_seance
  for each row execute function vote_seance_controle();

-- Les comptes désignés sur un dossier : experts (0026) et membres d'instance
-- convoqués, déclaration signée au vu du dossier, sans lien déclaré, tant que
-- la séance n'est ni close ni annulée et que leur mandat couvre sa date.
create or replace view designation_dossier as
  select dossier_id, expert_id as compte_id
  from expertise_homologation
  where retire_le is null and lien_interets is not true
  union
  select p.dossier_id, m.compte_id
  from point_seance p
  join seance s on s.id = p.seance_id
  join convocation_seance cv on cv.seance_id = s.id
  join mandat_instance m on m.id = cv.mandat_id
  join declaration_seance ds on ds.seance_id = s.id and ds.mandat_id = m.id
  where p.retire_le is null
    and s.convoquee_le is not null and s.close_le is null and s.annulee_le is null
    and m.debut <= s.date and m.fin >= s.date
    and p.dossier_id = any(ds.points_vus) and not (p.dossier_id = any(ds.conflits));

create function commission_sans_troncature() returns trigger language plpgsql as $$
begin
  raise exception 'Les travaux des instances ne s''effacent pas.';
end $$;
create trigger instance_sans_troncature before truncate on instance for each statement execute function commission_sans_troncature();
create trigger mandat_instance_sans_troncature before truncate on mandat_instance for each statement execute function commission_sans_troncature();
create trigger seance_sans_troncature before truncate on seance for each statement execute function commission_sans_troncature();
create trigger convocation_seance_sans_troncature before truncate on convocation_seance for each statement execute function commission_sans_troncature();
create trigger invite_seance_sans_troncature before truncate on invite_seance for each statement execute function commission_sans_troncature();
create trigger point_seance_sans_troncature before truncate on point_seance for each statement execute function commission_sans_troncature();
create trigger declaration_seance_sans_troncature before truncate on declaration_seance for each statement execute function commission_sans_troncature();
create trigger vote_seance_sans_troncature before truncate on vote_seance for each statement execute function commission_sans_troncature();

alter table instance enable row level security;
alter table mandat_instance enable row level security;
alter table seance enable row level security;
alter table convocation_seance enable row level security;
alter table invite_seance enable row level security;
alter table point_seance enable row level security;
alter table declaration_seance enable row level security;
alter table vote_seance enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on instance, mandat_instance, seance, convocation_seance, invite_seance, point_seance, declaration_seance, vote_seance, designation_dossier from anon, authenticated';
  end if;
end $$;
