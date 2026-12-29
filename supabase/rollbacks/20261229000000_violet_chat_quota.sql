-- Rollback for 20261229000000_violet_chat_quota.sql
drop function if exists public.violet_take_quota();
drop table if exists public.violet_chat_usage;
