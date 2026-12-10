-- 0029 — Mesures sur une autorisation et échéances (lot 3, #58e).
--
-- Mesure : suspension, retrait, levée de la suspension d'une autorisation
-- de produit. Comme toute décision de l'homologation, elle suit un dossier et
-- son circuit (types de la famille « mesure » des réglages) : l'agence
-- l'ouvre d'office depuis la fiche de l'autorisation, avec son origine
-- (pharmacovigilance, inspection, instance…) ; le titulaire peut aussi la
-- demander (arrêt de commercialisation). L'acte se prépare, se signe et se
-- notifie comme les autres (acte_homologation, 0028) ; il prend effet à la
-- signature.
--
-- Échéances : une suspension à durée fixée prend fin d'elle-même, une
-- autorisation arrivée à son terme expire ; l'une et l'autre s'inscrivent
-- dans sa vie, datées, sans acte. Avant l'échéance, les représentants du
-- titulaire sont prévenus aux seuils des réglages (alertes_expiration) ; une
-- alerte n'est donnée qu'une fois par seuil et par échéance.

alter table demande_homologation
  drop constraint demande_homologation_famille_check,
  add constraint demande_homologation_famille_check
    check (famille in ('initiale', 'renouvellement', 'variation', 'prix', 'temporaire', 'mesure')),
  -- office : ouverte par l'agence elle-même (mesure), sans demandeur ni redevance.
  drop constraint demande_homologation_canal_check,
  add constraint demande_homologation_canal_check check (canal in ('portail', 'hors_plateforme', 'office')),
  drop constraint demande_homologation_check1,
  add constraint demande_homologation_autorisation_check
    check ((famille in ('renouvellement', 'variation', 'prix', 'mesure')) = (autorisation_id is not null)),
  -- Mesure : d'où elle vient (service, instance, titulaire), reprise dans l'acte.
  add column origine text check (origine is null or length(btrim(origine)) between 2 and 120),
  add constraint demande_homologation_mesure_origine_check check ((famille = 'mesure') = (origine is not null)),
  add constraint demande_homologation_office_check check (canal <> 'office' or (famille = 'mesure' and redevance = 0));

create or replace function demande_homologation_immuable() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Une demande d''homologation ne s''efface pas : abandonner le dossier.'; end if;
  if (new.dossier_id, new.parametre_id, new.type_code, new.famille, new.canal, new.representation_id, new.autorisation_id,
      new.redevance, new.cree_le, new.origine)
     is distinct from (old.dossier_id, old.parametre_id, old.type_code, old.famille, old.canal, old.representation_id,
      old.autorisation_id, old.redevance, old.cree_le, old.origine) then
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

-- La mesure en cours d'une autorisation (une seule à la fois : contrôlé à l'ouverture).
create index demande_homologation_mesure on demande_homologation (autorisation_id) where famille = 'mesure';

-- Expiration : l'autorisation arrivée à son terme, inscrite par l'échéancier.
alter table vie_autorisation
  drop constraint vie_autorisation_nature_check,
  add constraint vie_autorisation_nature_check check (nature in (
    'delivrance', 'renouvellement', 'variation', 'prix', 'suspension', 'retrait', 'levee', 'fin_suspension', 'expiration', 'saisie')),
  drop constraint vie_autorisation_check,
  add constraint vie_autorisation_acte_check check (nature in ('saisie', 'fin_suspension', 'expiration') or acte_id is not null);

-- Alertes avant l'échéance d'une autorisation, une fois par seuil et par échéance.
create table alerte_expiration (
  autorisation_id uuid not null references autorisation(id),
  -- L'échéance visée (un renouvellement en ouvre une autre, et ses alertes).
  echeance date not null,
  -- Seuil des réglages, en jours avant l'échéance.
  jours integer not null check (jours between 1 and 730),
  le date not null,
  -- Comptes prévenus (représentants du titulaire) ; 0 : aucun représentant inscrit.
  prevenus integer not null check (prevenus >= 0),
  cree_le timestamptz not null default now(),
  primary key (autorisation_id, echeance, jours)
);
create trigger alerte_expiration_ajout_seul before update or delete or truncate on alerte_expiration
  for each statement execute function vie_autorisation_ajout_seul();

alter table alerte_expiration enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on alerte_expiration from anon, authenticated';
  end if;
end $$;
