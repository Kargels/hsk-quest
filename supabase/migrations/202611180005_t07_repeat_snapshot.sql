-- A second explicit import of the same snapshot may have a fresh local import ID.
-- Deduplication is by native attempt identity and exact content, not by deleting history.
begin;
alter table public.migration_imports drop constraint migration_imports_learner_id_source_device_id_source_hash_key;
create index migration_imports_source_lookup on public.migration_imports(learner_id,source_device_id,source_hash);
commit;
