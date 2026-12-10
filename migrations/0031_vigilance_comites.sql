-- 0031 — MAPI et comités de vigilance (lot 4, #76c ; VIG-05, ACC-03).
--
-- Une manifestation post-vaccinale indésirable (MAPI) valide peut faire
-- l'objet d'une investigation : un agent désigné la conduit, ou recueille le
-- rapport de l'équipe de terrain, dans le délai réglé (Paramétrage →
-- Vigilance). Le rapport (vaccination, vaccins et lots, chaîne du froid,
-- pratiques, cas groupés, hypothèse de l'enquêteur) ne change plus une fois
-- rendu ; une investigation se clôt par son rapport ou s'annule avec un
-- motif.
--
-- Un cas valide peut être soumis pour avis à une instance de vigilance
-- (CTVPS, comité d'experts des MAPI…) désignée dans les réglages : c'est la
-- saisine, avec la question posée. Le secrétariat de l'instance inscrit le
-- cas à une séance : séances, convocations, présences, quorum et
-- déclarations d'intérêts sont ceux de 0027. En séance, l'instance arrête
-- son avis : classification de la causalité (catégories réglées :
-- classification OMS des MAPI, ou imputabilité pour les autres cas),
-- conclusion, recommandation. À la clôture de la séance, l'avis s'applique
-- au cas et la saisine se ferme ; un cas sans avis est reporté et attend la
-- séance suivante. Le procès-verbal reprend les cas examinés.
--
-- Rien ne s'efface ; chaque geste s'inscrit aussi dans geste_cas.

create table investigation_mapi (
  id uuid primary key default gen_random_uuid(),
  cas_id uuid not null references cas_vigilance(id),
  ouverte_le timestamptz not null default now(),
  ouverte_par uuid not null references compte(id),
  -- Agent qui conduit l'investigation, ou qui en recueille le rapport.
  enqueteur_id uuid not null references compte(id),
  consignes text check (consignes is null or length(btrim(consignes)) between 3 and 2000),
  rendre_avant date not null,
  -- Rapport contrôlé par modules/vigilance/comites-regles.ts.
  rapport jsonb check (rapport is null or jsonb_typeof(rapport) = 'object'),
  rendue_le timestamptz,
  rendue_par uuid references compte(id),
  annulee_le timestamptz,
  annulee_par uuid references compte(id),
  motif_annulation text check (motif_annulation is null or length(btrim(motif_annulation)) between 3 and 500),
  -- Délai dépassé : l'enquêteur et les évaluateurs sont prévenus, une fois par échéance.
  escalade_le timestamptz,
  check ((rendue_le is null) = (rapport is null) and (rendue_le is null) = (rendue_par is null)),
  check ((annulee_le is null) = (annulee_par is null) and (annulee_le is null) = (motif_annulation is null)),
  check (rendue_le is null or annulee_le is null)
);
-- Une investigation en cours à la fois par cas.
create unique index investigation_mapi_en_cours on investigation_mapi (cas_id) where rendue_le is null and annulee_le is null;
create index investigation_mapi_enqueteur on investigation_mapi (enqueteur_id) where rendue_le is null and annulee_le is null;
create index investigation_mapi_cas on investigation_mapi (cas_id, ouverte_le);

create function investigation_mapi_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Une investigation ne s''efface pas : l''annuler, avec un motif.'; end if;
  if tg_op = 'INSERT' then
    if not exists (select 1 from cas_vigilance where id = new.cas_id and nature = 'mapi' and valide_le is not null and etat in ('evaluation', 'complement')) then
      raise exception 'Une investigation s''ouvre sur une MAPI valide, en cours d''évaluation.';
    end if;
    if new.rendue_le is not null or new.annulee_le is not null or new.escalade_le is not null then
      raise exception 'Une investigation naît en cours.';
    end if;
    return new;
  end if;
  if (new.id, new.cas_id, new.ouverte_le, new.ouverte_par) is distinct from (old.id, old.cas_id, old.ouverte_le, old.ouverte_par) then
    raise exception 'L''ouverture d''une investigation ne se modifie pas.';
  end if;
  if old.rendue_le is not null or old.annulee_le is not null then
    raise exception 'Une investigation rendue ou annulée ne change plus.';
  end if;
  if new.escalade_le is distinct from old.escalade_le and old.escalade_le is not null and new.rendre_avant = old.rendre_avant then
    raise exception 'L''escalade de cette investigation est déjà inscrite.';
  end if;
  return new;
end $$;
create trigger investigation_mapi_controle before insert or update or delete on investigation_mapi
  for each row execute function investigation_mapi_controle();

create table saisine_comite (
  id uuid primary key default gen_random_uuid(),
  cas_id uuid not null references cas_vigilance(id),
  instance_id uuid not null references instance(id),
  -- Ce que l'agence demande à l'instance.
  question text not null check (length(btrim(question)) between 3 and 2000),
  saisi_le timestamptz not null default now(),
  saisi_par uuid not null references compte(id),
  -- Avis appliqué au cas à la clôture de la séance (le point qui le porte)…
  avis_le timestamptz,
  point_id uuid,
  -- … ou saisine retirée par l'agence.
  retiree_le timestamptz,
  retiree_par uuid references compte(id),
  motif_retrait text check (motif_retrait is null or length(btrim(motif_retrait)) between 3 and 500),
  check ((avis_le is null) = (point_id is null)),
  check ((retiree_le is null) = (retiree_par is null) and (retiree_le is null) = (motif_retrait is null)),
  check (avis_le is null or retiree_le is null)
);
-- Une saisine ouverte à la fois par cas.
create unique index saisine_comite_ouverte on saisine_comite (cas_id) where avis_le is null and retiree_le is null;
create index saisine_comite_instance on saisine_comite (instance_id) where avis_le is null and retiree_le is null;
create index saisine_comite_cas on saisine_comite (cas_id, saisi_le);

create table point_vigilance (
  id uuid primary key default gen_random_uuid(),
  seance_id uuid not null references seance(id),
  saisine_id uuid not null references saisine_comite(id),
  rang integer not null check (rang between 1 and 500),
  rapporteur_id uuid references compte(id),
  synthese text check (synthese is null or length(synthese) <= 8000),
  inscrit_le timestamptz not null default now(),
  inscrit_par uuid not null references compte(id),
  -- Avis arrêté en séance, modifiable jusqu'à la clôture. Le libellé de la
  -- catégorie est gardé tel qu'il était : les réglages peuvent changer.
  classification text check (classification is null or classification ~ '^[a-z][a-z0-9_]{0,39}$'),
  classification_libelle text check (classification_libelle is null or length(btrim(classification_libelle)) between 2 and 120),
  conclusion text check (conclusion is null or length(btrim(conclusion)) between 3 and 4000),
  recommandation text check (recommandation is null or length(btrim(recommandation)) between 3 and 4000),
  avis_le timestamptz,
  avis_par uuid references compte(id),
  -- Avis appliqué au cas, à la clôture de la séance.
  traite_le timestamptz,
  retire_le timestamptz,
  retire_par uuid references compte(id),
  motif_retrait text check (motif_retrait is null or length(btrim(motif_retrait)) between 3 and 500),
  check ((classification is null) = (conclusion is null) and (classification is null) = (classification_libelle is null)
         and (classification is null) = (avis_le is null) and (classification is null) = (avis_par is null)),
  check (recommandation is null or classification is not null),
  check (traite_le is null or (classification is not null and retire_le is null)),
  check ((retire_le is null) = (retire_par is null) and (retire_le is null) = (motif_retrait is null))
);
-- Un cas n'attend l'avis que d'une séance à la fois.
create unique index point_vigilance_en_attente on point_vigilance (saisine_id) where traite_le is null and retire_le is null;
create index point_vigilance_seance on point_vigilance (seance_id);
alter table saisine_comite add constraint saisine_comite_point_id_fkey foreign key (point_id) references point_vigilance(id);

create function saisine_comite_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Une saisine ne s''efface pas : la retirer, avec un motif.'; end if;
  if tg_op = 'INSERT' then
    if not exists (select 1 from cas_vigilance where id = new.cas_id and valide_le is not null and etat in ('evaluation', 'complement')) then
      raise exception 'Seul un cas valide, en cours d''évaluation, se soumet à une instance.';
    end if;
    if new.avis_le is not null or new.retiree_le is not null then raise exception 'Une saisine naît ouverte.'; end if;
    return new;
  end if;
  if (new.id, new.cas_id, new.instance_id, new.question, new.saisi_le, new.saisi_par)
     is distinct from (old.id, old.cas_id, old.instance_id, old.question, old.saisi_le, old.saisi_par) then
    raise exception 'Une saisine ne se modifie pas : la retirer et en faire une autre.';
  end if;
  if old.avis_le is not null or old.retiree_le is not null then raise exception 'Une saisine close ne change plus.'; end if;
  if new.retiree_le is not null and exists (select 1 from point_vigilance where saisine_id = new.id and retire_le is null and traite_le is null) then
    raise exception 'Le cas est inscrit à une séance : le secrétariat de l''instance le retire d''abord de l''ordre du jour.';
  end if;
  if new.avis_le is not null and not exists (select 1 from point_vigilance where id = new.point_id and saisine_id = new.id and traite_le is not null) then
    raise exception 'L''avis d''une saisine est celui d''un point traité de la séance.';
  end if;
  return new;
end $$;
create trigger saisine_comite_controle before insert or update or delete on saisine_comite
  for each row execute function saisine_comite_controle();

create function point_vigilance_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Un cas inscrit à une séance ne s''efface pas : le retirer, avec un motif.'; end if;
  if tg_op = 'INSERT' then
    if seance_figee(new.seance_id, true) then raise exception 'La séance est ouverte : son ordre du jour ne change plus.'; end if;
    if not exists (select 1 from saisine_comite sc join seance s on s.instance_id = sc.instance_id
                   where sc.id = new.saisine_id and s.id = new.seance_id and sc.avis_le is null and sc.retiree_le is null) then
      raise exception 'Un cas s''inscrit à une séance de l''instance saisie, tant que la saisine est ouverte.';
    end if;
    if new.classification is not null or new.traite_le is not null or new.retire_le is not null then
      raise exception 'Un cas inscrit naît sans avis.';
    end if;
    return new;
  end if;
  if (new.id, new.seance_id, new.saisine_id, new.inscrit_le, new.inscrit_par)
     is distinct from (old.id, old.seance_id, old.saisine_id, old.inscrit_le, old.inscrit_par) then
    raise exception 'Un point ne change ni de séance ni de cas.';
  end if;
  if old.retire_le is not null then raise exception 'Un point retiré ne change plus.'; end if;
  if old.traite_le is not null then raise exception 'L''avis appliqué au cas ne change plus.'; end if;
  if seance_figee(new.seance_id, false) and new.retire_le is null then
    raise exception 'Une séance close ou annulée ne change plus.';
  end if;
  if (new.classification, new.conclusion, new.recommandation) is distinct from (old.classification, old.conclusion, old.recommandation) then
    if not exists (select 1 from seance where id = new.seance_id and ouverte_le is not null) then
      raise exception 'Un avis s''arrête en séance, une fois la séance ouverte.';
    end if;
  end if;
  if seance_figee(new.seance_id, true) and (new.rang, new.rapporteur_id) is distinct from (old.rang, old.rapporteur_id) then
    raise exception 'La séance est ouverte : l''ordre du jour ne change plus.';
  end if;
  return new;
end $$;
create trigger point_vigilance_controle before insert or update or delete on point_vigilance
  for each row execute function point_vigilance_controle();

-- Les gestes nouveaux s'inscrivent dans l'histoire du cas.
alter table geste_cas drop constraint geste_cas_nature_check;
alter table geste_cas add constraint geste_cas_nature_check check (nature in (
  'recu', 'designation', 'tri', 'complement_demande', 'complement_recu', 'fusion', 'evaluation', 'cloture', 'reouverture', 'escalade',
  'investigation', 'investigation_rendue', 'investigation_annulee', 'saisine', 'saisine_retiree', 'inscription', 'report', 'avis_comite'));

create trigger investigation_mapi_sans_troncature before truncate on investigation_mapi
  for each statement execute function vigilance_sans_troncature();
create trigger saisine_comite_sans_troncature before truncate on saisine_comite
  for each statement execute function vigilance_sans_troncature();
create trigger point_vigilance_sans_troncature before truncate on point_vigilance
  for each statement execute function vigilance_sans_troncature();

alter table investigation_mapi enable row level security;
alter table saisine_comite enable row level security;
alter table point_vigilance enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on investigation_mapi, saisine_comite, point_vigilance from anon, authenticated';
  end if;
end $$;
