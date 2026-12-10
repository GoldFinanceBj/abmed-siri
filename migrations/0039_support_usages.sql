-- 0039 — Support et usages (lot 5, #5d ; TEC-16, OF-11, STR-01, STR-04,
-- EXP-02, EXP-03, OF-14, DON-02).
--
-- 1. Mesure d'audience hébergée dans l'instance : des compteurs par jour,
--    espace et écran (le chemin ramené à son gabarit), sans cookie, sans
--    compte, sans adresse IP, sans navigateur. Rien ne permet de suivre une
--    personne d'un écran à l'autre.
-- 2. Questionnaire de satisfaction (échelle SUS) par campagne : qui a répondu
--    est noté (pour ne répondre qu'une fois), ce qui a été répondu n'existe
--    qu'en totaux sur la campagne. Aucune réponse individuelle n'est gardée.
-- 3. Demandes de support : priorité, échéances de prise en charge et de
--    résolution calculées en heures ouvrées à l'enregistrement, fil des
--    gestes et des messages en ajout seul.
-- 4. Registre des traitements de données personnelles, par fonction.
-- 5. Transition : date de fin du papier par fonction et volumes traités hors
--    SIRI, déclarés par mois, pour la part des dossiers tenus dans SIRI.

-- 1. Mesure d'audience ------------------------------------------------------

create table mesure_audience (
  jour date not null,
  espace text not null check (espace in ('agents', 'usagers', 'public')),
  gabarit text not null check (gabarit ~ '^/[a-z0-9:/-]{0,119}$'),
  vues integer not null default 0 check (vues >= 0),
  -- Premiers chargements chronométrés par le navigateur, et ceux de plus de 2 s.
  chargements integer not null default 0 check (chargements >= 0),
  lents integer not null default 0 check (lents >= 0 and lents <= chargements),
  primary key (jour, espace, gabarit)
);

-- 2. Satisfaction -------------------------------------------------------------

create table campagne_satisfaction (
  id uuid primary key default gen_random_uuid(),
  titre text not null check (length(btrim(titre)) between 3 and 200),
  ouverte_le date not null,
  fermee_le date not null check (fermee_le >= ouverte_le),
  -- Totaux des réponses : nombre, somme des scores (0 à 100), somme des notes
  -- de chaque affirmation (1 à 5), répartition des scores par tranche de 10.
  reponses integer not null default 0 check (reponses >= 0),
  somme_scores numeric(10, 1) not null default 0 check (somme_scores >= 0),
  sommes_items integer[] not null default array[0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
    check (array_length(sommes_items, 1) = 10),
  repartition integer[] not null default array[0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
    check (array_length(repartition, 1) = 10),
  cree_le timestamptz not null default now(),
  cree_par uuid not null references compte(id)
);
create index campagne_satisfaction_dates on campagne_satisfaction (ouverte_le desc);

create table participation_satisfaction (
  campagne_id uuid not null references campagne_satisfaction(id),
  compte_id uuid not null references compte(id),
  primary key (campagne_id, compte_id)
);

-- Les totaux ne font que croître, une réponse à la fois ; le titre et
-- l'ouverture ne changent plus une fois la première réponse reçue.
create function campagne_satisfaction_controle() returns trigger language plpgsql as $$
begin
  if tg_op <> 'UPDATE' then
    raise exception 'Une campagne de satisfaction ne s''efface pas.';
  end if;
  if new.id <> old.id or new.cree_le <> old.cree_le or new.cree_par <> old.cree_par then
    raise exception 'Une campagne de satisfaction garde son identité.';
  end if;
  if new.reponses < old.reponses or new.reponses > old.reponses + 1 then
    raise exception 'Les réponses s''ajoutent une à une et ne se retirent pas.';
  end if;
  if new.reponses = old.reponses and (new.somme_scores, new.sommes_items, new.repartition)
     is distinct from (old.somme_scores, old.sommes_items, old.repartition) then
    raise exception 'Les totaux ne changent qu''avec une réponse.';
  end if;
  if old.reponses > 0 and (new.titre, new.ouverte_le) is distinct from (old.titre, old.ouverte_le) then
    raise exception 'Une campagne qui a reçu des réponses garde son titre et sa date d''ouverture.';
  end if;
  return new;
end $$;
create trigger campagne_satisfaction_controle before update or delete on campagne_satisfaction
  for each row execute function campagne_satisfaction_controle();

-- 3. Support ------------------------------------------------------------------

create table reglage_support (
  id boolean primary key default true check (id),
  contenu jsonb not null check (jsonb_typeof(contenu) = 'object'),
  maj_le timestamptz not null default now(),
  maj_par uuid references compte(id)
);

create sequence demande_support_numero;

create table demande_support (
  id uuid primary key default gen_random_uuid(),
  numero text not null unique check (numero ~ '^SUP-[0-9]{4,}$'),
  titre text not null check (length(btrim(titre)) between 3 and 200),
  description text not null check (length(btrim(description)) between 1 and 4000),
  -- Écran d'où la demande est partie (gabarit, sans identifiant).
  ecran text check (ecran ~ '^/[a-z0-9:/-]{0,119}$'),
  priorite text not null check (priorite in ('bloquant', 'majeur', 'mineur')),
  statut text not null default 'nouvelle' check (statut in ('nouvelle', 'en_cours', 'resolue')),
  -- Échéances calculées à l'enregistrement (et à la requalification), selon
  -- les engagements de service alors en vigueur ; nulles sans engagement.
  echeance_prise timestamptz,
  echeance_resolution timestamptz,
  cree_le timestamptz not null default now(),
  cree_par uuid not null references compte(id),
  pris_le timestamptz,
  pris_par uuid references compte(id),
  resolue_le timestamptz,
  resolue_par uuid references compte(id),
  check ((pris_le is null) = (pris_par is null)),
  check ((statut = 'nouvelle') = (pris_le is null)),
  check ((statut = 'resolue') = (resolue_le is not null and resolue_par is not null)),
  check (pris_le is null or pris_le >= cree_le),
  check (resolue_le is null or resolue_le >= cree_le)
);
create index demande_support_statut on demande_support (statut, cree_le desc);
create index demande_support_auteur on demande_support (cree_par, cree_le desc);

create function demande_support_controle() returns trigger language plpgsql as $$
begin
  if tg_op <> 'UPDATE' then
    raise exception 'Une demande de support ne s''efface pas.';
  end if;
  if (new.id, new.numero, new.titre, new.description, new.ecran, new.cree_le, new.cree_par)
     is distinct from (old.id, old.numero, old.titre, old.description, old.ecran, old.cree_le, old.cree_par) then
    raise exception 'Une demande de support garde son numéro, son texte et son auteur.';
  end if;
  return new;
end $$;
create trigger demande_support_controle before update or delete on demande_support
  for each row execute function demande_support_controle();

create table message_support (
  id uuid primary key default gen_random_uuid(),
  demande_id uuid not null references demande_support(id),
  cree_le timestamptz not null default now(),
  auteur_id uuid not null references compte(id),
  geste text not null check (geste in ('message', 'prise_en_charge', 'requalification', 'resolution', 'reouverture')),
  texte text not null default '' check (length(texte) <= 4000),
  -- Requalification : la nouvelle priorité.
  priorite text check (priorite in ('bloquant', 'majeur', 'mineur')),
  check ((geste = 'requalification') = (priorite is not null)),
  check (geste = 'prise_en_charge' or length(btrim(texte)) > 0)
);
create index message_support_demande on message_support (demande_id, cree_le);

-- 4. Registre des traitements --------------------------------------------------

create table traitement_donnees (
  code text primary key check (code ~ '^[a-z][a-z0-9_]{1,40}$'),
  ordre integer not null check (ordre >= 0),
  libelle text not null check (length(btrim(libelle)) between 2 and 120),
  finalite text not null check (length(btrim(finalite)) between 2 and 1000),
  personnes text not null check (length(personnes) <= 1000),
  donnees text not null check (length(donnees) <= 2000),
  base_legale text not null default '' check (length(base_legale) <= 1000),
  destinataires text not null default '' check (length(destinataires) <= 1000),
  conservation text not null default '' check (length(conservation) <= 500),
  securite text not null default '' check (length(securite) <= 1000),
  analyse_impact text not null default 'a_faire' check (analyse_impact in ('a_faire', 'en_cours', 'faite', 'sans_objet')),
  analyse_le date,
  maj_le timestamptz not null default now(),
  maj_par uuid references compte(id),
  check ((analyse_impact = 'faite') = (analyse_le is not null))
);

-- Ce que SIRI tient effectivement, par fonction en service ; la durée de
-- conservation et la base légale sont à fixer avec l'agence.
insert into traitement_donnees (code, ordre, libelle, finalite, personnes, donnees, destinataires, securite) values
  ('comptes', 10, 'Comptes et journal d''audit',
   'Ouvrir et contrôler l''accès à SIRI, retracer qui a fait quoi.',
   'Agents de l''agence, membres des instances, experts, représentants des demandeurs, partenaires.',
   'Nom, prénom, adresse électronique, rôles et directions, dates de connexion, adresse IP au journal, actions inscrites au journal.',
   'Administrateurs de l''agence.',
   'Connexion par l''annuaire du pays, journal chaîné en ajout seul, base hébergée dans le pays.'),
  ('homologation', 20, 'Homologation',
   'Instruire les demandes d''autorisation de mise sur le marché, leurs variations et renouvellements.',
   'Représentants des titulaires et des fabricants, évaluateurs, membres des instances.',
   'Identité et coordonnées des représentants, mandats, pièces des dossiers, avis et déclarations d''intérêts.',
   'Agents habilités de l''agence, membres des instances pour les dossiers inscrits ; répertoire public sans donnée personnelle.',
   'Droits par rôle, pièces analysées et empreintées, téléchargements par URL signée journalisée.'),
  ('inspection', 30, 'Inspection',
   'Programmer, conduire et suivre les inspections, leurs suites et les signalements.',
   'Responsables et personnel des établissements, inspecteurs, auteurs de signalements.',
   'Noms des personnes rencontrées et présentes, constats, photos, pièces, coordonnées des auteurs de signalements.',
   'Agents habilités de l''inspection, direction générale pour les décisions.',
   'Relevé hors connexion chiffré sur la tablette et effacé après synchronisation, droits par rôle.'),
  ('vigilance', 40, 'Vigilance',
   'Recevoir, évaluer et suivre les déclarations d''effets indésirables, de MAPI et d''erreurs médicamenteuses ; échanger avec VigiFlow.',
   'Patients (données de santé), déclarants, professionnels de santé.',
   'Initiales, âge, sexe, poids, antécédents, effets, médicaments, évolution ; identité et coordonnées du déclarant.',
   'Agents habilités de la vigilance, comités consultés ; centre collaborateur de l''OMS (VigiFlow) sans identité directe.',
   'Patient désigné par ses initiales, code de suivi du déclarant gardé en empreinte, droits par rôle.'),
  ('portail', 50, 'Portail des usagers',
   'Permettre aux demandeurs, titulaires et importateurs de déposer et de suivre leurs démarches.',
   'Représentants des organisations usagères.',
   'Identité, adresse électronique, organisation représentée, mandats, démarches et paiements.',
   'Agents habilités de l''agence.',
   'Compte propre à chaque représentant, mandat vérifié par l''agence.'),
  ('support', 60, 'Support et mesure des usages',
   'Traiter les demandes de support, suivre l''adoption et la satisfaction.',
   'Utilisateurs qui écrivent au support ; tous les visiteurs pour la mesure d''audience (anonyme).',
   'Demandes et messages du support avec leur auteur ; audience sans donnée personnelle (compteurs par écran) ; satisfaction en totaux, sans réponse individuelle.',
   'Administrateurs habilités au support.',
   'Aucun cookie de mesure, aucune adresse IP ni identifiant dans la mesure d''audience.');

-- 5. Transition -------------------------------------------------------------------

create table transition_fonction (
  fonction text primary key check (fonction in ('nrs', 'rs', 'ri', 'li', 'mc', 'vl', 'ct', 'lt', 'lr')),
  fin_papier_le date,
  note text not null default '' check (length(note) <= 500),
  maj_le timestamptz not null default now(),
  maj_par uuid references compte(id)
);

create table volume_hors_siri (
  fonction text not null check (fonction in ('nrs', 'rs', 'ri', 'li', 'mc', 'vl', 'ct', 'lt', 'lr')),
  mois date not null check (extract(day from mois) = 1),
  nombre integer not null check (nombre between 0 and 100000),
  note text not null default '' check (length(note) <= 500),
  declare_le timestamptz not null default now(),
  declare_par uuid not null references compte(id),
  primary key (fonction, mois)
);

-- Sans troncature ni effacement : les fils de support et les participations.
create function support_ajout_seul() returns trigger language plpgsql as $$
begin
  raise exception 'Le fil d''une demande de support et les participations ne se modifient pas et ne s''effacent pas.';
end $$;
create trigger message_support_ajout_seul before update or delete on message_support
  for each row execute function support_ajout_seul();
create trigger participation_satisfaction_ajout_seul before update or delete on participation_satisfaction
  for each row execute function support_ajout_seul();
create trigger message_support_sans_troncature before truncate on message_support
  for each statement execute function support_ajout_seul();
create trigger participation_satisfaction_sans_troncature before truncate on participation_satisfaction
  for each statement execute function support_ajout_seul();
create trigger demande_support_sans_troncature before truncate on demande_support
  for each statement execute function support_ajout_seul();
create trigger campagne_satisfaction_sans_troncature before truncate on campagne_satisfaction
  for each statement execute function support_ajout_seul();

-- Le registre des traitements (DON-02) se met à jour, il ne perd pas de ligne.
create function traitement_donnees_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.code = old.code then
    return new;
  end if;
  raise exception 'Une ligne du registre des traitements se met à jour ; elle ne s''efface pas et ne change pas de code.';
end $$;
create trigger traitement_donnees_controle before update or delete on traitement_donnees
  for each row execute function traitement_donnees_controle();
create trigger traitement_donnees_sans_troncature before truncate on traitement_donnees
  for each statement execute function traitement_donnees_controle();

alter table mesure_audience enable row level security;
alter table campagne_satisfaction enable row level security;
alter table participation_satisfaction enable row level security;
alter table reglage_support enable row level security;
alter table demande_support enable row level security;
alter table message_support enable row level security;
alter table traitement_donnees enable row level security;
alter table transition_fonction enable row level security;
alter table volume_hors_siri enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on mesure_audience, campagne_satisfaction, participation_satisfaction, reglage_support,
      demande_support, message_support, traitement_donnees, transition_fonction, volume_hors_siri from anon, authenticated';
    execute 'revoke all on sequence demande_support_numero from anon, authenticated';
  end if;
end $$;
