-- 0043 — Essais cliniques, libération de lots, textes réglementaires
-- (lot 6, #6d CT, #6e LR, #6f NRS).
--
-- La décision favorable d'une démarche de ces fonctions s'applique, comme
-- celles des licences (0041), par le geste « Délivrer » de qui tient l'étape
-- où le circuit attend la décision ; elle s'inscrit dans decision_demarche.
--
-- Essais cliniques (CT) : l'autorisation (ou l'autorisation en urgence)
-- inscrit l'essai au registre ; une modification substantielle et le rapport
-- final s'inscrivent dans son histoire (evenement_essai) ; l'essai se
-- suspend, reprend ou se retire depuis le registre. Les événements
-- indésirables graves survenus dans un essai sont des cas de vigilance
-- rattachés à l'essai (eig_essai). Le public lit le registre publié
-- (essais_publics), sans le nom de l'investigateur.
--
-- Libération de lots (LR) : le certificat de libération d'un lot (vaccin)
-- s'inscrit une fois (lot_libere) ; un lot ne se libère qu'une fois.
--
-- Système réglementaire (NRS) : un texte ou une décision publié s'inscrit au
-- répertoire des textes (texte_reglementaire), à diffusion publique ou
-- interne (documents qualité) ; il peut en abroger un autre. Le public lit
-- les textes à diffusion publique (textes_publics).

-- ── Registre des essais cliniques ───────────────────────────────────────

create table essai_clinique (
  id uuid primary key default gen_random_uuid(),
  numero text not null unique check (numero ~ '^[A-Z]{2}-EC-[0-9]{4}-[0-9]{4,}$'),
  -- La démarche d'autorisation qui l'a inscrit.
  dossier_id uuid not null unique references demarche(dossier_id),
  urgence boolean not null,
  promoteur_id uuid not null references organisation(id),
  titre text not null check (length(btrim(titre)) between 5 and 500),
  -- Titre en langage courant, publié au registre (sinon le titre).
  titre_public text check (titre_public is null or length(btrim(titre_public)) between 5 and 300),
  phase text not null check (phase in ('I', 'I-II', 'II', 'II-III', 'III', 'IV')),
  -- Produit expérimental (souvent sans AMM, d'où un texte libre).
  produit text not null check (length(btrim(produit)) between 2 and 300),
  pathologie text check (pathologie is null or length(btrim(pathologie)) between 2 and 300),
  participants integer not null check (participants between 1 and 1000000),
  sites text not null check (length(btrim(sites)) between 2 and 2000),
  investigateur text check (investigateur is null or length(btrim(investigateur)) between 2 and 200),
  autorise_le date not null,
  -- Fin prévue de l'essai ; en urgence, terme de l'autorisation.
  fin_prevue date,
  conditions text check (conditions is null or length(btrim(conditions)) between 2 and 2000),
  statut text not null default 'en_cours' check (statut in ('en_cours', 'suspendu', 'retire', 'termine')),
  -- Rapport final accepté : fin de l'essai, résumé des résultats (publié), archivage.
  termine_le date,
  resultats text check (resultats is null or length(btrim(resultats)) between 3 and 4000),
  archive_le date,
  cree_le timestamptz not null default now(),
  cree_par uuid not null references compte(id),
  check (fin_prevue is null or fin_prevue >= autorise_le),
  check (not urgence or fin_prevue is not null),
  check ((statut = 'termine') = (termine_le is not null)),
  check ((statut = 'termine') = (archive_le is not null)),
  check ((statut = 'termine') = (resultats is not null)),
  check (termine_le is null or termine_le <= archive_le)
);
create index essai_clinique_promoteur on essai_clinique (promoteur_id);
create index essai_clinique_statut on essai_clinique (statut);

-- L'inscription ne change plus ; seuls changent l'état (en cours ↔ suspendu ;
-- retiré et terminé sont définitifs) et ce qu'une modification substantielle
-- ou le rapport final inscrivent.
create function essai_clinique_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Un essai inscrit au registre ne s''efface pas.'; end if;
  if (new.id, new.numero, new.dossier_id, new.urgence, new.promoteur_id, new.titre, new.phase, new.produit, new.autorise_le, new.cree_le, new.cree_par)
     is distinct from (old.id, old.numero, old.dossier_id, old.urgence, old.promoteur_id, old.titre, old.phase, old.produit, old.autorise_le, old.cree_le, old.cree_par) then
    raise exception 'L''inscription d''un essai ne se modifie pas.';
  end if;
  if old.statut in ('retire', 'termine') then
    raise exception 'Un essai retiré ou terminé ne change plus.';
  end if;
  if new.statut <> 'termine' and (new.termine_le, new.resultats, new.archive_le) is distinct from (old.termine_le, old.resultats, old.archive_le) then
    raise exception 'La fin d''un essai s''inscrit avec son rapport final.';
  end if;
  return new;
end $$;
create trigger essai_clinique_controle before update or delete on essai_clinique
  for each row execute function essai_clinique_controle();

-- L'histoire d'un essai : autorisation, modifications substantielles,
-- suspension, reprise, retrait, rapport final. Elle s'écrit, ne s'efface pas.
create table evenement_essai (
  id uuid primary key default gen_random_uuid(),
  essai_id uuid not null references essai_clinique(id),
  nature text not null check (nature in ('autorisation', 'modification', 'suspension', 'reprise', 'retrait', 'rapport_final')),
  le date not null,
  -- La démarche qui fonde l'événement (autorisation, modification, rapport final).
  dossier_id uuid references demarche(dossier_id),
  motif text check (motif is null or length(btrim(motif)) between 3 and 2000),
  details jsonb not null default '{}'::jsonb,
  cree_le timestamptz not null default now(),
  cree_par uuid not null references compte(id),
  check ((nature in ('autorisation', 'modification', 'rapport_final')) = (dossier_id is not null)),
  check (nature not in ('suspension', 'reprise', 'retrait') or motif is not null)
);
create index evenement_essai_essai on evenement_essai (essai_id, le);
create unique index evenement_essai_demarche on evenement_essai (dossier_id) where dossier_id is not null;

-- Événement indésirable grave survenu dans un essai : un cas de vigilance
-- rattaché à l'essai. Un rattachement fait par erreur se détache, une fois,
-- avec son motif ; il reste lisible.
create table eig_essai (
  id uuid primary key default gen_random_uuid(),
  essai_id uuid not null references essai_clinique(id),
  cas_id uuid not null references cas_vigilance(id),
  rattache_le timestamptz not null default now(),
  rattache_par uuid not null references compte(id),
  detache_le timestamptz,
  detache_par uuid references compte(id),
  motif_detachement text check (motif_detachement is null or length(btrim(motif_detachement)) between 3 and 1000),
  check ((detache_le is null) = (detache_par is null) and (detache_le is null) = (motif_detachement is null))
);
create unique index eig_essai_cas on eig_essai (cas_id) where detache_le is null;
create index eig_essai_essai on eig_essai (essai_id);

-- ── Lots libérés ────────────────────────────────────────────────────────

create table lot_libere (
  id uuid primary key default gen_random_uuid(),
  certificat text not null unique check (certificat ~ '^[A-Z]{2}-CL-[0-9]{4}-[0-9]{4,}$'),
  dossier_id uuid not null unique references demarche(dossier_id),
  produit_id uuid not null references produit(id),
  -- Le demandeur (fabricant, titulaire, importateur).
  organisation_id uuid references organisation(id),
  lot text not null check (length(btrim(lot)) between 1 and 60),
  fabrique_le date,
  perime_le date not null,
  doses integer check (doses is null or doses between 1 and 100000000),
  -- Libéré après une analyse du laboratoire (sinon, sur revue du protocole résumé).
  apres_analyse boolean not null,
  libere_le date not null,
  conditions text check (conditions is null or length(btrim(conditions)) between 2 and 2000),
  cree_le timestamptz not null default now(),
  cree_par uuid not null references compte(id),
  check (fabrique_le is null or fabrique_le <= libere_le),
  check (perime_le > libere_le)
);
-- Un lot d'un produit ne se libère qu'une fois.
create unique index lot_libere_lot on lot_libere (produit_id, upper(btrim(lot)));

create function lot_libere_immuable() returns trigger language plpgsql as $$
begin
  raise exception 'Un certificat de libération ne se modifie ni ne s''efface.';
end $$;
create trigger lot_libere_immuable before update or delete or truncate on lot_libere
  for each statement execute function lot_libere_immuable();

-- ── Répertoire des textes ───────────────────────────────────────────────

create table texte_reglementaire (
  id uuid primary key default gen_random_uuid(),
  -- La démarche (texte ou décision à publier) qui l'a publié.
  dossier_id uuid not null unique references demarche(dossier_id),
  nature text not null check (nature in (
    'loi', 'ordonnance', 'decret', 'arrete', 'decision', 'circulaire', 'directive', 'ligne_directrice',
    'procedure', 'manuel_qualite', 'plan_strategique', 'autre')),
  reference text not null check (length(btrim(reference)) between 2 and 120),
  titre text not null check (length(btrim(titre)) between 5 and 500),
  resume text check (resume is null or length(btrim(resume)) between 3 and 4000),
  -- Fonction réglementaire visée (facultative).
  domaine text check (domaine is null or domaine in ('nrs', 'rs', 'li', 'vl', 'mc', 'ri', 'lt', 'ct', 'lr')),
  signe_le date not null,
  publie_le date not null,
  -- « publique » : au répertoire public ; « interne » : documents qualité, notes de service.
  diffusion text not null check (diffusion in ('publique', 'interne')),
  -- Texte que celui-ci abroge, et, inscrit plus tard, celui qui l'abroge.
  abroge_id uuid unique references texte_reglementaire(id),
  abroge_par_id uuid unique references texte_reglementaire(id),
  abroge_le date,
  cree_le timestamptz not null default now(),
  cree_par uuid not null references compte(id),
  check (signe_le <= publie_le),
  check ((abroge_par_id is null) = (abroge_le is null)),
  check (abroge_id is distinct from id and abroge_par_id is distinct from id)
);
create unique index texte_reglementaire_reference on texte_reglementaire (nature, upper(btrim(reference)));
create index texte_reglementaire_publie on texte_reglementaire (publie_le desc);

-- Publié, un texte ne change plus ; seule son abrogation s'inscrit, une fois.
create function texte_reglementaire_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Un texte publié ne s''efface pas : l''abroger par un nouveau texte.'; end if;
  if old.abroge_par_id is not null
     or (new.id, new.dossier_id, new.nature, new.reference, new.titre, new.resume, new.domaine, new.signe_le, new.publie_le,
         new.diffusion, new.abroge_id, new.cree_le, new.cree_par)
        is distinct from (old.id, old.dossier_id, old.nature, old.reference, old.titre, old.resume, old.domaine, old.signe_le,
         old.publie_le, old.diffusion, old.abroge_id, old.cree_le, old.cree_par) then
    raise exception 'Un texte publié ne change plus : seule son abrogation s''inscrit, une fois.';
  end if;
  return new;
end $$;
create trigger texte_reglementaire_controle before update or delete on texte_reglementaire
  for each row execute function texte_reglementaire_controle();

create function essais_lots_textes_sans_troncature() returns trigger language plpgsql as $$
begin
  raise exception 'Le registre des essais, les lots libérés et les textes ne s''effacent pas.';
end $$;
create trigger essai_clinique_sans_troncature before truncate on essai_clinique
  for each statement execute function essais_lots_textes_sans_troncature();
create trigger texte_reglementaire_sans_troncature before truncate on texte_reglementaire
  for each statement execute function essais_lots_textes_sans_troncature();

create function evenement_essai_immuable() returns trigger language plpgsql as $$
begin
  raise exception 'L''histoire d''un essai ne se modifie ni ne s''efface.';
end $$;
create trigger evenement_essai_immuable before update or delete or truncate on evenement_essai
  for each statement execute function evenement_essai_immuable();

-- Un rattachement ne change pas, sauf son détachement, inscrit une fois.
create function eig_essai_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Un rattachement ne s''efface pas : le détacher, avec son motif.'; end if;
  if old.detache_le is not null
     or (new.id, new.essai_id, new.cas_id, new.rattache_le, new.rattache_par) is distinct from (old.id, old.essai_id, old.cas_id, old.rattache_le, old.rattache_par) then
    raise exception 'Un rattachement ne change pas : seul son détachement s''inscrit, une fois.';
  end if;
  return new;
end $$;
create trigger eig_essai_controle before update or delete on eig_essai
  for each row execute function eig_essai_controle();
create trigger eig_essai_sans_troncature before truncate on eig_essai
  for each statement execute function essais_lots_textes_sans_troncature();

-- ── Ce que le public lit ────────────────────────────────────────────────

-- Le registre des essais, sans le nom de l'investigateur ni les conditions.
create view essais_publics as
  select e.numero, coalesce(e.titre_public, e.titre) as titre, e.titre as titre_scientifique, e.phase, e.produit, e.pathologie,
         e.participants, e.sites, coalesce(o.sigle, o.raison_sociale) as promoteur, e.urgence, e.autorise_le, e.fin_prevue,
         e.statut, e.termine_le, e.resultats,
         (select count(*)::int from evenement_essai v where v.essai_id = e.id and v.nature = 'modification') as modifications
  from essai_clinique e
  join organisation o on o.id = e.promoteur_id;

-- L'histoire publiée d'un essai : la nature et la date, sans le détail.
create view evenements_essais_publics as
  select e.numero, v.nature, v.le
  from evenement_essai v
  join essai_clinique e on e.id = v.essai_id;

-- Les textes à diffusion publique.
create view textes_publics as
  select t.id, t.nature, t.reference, t.titre, t.resume, t.domaine, t.signe_le, t.publie_le,
         case when a.diffusion = 'publique' then a.reference end as abroge_reference,
         case when p.diffusion = 'publique' then p.reference end as abroge_par_reference,
         t.abroge_le
  from texte_reglementaire t
  left join texte_reglementaire a on a.id = t.abroge_id
  left join texte_reglementaire p on p.id = t.abroge_par_id
  where t.diffusion = 'publique';

alter table essai_clinique enable row level security;
alter table evenement_essai enable row level security;
alter table eig_essai enable row level security;
alter table lot_libere enable row level security;
alter table texte_reglementaire enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on essai_clinique, evenement_essai, eig_essai, lot_libere, texte_reglementaire, '
         || 'essais_publics, evenements_essais_publics, textes_publics from anon, authenticated';
  end if;
end $$;
