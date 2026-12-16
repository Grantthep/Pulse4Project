-- Every table in `public` must have RLS enabled and forced, and users must not hold
-- INSERT/DELETE/TRUNCATE on any of them. This test also guards tables added in later phases.
begin;
select plan(4);

select is(
  (select coalesce(array_agg(c.relname::text order by c.relname), '{}')
   from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity),
  '{}'::text[],
  'every public table has RLS enabled'
);

select is(
  (select coalesce(array_agg(c.relname::text order by c.relname), '{}')
   from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relforcerowsecurity),
  '{}'::text[],
  'every public table has RLS forced'
);

select is(
  (select coalesce(array_agg(distinct table_name::text || ':' || privilege_type order by table_name::text || ':' || privilege_type), '{}')
   from information_schema.role_table_grants
   where table_schema = 'public' and grantee in ('anon', 'authenticated')
     and privilege_type in ('INSERT', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')),
  '{}'::text[],
  'anon and authenticated cannot insert, delete or truncate public tables'
);

select is(
  (select coalesce(array_agg(distinct table_name::text || '.' || column_name::text order by table_name::text || '.' || column_name::text), '{}')
   from information_schema.column_privileges
   where table_schema = 'public' and grantee in ('anon', 'authenticated') and privilege_type = 'UPDATE'),
  array['profiles.display_name', 'profiles.time_zone']::text[],
  'only profile display_name and time_zone are user-updatable'
);

select * from finish();
rollback;
