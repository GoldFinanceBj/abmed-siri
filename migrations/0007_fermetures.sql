-- 0007 — Sessions fermées. Une session SIRI est un jeton signé, sans état :
-- pour la fermer avant son terme (déconnexion, ou révocation décidée dans
-- Keycloak), on inscrit sa fermeture ici. Le compte est relu à chaque
-- requête : une session ouverte avant une fermeture qui la vise est refusée.
--   sid renseigné : la session Keycloak désignée seulement ;
--   sid nul       : toutes les sessions du compte ouvertes avant cette date.

create table fermeture_session (
  id uuid primary key default gen_random_uuid(),
  compte_id uuid not null references compte(id),
  sid text check (sid is null or length(sid) between 1 and 200),
  fermee_le timestamptz not null default now(),
  origine text not null check (origine in ('siri', 'fournisseur'))
);
create index fermeture_session_compte on fermeture_session (compte_id, fermee_le);

create function fermeture_session_immuable() returns trigger language plpgsql as $$
begin
  raise exception 'Une fermeture de session ne se modifie ni ne s''efface.';
end $$;
create trigger fermeture_session_immuable before update or delete on fermeture_session
  for each row execute function fermeture_session_immuable();
create trigger fermeture_session_sans_troncature before truncate on fermeture_session
  for each statement execute function fermeture_session_immuable();

alter table fermeture_session enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on fermeture_session from anon, authenticated';
  end if;
end $$;
