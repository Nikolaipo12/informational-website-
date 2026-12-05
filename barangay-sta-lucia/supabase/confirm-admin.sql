-- ============================================================
-- Confirm the administrator account created before
-- "Confirm email" was turned off.
-- Run this once in the Supabase SQL Editor.
-- ============================================================

update auth.users
set email_confirmed_at = now()
where lower(email) = 'nikkolai@gmail.com'
  and email_confirmed_at is null;

-- Show the result
select email, email_confirmed_at, created_at
from auth.users
where lower(email) = 'nikkolai@gmail.com';
