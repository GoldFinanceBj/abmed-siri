-- 0015 — Rapport d'inspection (lot 2) : un rapport par établissement d'une
-- mission validée, ses écarts et son circuit.
--
-- Le rapport se rédige en équipe (écarts, observations, niveau de risque,
-- diffusion, motivation de la conclusion), prérempli depuis le relevé de
-- terrain. L'inspecteur principal remet le rapport préliminaire (une fois),
-- puis soumet le rapport : sa conclusion est alors figée (calculée d'après les
-- réglages de la mission, ou motivée). Le circuit : relecture (chef de
-- service, si les réglages la demandent), approbation (directeur de
-- l'inspection) ; renvoyé avec un motif, il revient en rédaction. Approuvé,
-- il ne change plus ; la lettre de transmission et la diffusion viennent
-- ensuite (statut « diffuse »).
--
-- Un écart a toujours une référence opposable (texte de la nomenclature
-- texte_reference, plus l'article) ; une gravité retenue différente de celle
-- proposée (par l'arbre ou sur le terrain) porte son motif. Les écarts ne se
-- modifient et ne s'effacent que tant que le rapport est en rédaction : c'est
-- un brouillon. Chaque geste du circuit garde une copie du rapport et de ses
-- écarts (rapport_inspection_etape, ajout seul) : ce qui a été soumis, relu,
-- approuvé ou renvoyé se retrouve tel quel.

create table rapport_inspection (
  id uuid primary key default gen_random_uuid(),
  mission_id uuid not null,
  etablissement_id uuid not null,
  statut text not null default 'redaction' check (statut in ('redaction', 'soumis', 'relu', 'approuve', 'diffuse')),
  observations text not null default '' check (length(observations) <= 8000),
  niveau_risque text check (niveau_risque in ('faible', 'moyen', 'eleve')),
  diffusion text not null check (diffusion in ('publique', 'restreinte', 'non_diffusable')),
  -- Codes des conclusions des réglages de la mission ; figés à la soumission.
  conclusion_calculee text check (conclusion_calculee ~ '^[a-z0-9][a-z0-9_]{0,40}$'),
  conclusion text check (conclusion ~ '^[a-z0-9][a-z0-9_]{0,40}$'),
  motivation text not null default '' check (length(motivation) <= 4000),
  motif_renvoi text check (length(motif_renvoi) <= 2000),
  cree_le timestamptz not null default now(),
  cree_par uuid not null references compte(id),
  preliminaire_le timestamptz,
  preliminaire_par uuid references compte(id),
  soumis_le timestamptz,
  soumis_par uuid references compte(id),
  relu_le timestamptz,
  relu_par uuid references compte(id),
  approuve_le timestamptz,
  approuve_par uuid references compte(id),
  unique (mission_id, etablissement_id),
  foreign key (mission_id, etablissement_id) references mission_etablissement(mission_id, etablissement_id),
  check ((preliminaire_le is null) = (preliminaire_par is null)),
  check (statut = 'redaction' or (soumis_le is not null and conclusion is not null and conclusion_calculee is not null and niveau_risque is not null)),
  check ((statut in ('approuve', 'diffuse')) = (approuve_le is not null))
);

create table ecart_inspection (
  id uuid primary key default gen_random_uuid(),
  rapport_id uuid not null references rapport_inspection(id),
  -- Ordre d'inscription ; le code affiché (C1, M2, m1) en découle, par gravité.
  numero integer not null check (numero > 0),
  -- Point de la grille et constat du relevé d'où vient l'écart, s'il en vient.
  point text check (point ~ '^[a-z0-9][a-z0-9_]{0,40}$'),
  constat_id uuid references constat(id),
  texte text not null check (texte ~ '^[A-Za-z0-9_.-]{1,40}$'),
  article text not null default '' check (length(article) <= 200),
  constat text not null check (length(btrim(constat)) between 3 and 4000),
  -- Questions de l'arbre de gravité auxquelles on a répondu « oui ».
  reponses text[] not null default '{}',
  proposee_par text not null check (proposee_par in ('arbre', 'releve')),
  gravite_proposee text not null check (gravite_proposee in ('critique', 'majeur', 'mineur')),
  gravite text not null check (gravite in ('critique', 'majeur', 'mineur')),
  motif_gravite text check (length(btrim(motif_gravite)) between 3 and 2000),
  -- Trace de la discussion avec l'établissement (date et interlocuteur) ; vide : non discuté.
  discute_le date,
  discute_avec text check (length(btrim(discute_avec)) between 2 and 200),
  cree_le timestamptz not null default now(),
  cree_par uuid not null references compte(id),
  modifie_le timestamptz,
  modifie_par uuid references compte(id),
  unique (rapport_id, numero),
  check ((discute_le is null) = (discute_avec is null)),
  check (gravite = gravite_proposee or motif_gravite is not null),
  check (constat_id is null or point is not null)
);
create unique index ecart_inspection_constat on ecart_inspection (rapport_id, constat_id) where constat_id is not null;
create index ecart_inspection_rapport on ecart_inspection (rapport_id);

create table rapport_inspection_etape (
  id uuid primary key default gen_random_uuid(),
  rapport_id uuid not null references rapport_inspection(id),
  geste text not null check (geste in ('ouverture', 'preliminaire', 'soumission', 'relecture', 'approbation', 'renvoi', 'diffusion')),
  fait_le timestamptz not null default now(),
  fait_par uuid not null references compte(id),
  motif text check (length(motif) <= 2000),
  -- Copie du rapport et de ses écarts au moment du geste.
  copie jsonb not null
);
create index rapport_inspection_etape_rapport on rapport_inspection_etape (rapport_id, fait_le);

-- On ne rédige que sur une mission validée (fonction de 0014).
create trigger rapport_inspection_mission_validee before insert on rapport_inspection
  for each row execute function releve_mission_validee();

create function rapport_inspection_immuable() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Un rapport d''inspection ne s''efface pas.'; end if;
  if (new.mission_id, new.etablissement_id, new.cree_le, new.cree_par) is distinct from (old.mission_id, old.etablissement_id, old.cree_le, old.cree_par) then
    raise exception 'Le rattachement d''un rapport ne change pas.';
  end if;
  if old.preliminaire_le is not null and (new.preliminaire_le, new.preliminaire_par) is distinct from (old.preliminaire_le, old.preliminaire_par) then
    raise exception 'Le rapport préliminaire est déjà remis.';
  end if;
  if old.statut in ('approuve', 'diffuse') and (row(new.*) is distinct from row(old.*))
     and not (old.statut = 'approuve' and new.statut = 'diffuse'
              and (new.observations, new.niveau_risque, new.diffusion, new.conclusion, new.conclusion_calculee, new.motivation,
                   new.soumis_le, new.soumis_par, new.relu_le, new.relu_par, new.approuve_le, new.approuve_par)
                  is not distinct from (old.observations, old.niveau_risque, old.diffusion, old.conclusion, old.conclusion_calculee, old.motivation,
                   old.soumis_le, old.soumis_par, old.relu_le, old.relu_par, old.approuve_le, old.approuve_par)) then
    raise exception 'Un rapport approuvé ne change plus.';
  end if;
  if old.statut in ('soumis', 'relu') and new.statut <> 'redaction'
     and (new.observations, new.niveau_risque, new.diffusion, new.conclusion, new.conclusion_calculee, new.motivation, new.soumis_le, new.soumis_par)
         is distinct from (old.observations, old.niveau_risque, old.diffusion, old.conclusion, old.conclusion_calculee, old.motivation, old.soumis_le, old.soumis_par) then
    raise exception 'Un rapport soumis ne se modifie pas : le renvoyer en rédaction.';
  end if;
  return new;
end $$;
create trigger rapport_inspection_immuable before update or delete on rapport_inspection
  for each row execute function rapport_inspection_immuable();

-- Les écarts ne changent que tant que leur rapport est en rédaction.
create function ecart_inspection_brouillon() returns trigger language plpgsql as $$
declare
  r uuid := coalesce(new.rapport_id, old.rapport_id);
begin
  if tg_op = 'UPDATE' and (new.rapport_id, new.numero, new.cree_le, new.cree_par, new.constat_id, new.point)
     is distinct from (old.rapport_id, old.numero, old.cree_le, old.cree_par, old.constat_id, old.point) then
    raise exception 'Le numéro et l''origine d''un écart ne changent pas.';
  end if;
  if (select statut from rapport_inspection where id = r) is distinct from 'redaction' then
    raise exception 'Le rapport n''est plus en rédaction : ses écarts ne changent plus.';
  end if;
  return coalesce(new, old);
end $$;
create trigger ecart_inspection_brouillon before insert or update or delete on ecart_inspection
  for each row execute function ecart_inspection_brouillon();

create function rapport_inspection_etape_ajout_seul() returns trigger language plpgsql as $$
begin
  raise exception 'L''historique d''un rapport ne se modifie pas et ne s''efface pas.';
end $$;
create trigger rapport_inspection_etape_ajout_seul before update or delete on rapport_inspection_etape
  for each row execute function rapport_inspection_etape_ajout_seul();

create function rapport_sans_troncature() returns trigger language plpgsql as $$
begin
  raise exception 'Les rapports d''inspection ne s''effacent pas.';
end $$;

do $$
declare t text;
begin
  foreach t in array array['rapport_inspection', 'ecart_inspection', 'rapport_inspection_etape'] loop
    execute format('create trigger %I before truncate on %I for each statement execute function rapport_sans_troncature()', t || '_sans_troncature', t);
    execute format('alter table %I enable row level security', t);
  end loop;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on rapport_inspection, ecart_inspection, rapport_inspection_etape from anon, authenticated';
  end if;
end $$;
