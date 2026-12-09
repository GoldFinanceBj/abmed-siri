-- 0005 — Échanges sur un dossier, entre l'agence et le demandeur. Un message
-- envoyé ne se modifie ni ne s'efface : c'est une pièce du dossier. La
-- notification de l'autre partie ne reprend jamais le texte.

create table message_dossier (
  id uuid primary key default gen_random_uuid(),
  dossier_id uuid not null references dossier(id),
  compte_id uuid not null references compte(id),
  texte text not null check (length(btrim(texte)) between 1 and 4000),
  cree_le timestamptz not null default now()
);
create index message_dossier_fil on message_dossier (dossier_id, cree_le);

create function message_dossier_immuable() returns trigger language plpgsql as $$
begin
  raise exception 'Un message envoyé ne se modifie ni ne s''efface.';
end $$;
create trigger message_dossier_immuable before update or delete on message_dossier
  for each row execute function message_dossier_immuable();
create trigger message_dossier_sans_troncature before truncate on message_dossier
  for each statement execute function message_dossier_immuable();

alter table message_dossier enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on message_dossier from anon, authenticated';
  end if;
end $$;
