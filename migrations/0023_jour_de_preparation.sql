-- 0023 — Jour de préparation des lettres, décisions et ordres de mission.
--
-- La signature d'un document ne peut pas précéder sa préparation. La règle
-- comparait la date de signature (un jour du métier) à l'horodatage système
-- de la ligne (cree_le), lu dans le fuseau du pays : deux horloges pour une
-- même règle. Le jour de préparation est désormais inscrit avec le document,
-- comme les autres jours du métier (une date, pas un horodatage) ; cree_le
-- reste l'horodatage système. Inscrit à la préparation, il ne change plus.
--
-- Reprise : le jour de cree_le en heure d'Afrique de l'Ouest (UTC+1, sans
-- heure d'été : Bénin comme Gabon).

alter table courrier_inspection add column prepare_le date;
alter table decision_inspection add column prepare_le date;
alter table ordre_mission add column prepare_le date;

update courrier_inspection set prepare_le = (cree_le at time zone 'Africa/Porto-Novo')::date;
update decision_inspection set prepare_le = (cree_le at time zone 'Africa/Porto-Novo')::date;
update ordre_mission set prepare_le = (cree_le at time zone 'Africa/Porto-Novo')::date;

alter table courrier_inspection alter column prepare_le set not null;
alter table decision_inspection alter column prepare_le set not null;
alter table ordre_mission alter column prepare_le set not null;

alter table courrier_inspection add constraint courrier_signe_apres_preparation check (signee_le is null or signee_le >= prepare_le);
alter table decision_inspection add constraint decision_signee_apres_preparation check (signee_le is null or signee_le >= prepare_le);
alter table ordre_mission add constraint ordre_signe_apres_preparation check (signe_le is null or signe_le >= prepare_le);

-- Le jour de préparation fait partie de ce qui ne change plus.
create or replace function courrier_inspection_immuable() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Une lettre ne s''efface pas.'; end if;
  if (new.plan_id, new.nature, new.document_id, new.piece_jointe_id, new.signature_requise, new.cree_le, new.cree_par, new.prepare_le)
     is distinct from (old.plan_id, old.nature, old.document_id, old.piece_jointe_id, old.signature_requise, old.cree_le, old.cree_par, old.prepare_le) then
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

create or replace function decision_inspection_controle() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Une décision ne s''efface pas.'; end if;
  if tg_op = 'INSERT' then
    if (select statut from plan_actions where rapport_id = new.rapport_id) is distinct from 'cloture' then
      raise exception 'La décision suit une inspection close.';
    end if;
    if new.statut not in ('preparee', 'decidee') then
      raise exception 'Une décision naît préparée (ou décidée, pour un suivi ou un classement).';
    end if;
    return new;
  end if;
  if (new.rapport_id, new.nature, new.conclusion, new.motivation, new.perimetre, new.document_id, new.suivi_le, new.cree_le, new.cree_par, new.prepare_le)
     is distinct from (old.rapport_id, old.nature, old.conclusion, old.motivation, old.perimetre, old.document_id, old.suivi_le, old.cree_le, old.cree_par, old.prepare_le) then
    raise exception 'Une décision préparée ne se modifie pas : la retirer et en préparer une autre.';
  end if;
  if new.statut is distinct from old.statut
     and not ((old.statut, new.statut) in (('preparee', 'signee'), ('preparee', 'retiree'), ('signee', 'notifiee'))) then
    raise exception 'Cette décision ne peut pas passer de « % » à « % ».', old.statut, new.statut;
  end if;
  if old.signee_le is not null and (new.signee_le, new.signee_par, new.valide_du, new.valide_au) is distinct from (old.signee_le, old.signee_par, old.valide_du, old.valide_au) then
    raise exception 'La signature de la décision est déjà inscrite.';
  end if;
  if old.notifiee_le is not null and (new.notifiee_le, new.canal, new.notifiee_par) is distinct from (old.notifiee_le, old.canal, old.notifiee_par) then
    raise exception 'La notification de la décision est déjà inscrite.';
  end if;
  if old.retiree_le is not null and (new.retiree_le, new.retiree_par, new.motif_retrait) is distinct from (old.retiree_le, old.retiree_par, old.motif_retrait) then
    raise exception 'Le retrait de la décision est déjà inscrit.';
  end if;
  return new;
end $$;

create or replace function ordre_mission_controle() returns trigger language plpgsql as $$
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
  if (new.mission_id, new.document_id, new.cree_le, new.cree_par, new.prepare_le) is distinct from (old.mission_id, old.document_id, old.cree_le, old.cree_par, old.prepare_le) then
    raise exception 'Un ordre de mission préparé ne se modifie pas : le retirer et en générer un autre.';
  end if;
  if new.statut is distinct from old.statut and not ((old.statut, new.statut) in (('prepare', 'signe'), ('prepare', 'retire'))) then
    raise exception 'Cet ordre de mission ne peut pas passer de « % » à « % ».', old.statut, new.statut;
  end if;
  if old.statut <> 'prepare' and (new.signe_le, new.signe_par, new.retire_le, new.retire_par, new.motif_retrait)
     is distinct from (old.signe_le, old.signe_par, old.retire_le, old.retire_par, old.motif_retrait) then
    raise exception 'La signature ou le retrait de l''ordre de mission est déjà inscrit.';
  end if;
  return new;
end $$;
