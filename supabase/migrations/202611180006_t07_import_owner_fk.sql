begin;
alter table public.migration_imports add constraint migration_imports_id_owner unique(id,learner_id);
alter table public.migration_import_items add constraint migration_items_import_owner
 foreign key(import_id,learner_id) references public.migration_imports(id,learner_id);
commit;
