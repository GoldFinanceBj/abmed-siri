-- 0024 — Réglages de l'homologation (lot 3) : types de demande (pièces,
-- champs, redevance, circuit, avis possibles, autorisation délivrée et sa
-- validité), voies d'instruction et leurs délais, avis de l'instance et délais
-- de réponse, trois passages, pénalités de renouvellement, règle des prix,
-- alertes d'expiration, sessions de dépôt. Un document JSON contrôlé par
-- modules/homologation/regles.ts, versionné comme les réglages de
-- l'inspection (0012) : un brouillon à la fois, une version en vigueur, une
-- version publiée ne change plus. Une demande garde la version sous laquelle
-- elle a été déposée.
--
-- Listes de départ (autorités de référence, motifs de complément) : valeurs
-- génériques, modifiables sans code (Paramétrage → Nomenclatures).

create table parametre_homologation (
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
create unique index parametre_homologation_en_vigueur on parametre_homologation ((true)) where statut = 'publiee';
create unique index parametre_homologation_brouillon on parametre_homologation ((true)) where statut = 'brouillon';

create function parametre_homologation_immuable() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.statut <> 'brouillon' then raise exception 'Une version publiée des réglages de l''homologation ne s''efface pas.'; end if;
    return old;
  end if;
  if old.statut = 'brouillon' then return new; end if;
  -- Publiée ou retirée : seul le retrait d'une version publiée s'inscrit.
  if (new.numero, new.contenu, new.publiee_le, new.publiee_par, new.cree_le, new.cree_par)
     is distinct from (old.numero, old.contenu, old.publiee_le, old.publiee_par, old.cree_le, old.cree_par)
     or not (new.statut = old.statut or (old.statut = 'publiee' and new.statut = 'retiree')) then
    raise exception 'Une version publiée des réglages de l''homologation ne se modifie pas : en publier une nouvelle.';
  end if;
  return new;
end $$;
create trigger parametre_homologation_immuable before update or delete on parametre_homologation
  for each row execute function parametre_homologation_immuable();

create function parametre_homologation_sans_troncature() returns trigger language plpgsql as $$
begin
  raise exception 'Les réglages de l''homologation ne s''effacent pas.';
end $$;
create trigger parametre_homologation_sans_troncature before truncate on parametre_homologation
  for each statement execute function parametre_homologation_sans_troncature();

insert into nomenclature (liste, code, libelle, ordre) values
  ('autorite_reference', 'OMS-PQ', 'Préqualification de l''OMS', 10),
  ('autorite_reference', 'EMA', 'Agence européenne des médicaments', 20),
  ('autorite_reference', 'FDA', 'Food and Drug Administration (États-Unis)', 30),
  ('autorite_reference', 'AVAREF', 'Procédure régionale (AVAREF)', 40),
  ('motif_complement', 'MODULE3', 'Module 3 incomplet (données de stabilité en zone IVb)', 10),
  ('motif_complement', 'BPF_EXPIRE', 'Certificat BPF du site expiré', 20),
  ('motif_complement', 'ETIQUETAGE', 'Étiquetage non conforme au format national', 30),
  ('motif_complement', 'PIECE_ILLISIBLE', 'Pièce illisible ou incomplète', 40)
on conflict (liste, code) do nothing;

alter table parametre_homologation enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on parametre_homologation from anon, authenticated';
  end if;
end $$;
