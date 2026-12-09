-- 0021 — Signalements (lot 2, IP-POS-0001, flux C1.4 à C1.8) : un guichet
-- unique, commun au formulaire public (sans compte) et aux saisines internes
-- (courrier, téléphone, autre direction…).
--
-- Chaque signalement reçoit un numéro (SIG AAAA-nnn) ; le signalant du
-- formulaire public reçoit en plus un code de suivi, dont seule l'empreinte
-- est gardée. La recevabilité est dite dans un délai court (réglages : 24 h),
-- par l'inspecteur que désigne le directeur de l'inspection ; un signalement
-- recevable est qualifié et son risque coté, ce qui ouvre l'investigation
-- (une mission ciblée ou inopinée peut y être rattachée) ; les résultats
-- sont transmis à une direction dans un délai fixé à la cotation
-- (réglages : 72 h). Passé un délai, l'échéancier prévient la direction de
-- l'inspection, une fois.
--
-- Rien ne s'efface : chaque geste s'inscrit une fois ; seule la désignation
-- de l'inspecteur peut changer (absence, charge), tant que le signalement
-- n'est ni classé ni transmis.
-- Les coordonnées du signalant sont facultatives et ne sortent pas de
-- l'agence : ni le journal ni les notifications ne les reprennent.

create table compteur_signalement (
  annee integer primary key check (annee between 2000 and 2999),
  dernier integer not null check (dernier > 0)
);

-- Les notifications d'un objet qui n'est pas un dossier (un signalement)
-- mènent à sa page : chemin interne, relu par les contrôles de droits de la page.
alter table notification add column lien text check (lien ~ '^/[A-Za-z0-9/_.-]{1,200}$');

create table signalement (
  id uuid primary key default gen_random_uuid(),
  numero text not null unique check (numero ~ '^SIG [0-9]{4}-[0-9]{3,}$'),
  recu_le timestamptz not null default now(),
  canal text not null check (canal in ('formulaire', 'courrier', 'courriel', 'telephone', 'sur_place', 'saisine_interne')),
  origine text not null check (origine in ('public', 'professionnel', 'operateur', 'direction', 'administration', 'autre')),
  objet text not null check (length(btrim(objet)) between 3 and 200),
  description text not null check (length(btrim(description)) between 10 and 4000),
  -- Établissement ou lieu visé, tel que le signalant le décrit.
  lieu text not null check (length(btrim(lieu)) between 2 and 300),
  commune text check (length(btrim(commune)) between 2 and 100),
  produit text check (length(btrim(produit)) between 2 and 300),
  faits_le date,
  -- Coordonnées du signalant, facultatives.
  signalant_nom text check (length(btrim(signalant_nom)) between 2 and 200),
  signalant_contact text check (length(btrim(signalant_contact)) between 3 and 200),
  -- Empreinte SHA-256 du code de suivi remis au signalant du formulaire public.
  code_suivi bytea check (octet_length(code_suivi) = 32),
  saisi_par uuid references compte(id),
  -- Délai de recevabilité, figé à la réception.
  recevabilite_avant timestamptz not null,
  -- Inspecteur désigné par le directeur de l'inspection (ou qui a pris l'instruction).
  designe_id uuid references compte(id),
  designe_le timestamptz,
  designe_par uuid references compte(id),
  -- Recevabilité : un refus se motive.
  recevable boolean,
  recevabilite_le timestamptz,
  recevabilite_par uuid references compte(id),
  motif_recevabilite text check (length(btrim(motif_recevabilite)) between 3 and 2000),
  -- Établissement du référentiel visé, rattaché à la saisie ou à l'instruction.
  etablissement_id uuid references etablissement(id),
  -- Qualification et analyse du risque : ouvre l'investigation et fixe le délai de transmission.
  risque text check (risque in ('faible', 'moyen', 'eleve')),
  qualification text check (length(btrim(qualification)) between 3 and 4000),
  cote_le timestamptz,
  cote_par uuid references compte(id),
  transmission_avant timestamptz,
  -- Mission d'investigation rattachée (inspection ciblée ou inopinée).
  mission_id uuid references mission(id),
  mission_rattachee_le timestamptz,
  mission_rattachee_par uuid references compte(id),
  -- Rapport et transmission des résultats à une direction.
  transmis_le timestamptz,
  transmis_par uuid references compte(id),
  direction_id uuid references direction(id),
  resultats text check (length(btrim(resultats)) between 3 and 4000),
  -- Délais dépassés : la direction de l'inspection est prévenue, une fois.
  escalade_recevabilite_le timestamptz,
  escalade_transmission_le timestamptz,
  check ((canal = 'formulaire') = (saisi_par is null)),
  check ((canal = 'formulaire') = (code_suivi is not null)),
  check (recevabilite_avant > recu_le),
  check (faits_le is null or faits_le <= (recu_le at time zone 'UTC')::date + 1),
  check ((designe_id is null) = (designe_le is null) and (designe_id is null) = (designe_par is null)),
  check ((recevable is null) = (recevabilite_le is null) and (recevable is null) = (recevabilite_par is null)),
  check (recevable is distinct from false or motif_recevabilite is not null),
  check (recevable is not null or motif_recevabilite is null),
  check ((cote_le is null) = (cote_par is null) and (cote_le is null) = (risque is null)
         and (cote_le is null) = (qualification is null) and (cote_le is null) = (transmission_avant is null)),
  check (cote_le is null or recevable),
  check (transmission_avant is null or transmission_avant > cote_le),
  check ((mission_id is null) = (mission_rattachee_le is null) and (mission_id is null) = (mission_rattachee_par is null)),
  check (mission_id is null or cote_le is not null),
  check ((transmis_le is null) = (transmis_par is null) and (transmis_le is null) = (direction_id is null)
         and (transmis_le is null) = (resultats is null)),
  check (transmis_le is null or cote_le is not null)
);
create index signalement_a_qualifier on signalement (recevabilite_avant) where recevable is null;
create index signalement_a_transmettre on signalement (transmission_avant) where cote_le is not null and transmis_le is null;
create index signalement_etablissement on signalement (etablissement_id) where etablissement_id is not null;

-- La réception ne change plus ; chaque geste s'inscrit une fois.
create function signalement_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Un signalement ne s''efface pas.'; end if;
  if tg_op = 'INSERT' then
    if new.designe_id is not null or new.recevable is not null or new.cote_le is not null or new.mission_id is not null
       or new.transmis_le is not null or new.escalade_recevabilite_le is not null or new.escalade_transmission_le is not null then
      raise exception 'Un signalement naît reçu, sans désignation ni décision.';
    end if;
    return new;
  end if;
  if (new.id, new.numero, new.recu_le, new.canal, new.origine, new.objet, new.description, new.lieu, new.commune, new.produit, new.faits_le,
      new.signalant_nom, new.signalant_contact, new.code_suivi, new.saisi_par, new.recevabilite_avant)
     is distinct from
     (old.id, old.numero, old.recu_le, old.canal, old.origine, old.objet, old.description, old.lieu, old.commune, old.produit, old.faits_le,
      old.signalant_nom, old.signalant_contact, old.code_suivi, old.saisi_par, old.recevabilite_avant) then
    raise exception 'Un signalement reçu ne se modifie pas.';
  end if;
  if (new.designe_id, new.designe_le, new.designe_par) is distinct from (old.designe_id, old.designe_le, old.designe_par)
     and (old.recevable is not distinct from false or old.transmis_le is not null) then
    raise exception 'Ce signalement est classé ou transmis : la désignation ne change plus.';
  end if;
  if (new.recevable, new.recevabilite_le, new.recevabilite_par, new.motif_recevabilite)
     is distinct from (old.recevable, old.recevabilite_le, old.recevabilite_par, old.motif_recevabilite)
     and old.recevable is not null then
    raise exception 'La recevabilité de ce signalement est déjà inscrite.';
  end if;
  if new.etablissement_id is distinct from old.etablissement_id and old.etablissement_id is not null then
    raise exception 'L''établissement visé est déjà rattaché.';
  end if;
  if (new.risque, new.qualification, new.cote_le, new.cote_par, new.transmission_avant)
     is distinct from (old.risque, old.qualification, old.cote_le, old.cote_par, old.transmission_avant)
     and old.cote_le is not null then
    raise exception 'La cotation de ce signalement est déjà inscrite.';
  end if;
  if (new.mission_id, new.mission_rattachee_le, new.mission_rattachee_par)
     is distinct from (old.mission_id, old.mission_rattachee_le, old.mission_rattachee_par)
     and old.mission_id is not null then
    raise exception 'Une mission est déjà rattachée à ce signalement.';
  end if;
  if (new.transmis_le, new.transmis_par, new.direction_id, new.resultats)
     is distinct from (old.transmis_le, old.transmis_par, old.direction_id, old.resultats)
     and old.transmis_le is not null then
    raise exception 'Les résultats de ce signalement sont déjà transmis.';
  end if;
  if new.escalade_recevabilite_le is distinct from old.escalade_recevabilite_le and old.escalade_recevabilite_le is not null then
    raise exception 'L''escalade de la recevabilité est déjà inscrite.';
  end if;
  if new.escalade_transmission_le is distinct from old.escalade_transmission_le and old.escalade_transmission_le is not null then
    raise exception 'L''escalade de la transmission est déjà inscrite.';
  end if;
  return new;
end $$;
create trigger signalement_controle before insert or update or delete on signalement
  for each row execute function signalement_controle();

create function signalement_sans_troncature() returns trigger language plpgsql as $$
begin
  raise exception 'Les signalements ne s''effacent pas.';
end $$;
create trigger signalement_sans_troncature before truncate on signalement
  for each statement execute function signalement_sans_troncature();

alter table signalement enable row level security;
alter table compteur_signalement enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on signalement, compteur_signalement from anon, authenticated';
  end if;
end $$;
