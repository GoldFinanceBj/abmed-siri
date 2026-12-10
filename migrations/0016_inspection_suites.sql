-- 0016 — Suites du rapport d'inspection (lot 2) : lettre de transmission,
-- plan d'actions de l'établissement, évaluation écart par écart, relances,
-- délai supplémentaire, clôture (IP-POS-0008 étapes 5.6 à 5.8, IP-POS-0009).
--
-- Un rapport approuvé reçoit un plan d'actions (un seul). La lettre de
-- transmission (et le rapport en pièce jointe) est produite par SIRI, signée
-- par le directeur général (signature manuscrite en V1 : il atteste l'avoir
-- signée), envoyée (le rapport passe à « diffusé »), puis reçue par
-- l'établissement : l'accusé de réception fait courir le délai de réponse.
--
-- Tant que les établissements n'ont pas de compte (ACC-07), leurs réponses
-- sont saisies par l'inspection, comme reçues hors plateforme (date et
-- canal). Chaque réponse est numérotée (1 : le plan ; 2 et suivantes : les
-- compléments) ; elle propose, écart par écart, une cause, une correction,
-- une action, un responsable, une échéance et une preuve. L'évaluateur
-- désigné donne un avis par action (validée, information complémentaire
-- requise, insuffisante), puis termine l'évaluation : plan accepté, ou
-- complément demandé (lettre). La lettre de clôture, signée elle aussi, clôt
-- l'inspection ; une action dont l'échéance dépasse le seuil des réglages
-- appelle une inspection de suivi.
--
-- Rien ne s'efface ; ce qui a été reçu, évalué, signé ou envoyé ne change
-- plus. Les délais sont ceux des réglages de la mission (plan d'actions).

create table plan_actions (
  id uuid primary key default gen_random_uuid(),
  rapport_id uuid not null unique references rapport_inspection(id),
  -- transmission : lettre préparée, pas encore reçue par l'établissement ;
  -- attente : plan attendu ; evaluation : une réponse est à évaluer ;
  -- complement : complément attendu ; accepte : toutes les actions requises
  -- sont validées ; cloture : l'inspection est close.
  statut text not null default 'transmission'
    check (statut in ('transmission', 'attente', 'evaluation', 'complement', 'accepte', 'cloture')),
  -- Réponse attendue au plus tard (plan, puis complément ou relance).
  echeance date,
  relances integer not null default 0 check (relances >= 0),
  -- Délai supplémentaire, une fois, plafonné par les réglages.
  prolongation_jours integer check (prolongation_jours between 1 and 365),
  prolongation_motif text check (length(btrim(prolongation_motif)) between 3 and 2000),
  prolonge_le timestamptz,
  prolonge_par uuid references compte(id),
  -- Co-inspecteur désigné pour l'évaluation (par défaut, l'inspecteur principal).
  evaluateur_id uuid not null references compte(id),
  -- Clôture sans plan accepté (pas de réponse, actions insuffisantes) : motif du directeur.
  motif_sans_plan text check (length(btrim(motif_sans_plan)) between 3 and 2000),
  issue text check (issue in ('plan_accepte', 'sans_plan_accepte')),
  suivi boolean,
  suivi_le date,
  cloture_le timestamptz,
  cloture_par uuid references compte(id),
  cree_le timestamptz not null default now(),
  cree_par uuid not null references compte(id),
  check (statut not in ('attente', 'complement') or echeance is not null),
  check ((prolongation_jours is null) = (prolongation_motif is null)
         and (prolongation_jours is null) = (prolonge_le is null)
         and (prolongation_jours is null) = (prolonge_par is null)),
  check ((statut = 'cloture') = (cloture_le is not null)),
  check ((cloture_le is null) = (cloture_par is null) and (cloture_le is null) = (issue is null) and (cloture_le is null) = (suivi is null)),
  check (suivi is not true or suivi_le is not null),
  check (issue is distinct from 'sans_plan_accepte' or motif_sans_plan is not null)
);

-- Lettres produites par SIRI pour un plan d'actions.
create table courrier_inspection (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references plan_actions(id),
  nature text not null check (nature in ('transmission', 'relance', 'complement', 'cloture')),
  document_id uuid not null unique references document(id),
  -- Rapport joint à la lettre de transmission.
  piece_jointe_id uuid unique references document(id),
  -- Lettres signées par le directeur général : transmission et clôture.
  signature_requise boolean not null,
  signee_le date,
  signee_par uuid references compte(id),
  envoye_le date,
  canal text check (canal in ('courrier', 'main_propre', 'courriel')),
  envoye_par uuid references compte(id),
  -- Accusé de réception de la lettre de transmission : le délai de réponse en part.
  recu_le date,
  recu_note_par uuid references compte(id),
  cree_le timestamptz not null default now(),
  cree_par uuid not null references compte(id),
  check (signature_requise = (nature in ('transmission', 'cloture'))),
  check (piece_jointe_id is null or nature = 'transmission'),
  check ((signee_le is null) = (signee_par is null) and (signature_requise or signee_le is null)),
  check ((envoye_le is null) = (canal is null) and (envoye_le is null) = (envoye_par is null)),
  check (envoye_le is null or not signature_requise or (signee_le is not null and envoye_le >= signee_le)),
  check ((recu_le is null) = (recu_note_par is null)),
  check (recu_le is null or (nature = 'transmission' and envoye_le is not null and recu_le >= envoye_le))
);
create unique index courrier_inspection_unique on courrier_inspection (plan_id, nature) where nature in ('transmission', 'cloture');
create index courrier_inspection_plan on courrier_inspection (plan_id, cree_le);

create table reponse_plan (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references plan_actions(id),
  -- 1 : le plan d'actions ; 2 et suivantes : les compléments.
  numero integer not null check (numero > 0),
  recue_le date not null,
  canal text not null check (canal in ('courrier', 'main_propre', 'courriel')),
  dans_le_delai boolean not null,
  saisie_le timestamptz not null default now(),
  saisie_par uuid not null references compte(id),
  evaluee_le timestamptz,
  evaluee_par uuid references compte(id),
  issue text check (issue in ('acceptee', 'complement')),
  unique (plan_id, numero),
  check ((evaluee_le is null) = (evaluee_par is null) and (evaluee_le is null) = (issue is null))
);

create table action_plan (
  id uuid primary key default gen_random_uuid(),
  reponse_id uuid not null references reponse_plan(id),
  ecart_id uuid not null references ecart_inspection(id),
  cause text not null default '' check (length(cause) <= 2000),
  -- Correction immédiate (un écart mineur peut s'en tenir là).
  correction text not null default '' check (length(correction) <= 2000),
  -- Action corrective et préventive.
  action text not null default '' check (length(action) <= 4000),
  responsable text not null default '' check (length(responsable) <= 200),
  echeance date,
  preuve text not null default '' check (length(preuve) <= 2000),
  avis text check (avis in ('validee', 'complement', 'insuffisante')),
  motif_avis text check (length(btrim(motif_avis)) between 3 and 2000),
  avis_le timestamptz,
  avis_par uuid references compte(id),
  unique (reponse_id, ecart_id),
  check (length(btrim(correction)) >= 3 or length(btrim(action)) >= 3),
  check (action = '' or (echeance is not null and length(btrim(responsable)) >= 2)),
  check ((avis is null) = (avis_le is null) and (avis is null) = (avis_par is null)),
  -- Observations exigées sauf pour une action validée.
  check (avis is not null or motif_avis is null),
  check (avis is null or avis = 'validee' or motif_avis is not null)
);
create index action_plan_ecart on action_plan (ecart_id);

-- Un plan ne s'ouvre que sur un rapport approuvé.
create function plan_actions_rapport_approuve() returns trigger language plpgsql as $$
begin
  if (select statut from rapport_inspection where id = new.rapport_id) is distinct from 'approuve' then
    raise exception 'Le plan d''actions suit un rapport approuvé.';
  end if;
  return new;
end $$;
create trigger plan_actions_rapport_approuve before insert on plan_actions
  for each row execute function plan_actions_rapport_approuve();

create function plan_actions_immuable() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Un plan d''actions ne s''efface pas.'; end if;
  if (new.rapport_id, new.cree_le, new.cree_par) is distinct from (old.rapport_id, old.cree_le, old.cree_par) then
    raise exception 'Le rattachement d''un plan d''actions ne change pas.';
  end if;
  if old.statut = 'cloture' then raise exception 'Une inspection close ne change plus.'; end if;
  if old.prolongation_jours is not null
     and (new.prolongation_jours, new.prolongation_motif, new.prolonge_le, new.prolonge_par)
         is distinct from (old.prolongation_jours, old.prolongation_motif, old.prolonge_le, old.prolonge_par) then
    raise exception 'Le délai supplémentaire est déjà accordé : il ne s''accorde qu''une fois.';
  end if;
  if old.motif_sans_plan is not null and new.motif_sans_plan is distinct from old.motif_sans_plan then
    raise exception 'Le motif d''une clôture sans plan accepté ne change pas.';
  end if;
  if new.relances < old.relances then raise exception 'Le nombre de relances ne diminue pas.'; end if;
  return new;
end $$;
create trigger plan_actions_immuable before update or delete on plan_actions
  for each row execute function plan_actions_immuable();

-- Une lettre : sa signature, son envoi et sa réception s'inscrivent chacun une fois.
create function courrier_inspection_immuable() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Une lettre ne s''efface pas.'; end if;
  if (new.plan_id, new.nature, new.document_id, new.piece_jointe_id, new.signature_requise, new.cree_le, new.cree_par)
     is distinct from (old.plan_id, old.nature, old.document_id, old.piece_jointe_id, old.signature_requise, old.cree_le, old.cree_par) then
    raise exception 'Une lettre produite ne change pas.';
  end if;
  if old.signee_le is not null and (new.signee_le, new.signee_par) is distinct from (old.signee_le, old.signee_par) then
    raise exception 'La signature de la lettre est déjà inscrite.';
  end if;
  if old.envoye_le is not null and (new.envoye_le, new.canal, new.envoye_par) is distinct from (old.envoye_le, old.canal, old.envoye_par) then
    raise exception 'L''envoi de la lettre est déjà inscrit.';
  end if;
  if old.recu_le is not null and (new.recu_le, new.recu_note_par) is distinct from (old.recu_le, old.recu_note_par) then
    raise exception 'La réception de la lettre est déjà inscrite.';
  end if;
  return new;
end $$;
create trigger courrier_inspection_immuable before update or delete on courrier_inspection
  for each row execute function courrier_inspection_immuable();

-- Une réponse reçue ne change plus ; seule l'issue de son évaluation s'inscrit, une fois.
create function reponse_plan_immuable() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Une réponse de l''établissement ne s''efface pas.'; end if;
  if (new.plan_id, new.numero, new.recue_le, new.canal, new.dans_le_delai, new.saisie_le, new.saisie_par)
     is distinct from (old.plan_id, old.numero, old.recue_le, old.canal, old.dans_le_delai, old.saisie_le, old.saisie_par) then
    raise exception 'Une réponse reçue ne se modifie pas.';
  end if;
  if old.evaluee_le is not null and (new.evaluee_le, new.evaluee_par, new.issue) is distinct from (old.evaluee_le, old.evaluee_par, old.issue) then
    raise exception 'L''évaluation de cette réponse est terminée.';
  end if;
  return new;
end $$;
create trigger reponse_plan_immuable before update or delete on reponse_plan
  for each row execute function reponse_plan_immuable();

-- Une action proposée ne change pas ; son avis change tant que la réponse n'est pas évaluée.
-- L'écart est celui du rapport du plan.
create function action_plan_controle() returns trigger language plpgsql as $$
declare
  evaluee timestamptz;
begin
  if tg_op = 'DELETE' then raise exception 'Une action proposée ne s''efface pas.'; end if;
  if tg_op = 'INSERT' then
    if not exists (select 1 from reponse_plan r join plan_actions p on p.id = r.plan_id
                   join ecart_inspection e on e.rapport_id = p.rapport_id
                   where r.id = new.reponse_id and e.id = new.ecart_id) then
      raise exception 'Cet écart n''est pas au rapport de ce plan d''actions.';
    end if;
    if (select evaluee_le from reponse_plan where id = new.reponse_id) is not null then
      raise exception 'L''évaluation de cette réponse est terminée.';
    end if;
    return new;
  end if;
  if (new.reponse_id, new.ecart_id, new.cause, new.correction, new.action, new.responsable, new.echeance, new.preuve)
     is distinct from (old.reponse_id, old.ecart_id, old.cause, old.correction, old.action, old.responsable, old.echeance, old.preuve) then
    raise exception 'Une action proposée par l''établissement ne se modifie pas.';
  end if;
  select evaluee_le into evaluee from reponse_plan where id = old.reponse_id;
  if evaluee is not null then raise exception 'L''évaluation de cette réponse est terminée : son avis ne change plus.'; end if;
  return new;
end $$;
create trigger action_plan_controle before insert or update or delete on action_plan
  for each row execute function action_plan_controle();

create function suites_sans_troncature() returns trigger language plpgsql as $$
begin
  raise exception 'Les suites d''une inspection ne s''effacent pas.';
end $$;

do $$
declare t text;
begin
  foreach t in array array['plan_actions', 'courrier_inspection', 'reponse_plan', 'action_plan'] loop
    execute format('create trigger %I before truncate on %I for each statement execute function suites_sans_troncature()', t || '_sans_troncature', t);
    execute format('alter table %I enable row level security', t);
  end loop;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on plan_actions, courrier_inspection, reponse_plan, action_plan from anon, authenticated';
  end if;
end $$;
