/* ============================================================
   Barangay Sta. Lucia — Supabase connection settings
   ------------------------------------------------------------
   Paste the Project URL and the public "anon" key from your
   Supabase dashboard here (Project Settings → API).

   The anon key is designed to be public. NEVER put the
   service_role key in this file or anywhere in the browser.

   When these values are filled in, the site automatically
   switches from the browser-local demo database to the shared
   Supabase database. Leave them empty to keep the original
   local-only behaviour.

   Also run supabase/schema.sql in the Supabase SQL Editor once.
   ============================================================ */
(function (global) {
  "use strict";

  global.BSL_SUPABASE = {
    url: "https://hpavgffzedadbwvgthuy.supabase.co",
    anonKey: "sb_publishable_Q0Tz4yP_wXnylRyxMw62Kw_PJgzMhv8",

    // Optional: shows a small "Live" indicator in the admin panel.
    // Set to false if you prefer no connection status text.
    showConnectionStatus: true
  };
})(window);
