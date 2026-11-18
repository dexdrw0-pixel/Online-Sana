-- 003_drop_chat_tables.sql
--
-- Removes the assistant-chat tables that came from the original schema.
-- Nothing in src/ reads or writes them (no screen, no cloudApi endpoint), so
-- they only widen the attack surface and clutter the tenant RLS loop.
--
-- Run after 001_init.sql and 002_accounts.sql in the Supabase SQL Editor.
-- This is irreversible: any rows in these tables are deleted with them.
--
-- End state is the same whether or not a fresh install runs this file, because
-- 001/002 still create the tables and this migration drops them afterwards.

drop table if exists public.chat_messages cascade;
drop table if exists public.conversations cascade;

-- Trigger function that only existed to maintain conversations.updated_at.
drop function if exists public.update_conversation_timestamp() cascade;

-- Verify: both queries must return 0 rows.
--
--   select table_name
--     from information_schema.tables
--    where table_schema = 'public'
--      and table_name in ('conversations', 'chat_messages');
--
--   select proname
--     from pg_proc p
--     join pg_namespace n on n.oid = p.pronamespace
--    where n.nspname = 'public'
--      and p.proname = 'update_conversation_timestamp';
