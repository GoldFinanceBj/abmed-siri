-- 0020 — Liste de présence et documents demandés sur site (lot 2), saisis
-- hors connexion sur la tablette puis synchronisés (IP-PC-0001, étapes 3.1
-- à 3.3 ; EX-RI-E3.1, E3.2, E3.3).
--
-- Présence : une ligne par personne et par réunion (ouverture, clôture). La
-- liste de l'ouverture est reprise à la clôture sur la tablette, puis dans
-- le rapport. Le statut de chacun est explicite : représentant de
-- l'établissement, équipe d'inspection, expert, observateur.
--
-- Documents demandés : chaque demande, puis chacun de ses états (fourni, non
-- fourni, accès refusé), en ajout seul : l'état courant est le dernier noté.
-- Un accès refusé porte son observation : c'est un écart en soi.
--
-- Tout s'inscrit en ajout seul, sur une mission validée, pour un de ses
-- établissements, à l'heure de la tablette et à l'heure de réception.

create table visite_presence (
  id uuid primary key,
  mission_id uuid not null,
  etablissement_id uuid not null,
  reunion text not null check (reunion in ('ouverture', 'cloture')),
  partie text not null check (partie in ('etablissement', 'inspection', 'expert', 'observateur')),
  nom text not null check (length(btrim(nom)) between 2 and 200),
  qualite text not null check (length(btrim(qualite)) between 2 and 200),
  notee_le timestamptz not null,
  notee_par uuid not null references compte(id),
  recue_le timestamptz not null default now(),
  foreign key (mission_id, etablissement_id) references mission_etablissement(mission_id, etablissement_id)
);
-- Une personne une fois par réunion, même notée par deux tablettes.
create unique index visite_presence_unique on visite_presence (mission_id, etablissement_id, reunion, lower(btrim(nom)));

create table visite_document (
  id uuid primary key,
  mission_id uuid not null,
  etablissement_id uuid not null,
  intitule text not null check (length(btrim(intitule)) between 2 and 300),
  demande_le timestamptz not null,
  demande_par uuid not null references compte(id),
  recu_le timestamptz not null default now(),
  foreign key (mission_id, etablissement_id) references mission_etablissement(mission_id, etablissement_id)
);
create index visite_document_mission on visite_document (mission_id, etablissement_id);

create table visite_document_etat (
  id uuid primary key,
  document_id uuid not null references visite_document(id),
  etat text not null check (etat in ('fourni', 'non_fourni', 'refuse')),
  observation text check (length(observation) <= 2000),
  note_le timestamptz not null,
  note_par uuid not null references compte(id),
  recu_le timestamptz not null default now(),
  check (etat <> 'refuse' or length(btrim(coalesce(observation, ''))) >= 3)
);
create index visite_document_etat_document on visite_document_etat (document_id, note_le);

-- L'état d'un document suit la règle de son relevé : mission validée.
create function releve_document_etat_valide() returns trigger language plpgsql as $$
begin
  if (select m.statut from visite_document d join mission m on m.id = d.mission_id where d.id = new.document_id) is distinct from 'validee' then
    raise exception 'On ne relève que sur une mission validée.';
  end if;
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['visite_presence', 'visite_document'] loop
    execute format('create trigger %I before insert on %I for each row execute function releve_mission_validee()', t || '_mission_validee', t);
  end loop;
  foreach t in array array['visite_presence', 'visite_document', 'visite_document_etat'] loop
    execute format('create trigger %I before update or delete on %I for each row execute function releve_ajout_seul()', t || '_ajout_seul', t);
    execute format('create trigger %I before truncate on %I for each statement execute function releve_sans_troncature()', t || '_sans_troncature', t);
    execute format('alter table %I enable row level security', t);
  end loop;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on visite_presence, visite_document, visite_document_etat from anon, authenticated';
  end if;
end $$;

create trigger visite_document_etat_mission_validee before insert on visite_document_etat
  for each row execute function releve_document_etat_valide();
