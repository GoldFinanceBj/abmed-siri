-- 0012 — Réglages de l'inspection (lot 2) : grilles par catégorie
-- d'établissement, règle de conclusion, arbre de gravité, délais des rapports,
-- plan d'actions, barème du risque, préparation. Un document JSON contrôlé par
-- modules/inspection/regles.ts, versionné comme un circuit : un brouillon à la
-- fois, une version en vigueur, une version publiée ne change plus. Une mission
-- garde la version sous laquelle elle a été programmée.
--
-- Listes de départ (types d'inspection, textes de référence) : valeurs
-- génériques, modifiables sans code (Paramétrage → Nomenclatures).

create table parametre_inspection (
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
-- Une seule version en vigueur, un seul brouillon.
create unique index parametre_inspection_en_vigueur on parametre_inspection ((true)) where statut = 'publiee';
create unique index parametre_inspection_brouillon on parametre_inspection ((true)) where statut = 'brouillon';

create function parametre_inspection_immuable() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.statut <> 'brouillon' then raise exception 'Une version publiée des réglages d''inspection ne s''efface pas.'; end if;
    return old;
  end if;
  if old.statut = 'brouillon' then return new; end if;
  -- Publiée ou retirée : seul le retrait d'une version publiée s'inscrit.
  if (new.numero, new.contenu, new.publiee_le, new.publiee_par, new.cree_le, new.cree_par)
     is distinct from (old.numero, old.contenu, old.publiee_le, old.publiee_par, old.cree_le, old.cree_par)
     or not (new.statut = old.statut or (old.statut = 'publiee' and new.statut = 'retiree')) then
    raise exception 'Une version publiée des réglages d''inspection ne se modifie pas : en publier une nouvelle.';
  end if;
  return new;
end $$;
create trigger parametre_inspection_immuable before update or delete on parametre_inspection
  for each row execute function parametre_inspection_immuable();

create function parametre_inspection_sans_troncature() returns trigger language plpgsql as $$
begin
  raise exception 'Les réglages d''inspection ne s''effacent pas.';
end $$;
create trigger parametre_inspection_sans_troncature before truncate on parametre_inspection
  for each statement execute function parametre_inspection_sans_troncature();

insert into nomenclature (liste, code, libelle, ordre) values
  ('type_inspection', 'ROUTINE', 'Routine', 10),
  ('type_inspection', 'SUIVI', 'Suivi (contre-visite)', 20),
  ('type_inspection', 'PLAINTE', 'Plainte', 30),
  ('type_inspection', 'OUVERTURE', 'Ouverture', 40),
  ('type_inspection', 'INOPINEE', 'Inopinée', 50),
  ('texte_reference', 'LOI', 'Loi pharmaceutique', 10),
  ('texte_reference', 'BPF', 'Bonnes pratiques de fabrication', 20),
  ('texte_reference', 'BPD', 'Bonnes pratiques de distribution', 30),
  ('texte_reference', 'BPO', 'Bonnes pratiques officinales', 40),
  ('texte_reference', 'BPL', 'Bonnes pratiques de laboratoire', 50)
on conflict (liste, code) do nothing;

alter table parametre_inspection enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on parametre_inspection from anon, authenticated';
  end if;
end $$;
