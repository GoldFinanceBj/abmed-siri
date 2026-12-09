-- 0018 — Actions immédiates sur site (lot 2, IP-POS-0011, règle R06) :
-- alerte de risque immédiat et mesure conservatoire, prises sur la tablette,
-- hors connexion, et synchronisées avec le relevé.
--
-- L'alerte part au premier réseau ; la direction de l'inspection l'évalue
-- (réglages : sous 24 h) et en informe le directeur général (sous 48 h).
--
-- La mesure conservatoire (mise en quarantaine, arrêt d'activité, scellés)
-- est la seule action que l'inspecteur prend sans attendre. Son
-- procès-verbal est signé sur la tablette par l'inspecteur, le représentant
-- de l'établissement (ou son refus) et l'officier de police judiciaire s'il
-- a prêté appui ; une copie est remise sur place. SIRI lui donne un numéro
-- (MC AAAA-nnn) et produit le PDF du procès-verbal. Le directeur général la
-- maintient (décision datée, motivée, notifiée) ou elle est levée : la levée
-- est une action datée, après vérification sur place s'il y a lieu, notifiée
-- à l'établissement. Rien ne s'efface ; chaque geste s'inscrit une fois.

create table alerte_risque (
  -- Identifiant venu de la tablette : un envoi repris ne crée pas de doublon.
  id uuid primary key,
  mission_id uuid not null,
  etablissement_id uuid not null,
  type text not null check (type in ('produit_nocif', 'produit_falsifie', 'conditions_dangereuses')),
  description text not null check (length(btrim(description)) between 3 and 2000),
  -- Heure de la tablette, et heure de réception par SIRI.
  donnee_le timestamptz not null,
  donnee_par uuid not null references compte(id),
  recue_le timestamptz not null default now(),
  -- Évaluation par la direction de l'inspection ; le directeur général en est informé.
  evaluee_le timestamptz,
  evaluee_par uuid references compte(id),
  evaluation text check (length(btrim(evaluation)) between 3 and 2000),
  foreign key (mission_id, etablissement_id) references mission_etablissement(mission_id, etablissement_id),
  check ((evaluee_le is null) = (evaluee_par is null) and (evaluee_le is null) = (evaluation is null))
);
create index alerte_risque_a_evaluer on alerte_risque (donnee_le) where evaluee_le is null;

create table compteur_mesure (
  annee integer primary key check (annee between 2000 and 2999),
  dernier integer not null check (dernier > 0)
);

create table mesure_conservatoire (
  id uuid primary key,
  numero text not null unique check (numero ~ '^MC [0-9]{4}-[0-9]{3,}$'),
  mission_id uuid not null,
  etablissement_id uuid not null,
  type text not null check (type in ('quarantaine', 'arret_activite', 'scelles')),
  -- Produits, lots ou zones visés ; numéros des scellés apposés.
  objet text not null check (length(btrim(objet)) between 3 and 1000),
  scelles text check (length(btrim(scelles)) between 1 and 500),
  opj boolean not null,
  prise_le timestamptz not null,
  prise_par uuid not null references compte(id),
  recue_le timestamptz not null default now(),
  -- Date limite de la décision (réglages : mesure_decision_jours).
  decision_avant date not null,
  -- PDF du procès-verbal, produit à la réception.
  document_id uuid unique references document(id),
  -- Maintien décidé par le directeur général, puis notifié.
  maintenue_le date,
  maintenue_par uuid references compte(id),
  motif_maintien text check (length(btrim(motif_maintien)) between 3 and 2000),
  levee_prevue date,
  maintien_notifie_le date,
  maintien_canal text check (maintien_canal in ('courrier', 'main_propre', 'courriel')),
  maintien_notifie_par uuid references compte(id),
  -- Levée datée, vérification sur place, notification à l'établissement.
  levee_le date,
  levee_par uuid references compte(id),
  motif_levee text check (length(btrim(motif_levee)) between 3 and 2000),
  verification_le date,
  levee_notifiee_le date,
  levee_canal text check (levee_canal in ('courrier', 'main_propre', 'courriel')),
  levee_inscrite_le timestamptz,
  foreign key (mission_id, etablissement_id) references mission_etablissement(mission_id, etablissement_id),
  check ((maintenue_le is null) = (maintenue_par is null) and (maintenue_le is null) = (motif_maintien is null)),
  check (maintenue_le is not null or levee_prevue is null),
  check (levee_prevue is null or levee_prevue >= maintenue_le),
  check ((maintien_notifie_le is null) = (maintien_canal is null) and (maintien_notifie_le is null) = (maintien_notifie_par is null)),
  check (maintien_notifie_le is null or (maintenue_le is not null and maintien_notifie_le >= maintenue_le)),
  check ((levee_le is null) = (levee_par is null) and (levee_le is null) = (motif_levee is null)
         and (levee_le is null) = (levee_notifiee_le is null) and (levee_le is null) = (levee_canal is null)
         and (levee_le is null) = (levee_inscrite_le is null)),
  check (levee_le is null or maintenue_le is null or levee_le >= maintenue_le),
  check (levee_notifiee_le is null or levee_notifiee_le >= levee_le),
  check (verification_le is null or (levee_le is not null and verification_le <= levee_le))
);
create index mesure_conservatoire_en_vigueur on mesure_conservatoire (decision_avant) where levee_le is null;

-- Signatures du procès-verbal : celles de la clôture, avec la mesure et le signataire.
alter table visite_signature drop constraint visite_signature_objet_check;
alter table visite_signature add constraint visite_signature_objet_check check (objet in ('cloture', 'mesure'));
alter table visite_signature add column mesure_id uuid references mesure_conservatoire(id);
alter table visite_signature add column role text check (role in ('inspecteur', 'etablissement', 'opj'));
alter table visite_signature add constraint visite_signature_mesure check ((objet = 'mesure') = (mesure_id is not null) and (mesure_id is null) = (role is null));
alter table visite_signature add constraint visite_signature_refus_pv check (not refus or role is null or role = 'etablissement');
create unique index visite_signature_pv on visite_signature (mesure_id, role) where mesure_id is not null;

-- Une alerte ne change plus ; seule son évaluation s'inscrit, une fois.
create function alerte_risque_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Une alerte de risque immédiat ne s''efface pas.'; end if;
  if tg_op = 'INSERT' then
    if new.evaluee_le is not null then raise exception 'Une alerte naît sans évaluation.'; end if;
    return new;
  end if;
  if (new.id, new.mission_id, new.etablissement_id, new.type, new.description, new.donnee_le, new.donnee_par, new.recue_le)
     is distinct from (old.id, old.mission_id, old.etablissement_id, old.type, old.description, old.donnee_le, old.donnee_par, old.recue_le) then
    raise exception 'Une alerte de risque immédiat ne se modifie pas.';
  end if;
  if old.evaluee_le is not null and (new.evaluee_le, new.evaluee_par, new.evaluation) is distinct from (old.evaluee_le, old.evaluee_par, old.evaluation) then
    raise exception 'L''évaluation de cette alerte est déjà inscrite.';
  end if;
  return new;
end $$;
create trigger alerte_risque_controle before insert or update or delete on alerte_risque
  for each row execute function alerte_risque_controle();

-- Une mesure ne change plus ; s'inscrivent une fois : son procès-verbal,
-- son maintien (avant la levée), la notification du maintien, sa levée.
create function mesure_conservatoire_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Une mesure conservatoire ne s''efface pas.'; end if;
  if tg_op = 'INSERT' then
    if new.document_id is not null or new.maintenue_le is not null or new.levee_le is not null then
      raise exception 'Une mesure naît sans procès-verbal produit, maintien ni levée.';
    end if;
    return new;
  end if;
  if (new.id, new.numero, new.mission_id, new.etablissement_id, new.type, new.objet, new.scelles, new.opj, new.prise_le, new.prise_par, new.recue_le, new.decision_avant)
     is distinct from (old.id, old.numero, old.mission_id, old.etablissement_id, old.type, old.objet, old.scelles, old.opj, old.prise_le, old.prise_par, old.recue_le, old.decision_avant) then
    raise exception 'Une mesure conservatoire ne se modifie pas.';
  end if;
  if old.document_id is not null and new.document_id is distinct from old.document_id then
    raise exception 'Le procès-verbal de la mesure est déjà produit.';
  end if;
  if (new.maintenue_le, new.maintenue_par, new.motif_maintien, new.levee_prevue) is distinct from (old.maintenue_le, old.maintenue_par, old.motif_maintien, old.levee_prevue)
     and (old.maintenue_le is not null or old.levee_le is not null) then
    raise exception 'Le maintien s''inscrit une fois, avant la levée.';
  end if;
  if (new.maintien_notifie_le, new.maintien_canal, new.maintien_notifie_par) is distinct from (old.maintien_notifie_le, old.maintien_canal, old.maintien_notifie_par)
     and old.maintien_notifie_le is not null then
    raise exception 'La notification du maintien est déjà inscrite.';
  end if;
  if (new.levee_le, new.levee_par, new.motif_levee, new.verification_le, new.levee_notifiee_le, new.levee_canal, new.levee_inscrite_le)
     is distinct from (old.levee_le, old.levee_par, old.motif_levee, old.verification_le, old.levee_notifiee_le, old.levee_canal, old.levee_inscrite_le)
     and old.levee_le is not null then
    raise exception 'La levée de cette mesure est déjà inscrite.';
  end if;
  return new;
end $$;
create trigger mesure_conservatoire_controle before insert or update or delete on mesure_conservatoire
  for each row execute function mesure_conservatoire_controle();

-- À la fin de la transaction qui l'inscrit, une mesure a son procès-verbal signé.
create function mesure_pv_complet() returns trigger language plpgsql as $$
begin
  if not exists (select 1 from visite_signature where mesure_id = new.id and role = 'inspecteur' and not refus) then
    raise exception 'Procès-verbal de la mesure % : signature de l''inspecteur manquante.', new.numero;
  end if;
  if not exists (select 1 from visite_signature where mesure_id = new.id and role = 'etablissement') then
    raise exception 'Procès-verbal de la mesure % : signature (ou refus) du représentant de l''établissement manquante.', new.numero;
  end if;
  if new.opj <> exists (select 1 from visite_signature where mesure_id = new.id and role = 'opj' and not refus) then
    raise exception 'Procès-verbal de la mesure % : la signature de l''officier de police judiciaire va avec son appui.', new.numero;
  end if;
  return null;
end $$;
create constraint trigger mesure_pv_complet after insert on mesure_conservatoire
  deferrable initially deferred for each row execute function mesure_pv_complet();

create function mesures_sans_troncature() returns trigger language plpgsql as $$
begin
  raise exception 'Les alertes et mesures conservatoires ne s''effacent pas.';
end $$;

do $$
declare t text;
begin
  foreach t in array array['alerte_risque', 'mesure_conservatoire'] loop
    execute format('create trigger %I before insert on %I for each row execute function releve_mission_validee()', t || '_mission_validee', t);
    execute format('create trigger %I before truncate on %I for each statement execute function mesures_sans_troncature()', t || '_sans_troncature', t);
    execute format('alter table %I enable row level security', t);
  end loop;
  alter table compteur_mesure enable row level security;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on alerte_risque, mesure_conservatoire, compteur_mesure from anon, authenticated';
  end if;
end $$;
