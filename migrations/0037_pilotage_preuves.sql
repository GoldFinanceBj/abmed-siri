-- 0037 — Preuves GBT versées et établissements agréés en consultation
-- publique (lot 5, #5b ; GBT-SR02.02 à SR09.08, REF-03, OF-12).
--
-- L'écran « Preuves GBT » rassemble, pour chaque indicateur de l'outil
-- mondial de l'OMS visé par le cahier des charges, les preuves que SIRI
-- produit seul (circuits publiés, décisions horodatées, journal chaîné,
-- pages publiques, pièces versionnées…). Ce que SIRI ne peut pas produire
-- (une procédure écrite et signée, par exemple) est versé par l'agence comme
-- une pièce de la GED (0006), rattachée à l'indicateur : versions, empreinte
-- SHA-256, antivirus, téléchargement journalisé. Ces pièces restent internes
-- à l'agence.
--
-- La liste publique des établissements agréés ne lit que la vue
-- etablissements_publics : un établissement actif, avec une licence ou un
-- agrément valide ; ni responsable, ni coordonnées, ni conditions.

-- ── Indicateurs du GBT visés (offre § 2.5) ──────────────────────────────

create table indicateur_gbt (
  id uuid primary key default gen_random_uuid(),
  -- Code de l'OMS (SR02.02), ou PERF : le suivi des performances de chaque fonction.
  code text not null unique check (code ~ '^([A-Z]{2}[0-9]{2}\.[0-9]{2}|PERF)$'),
  intitule text not null check (length(btrim(intitule)) between 2 and 300),
  rang integer not null unique check (rang > 0)
);

insert into indicateur_gbt (code, intitule, rang) values
  ('SR02.02', 'Canaux de communication et mécanismes décisionnels clairement établis', 1),
  ('SR03.02', 'Vision, mission et priorités stratégiques déclarées', 2),
  ('SR03.04', 'Procédures écrites pour la confiance réglementaire et la reconnaissance des décisions d''autres autorités', 3),
  ('SR05.07', 'Gestion de la documentation et traçabilité des activités', 4),
  ('SR09.08', 'Systèmes informatisés pour traiter l''information, gérer les dossiers et analyser les données', 5),
  ('PERF', 'Chaque fonction : mécanismes de suivi des performances, dont des bases de données', 6);

-- Des pièces s'y rattachent : un indicateur ne s'efface pas et ne change pas d'identité.
create function indicateur_gbt_fige() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Un indicateur GBT ne s''efface pas : des preuves peuvent s''y rattacher.';
  end if;
  if (new.id, new.code) is distinct from (old.id, old.code) then
    raise exception 'L''identifiant et le code d''un indicateur GBT ne changent pas.';
  end if;
  return new;
end $$;
create trigger indicateur_gbt_fige before update or delete on indicateur_gbt
  for each row execute function indicateur_gbt_fige();
create function indicateur_gbt_sans_troncature() returns trigger language plpgsql as $$
begin
  raise exception 'Les indicateurs GBT ne se vident pas.';
end $$;
create trigger indicateur_gbt_sans_troncature before truncate on indicateur_gbt
  for each statement execute function indicateur_gbt_sans_troncature();

-- ── La GED s'ouvre aux indicateurs : pièces de l'agence, internes ───────

alter table piece drop constraint piece_objet_type_check,
  add constraint piece_objet_type_check check (objet_type in ('dossier', 'rapport_periodique', 'indicateur_gbt'));
alter table piece add constraint piece_indicateur_interne
  check (objet_type <> 'indicateur_gbt' or (origine = 'agents' and visibilite = 'interne'));
alter table envoi drop constraint envoi_objet_type_check,
  add constraint envoi_objet_type_check check (objet_type in ('dossier', 'rapport_periodique', 'indicateur_gbt'));
alter table envoi add constraint envoi_indicateur_interne
  check (objet_type <> 'indicateur_gbt' or visibilite is null or visibilite = 'interne');

-- ── Établissements agréés, en consultation publique (REF-03) ────────────

-- Un établissement actif et sa licence ou son agrément valide le plus
-- récent. L'échéance se compare au jour du pays dans l'application, comme
-- pour le répertoire des médicaments.
create view etablissements_publics as
  select e.id, e.nom, e.categorie,
         coalesce((select n.libelle from nomenclature n where n.liste = 'categorie_etablissement' and n.code = e.categorie), e.categorie) as type,
         e.adresse, e.commune, e.departement,
         a.numero, a.type as autorisation, a.delivree_le, a.expire_le
  from etablissement e
  join lateral (
    select x.numero, x.type, x.delivree_le, x.expire_le from autorisation x
    where x.etablissement_id = e.id and x.type in ('licence', 'agrement') and x.statut = 'valide'
    order by x.expire_le desc nulls first, x.delivree_le desc nulls last, x.numero
    limit 1) a on true
  where e.statut = 'actif';

alter table indicateur_gbt enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on indicateur_gbt, etablissements_publics from anon, authenticated';
  end if;
end $$;
