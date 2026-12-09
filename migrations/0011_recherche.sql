-- 0011 — Recherche sans accents ni casse : « evaluateur » trouve « Évaluateur »,
-- « societe » trouve « SOCIÉTÉ ». Extension libre de PostgreSQL (contrib),
-- présente sur Supabase comme sur un PostgreSQL installé dans le pays.
-- unaccent() n'est pas déclarée immuable : on l'enveloppe, dictionnaire
-- nommé en entier pour ne dépendre d'aucun search_path.

create extension if not exists unaccent with schema public;

create function sans_accent(t text) returns text
  language sql immutable parallel safe strict
  as $$ select lower(public.unaccent('public.unaccent'::regdictionary, t)) $$;

-- Vrai si le texte contient le motif (motif LIKE déjà échappé, % compris).
create function contient(t text, motif text) returns boolean
  language sql immutable parallel safe
  as $$ select sans_accent(t) like sans_accent(motif) $$;
