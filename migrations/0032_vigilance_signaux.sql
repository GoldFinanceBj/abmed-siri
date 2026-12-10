-- 0032 — Signaux et mesures de vigilance (lot 4, #76d ; VIG-07, SUR-02).
--
-- Un signal, c'est une information nouvelle sur un lien possible entre un
-- produit du référentiel et un effet : détecté dans les cas reçus, un
-- rapport périodique, la littérature, une autre autorité… Un agent l'ouvre
-- et en devient le pilote. Le signal suit : validation (est-ce bien un
-- signal ?), analyse (cas rattachés, constat), au besoin surveillance
-- prolongée jusqu'à un point daté, avis d'une instance (CTVPS…) saisie par
-- le même chemin que pour un cas (0031 : saisine, séance, avis arrêté par le
-- secrétariat, appliqué à la clôture), puis mesures et clôture.
--
-- Une mesure (modification de l'information du produit, lettre aux
-- professionnels, restriction d'utilisation, suspension ou retrait de
-- l'AMM… : types réglés) se décide sur le signal ; sa mise en œuvre se
-- constate, datée. Une suspension ou un retrait passe par l'homologation :
-- le dossier de mesure d'office (0029) porte la mesure du signal qui l'a
-- demandé, et l'AMM change de statut à la signature de l'acte.
--
-- Rien ne s'efface ; chaque geste s'inscrit dans geste_signal.

create table compteur_signal (
  annee integer primary key check (annee between 2000 and 2999),
  dernier integer not null check (dernier > 0)
);

create table signal_vigilance (
  id uuid primary key default gen_random_uuid(),
  numero text not null unique check (numero ~ '^SIG [0-9]{4}-[0-9]{2,}$'),
  titre text not null check (length(btrim(titre)) between 3 and 200),
  -- Le produit visé, au référentiel (VIG-07) : ses autorisations portent les mesures.
  produit_id uuid not null references produit(id),
  effet text not null check (length(btrim(effet)) between 3 and 300),
  -- Terme préférentiel MedDRA, facultatif (licence de l'agence).
  code_meddra text check (code_meddra is null or code_meddra ~ '^[0-9]{8}$'),
  origine text not null check (origine in ('notifications', 'rapport_periodique', 'litterature', 'autre_autorite', 'etude', 'autre')),
  precision_origine text check (precision_origine is null or length(btrim(precision_origine)) between 3 and 300),
  ouvert_le timestamptz not null default now(),
  ouvert_par uuid not null references compte(id),
  -- L'agent qui pilote le signal (prévenu des avis et des échéances).
  pilote_id uuid not null references compte(id),
  -- Réglages en vigueur à l'ouverture (mesures, avis préalable).
  parametre_id uuid references parametre_vigilance(id),
  etat text not null default 'validation'
    check (etat in ('validation', 'analyse', 'surveillance', 'avis', 'mesure', 'clos')),
  -- Constat du pilote, repris à chaque étape (chaque version reste dans geste_signal).
  constat text check (constat is null or length(btrim(constat)) between 3 and 8000),
  valide_le timestamptz,
  -- Surveillance prolongée : prochain point ; dépassé, le pilote est prévenu une fois.
  revoir_le date,
  escalade_le timestamptz,
  conclusion text check (conclusion is null or conclusion in ('confirme', 'non_confirme')),
  clos_le timestamptz,
  clos_par uuid references compte(id),
  motif_cloture text check (motif_cloture is null or length(btrim(motif_cloture)) between 3 and 2000),
  check ((etat = 'surveillance') = (revoir_le is not null)),
  check ((etat = 'clos') = (clos_le is not null)),
  check ((clos_le is null) = (conclusion is null) and (clos_le is null) = (clos_par is null) and (clos_le is null) = (motif_cloture is null)),
  check (etat in ('validation', 'clos') or valide_le is not null)
);
create index signal_vigilance_produit on signal_vigilance (produit_id);
create index signal_vigilance_pilote on signal_vigilance (pilote_id) where etat <> 'clos';
create index signal_vigilance_revoir on signal_vigilance (revoir_le) where etat = 'surveillance';

-- Les cas qui fondent le signal ; un rattachement se défait, avec un motif, sans s'effacer.
create table signal_cas (
  id uuid primary key default gen_random_uuid(),
  signal_id uuid not null references signal_vigilance(id),
  cas_id uuid not null references cas_vigilance(id),
  rattache_le timestamptz not null default now(),
  rattache_par uuid not null references compte(id),
  detache_le timestamptz,
  detache_par uuid references compte(id),
  motif_detachement text check (motif_detachement is null or length(btrim(motif_detachement)) between 3 and 500),
  check ((detache_le is null) = (detache_par is null) and (detache_le is null) = (motif_detachement is null))
);
create unique index signal_cas_lien on signal_cas (signal_id, cas_id) where detache_le is null;
create index signal_cas_cas on signal_cas (cas_id) where detache_le is null;

create table mesure_signal (
  id uuid primary key default gen_random_uuid(),
  signal_id uuid not null references signal_vigilance(id),
  -- Type des réglages ; libellé et effet gardés tels qu'ils étaient.
  type_code text not null check (type_code ~ '^[a-z][a-z0-9_]{0,39}$'),
  libelle text not null check (length(btrim(libelle)) between 2 and 120),
  -- suivi : l'agence en constate la mise en œuvre ; suspension, retrait :
  -- l'homologation ouvre le dossier de mesure de l'AMM visée (0029).
  effet text not null check (effet in ('suivi', 'suspension', 'retrait')),
  autorisation_id uuid references autorisation(id),
  description text not null check (length(btrim(description)) between 3 and 2000),
  -- Mise en œuvre attendue avant ce jour (facultatif) ; dépassé, le pilote est prévenu une fois.
  echeance date,
  rappel_le timestamptz,
  decidee_le timestamptz not null default now(),
  decidee_par uuid not null references compte(id),
  appliquee_le timestamptz,
  appliquee_par uuid references compte(id),
  bilan text check (bilan is null or length(btrim(bilan)) between 3 and 2000),
  annulee_le timestamptz,
  annulee_par uuid references compte(id),
  motif_annulation text check (motif_annulation is null or length(btrim(motif_annulation)) between 3 and 500),
  check (effet = 'suivi' or autorisation_id is not null),
  check ((appliquee_le is null) = (appliquee_par is null) and (appliquee_le is null) = (bilan is null)),
  check ((annulee_le is null) = (annulee_par is null) and (annulee_le is null) = (motif_annulation is null)),
  check (appliquee_le is null or annulee_le is null)
);
create index mesure_signal_signal on mesure_signal (signal_id, decidee_le);
create index mesure_signal_echeance on mesure_signal (echeance) where appliquee_le is null and annulee_le is null and echeance is not null;

-- Chaque geste sur un signal, dans l'ordre : son histoire, lisible sans le journal.
create table geste_signal (
  id uuid primary key default gen_random_uuid(),
  ordre bigint generated always as identity,
  signal_id uuid not null references signal_vigilance(id),
  nature text not null check (nature in (
    'ouverture', 'pilote', 'validation', 'analyse', 'rattachement', 'detachement', 'surveillance', 'reprise',
    'saisine', 'saisine_retiree', 'inscription', 'report', 'avis_comite', 'mesure', 'mesure_appliquee', 'mesure_annulee',
    'transmission', 'cloture', 'escalade')),
  le timestamptz not null default now(),
  par uuid references compte(id),
  motif text check (motif is null or length(btrim(motif)) between 3 and 8000),
  details jsonb not null default '{}' check (jsonb_typeof(details) = 'object')
);
create index geste_signal_signal on geste_signal (signal_id, ordre);

create function signal_vigilance_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Un signal ne s''efface pas : le clore, avec un motif.'; end if;
  if tg_op = 'INSERT' then
    if new.etat <> 'validation' or new.valide_le is not null or new.clos_le is not null or new.revoir_le is not null or new.escalade_le is not null then
      raise exception 'Un signal naît à valider.';
    end if;
    return new;
  end if;
  if (new.id, new.numero, new.produit_id, new.origine, new.precision_origine, new.ouvert_le, new.ouvert_par, new.parametre_id)
     is distinct from (old.id, old.numero, old.produit_id, old.origine, old.precision_origine, old.ouvert_le, old.ouvert_par, old.parametre_id) then
    raise exception 'Le produit et l''origine d''un signal ne changent pas : en ouvrir un autre.';
  end if;
  if old.etat = 'clos' then raise exception 'Un signal clos ne change plus : en ouvrir un nouveau.'; end if;
  if old.valide_le is not null and new.valide_le is distinct from old.valide_le then
    raise exception 'La validation de ce signal est déjà inscrite.';
  end if;
  if new.escalade_le is distinct from old.escalade_le and old.escalade_le is not null and new.revoir_le is not distinct from old.revoir_le then
    raise exception 'Ce point de surveillance est déjà signalé au pilote.';
  end if;
  return new;
end $$;
create trigger signal_vigilance_controle before insert or update or delete on signal_vigilance
  for each row execute function signal_vigilance_controle();

create function signal_cas_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Un rattachement ne s''efface pas : le défaire, avec un motif.'; end if;
  if tg_op = 'INSERT' then
    if exists (select 1 from signal_vigilance where id = new.signal_id and etat = 'clos') then
      raise exception 'Un signal clos ne reçoit plus de cas.';
    end if;
    if not exists (select 1 from cas_vigilance where id = new.cas_id and valide_le is not null and etat not in ('fusionne', 'non_retenu')) then
      raise exception 'Seul un cas valide se rattache à un signal.';
    end if;
    if new.detache_le is not null then raise exception 'Un rattachement naît en cours.'; end if;
    return new;
  end if;
  if (new.id, new.signal_id, new.cas_id, new.rattache_le, new.rattache_par) is distinct from (old.id, old.signal_id, old.cas_id, old.rattache_le, old.rattache_par) then
    raise exception 'Un rattachement ne se modifie pas.';
  end if;
  if old.detache_le is not null then raise exception 'Ce rattachement est déjà défait.'; end if;
  return new;
end $$;
create trigger signal_cas_controle before insert or update or delete on signal_cas
  for each row execute function signal_cas_controle();

create function mesure_signal_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Une mesure ne s''efface pas : l''annuler, avec un motif.'; end if;
  if tg_op = 'INSERT' then
    if exists (select 1 from signal_vigilance where id = new.signal_id and etat = 'clos') then
      raise exception 'Un signal clos ne reçoit plus de mesure.';
    end if;
    if new.appliquee_le is not null or new.annulee_le is not null or new.rappel_le is not null then
      raise exception 'Une mesure naît à mettre en œuvre.';
    end if;
    return new;
  end if;
  if (new.id, new.signal_id, new.type_code, new.libelle, new.effet, new.autorisation_id, new.description, new.echeance, new.decidee_le, new.decidee_par)
     is distinct from (old.id, old.signal_id, old.type_code, old.libelle, old.effet, old.autorisation_id, old.description, old.echeance, old.decidee_le, old.decidee_par) then
    raise exception 'Une mesure décidée ne se modifie pas : l''annuler et en décider une autre.';
  end if;
  if old.appliquee_le is not null or old.annulee_le is not null then raise exception 'Cette mesure est déjà mise en œuvre ou annulée.'; end if;
  if new.rappel_le is distinct from old.rappel_le and old.rappel_le is not null then
    raise exception 'Le retard de cette mesure est déjà signalé.';
  end if;
  return new;
end $$;
create trigger mesure_signal_controle before insert or update or delete on mesure_signal
  for each row execute function mesure_signal_controle();

create trigger geste_signal_ajout_seul before update or delete on geste_signal
  for each row execute function vigilance_ajout_seul();

-- ── Avis d'une instance sur un signal : la saisine de 0031, élargie ──────

alter table saisine_comite
  alter column cas_id drop not null,
  add column signal_id uuid references signal_vigilance(id),
  add constraint saisine_comite_objet_check check (num_nonnulls(cas_id, signal_id) = 1);
create unique index saisine_comite_signal_ouverte on saisine_comite (signal_id) where signal_id is not null and avis_le is null and retiree_le is null;
create index saisine_comite_signal on saisine_comite (signal_id, saisi_le) where signal_id is not null;

create or replace function saisine_comite_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Une saisine ne s''efface pas : la retirer, avec un motif.'; end if;
  if tg_op = 'INSERT' then
    if new.cas_id is not null and not exists (select 1 from cas_vigilance where id = new.cas_id and valide_le is not null and etat in ('evaluation', 'complement')) then
      raise exception 'Seul un cas valide, en cours d''évaluation, se soumet à une instance.';
    end if;
    if new.signal_id is not null and not exists (select 1 from signal_vigilance where id = new.signal_id and etat = 'analyse') then
      raise exception 'Seul un signal validé, en cours d''analyse, se soumet à une instance.';
    end if;
    if new.avis_le is not null or new.retiree_le is not null then raise exception 'Une saisine naît ouverte.'; end if;
    return new;
  end if;
  if (new.id, new.cas_id, new.signal_id, new.instance_id, new.question, new.saisi_le, new.saisi_par)
     is distinct from (old.id, old.cas_id, old.signal_id, old.instance_id, old.question, old.saisi_le, old.saisi_par) then
    raise exception 'Une saisine ne se modifie pas : la retirer et en faire une autre.';
  end if;
  if old.avis_le is not null or old.retiree_le is not null then raise exception 'Une saisine close ne change plus.'; end if;
  if new.retiree_le is not null and exists (select 1 from point_vigilance where saisine_id = new.id and retire_le is null and traite_le is null) then
    raise exception 'L''objet de la saisine est inscrit à une séance : le secrétariat de l''instance le retire d''abord de l''ordre du jour.';
  end if;
  if new.avis_le is not null and not exists (select 1 from point_vigilance where id = new.point_id and saisine_id = new.id and traite_le is not null) then
    raise exception 'L''avis d''une saisine est celui d''un point traité de la séance.';
  end if;
  return new;
end $$;

-- Ce qu'une saisine soumet à l'instance, cas ou signal, dit d'une seule façon
-- (ordre du jour, avis, procès-verbal) ; responsable : l'évaluateur du cas
-- ou le pilote du signal.
create view objet_saisine as
  select sc.id as saisine_id, 'cas'::text as objet, c.id as objet_id, c.numero, c.nature, c.grave, c.evaluateur_id as responsable_id
  from saisine_comite sc join cas_vigilance c on c.id = sc.cas_id
  union all
  select sc.id, 'signal'::text, s.id, s.numero, 'signal'::text, null::boolean, s.pilote_id
  from saisine_comite sc join signal_vigilance s on s.id = sc.signal_id;

-- ── Suspension ou retrait demandés par un signal ─────────────────────────

alter table demande_homologation
  add column mesure_signal_id uuid references mesure_signal(id),
  add constraint demande_homologation_mesure_signal_check check (mesure_signal_id is null or famille = 'mesure');
create unique index demande_homologation_mesure_signal on demande_homologation (mesure_signal_id) where mesure_signal_id is not null;

create or replace function demande_homologation_immuable() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Une demande d''homologation ne s''efface pas : abandonner le dossier.'; end if;
  if (new.dossier_id, new.parametre_id, new.type_code, new.famille, new.canal, new.representation_id, new.autorisation_id,
      new.redevance, new.cree_le, new.origine, new.mesure_signal_id)
     is distinct from (old.dossier_id, old.parametre_id, old.type_code, old.famille, old.canal, old.representation_id,
      old.autorisation_id, old.redevance, old.cree_le, old.origine, old.mesure_signal_id) then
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

create trigger compteur_signal_sans_troncature before truncate on compteur_signal
  for each statement execute function vigilance_sans_troncature();
create trigger signal_vigilance_sans_troncature before truncate on signal_vigilance
  for each statement execute function vigilance_sans_troncature();
create trigger signal_cas_sans_troncature before truncate on signal_cas
  for each statement execute function vigilance_sans_troncature();
create trigger mesure_signal_sans_troncature before truncate on mesure_signal
  for each statement execute function vigilance_sans_troncature();
create trigger geste_signal_sans_troncature before truncate on geste_signal
  for each statement execute function vigilance_sans_troncature();

alter table compteur_signal enable row level security;
alter table signal_vigilance enable row level security;
alter table signal_cas enable row level security;
alter table mesure_signal enable row level security;
alter table geste_signal enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on compteur_signal, signal_vigilance, signal_cas, mesure_signal, geste_signal, objet_saisine from anon, authenticated';
  end if;
end $$;
