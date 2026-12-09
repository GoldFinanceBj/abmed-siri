-- 0004 — Notifications dans l'application (cloche) ; le courriel suit quand
-- l'envoi est configuré. Une notification ne contient jamais le contenu d'un
-- document : un titre, un lien vers le dossier.

create table notification (
  id uuid primary key default gen_random_uuid(),
  compte_id uuid not null references compte(id),
  dossier_id uuid references dossier(id),
  type text not null check (type ~ '^[a-z_]+$'),
  titre text not null check (length(titre) between 2 and 300),
  cree_le timestamptz not null default now(),
  lue_le timestamptz,
  courriel_envoye_le timestamptz
);
create index notification_non_lue on notification (compte_id, cree_le desc) where lue_le is null;

alter table notification enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on notification from anon, authenticated';
  end if;
end $$;
