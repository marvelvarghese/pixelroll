-- 301_identity_login_tries: how often a sign-in code was tried.
--
-- Context: identity
--
-- A code has six digits, so it must not be tried without end: five tries for a
-- code, and thirty wrong ones in an hour for one person over all their codes. The count is
-- taken in the statement that uses the code (packages/db/src/identity/repository.ts),
-- so tries at the same moment are all counted.

ALTER TABLE identity_login_challenges ADD COLUMN tries INTEGER NOT NULL DEFAULT 0;
