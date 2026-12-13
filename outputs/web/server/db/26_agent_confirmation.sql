-- Replay the exact proposed action on a short reply in the same chat.
alter table agent_proposals add column if not exists pending jsonb;
