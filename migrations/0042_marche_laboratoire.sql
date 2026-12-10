-- 0042 — Prélèvements du marché et analyses au laboratoire (lot 6, #6c : MC et LT).
--
-- Surveillance du marché : une campagne de prélèvement (démarche MC) porte
-- ses prélèvements (produit, lot, lieu, quantité, scellé). Chacun est confié
-- au laboratoire par l'ouverture d'office d'une demande d'analyse (démarche
-- LT), rattachée au prélèvement et à la campagne.
--
-- Laboratoire : une demande d'analyse s'exécute à l'agence ou se confie à un
-- laboratoire partenaire (une organisation du référentiel), dont les comptes
-- du portail qui la représentent répondent : résultat, conclusion,
-- certificat déposé en pièce (objet « analyse_laboratoire »). Le résultat
-- s'inscrit une fois ; l'agent le valide et le rend au dossier d'origine.
-- L'emplacement des échantillons (échantillothèque) se tient à jour tant que
-- le résultat n'est pas rendu.

create table analyse_laboratoire (
  id uuid primary key default gen_random_uuid(),
  -- La demande d'analyse (démarche du laboratoire).
  dossier_id uuid not null unique references demarche(dossier_id),
  -- Le dossier qui demande l'analyse (campagne, plainte, homologation…).
  origine_id uuid references dossier(id),
  -- Ce qui est analysé.
  designation text not null check (length(btrim(designation)) between 2 and 300),
  lot text check (lot is null or length(btrim(lot)) between 1 and 60),
  echantillons smallint not null check (echantillons between 1 and 1000),
  essais text not null check (length(btrim(essais)) between 3 and 2000),
  -- Échantillothèque : où les échantillons sont rangés.
  emplacement text check (emplacement is null or length(btrim(emplacement)) between 2 and 120),
  -- Confiée à un laboratoire partenaire (null : laboratoire de l'agence).
  laboratoire_id uuid references organisation(id),
  confiee_le date,
  reponse_attendue date,
  confiee_par uuid references compte(id),
  -- Résultat, inscrit une fois, par l'agence ou par le laboratoire partenaire.
  resultat text check (resultat in ('conforme', 'non_conforme', 'impossible')),
  conclusion text check (conclusion is null or length(btrim(conclusion)) between 3 and 4000),
  resultat_le timestamptz,
  resultat_par uuid references compte(id),
  -- Validé et rendu au dossier d'origine par l'agent du laboratoire.
  rendu_le timestamptz,
  rendu_par uuid references compte(id),
  cree_le timestamptz not null default now(),
  cree_par uuid not null references compte(id),
  check ((laboratoire_id is null) = (confiee_le is null)
     and (laboratoire_id is null) = (confiee_par is null)
     and (reponse_attendue is null or laboratoire_id is not null)),
  check (reponse_attendue is null or reponse_attendue >= confiee_le),
  check ((resultat is null) = (resultat_le is null)
     and (resultat is null) = (resultat_par is null)
     and (resultat is null) = (conclusion is null)),
  check ((rendu_le is null) = (rendu_par is null)),
  check (rendu_le is null or resultat is not null)
);
create index analyse_laboratoire_origine on analyse_laboratoire (origine_id) where origine_id is not null;
create index analyse_laboratoire_partenaire on analyse_laboratoire (laboratoire_id) where laboratoire_id is not null;

create function analyse_laboratoire_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Une demande d''analyse ne s''efface pas.'; end if;
  if (new.id, new.dossier_id, new.origine_id, new.designation, new.lot, new.echantillons, new.essais, new.cree_le, new.cree_par)
     is distinct from (old.id, old.dossier_id, old.origine_id, old.designation, old.lot, old.echantillons, old.essais, old.cree_le, old.cree_par) then
    raise exception 'L''objet d''une demande d''analyse ne change pas.';
  end if;
  if old.rendu_le is not null and row(new.*) is distinct from row(old.*) then
    raise exception 'Un résultat rendu ne change plus.';
  end if;
  if old.laboratoire_id is not null
     and (new.laboratoire_id, new.confiee_le, new.reponse_attendue, new.confiee_par)
       is distinct from (old.laboratoire_id, old.confiee_le, old.reponse_attendue, old.confiee_par) then
    raise exception 'Une analyse confiée à un laboratoire partenaire ne change pas de laboratoire.';
  end if;
  if old.resultat is not null
     and (new.resultat, new.conclusion, new.resultat_le, new.resultat_par)
       is distinct from (old.resultat, old.conclusion, old.resultat_le, old.resultat_par) then
    raise exception 'Un résultat inscrit ne change plus.';
  end if;
  if old.resultat is not null and new.laboratoire_id is distinct from old.laboratoire_id then
    raise exception 'Un résultat est inscrit : l''analyse ne se confie plus.';
  end if;
  return new;
end $$;
create trigger analyse_laboratoire_controle before update or delete on analyse_laboratoire
  for each row execute function analyse_laboratoire_controle();

create table prelevement (
  id uuid primary key default gen_random_uuid(),
  -- La campagne (démarche de la surveillance du marché).
  dossier_id uuid not null references demarche(dossier_id),
  rang smallint not null check (rang between 1 and 999),
  designation text not null check (length(btrim(designation)) between 2 and 300),
  -- L'AMM du produit prélevé, si elle est connue du référentiel.
  autorisation_id uuid references autorisation(id),
  lot text not null check (length(btrim(lot)) between 1 and 60),
  peremption date,
  -- Lieu : un établissement du référentiel, ou un lieu décrit (marché, dépôt…).
  etablissement_id uuid references etablissement(id),
  lieu text check (lieu is null or length(btrim(lieu)) between 2 and 300),
  departement text check (departement is null or length(btrim(departement)) between 2 and 80),
  quantite smallint not null check (quantite between 1 and 1000),
  preleve_le date not null,
  scelle text check (scelle is null or length(btrim(scelle)) between 1 and 60),
  observation text check (observation is null or length(observation) <= 2000),
  cree_le timestamptz not null default now(),
  cree_par uuid not null references compte(id),
  -- Confié au laboratoire : la demande d'analyse ouverte pour lui.
  analyse_id uuid unique references analyse_laboratoire(id),
  -- Retiré par erreur avant d'être confié.
  retire_le timestamptz,
  retire_par uuid references compte(id),
  unique (dossier_id, rang),
  check (etablissement_id is not null or lieu is not null),
  check ((retire_le is null) = (retire_par is null)),
  check (retire_le is null or analyse_id is null)
);

-- Un prélèvement inscrit ne change pas : il se confie au laboratoire une fois,
-- ou se retire (erreur de saisie) tant qu'il ne l'est pas.
create function prelevement_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Un prélèvement ne s''efface pas : on le retire.'; end if;
  if (new.id, new.dossier_id, new.rang, new.designation, new.autorisation_id, new.lot, new.peremption, new.etablissement_id,
      new.lieu, new.departement, new.quantite, new.preleve_le, new.scelle, new.observation, new.cree_le, new.cree_par)
     is distinct from (old.id, old.dossier_id, old.rang, old.designation, old.autorisation_id, old.lot, old.peremption, old.etablissement_id,
      old.lieu, old.departement, old.quantite, old.preleve_le, old.scelle, old.observation, old.cree_le, old.cree_par) then
    raise exception 'Un prélèvement inscrit ne change pas.';
  end if;
  if old.analyse_id is not null and new.analyse_id is distinct from old.analyse_id then
    raise exception 'Un prélèvement confié au laboratoire le reste.';
  end if;
  if old.retire_le is not null and row(new.*) is distinct from row(old.*) then
    raise exception 'Un prélèvement retiré ne change plus.';
  end if;
  return new;
end $$;
create trigger prelevement_controle before update or delete on prelevement
  for each row execute function prelevement_controle();

create function marche_laboratoire_sans_troncature() returns trigger language plpgsql as $$
begin
  raise exception 'Les prélèvements et les analyses ne s''effacent pas.';
end $$;
create trigger prelevement_sans_troncature before truncate on prelevement
  for each statement execute function marche_laboratoire_sans_troncature();
create trigger analyse_laboratoire_sans_troncature before truncate on analyse_laboratoire
  for each statement execute function marche_laboratoire_sans_troncature();

-- ── La GED s'ouvre aux analyses : certificat et pièces du laboratoire ───

alter table piece drop constraint piece_objet_type_check,
  add constraint piece_objet_type_check check (objet_type in ('dossier', 'rapport_periodique', 'indicateur_gbt', 'analyse_laboratoire'));
alter table envoi drop constraint envoi_objet_type_check,
  add constraint envoi_objet_type_check check (objet_type in ('dossier', 'rapport_periodique', 'indicateur_gbt', 'analyse_laboratoire'));

alter table analyse_laboratoire enable row level security;
alter table prelevement enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on analyse_laboratoire, prelevement from anon, authenticated';
  end if;
end $$;
