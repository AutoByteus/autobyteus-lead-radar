-- 1.2.0 (autobyteus-789): the search keeps the user's sentence as its request (a 1.1.0 target is a valid request), and
-- chat work: set while the agent works from a chat message, cleared when that work ends.
ALTER TABLE searches RENAME COLUMN target TO request;
ALTER TABLE searches ADD COLUMN chat_work_since TEXT;
