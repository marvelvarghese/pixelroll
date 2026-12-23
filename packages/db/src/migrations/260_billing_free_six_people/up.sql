-- 260_billing_free_six_people: the Free plan lets in six people, not five
--
-- What a plan grants is copied into billing_entitlements when a workspace gets
-- the plan, and that row is what is asked. So a workspace that exists already
-- stays at five unless its row is changed too.
--
-- Only rows that came from the Free plan and still say five: an override,
-- another plan and any other number stay as they are. Running it again changes
-- nothing.

UPDATE billing_entitlements
SET limit_value = 6, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE entitlement_key = 'limit.members'
  AND value_type = 'quantity'
  AND source = 'plan'
  AND limit_value = 5
  AND subscription_id IN (
    SELECT s.id
    FROM billing_subscriptions s
    INNER JOIN billing_plans p ON p.id = s.plan_id
    WHERE p.code = 'free' AND s.org_id = billing_entitlements.org_id
  );
