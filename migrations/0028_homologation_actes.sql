-- 0028 — Actes de l'homologation et vie des autorisations (lot 3, #53e).
--
-- Acte : la décision qui suit l'avis favorable de l'instance (délivrance,
-- renouvellement, variation, prix) ou une mesure sur une autorisation
-- (suspension, retrait, levée). L'agence le prépare depuis le dossier, sans
-- ressaisie (HOM-07) : son document part au parapheur ; le signataire atteste
-- sa signature, datée ; il est ensuite notifié au titulaire et publié.
-- Préparé, signé, publié, ou retiré avant signature : rien d'autre ne change.
--
-- Une délivrance réserve le numéro de l'autorisation dès la préparation (il
-- figure dans l'acte) ; un acte retiré puis préparé de nouveau reprend le même
-- numéro. La signature fait naître l'autorisation, une fois par dossier :
-- une autorisation ne se délivre pas deux fois.
--
-- Vie d'une autorisation : chaque changement (délivrance, renouvellement,
-- variation, prix, suspension, retrait, levée, terme d'une suspension,
-- correction saisie au référentiel) s'inscrit, daté, avec l'acte qui le
-- fonde ; rien ne s'efface (REF-06, EX-RS-P4.1). Le prix est une valeur datée
-- par décision, jamais remplacée (EX-RS-P7.1).
--
-- Répertoire public : la vue repertoire_public ne montre que les
-- autorisations de produits publiées, et seulement ce qui est public.

alter table autorisation
  -- Ce qu'est l'autorisation (« Autorisation de mise sur le marché », AMM,
  -- EUA…) : les réglages du type qui l'a délivrée.
  add column libelle text check (libelle is null or length(btrim(libelle)) between 2 and 120),
  add column sigle text check (sigle is null or sigle ~ '^[A-Z][A-Z0-9-]{1,11}$'),
  -- Inscrite au répertoire public ce jour-là.
  add column publiee_le date,
  -- Suspension à durée fixée : elle prend fin d'elle-même ce jour-là.
  add column suspension_fin date,
  add check (suspension_fin is null or statut = 'suspendue');
create unique index autorisation_dossier on autorisation (dossier_id) where dossier_id is not null;

-- Le stock saisi au référentiel (reprise) est public, comme il l'était.
update autorisation set publiee_le = coalesce(delivree_le, cree_le::date) where type = 'amm' and publiee_le is null;

-- Numéros des autorisations délivrées par SIRI, par sigle et par année.
create table compteur_autorisation (
  sigle text not null check (sigle ~ '^[A-Z][A-Z0-9-]{1,11}$'),
  annee integer not null check (annee between 2000 and 2200),
  dernier integer not null check (dernier > 0),
  primary key (sigle, annee)
);

create table acte_homologation (
  id uuid primary key default gen_random_uuid(),
  dossier_id uuid not null references dossier(id),
  nature text not null check (nature in ('delivrance', 'renouvellement', 'variation', 'prix', 'suspension', 'retrait', 'levee')),
  -- L'autorisation visée ; pour une délivrance, celle qui naît à la signature.
  autorisation_id uuid references autorisation(id),
  -- Délivrance : ce que délivre le type (libellé, sigle) et le numéro réservé.
  libelle text check (libelle is null or length(btrim(libelle)) between 2 and 120),
  sigle text check (sigle is null or sigle ~ '^[A-Z][A-Z0-9-]{1,11}$'),
  numero text check (numero is null or numero ~ '^[A-Z0-9][A-Z0-9-]{3,40}$'),
  -- Délivrance, renouvellement : validité des réglages du type ; suspension : durée (nulle : jusqu'à levée).
  validite_mois integer check (validite_mois between 1 and 240),
  duree_mois integer check (duree_mois between 1 and 120),
  -- Variation : nature retenue (code des réglages) ; prix : prix grossiste hors taxe retenu (FCFA).
  nature_variation text check (nature_variation is null or nature_variation ~ '^[A-Za-z0-9_.-]{1,20}$'),
  prix integer check (prix > 0),
  -- Mesure : qui l'a demandée (instance, titulaire, service).
  origine text check (origine is null or length(btrim(origine)) between 2 and 120),
  -- Motivation ou observations, reprises dans l'acte.
  observations text not null default '' check (length(observations) <= 4000),
  document_id uuid not null unique references document(id),
  -- prepare : au parapheur ; signe : en vigueur ; publie : notifié au
  -- titulaire et au répertoire ; retire : retiré avant signature.
  statut text not null check (statut in ('prepare', 'signe', 'publie', 'retire')),
  prepare_le date not null,
  cree_le timestamptz not null default now(),
  cree_par uuid not null references compte(id),
  signe_le date,
  signe_par uuid references compte(id),
  -- Période ouverte par la signature : validité (délivrance, renouvellement), suspension.
  effet_du date,
  effet_au date,
  publie_le date,
  publie_par uuid references compte(id),
  retire_le timestamptz,
  retire_par uuid references compte(id),
  motif_retrait text check (length(btrim(motif_retrait)) between 3 and 2000),
  check ((nature = 'delivrance') = (numero is not null and libelle is not null and sigle is not null)),
  check ((nature in ('delivrance', 'renouvellement')) = (validite_mois is not null)),
  check (duree_mois is null or nature = 'suspension'),
  check ((nature = 'variation') = (nature_variation is not null)),
  check ((nature = 'prix') = (prix is not null)),
  check ((nature in ('suspension', 'retrait', 'levee')) = (origine is not null)),
  check (nature not in ('suspension', 'retrait') or length(btrim(observations)) >= 3),
  check (nature = 'delivrance' or autorisation_id is not null),
  check (nature <> 'delivrance' or (autorisation_id is null) = (signe_le is null)),
  check ((signe_le is null) = (signe_par is null)),
  check ((statut in ('signe', 'publie')) = (signe_le is not null)),
  check (signe_le is null or signe_le >= prepare_le),
  check ((publie_le is null) = (publie_par is null)),
  check ((statut = 'publie') = (publie_le is not null)),
  check (publie_le is null or publie_le >= signe_le),
  check ((effet_du is not null) = (signe_le is not null and nature in ('delivrance', 'renouvellement', 'suspension'))),
  check ((effet_au is not null) = (effet_du is not null and (nature <> 'suspension' or duree_mois is not null))),
  check (effet_au is null or effet_au >= effet_du),
  check ((statut = 'retire') = (retire_le is not null)
         and (retire_le is null) = (retire_par is null) and (retire_le is null) = (motif_retrait is null))
);
-- Un acte en vigueur par dossier ; un acte retiré laisse la place.
create unique index acte_homologation_vivant on acte_homologation (dossier_id) where statut <> 'retire';
-- Un numéro réservé ne sert qu'à un dossier.
create unique index acte_homologation_numero on acte_homologation (sigle, numero) where statut <> 'retire';
create index acte_homologation_autorisation on acte_homologation (autorisation_id) where autorisation_id is not null;
create index acte_homologation_a_signer on acte_homologation (prepare_le) where statut = 'prepare';

create function acte_homologation_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Un acte ne s''efface pas : le retirer, avec un motif, avant sa signature.'; end if;
  if tg_op = 'INSERT' then
    if new.statut <> 'prepare' then raise exception 'Un acte naît préparé.'; end if;
    -- Un numéro déjà donné à un autre dossier ne se reprend pas.
    if new.numero is not null and exists (
      select 1 from acte_homologation where sigle = new.sigle and numero = new.numero and dossier_id <> new.dossier_id) then
      raise exception 'Le numéro % est déjà donné à un autre dossier.', new.numero;
    end if;
    return new;
  end if;
  if (new.id, new.dossier_id, new.nature, new.libelle, new.sigle, new.numero, new.validite_mois, new.duree_mois, new.nature_variation,
      new.prix, new.origine, new.observations, new.document_id, new.prepare_le, new.cree_le, new.cree_par)
     is distinct from (old.id, old.dossier_id, old.nature, old.libelle, old.sigle, old.numero, old.validite_mois, old.duree_mois, old.nature_variation,
      old.prix, old.origine, old.observations, old.document_id, old.prepare_le, old.cree_le, old.cree_par) then
    raise exception 'Un acte préparé ne se modifie pas : le retirer et en préparer un autre.';
  end if;
  if old.autorisation_id is not null and new.autorisation_id is distinct from old.autorisation_id then
    raise exception 'L''autorisation visée par l''acte ne change pas.';
  end if;
  if new.statut is distinct from old.statut
     and not ((old.statut, new.statut) in (('prepare', 'signe'), ('prepare', 'retire'), ('signe', 'publie'))) then
    raise exception 'Cet acte ne peut pas passer de « % » à « % ».', old.statut, new.statut;
  end if;
  if old.signe_le is not null and (new.signe_le, new.signe_par, new.effet_du, new.effet_au) is distinct from (old.signe_le, old.signe_par, old.effet_du, old.effet_au) then
    raise exception 'La signature de l''acte est déjà inscrite.';
  end if;
  if old.publie_le is not null and (new.publie_le, new.publie_par) is distinct from (old.publie_le, old.publie_par) then
    raise exception 'La publication de l''acte est déjà inscrite.';
  end if;
  if old.retire_le is not null and (new.retire_le, new.retire_par, new.motif_retrait) is distinct from (old.retire_le, old.retire_par, old.motif_retrait) then
    raise exception 'Le retrait de l''acte est déjà inscrit.';
  end if;
  return new;
end $$;
create trigger acte_homologation_controle before insert or update or delete on acte_homologation
  for each row execute function acte_homologation_controle();

create table vie_autorisation (
  id uuid primary key default gen_random_uuid(),
  autorisation_id uuid not null references autorisation(id),
  nature text not null check (nature in (
    'delivrance', 'renouvellement', 'variation', 'prix', 'suspension', 'retrait', 'levee', 'fin_suspension', 'saisie')),
  -- Date d'effet.
  le date not null,
  -- État de l'autorisation après le changement.
  statut text not null check (statut in ('valide', 'suspendue', 'retiree', 'expiree', 'refusee')),
  expire_le date,
  acte_id uuid references acte_homologation(id),
  dossier_id uuid references dossier(id),
  -- Ce que l'écran en dit : nature de la variation, prix, durée de la suspension…
  details jsonb not null default '{}'::jsonb,
  motif text check (motif is null or length(btrim(motif)) between 3 and 4000),
  cree_le timestamptz not null default now(),
  cree_par uuid references compte(id),
  check (nature in ('saisie', 'fin_suspension') or acte_id is not null),
  check (nature <> 'saisie' or motif is not null)
);
create index vie_autorisation_autorisation on vie_autorisation (autorisation_id, le, cree_le);
create unique index vie_autorisation_acte on vie_autorisation (acte_id) where acte_id is not null;

create table prix_autorisation (
  id uuid primary key default gen_random_uuid(),
  autorisation_id uuid not null references autorisation(id),
  -- Prix grossiste hors taxe, en francs CFA, en vigueur à partir de « du ».
  montant integer not null check (montant > 0),
  du date not null,
  acte_id uuid references acte_homologation(id),
  cree_le timestamptz not null default now(),
  cree_par uuid references compte(id)
);
create index prix_autorisation_autorisation on prix_autorisation (autorisation_id, du desc, cree_le desc);
create unique index prix_autorisation_acte on prix_autorisation (acte_id) where acte_id is not null;

create function vie_autorisation_ajout_seul() returns trigger language plpgsql as $$
begin
  raise exception 'L''histoire d''une autorisation et ses prix ne se modifient ni ne s''effacent : inscrire un changement.';
end $$;
create trigger vie_autorisation_ajout_seul before update or delete or truncate on vie_autorisation
  for each statement execute function vie_autorisation_ajout_seul();
create trigger prix_autorisation_ajout_seul before update or delete or truncate on prix_autorisation
  for each statement execute function vie_autorisation_ajout_seul();
create function acte_sans_troncature() returns trigger language plpgsql as $$
begin
  raise exception 'Les actes ne s''effacent pas.';
end $$;
create trigger acte_homologation_sans_troncature before truncate on acte_homologation
  for each statement execute function acte_sans_troncature();
create trigger compteur_autorisation_sans_troncature before truncate on compteur_autorisation
  for each statement execute function acte_sans_troncature();

-- Répertoire public (HOM-12, EX-RS-O.repertoire) : les autorisations de
-- produits publiées, et seulement ce qui se publie (ni conditions, ni
-- dossier, ni personne). Les pages publiques ne lisent que cette vue.
create view repertoire_public as
  select a.id, a.numero, coalesce(a.sigle, 'AMM') as sigle, coalesce(a.libelle, 'Autorisation de mise sur le marché') as libelle,
         a.statut, a.delivree_le, a.expire_le, a.suspension_fin, a.publiee_le,
         p.id as produit_id, p.nom as produit, p.categorie, p.code_atc,
         coalesce((select n.libelle from nomenclature n where n.liste = 'forme' and n.code = p.forme), p.forme) as forme,
         coalesce((select n.libelle from nomenclature n where n.liste = 'voie' and n.code = p.voie), p.voie) as voie,
         (select string_agg(concat_ws(' ', s.dci, replace(s.dosage::text, '.', ','),
                   coalesce((select n.libelle from nomenclature n where n.liste = 'unite' and n.code = s.unite), s.unite)), ' ; ' order by s.rang)
          from produit_substance s where s.produit_id = p.id) as substances,
         o.raison_sociale as titulaire, o.pays as titulaire_pays
  from autorisation a
  join produit p on p.id = a.produit_id
  left join organisation o on o.id = a.organisation_id
  where a.type = 'amm' and a.publiee_le is not null and a.statut <> 'refusee';

alter table compteur_autorisation enable row level security;
alter table acte_homologation enable row level security;
alter table vie_autorisation enable row level security;
alter table prix_autorisation enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on compteur_autorisation, acte_homologation, vie_autorisation, prix_autorisation, repertoire_public from anon, authenticated';
  end if;
end $$;
