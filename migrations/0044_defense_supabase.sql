-- 0044 — Défense en profondeur sur Supabase (mise en ligne).
--
-- Sur Supabase, les rôles de son API (« anon », « authenticated »,
-- « service_role ») reçoivent par défaut tous les droits sur ce que crée le
-- rôle « postgres » dans le schéma public (tables, séquences, fonctions).
-- SIRI ne leur donne rien : le navigateur ne parle jamais à la base, et SIRI
-- n'utilise pas l'API de Supabase (il se connecte à Postgres directement).
-- Les migrations 0001 à 0043 retiraient à « anon » et « authenticated » les
-- droits sur les tables et les vues qu'elles créaient ; l'exécution des
-- fonctions créées après 0001 et l'usage des séquences restaient ouverts
-- (sans effet : aucune fonction n'est « security definer », et ces rôles ne
-- lisent aucune table). On ferme tout, pour les trois rôles : une clé de
-- l'API qui fuirait ne donnerait rien. Ce qui sera créé ensuite naîtra fermé.
--
-- Sans ces rôles (Postgres installé dans le pays), rien à faire.

do $$
declare
  roles text;
begin
  select string_agg(quote_ident(rolname), ', ' order by rolname) into roles
    from pg_roles where rolname in ('anon', 'authenticated', 'service_role');
  if roles is null then
    return;
  end if;
  execute format('revoke all on all tables in schema public from %s', roles);
  execute format('revoke all on all sequences in schema public from %s', roles);
  execute format('revoke execute on all functions in schema public from %s, public', roles);
  execute format('alter default privileges in schema public revoke all on tables from %s', roles);
  execute format('alter default privileges in schema public revoke all on sequences from %s', roles);
  execute format('alter default privileges in schema public revoke execute on functions from %s', roles);
  -- L'exécution accordée à « public » est un défaut global, pas par schéma :
  -- retirée pour les fonctions que créera le rôle courant (propriétaire des objets).
  execute 'alter default privileges revoke execute on functions from public';
end $$;
