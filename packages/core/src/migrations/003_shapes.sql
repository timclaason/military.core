-- Leaves the coordinates of drawn shapes out of the search index.
alter table objects drop column search;
alter table objects add column search tsvector generated always as (
  to_tsvector('simple'::regconfig, title)
  || jsonb_to_tsvector('simple'::regconfig, data - 'shape', '["string", "numeric"]')
  || to_tsvector('simple'::regconfig, body)
) stored;
create index objects_search on objects using gin (search);
