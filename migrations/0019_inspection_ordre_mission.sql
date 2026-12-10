-- 0019 — Ordre de mission d'une inspection (lot 2, IP-PC-0001, préparation).
--
-- Une mission validée a son dossier : l'équipe qui la prépare génère l'ordre
-- de mission (modèle « inspection_ordre_mission » : référence, type, dates,
-- format, équipe, établissements), qui part au parapheur du directeur
-- général. Il signe à sa date (signature manuscrite attestée, jamais avant
-- la préparation) ; le point « ordre de mission » de la préparation est alors
-- fait, et chaque inspecteur de l'équipe est avisé.
--
-- Un ordre pas encore signé peut être retiré (motif) ; un autre le remplace.
-- Un ordre signé ne change plus. Rien ne s'efface.

create table ordre_mission (
  id uuid primary key default gen_random_uuid(),
  mission_id uuid not null references mission(id),
  -- prepare : au parapheur du directeur général ; signe ; retire : avant signature.
  statut text not null default 'prepare' check (statut in ('prepare', 'signe', 'retire')),
  document_id uuid not null unique references document(id),
  cree_le timestamptz not null default now(),
  cree_par uuid not null references compte(id),
  signe_le date,
  signe_par uuid references compte(id),
  retire_le timestamptz,
  retire_par uuid references compte(id),
  motif_retrait text check (length(btrim(motif_retrait)) between 3 and 2000),
  check ((signe_le is null) = (signe_par is null)),
  check ((statut = 'signe') = (signe_le is not null)),
  check ((statut = 'retire') = (retire_le is not null)
         and (retire_le is null) = (retire_par is null) and (retire_le is null) = (motif_retrait is null))
);
-- Un seul ordre en cours ou signé par mission.
create unique index ordre_mission_unique on ordre_mission (mission_id) where statut <> 'retire';
create index ordre_mission_a_signer on ordre_mission (cree_le) where statut = 'prepare';

create function ordre_mission_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Un ordre de mission ne s''efface pas.'; end if;
  if tg_op = 'INSERT' then
    if (select statut from mission where id = new.mission_id) is distinct from 'validee' then
      raise exception 'L''ordre de mission suit la validation de la mission.';
    end if;
    if new.statut <> 'prepare' or new.signe_le is not null or new.retire_le is not null then
      raise exception 'Un ordre de mission naît préparé, ni signé ni retiré.';
    end if;
    return new;
  end if;
  if (new.mission_id, new.document_id, new.cree_le, new.cree_par) is distinct from (old.mission_id, old.document_id, old.cree_le, old.cree_par) then
    raise exception 'Un ordre de mission préparé ne se modifie pas : le retirer et en générer un autre.';
  end if;
  if new.statut is distinct from old.statut and not ((old.statut, new.statut) in (('prepare', 'signe'), ('prepare', 'retire'))) then
    raise exception 'Cet ordre de mission ne peut pas passer de « % » à « % ».', old.statut, new.statut;
  end if;
  if old.statut <> 'prepare' and (new.signe_le, new.signe_par, new.retire_le, new.retire_par, new.motif_retrait)
     is distinct from (old.signe_le, old.signe_par, old.retire_le, old.retire_par, old.motif_retrait) then
    raise exception 'La signature ou le retrait de l''ordre de mission est déjà inscrit.';
  end if;
  if new.signe_le is not null and new.signe_le < (new.cree_le at time zone 'UTC')::date - 1 then
    raise exception 'La signature ne précède pas la préparation de l''ordre de mission.';
  end if;
  return new;
end $$;
create trigger ordre_mission_controle before insert or update or delete on ordre_mission
  for each row execute function ordre_mission_controle();

create function ordre_mission_sans_troncature() returns trigger language plpgsql as $$
begin
  raise exception 'Les ordres de mission ne s''effacent pas.';
end $$;
create trigger ordre_mission_sans_troncature before truncate on ordre_mission
  for each statement execute function ordre_mission_sans_troncature();

alter table ordre_mission enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on ordre_mission from anon, authenticated';
  end if;
end $$;
