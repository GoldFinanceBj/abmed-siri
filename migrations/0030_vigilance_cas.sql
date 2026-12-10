-- 0030 — Cas de vigilance (lot 4, #76a ; VIG-01 à VIG-04, ACC-08).
--
-- Un guichet unique pour les déclarations d'effets indésirables, de
-- manifestations post-vaccinales (MAPI) et d'erreurs médicamenteuses :
-- formulaire public sans compte (code de suivi, dont seule l'empreinte est
-- gardée), portail du titulaire, ou saisie par un agent d'une déclaration
-- reçue autrement (courrier, courriel, téléphone, fiche papier) ; l'import
-- E2B(R3) viendra par le même chemin.
--
-- Le contenu d'une déclaration (patient, produits, effets, récit) est une
-- version : la déclaration initiale, puis chaque information
-- complémentaire, du déclarant ou recueillie par l'agence. Une version ne
-- change plus (VIG-04). Le contenu est un document JSON contrôlé par
-- modules/vigilance/cas-regles.ts, calqué sur les rubriques de l'ICH E2B(R3)
-- pour que l'échange avec VigiFlow se fasse sans perte.
--
-- Le cas suit : tri (validité au sens de l'ICH E2D — patient, déclarant,
-- produit suspect, effet —, doublons, compléments), évaluation (codage,
-- gravité, imputabilité, avis : une évaluation est une ligne qui ne change
-- plus, la dernière fait foi), clôture ; une information nouvelle rouvre un
-- cas clos. Délais (tri, évaluation des cas graves et non graves, réponse aux
-- demandes d'information), fenêtre de recherche des doublons et méthode
-- d'imputabilité sont des réglages versionnés (Paramétrage → Vigilance),
-- comme ceux de l'inspection (0012) et de l'homologation (0024).
--
-- Les coordonnées du déclarant sont facultatives et ne sortent pas de
-- l'agence : ni le journal, ni les notifications, ni les échanges E2B ne les
-- reprennent. Rien ne s'efface ; chaque geste s'inscrit (geste_cas).

create table parametre_vigilance (
  id uuid primary key default gen_random_uuid(),
  numero integer not null unique check (numero > 0),
  statut text not null default 'brouillon' check (statut in ('brouillon', 'publiee', 'retiree')),
  contenu jsonb not null,
  cree_le timestamptz not null default now(),
  cree_par uuid references compte(id),
  publiee_le timestamptz,
  publiee_par uuid references compte(id),
  check ((statut = 'brouillon') = (publiee_le is null))
);
create unique index parametre_vigilance_en_vigueur on parametre_vigilance ((true)) where statut = 'publiee';
create unique index parametre_vigilance_brouillon on parametre_vigilance ((true)) where statut = 'brouillon';

create function parametre_vigilance_immuable() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.statut <> 'brouillon' then raise exception 'Une version publiée des réglages de la vigilance ne s''efface pas.'; end if;
    return old;
  end if;
  if old.statut = 'brouillon' then return new; end if;
  if (new.numero, new.contenu, new.publiee_le, new.publiee_par, new.cree_le, new.cree_par)
     is distinct from (old.numero, old.contenu, old.publiee_le, old.publiee_par, old.cree_le, old.cree_par)
     or not (new.statut = old.statut or (old.statut = 'publiee' and new.statut = 'retiree')) then
    raise exception 'Une version publiée des réglages de la vigilance ne se modifie pas : en publier une nouvelle.';
  end if;
  return new;
end $$;
create trigger parametre_vigilance_immuable before update or delete on parametre_vigilance
  for each row execute function parametre_vigilance_immuable();

create table compteur_cas_vigilance (
  annee integer primary key check (annee between 2000 and 2999),
  dernier integer not null check (dernier > 0)
);

create table cas_vigilance (
  id uuid primary key default gen_random_uuid(),
  numero text not null unique check (numero ~ '^VIG [0-9]{4}-[0-9]{4,}$'),
  recu_le timestamptz not null default now(),
  canal text not null check (canal in ('formulaire', 'portail', 'courrier', 'courriel', 'telephone', 'sur_place', 'fiche', 'e2b')),
  -- Qui déclare (qualification du déclarant, ICH E2B C.2.r.4, ou titulaire).
  declarant text not null check (declarant in ('medecin', 'pharmacien', 'autre_professionnel', 'patient', 'titulaire', 'autre')),
  nature text not null check (nature in ('effet_indesirable', 'mapi', 'erreur_medicamenteuse')),
  -- Portail : le titulaire qui déclare et son représentant connecté.
  organisation_id uuid references organisation(id),
  declare_par uuid references compte(id),
  -- Agent qui a saisi une déclaration reçue par un autre canal (ou importée).
  saisi_par uuid references compte(id),
  -- Empreinte SHA-256 du code de suivi remis au déclarant du formulaire public.
  code_suivi bytea check (octet_length(code_suivi) = 32),
  -- Coordonnées du déclarant, facultatives : pour le recontacter, rien d'autre.
  declarant_nom text check (length(btrim(declarant_nom)) between 2 and 200),
  declarant_contact text check (length(btrim(declarant_contact)) between 3 and 200),
  -- Réglages en vigueur à la réception (délais) ; nuls si aucun n'était publié (valeurs par défaut).
  parametre_id uuid references parametre_vigilance(id),
  -- Gravité dite par le déclarant (critères de la première version).
  grave_declare boolean not null,
  trier_avant timestamptz not null,
  -- ── État ──
  etat text not null default 'a_trier'
    check (etat in ('a_trier', 'complement', 'evaluation', 'clos', 'non_retenu', 'fusionne')),
  -- Évaluateur désigné (au tri, ou qui a pris le cas).
  evaluateur_id uuid references compte(id),
  -- Cas valide (les quatre critères minimaux réunis), dit au tri.
  valide_le timestamptz,
  -- Gravité retenue par l'agence (au tri, puis à chaque évaluation).
  grave boolean,
  evaluer_avant timestamptz,
  -- Information demandée, réponse attendue avant ce jour.
  complement_avant date,
  doublon_de uuid references cas_vigilance(id),
  clos_le timestamptz,
  -- Délais dépassés : les trieurs sont prévenus, une fois par échéance.
  escalade_tri_le timestamptz,
  escalade_evaluation_le timestamptz,
  check ((canal = 'formulaire') = (code_suivi is not null)),
  check (canal <> 'formulaire' or (saisi_par is null and declare_par is null)),
  check ((canal = 'portail') = (declare_par is not null and organisation_id is not null)),
  check (canal in ('formulaire', 'portail') or saisi_par is not null),
  check (trier_avant > recu_le),
  check ((etat = 'fusionne') = (doublon_de is not null)),
  check (doublon_de is null or doublon_de <> id),
  check ((etat = 'clos') = (clos_le is not null)),
  check ((etat = 'complement') = (complement_avant is not null)),
  check (etat not in ('evaluation', 'clos') or (valide_le is not null and grave is not null and evaluer_avant is not null)),
  check ((valide_le is null) = (evaluer_avant is null))
);
create index cas_vigilance_a_trier on cas_vigilance (trier_avant) where etat = 'a_trier';
create index cas_vigilance_a_evaluer on cas_vigilance (evaluer_avant) where etat = 'evaluation';
create index cas_vigilance_evaluateur on cas_vigilance (evaluateur_id) where evaluateur_id is not null;
create index cas_vigilance_organisation on cas_vigilance (organisation_id) where organisation_id is not null;

-- Le contenu de la déclaration, version par version : il ne change plus.
create table cas_version (
  cas_id uuid not null references cas_vigilance(id),
  numero integer not null check (numero > 0),
  recu_le timestamptz not null default now(),
  -- declaration : la première ; complement_declarant : envoyée par le
  -- déclarant (portail) ; complement_agence : recueillie et saisie par un
  -- agent ; e2b : reçue par un échange E2B(R3).
  origine text not null check (origine in ('declaration', 'complement_declarant', 'complement_agence', 'e2b')),
  contenu jsonb not null check (jsonb_typeof(contenu) = 'object'),
  saisi_par uuid references compte(id),
  primary key (cas_id, numero),
  check (numero > 1 or origine in ('declaration', 'e2b')),
  check (numero = 1 or origine <> 'declaration')
);

-- Une évaluation : codage des effets, gravité, imputabilité, avis. La
-- dernière fait foi ; les précédentes restent lisibles.
create table evaluation_cas (
  id uuid primary key default gen_random_uuid(),
  cas_id uuid not null references cas_vigilance(id),
  -- La version évaluée.
  version_numero integer not null,
  le timestamptz not null default now(),
  par uuid not null references compte(id),
  grave boolean not null,
  -- Critères de gravité retenus (ICH E2A), vides pour un cas non grave.
  criteres text[] not null default '{}',
  -- [{effet, terme, code}] : terme retenu pour chaque effet déclaré, code MedDRA facultatif.
  codage jsonb not null check (jsonb_typeof(codage) = 'array'),
  -- [{produit, effet, categorie}] : imputabilité de chaque couple produit suspect / effet.
  imputabilite jsonb not null check (jsonb_typeof(imputabilite) = 'array'),
  methode text not null check (length(btrim(methode)) between 2 and 80),
  avis text not null check (length(btrim(avis)) between 3 and 4000),
  foreign key (cas_id, version_numero) references cas_version (cas_id, numero),
  check (grave = (cardinality(criteres) > 0))
);
create index evaluation_cas_cas on evaluation_cas (cas_id, le desc);

-- Chaque geste sur un cas, dans l'ordre : l'histoire du cas, lisible sans le journal.
create table geste_cas (
  id uuid primary key default gen_random_uuid(),
  ordre bigint generated always as identity,  -- ordre d'inscription, même dans une seule transaction
  cas_id uuid not null references cas_vigilance(id),
  nature text not null check (nature in (
    'recu', 'designation', 'tri', 'complement_demande', 'complement_recu', 'fusion', 'evaluation', 'cloture', 'reouverture', 'escalade')),
  le timestamptz not null default now(),
  par uuid references compte(id),
  motif text check (length(btrim(motif)) between 3 and 4000),
  details jsonb not null default '{}' check (jsonb_typeof(details) = 'object')
);
create index geste_cas_cas on geste_cas (cas_id, ordre);

-- Réception figée ; un cas fusionné ou non retenu ne bouge plus.
create function cas_vigilance_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Un cas de vigilance ne s''efface pas.'; end if;
  if tg_op = 'INSERT' then
    if new.etat <> 'a_trier' or new.valide_le is not null or new.doublon_de is not null or new.clos_le is not null
       or new.escalade_tri_le is not null or new.escalade_evaluation_le is not null then
      raise exception 'Un cas de vigilance naît à trier, sans décision.';
    end if;
    return new;
  end if;
  if (new.id, new.numero, new.recu_le, new.canal, new.declarant, new.organisation_id, new.declare_par, new.saisi_par, new.code_suivi,
      new.declarant_nom, new.declarant_contact, new.parametre_id, new.grave_declare, new.trier_avant)
     is distinct from
     (old.id, old.numero, old.recu_le, old.canal, old.declarant, old.organisation_id, old.declare_par, old.saisi_par, old.code_suivi,
      old.declarant_nom, old.declarant_contact, old.parametre_id, old.grave_declare, old.trier_avant) then
    raise exception 'La réception d''un cas de vigilance ne se modifie pas : ajouter une information complémentaire.';
  end if;
  if old.etat in ('fusionne', 'non_retenu') and new is distinct from old then
    raise exception 'Ce cas est fusionné ou non retenu : il ne change plus.';
  end if;
  if new.nature is distinct from old.nature and old.valide_le is not null then
    raise exception 'La nature d''un cas se dit au tri ; elle ne change plus ensuite.';
  end if;
  if old.valide_le is not null and new.valide_le is distinct from old.valide_le then
    raise exception 'La validité de ce cas est déjà inscrite.';
  end if;
  if new.escalade_tri_le is distinct from old.escalade_tri_le and old.escalade_tri_le is not null then
    raise exception 'L''escalade du tri est déjà inscrite.';
  end if;
  return new;
end $$;
create trigger cas_vigilance_controle before insert or update or delete on cas_vigilance
  for each row execute function cas_vigilance_controle();

-- Versions : numérotées à la suite, jamais modifiées.
create function cas_version_controle() returns trigger language plpgsql as $$
begin
  if tg_op <> 'INSERT' then raise exception 'Une version d''un cas de vigilance ne change plus : en ajouter une.'; end if;
  if new.numero <> coalesce((select max(numero) from cas_version where cas_id = new.cas_id), 0) + 1 then
    raise exception 'Les versions d''un cas se suivent.';
  end if;
  return new;
end $$;
create trigger cas_version_controle before insert or update or delete on cas_version
  for each row execute function cas_version_controle();

create function vigilance_ajout_seul() returns trigger language plpgsql as $$
begin
  raise exception '% : ajout seul, rien ne se modifie ni ne s''efface.', tg_table_name;
end $$;
create trigger evaluation_cas_ajout_seul before update or delete on evaluation_cas
  for each row execute function vigilance_ajout_seul();
create trigger geste_cas_ajout_seul before update or delete on geste_cas
  for each row execute function vigilance_ajout_seul();

create function vigilance_sans_troncature() returns trigger language plpgsql as $$
begin
  raise exception 'Les données de la vigilance ne s''effacent pas.';
end $$;
create trigger parametre_vigilance_sans_troncature before truncate on parametre_vigilance
  for each statement execute function vigilance_sans_troncature();
create trigger cas_vigilance_sans_troncature before truncate on cas_vigilance
  for each statement execute function vigilance_sans_troncature();
create trigger cas_version_sans_troncature before truncate on cas_version
  for each statement execute function vigilance_sans_troncature();
create trigger evaluation_cas_sans_troncature before truncate on evaluation_cas
  for each statement execute function vigilance_sans_troncature();
create trigger geste_cas_sans_troncature before truncate on geste_cas
  for each statement execute function vigilance_sans_troncature();

alter table parametre_vigilance enable row level security;
alter table compteur_cas_vigilance enable row level security;
alter table cas_vigilance enable row level security;
alter table cas_version enable row level security;
alter table evaluation_cas enable row level security;
alter table geste_cas enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on parametre_vigilance, compteur_cas_vigilance, cas_vigilance, cas_version, evaluation_cas, geste_cas from anon, authenticated';
  end if;
end $$;
