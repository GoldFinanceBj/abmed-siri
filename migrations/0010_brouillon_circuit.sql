-- 0010 — Paramétrage des circuits : un seul brouillon à la fois par circuit.
-- Le brouillon se modifie librement (trigger de 0003) ; publié, il ne change
-- plus et remplace la version en vigueur. Les dossiers en cours gardent la
-- version sous laquelle ils ont été ouverts.

create unique index circuit_version_brouillon on circuit_version (circuit_id) where statut = 'brouillon';
