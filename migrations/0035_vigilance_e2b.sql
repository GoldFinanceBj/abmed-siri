-- 0035 — Échanges E2B(R3) avec VigiFlow (lot 4, #76f ; VIG-08, TEC-06).
--
-- Les cas évalués partent vers la base nationale VigiFlow (OMS-UMC) en
-- fichiers ICH E2B(R3), plutôt que d'y être saisis une seconde fois ; les
-- rapports reçus (titulaires, autres centres, exports de VigiFlow) entrent
-- par import, en cas nouveaux ou en informations complémentaires d'un cas
-- connu (même numéro mondial, C.1.8.1). L'échange passe par des fichiers que
-- l'agent dépose et récupère dans VigiFlow : le raccordement direct viendra
-- quand l'accès sera ouvert (dépend de l'OMS-UMC), par le même module.
--
-- Un message, c'est un fichier : le lot envoyé ou reçu, gardé tel quel avec
-- son empreinte SHA-256, puis son accusé de réception (reçu de VigiFlow pour
-- un envoi ; émis par SIRI à l'import d'un lot, à renvoyer à l'expéditeur).
-- Chaque rapport du lot est une ligne : le cas et la version qu'il porte, ce
-- qu'il est advenu à l'import (cas créé, complété, inchangé, annulation,
-- refusé avec sa raison), ce que le cas ne pouvait pas porter (remarques),
-- et ce qui a été lu ou écrit (`lu`), pour qu'un fichier relu ne perde rien.
-- Les coordonnées du déclarant ne partent jamais (C.2.r : qualification et
-- pays seulement). Rien ne s'efface ; l'accusé s'inscrit une fois.

create table compteur_message_e2b (
  annee integer primary key check (annee between 2000 and 2999),
  dernier integer not null check (dernier > 0)
);

create table message_e2b (
  id uuid primary key default gen_random_uuid(),
  numero text not null unique check (numero ~ '^E2B [0-9]{4}-[0-9]{4,}$'),
  sens text not null check (sens in ('envoi', 'reception')),
  -- N.1.2, N.1.3, N.1.4 : numéro du lot, expéditeur, destinataire.
  lot text not null check (length(lot) between 1 and 200),
  expediteur text check (length(expediteur) between 1 and 200),
  destinataire text check (length(destinataire) between 1 and 200),
  nom_fichier text not null check (nom_fichier ~ '^[A-Za-z0-9._-]{1,160}$'),
  -- Le fichier, tel qu'écrit ou reçu.
  contenu text not null,
  sha256 bytea not null check (octet_length(sha256) = 32),
  taille integer not null check (taille > 0),
  cree_le timestamptz not null default now(),
  par uuid not null references compte(id),
  -- Accusé de réception du lot (ACK.A.4) : reçu de VigiFlow pour un envoi,
  -- émis par SIRI pour une réception.
  accuse text check (accuse in ('AA', 'AE', 'AR')),
  accuse_lot text check (length(accuse_lot) between 1 and 200),
  accuse_detail text check (length(accuse_detail) between 1 and 2000),
  accuse_contenu text,
  accuse_sha256 bytea check (octet_length(accuse_sha256) = 32),
  accuse_le timestamptz,
  accuse_par uuid references compte(id),
  check (num_nulls(accuse, accuse_contenu, accuse_sha256, accuse_le, accuse_par) in (0, 5)),
  check (sens = 'envoi' or accuse is not null)
);
-- Un lot reçu ne s'importe qu'une fois.
create unique index message_e2b_lot_recu on message_e2b (coalesce(expediteur, ''), lot) where sens = 'reception';
create unique index message_e2b_fichier_recu on message_e2b (sha256) where sens = 'reception';
create unique index message_e2b_lot_envoye on message_e2b (lot) where sens = 'envoi';
create index message_e2b_recents on message_e2b (cree_le desc);

create table rapport_e2b (
  message_id uuid not null references message_e2b(id),
  rang integer not null check (rang > 0),
  -- N.2.r.1, C.1.1, C.1.8.1 (nuls si le rapport reçu ne se lit pas).
  message text check (length(message) between 1 and 200),
  identifiant text check (length(identifiant) between 1 and 200),
  mondial text check (length(mondial) between 1 and 200),
  cas_id uuid references cas_vigilance(id),
  version_numero integer,
  -- transmis : envoyé ; cree, complete, inchange, annulation, refuse : à l'import.
  resultat text not null check (resultat in ('transmis', 'cree', 'complete', 'inchange', 'annulation', 'refuse')),
  erreur text check (length(btrim(erreur)) between 1 and 2000),
  remarques text[] not null default '{}',
  -- Le rapport écrit, ou lu (modules/vigilance/e2b-xml.ts : RapportE2B).
  lu jsonb check (jsonb_typeof(lu) = 'object'),
  -- Accusé du rapport (ACK.B.r.6) : CA accepté, CR refusé.
  accuse text check (accuse in ('CA', 'CR')),
  accuse_erreur text check (length(btrim(accuse_erreur)) between 1 and 2000),
  primary key (message_id, rang),
  foreign key (cas_id, version_numero) references cas_version (cas_id, numero),
  check ((resultat = 'refuse') = (erreur is not null)),
  check (resultat in ('refuse', 'annulation') or (cas_id is not null and (version_numero is not null or resultat = 'inchange'))),
  check (resultat = 'refuse' or lu is not null),
  check (accuse_erreur is null or accuse = 'CR')
);
create index rapport_e2b_cas on rapport_e2b (cas_id) where cas_id is not null;
create index rapport_e2b_mondial on rapport_e2b (mondial) where mondial is not null;
create index rapport_e2b_identifiant on rapport_e2b (identifiant) where identifiant is not null;

-- Le fichier ne change plus ; l'accusé s'inscrit une fois.
create function message_e2b_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Un message E2B ne s''efface pas.'; end if;
  if (new.id, new.numero, new.sens, new.lot, new.expediteur, new.destinataire, new.nom_fichier, new.contenu, new.sha256, new.taille, new.cree_le, new.par)
     is distinct from
     (old.id, old.numero, old.sens, old.lot, old.expediteur, old.destinataire, old.nom_fichier, old.contenu, old.sha256, old.taille, old.cree_le, old.par) then
    raise exception 'Un message E2B ne change plus : le fichier reste tel qu''il a été écrit ou reçu.';
  end if;
  if old.accuse is not null
     and (new.accuse, new.accuse_lot, new.accuse_detail, new.accuse_contenu, new.accuse_sha256, new.accuse_le, new.accuse_par)
         is distinct from (old.accuse, old.accuse_lot, old.accuse_detail, old.accuse_contenu, old.accuse_sha256, old.accuse_le, old.accuse_par) then
    raise exception 'L''accusé de réception de ce message est déjà inscrit.';
  end if;
  return new;
end $$;
create trigger message_e2b_controle before update or delete on message_e2b
  for each row execute function message_e2b_controle();

-- Un rapport ne change plus, sauf l'accusé d'un rapport envoyé, inscrit une fois.
create function rapport_e2b_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Un rapport E2B ne s''efface pas.'; end if;
  if (new.message_id, new.rang, new.message, new.identifiant, new.mondial, new.cas_id, new.version_numero, new.resultat, new.erreur, new.remarques, new.lu)
     is distinct from
     (old.message_id, old.rang, old.message, old.identifiant, old.mondial, old.cas_id, old.version_numero, old.resultat, old.erreur, old.remarques, old.lu) then
    raise exception 'Un rapport E2B ne change plus.';
  end if;
  if old.accuse is not null and (new.accuse, new.accuse_erreur) is distinct from (old.accuse, old.accuse_erreur) then
    raise exception 'L''accusé de ce rapport est déjà inscrit.';
  end if;
  return new;
end $$;
create trigger rapport_e2b_controle before update or delete on rapport_e2b
  for each row execute function rapport_e2b_controle();

create trigger message_e2b_sans_troncature before truncate on message_e2b
  for each statement execute function vigilance_sans_troncature();
create trigger rapport_e2b_sans_troncature before truncate on rapport_e2b
  for each statement execute function vigilance_sans_troncature();

-- Les échanges s'inscrivent dans l'histoire du cas.
alter table geste_cas drop constraint geste_cas_nature_check;
alter table geste_cas add constraint geste_cas_nature_check check (nature in (
  'recu', 'designation', 'tri', 'complement_demande', 'complement_recu', 'fusion', 'evaluation', 'cloture', 'reouverture', 'escalade',
  'investigation', 'investigation_rendue', 'investigation_annulee', 'saisine', 'saisine_retiree', 'inscription', 'report', 'avis_comite',
  'e2b'));

alter table compteur_message_e2b enable row level security;
alter table message_e2b enable row level security;
alter table rapport_e2b enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on compteur_message_e2b, message_e2b, rapport_e2b from anon, authenticated';
  end if;
end $$;
