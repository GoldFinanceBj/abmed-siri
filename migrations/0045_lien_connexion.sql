-- 0045 — Connexion par lien envoyé par courriel.
--
-- Une instance sans Keycloak (préproduction sur Vercel et Supabase, données
-- fictives) connecte ses comptes par un lien à usage unique envoyé à leur
-- adresse. Seule l'empreinte (SHA-256) du jeton du lien est gardée : la base
-- ne permet pas de reconstituer un lien. Un lien vaut quinze minutes au plus
-- et ne sert qu'une fois ; seul le dernier demandé pour une adresse est
-- accepté (vérifié par l'application).
--
-- La production dans le pays garde Keycloak (double facteur, TEC-05) : cette
-- table y reste vide.

create table lien_connexion (
  id uuid primary key default gen_random_uuid(),
  espace text not null check (espace in ('agents', 'usagers')),
  courriel text not null check (courriel = lower(courriel) and courriel ~ '^[^@\s]+@[^@\s]+$'),
  empreinte bytea not null unique check (length(empreinte) = 32),
  -- Page demandée avant la connexion (un chemin de ce site).
  suite text not null default '/' check (suite ~ '^/' and length(suite) <= 500),
  demande_le timestamptz not null default now(),
  expire_le timestamptz not null,
  utilise_le timestamptz,
  adresse_ip inet,
  check (expire_le > demande_le and expire_le <= demande_le + interval '15 minutes'),
  check (utilise_le is null or utilise_le >= demande_le)
);
create index lien_connexion_courriel on lien_connexion (espace, courriel, demande_le desc);
create index lien_connexion_ip on lien_connexion (adresse_ip, demande_le) where adresse_ip is not null;

-- Un lien ne change que pour être utilisé, une fois. Il ne s'efface qu'une
-- fois expiré depuis plus d'un jour (purge de l'échéancier) : le journal
-- garde, lui, chaque connexion.
create function lien_connexion_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE'
     and old.utilise_le is null and new.utilise_le is not null
     and (new.id, new.espace, new.courriel, new.empreinte, new.suite, new.demande_le, new.expire_le, new.adresse_ip)
         is not distinct from
         (old.id, old.espace, old.courriel, old.empreinte, old.suite, old.demande_le, old.expire_le, old.adresse_ip) then
    return new;
  end if;
  if tg_op = 'DELETE' and old.expire_le < now() - interval '1 day' then
    return old;
  end if;
  raise exception 'Un lien de connexion ne se modifie pas : il s''utilise une fois, puis s''efface quand il a expiré.';
end $$;
create trigger lien_connexion_controle before update or delete on lien_connexion
  for each row execute function lien_connexion_controle();

create function lien_connexion_sans_troncature() returns trigger language plpgsql as $$
begin
  raise exception 'Les liens de connexion ne s''effacent qu''un par un, une fois expirés.';
end $$;
create trigger lien_connexion_sans_troncature before truncate on lien_connexion
  for each statement execute function lien_connexion_sans_troncature();

create function purger_liens_connexion() returns integer language sql as $$
  with l as (
    delete from lien_connexion where expire_le < now() - interval '1 day'
    returning 1)
  select count(*)::integer from l
$$;

alter table lien_connexion enable row level security;
do $$
declare
  roles text;
begin
  select string_agg(quote_ident(rolname), ', ' order by rolname) into roles
    from pg_roles where rolname in ('anon', 'authenticated', 'service_role');
  if roles is not null then
    execute format('revoke all on lien_connexion from %s', roles);
    execute format('revoke execute on function lien_connexion_controle(), lien_connexion_sans_troncature(), purger_liens_connexion() from %s, public', roles);
  end if;
end $$;
