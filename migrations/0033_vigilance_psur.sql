-- 0033 — Rapports périodiques de sécurité des titulaires (PSUR, VIG-09) et
-- demande de l'homologation au renouvellement (EX-RS-P3.2, EX-RS-E3.10).
--
-- Un rapport porte sur une AMM (donc un produit et son titulaire) et une
-- période. Il arrive par le portail (le titulaire le dépose), hors
-- plateforme (l'agence l'enregistre, avec la date et le canal de réception)
-- ou par l'homologation : au renouvellement, l'agent transmet à la vigilance
-- le dernier PSUR du dossier, avec une échéance ; la demande et la réponse
-- sont tracées. L'évaluateur conclut : bénéfice/risque inchangé, mise à jour
-- du RCP, ouverture d'un signal — ou demande des compléments au titulaire
-- (horloge arrêtée jusqu'à sa réponse). Une évaluation ne se modifie plus.
--
-- Les fichiers sont des pièces de la GED (0006), rattachées au rapport.

-- ── La GED s'ouvre aux rapports périodiques ──────────────────────────────

alter table piece drop constraint piece_objet_type_check,
  add constraint piece_objet_type_check check (objet_type in ('dossier', 'rapport_periodique'));
alter table envoi drop constraint envoi_objet_type_check,
  add constraint envoi_objet_type_check check (objet_type in ('dossier', 'rapport_periodique'));

-- ── Rapports ─────────────────────────────────────────────────────────────

create table compteur_psur (
  annee integer primary key check (annee between 2000 and 2999),
  dernier integer not null check (dernier > 0)
);

create table rapport_periodique (
  id uuid primary key default gen_random_uuid(),
  numero text not null unique check (numero ~ '^PSUR [0-9]{4}-[0-9]{3,}$'),
  -- L'AMM visée ; produit et titulaire sont ceux de l'AMM à la réception.
  autorisation_id uuid not null references autorisation(id),
  produit_id uuid not null references produit(id),
  organisation_id uuid not null references organisation(id),
  periode_debut date not null,
  periode_fin date not null,
  -- portail : déposé par le titulaire ; hors_plateforme : enregistré par
  -- l'agence ; renouvellement : transmis par l'homologation (dossier).
  source text not null check (source in ('portail', 'hors_plateforme', 'renouvellement')),
  canal text check (canal is null or canal in ('courriel', 'courrier', 'main_propre', 'support', 'autre')),
  dossier_id uuid references dossier(id),
  recu_le date not null,
  cree_le timestamptz not null default now(),
  cree_par uuid not null references compte(id),
  -- Résumé du rapport par le titulaire (facultatif hors portail).
  exposition text check (exposition is null or length(btrim(exposition)) between 3 and 4000),
  securite text check (securite is null or length(btrim(securite)) between 3 and 4000),
  conclusion_titulaire text check (conclusion_titulaire is null or length(btrim(conclusion_titulaire)) between 3 and 4000),
  pages integer check (pages is null or pages between 1 and 100000),
  -- Réglages en vigueur à la réception (délais).
  parametre_id uuid references parametre_vigilance(id),
  -- À évaluer avant ce jour ; reporté du temps où l'horloge est arrêtée.
  evaluer_avant date not null,
  evaluateur_id uuid references compte(id),
  etat text not null default 'a_evaluer' check (etat in ('a_evaluer', 'complements', 'evalue')),
  -- Compléments demandés : horloge arrêtée ce jour, réponse attendue avant celui-ci.
  horloge_arretee_le date,
  complement_avant date,
  decision text check (decision is null or decision in ('inchange', 'maj_rcp', 'signal')),
  commentaire text check (commentaire is null or length(btrim(commentaire)) between 3 and 4000),
  evalue_le timestamptz,
  evalue_par uuid references compte(id),
  -- Le signal ouvert par l'évaluation.
  signal_id uuid references signal_vigilance(id),
  -- Échéance dépassée : l'évaluateur (ou la vigilance) est prévenu une fois ; de même du silence du titulaire.
  escalade_le timestamptz,
  relance_le timestamptz,
  check (periode_fin > periode_debut),
  check (recu_le >= periode_fin),
  check ((source = 'hors_plateforme') = (canal is not null)),
  check ((source = 'renouvellement') = (dossier_id is not null)),
  check ((etat = 'complements') = (horloge_arretee_le is not null) and (etat = 'complements') = (complement_avant is not null)),
  check ((etat = 'evalue') = (decision is not null) and (decision is null) = (evalue_le is null) and (decision is null) = (evalue_par is null)),
  check (decision is null or decision = 'inchange' or commentaire is not null),
  check ((decision = 'signal') = (signal_id is not null))
);
create index rapport_periodique_autorisation on rapport_periodique (autorisation_id, periode_fin desc);
create index rapport_periodique_organisation on rapport_periodique (organisation_id);
create index rapport_periodique_dossier on rapport_periodique (dossier_id) where dossier_id is not null;
create index rapport_periodique_ouvert on rapport_periodique (evaluer_avant) where etat <> 'evalue';
-- Une seule demande ouverte de l'homologation par dossier.
create unique index rapport_periodique_demande_ouverte on rapport_periodique (dossier_id) where dossier_id is not null and etat <> 'evalue';

-- Chaque geste sur un rapport, dans l'ordre.
create table geste_psur (
  id uuid primary key default gen_random_uuid(),
  ordre bigint generated always as identity,
  rapport_id uuid not null references rapport_periodique(id),
  nature text not null check (nature in (
    'reception', 'evaluateur', 'complements', 'reponse', 'evaluation', 'escalade', 'relance')),
  le timestamptz not null default now(),
  par uuid references compte(id),
  motif text check (motif is null or length(btrim(motif)) between 3 and 4000),
  details jsonb not null default '{}' check (jsonb_typeof(details) = 'object')
);
create index geste_psur_rapport on geste_psur (rapport_id, ordre);

create function rapport_periodique_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Un rapport périodique ne s''efface pas.'; end if;
  if tg_op = 'INSERT' then
    if new.etat <> 'a_evaluer' or new.decision is not null or new.escalade_le is not null or new.relance_le is not null then
      raise exception 'Un rapport périodique naît à évaluer.';
    end if;
    if not exists (select 1 from autorisation a where a.id = new.autorisation_id and a.type = 'amm'
                   and a.produit_id = new.produit_id and a.organisation_id = new.organisation_id) then
      raise exception 'Le produit et le titulaire d''un rapport périodique sont ceux de son AMM.';
    end if;
    return new;
  end if;
  if (new.id, new.numero, new.autorisation_id, new.produit_id, new.organisation_id, new.periode_debut, new.periode_fin,
      new.source, new.canal, new.dossier_id, new.recu_le, new.cree_le, new.cree_par, new.exposition, new.securite,
      new.conclusion_titulaire, new.pages, new.parametre_id)
     is distinct from (old.id, old.numero, old.autorisation_id, old.produit_id, old.organisation_id, old.periode_debut, old.periode_fin,
      old.source, old.canal, old.dossier_id, old.recu_le, old.cree_le, old.cree_par, old.exposition, old.securite,
      old.conclusion_titulaire, old.pages, old.parametre_id) then
    raise exception 'Un rapport reçu ne se modifie pas : le titulaire complète par une nouvelle version de ses pièces.';
  end if;
  if old.etat = 'evalue' then raise exception 'Un rapport évalué ne change plus.'; end if;
  if old.escalade_le is not null and new.escalade_le is distinct from old.escalade_le then
    raise exception 'Le retard de cette évaluation est déjà signalé.';
  end if;
  return new;
end $$;
create trigger rapport_periodique_controle before insert or update or delete on rapport_periodique
  for each row execute function rapport_periodique_controle();

create trigger geste_psur_ajout_seul before update or delete on geste_psur
  for each row execute function vigilance_ajout_seul();
create trigger compteur_psur_sans_troncature before truncate on compteur_psur
  for each statement execute function vigilance_sans_troncature();
create trigger rapport_periodique_sans_troncature before truncate on rapport_periodique
  for each statement execute function vigilance_sans_troncature();
create trigger geste_psur_sans_troncature before truncate on geste_psur
  for each statement execute function vigilance_sans_troncature();

alter table compteur_psur enable row level security;
alter table rapport_periodique enable row level security;
alter table geste_psur enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on compteur_psur, rapport_periodique, geste_psur from anon, authenticated';
  end if;
end $$;
