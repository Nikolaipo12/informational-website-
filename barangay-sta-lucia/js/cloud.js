/* ============================================================
   Barangay Sta. Lucia — Supabase cloud adapter
   ------------------------------------------------------------
   Loaded after js/db.js. When js/supabase-config.js contains a
   valid Project URL and anon key, this file replaces the local
   data functions with Supabase-backed versions.

   If the configuration is empty, this file does nothing and the
   original browser-local database continues to work unchanged.
   ============================================================ */
(function (global) {
  "use strict";

  var BSL = global.BSL;
  var config = global.BSL_SUPABASE;

  if (!BSL) return;

  var configured =
    config &&
    typeof config.url === "string" &&
    /^https:\/\/.+\.supabase\.co\/?$/.test(config.url.trim()) &&
    typeof config.anonKey === "string" &&
    config.anonKey.trim().length > 40 &&
    global.supabase &&
    typeof global.supabase.createClient === "function";

  if (!configured) {
    if (!BSL.ready) BSL.ready = Promise.resolve();
    BSL.isCloud = false;
    return;
  }

  var PROFILE_CACHE_KEY = "bsl.cloud.profile.v1";
  var REMEMBER_KEY = "bsl.cloud.remember.v1";
  var LOGIN_AT_KEY = "bsl.cloud.login-at.v1";
  var MUTE_KEY = "bsl.notify.muted.v1";
  var DISMISSED_READ_AT = "1970-01-01T00:00:00.000Z";
  var SHORT_SESSION_MS = 12 * 60 * 60 * 1000;
  var REQUEST_STATUSES = BSL.REQUEST_STATUSES;
  var CONCERN_STATUSES = BSL.CONCERN_STATUSES;
  var ANNOUNCEMENT_CATEGORIES = BSL.ANNOUNCEMENT_CATEGORIES;

  var client = global.supabase.createClient(config.url.trim(), config.anonKey.trim(), {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false
    },
    realtime: {
      params: { eventsPerSecond: 10 }
    }
  });

  var currentProfile = readCachedProfile();
  var currentAuthUserId = currentProfile ? currentProfile.authUserId || null : null;
  var cloudError = "";
  var readyDone = false;
  var readyResolve;
  var readyPromise = new Promise(function (resolve) {
    readyResolve = resolve;
  });
  var authListeners = [];
  var channels = {};

  BSL.isCloud = true;
  BSL.ready = readyPromise;
  BSL.client = client;
  BSL.getCloudError = function () {
    return cloudError;
  };

  function readCachedProfile() {
    try {
      var raw = global.localStorage.getItem(PROFILE_CACHE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !parsed.id) return null;
      return parsed;
    } catch (error) {
      return null;
    }
  }

  function writeCachedProfile(profile) {
    try {
      if (profile) {
        global.localStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify(profile));
      } else {
        global.localStorage.removeItem(PROFILE_CACHE_KEY);
      }
    } catch (error) {
      /* Storage can be blocked; the in-memory session still works. */
    }
  }

  function finishReady() {
    if (readyDone) return;
    readyDone = true;
    readyResolve();
  }

  function notifyAuthChange() {
    authListeners.slice().forEach(function (listener) {
      try {
        listener(currentProfile);
      } catch (error) {
        /* A listener must not break auth state updates. */
      }
    });
    try {
      global.dispatchEvent(new Event("bsl:auth"));
    } catch (error) {
      /* Older browser without Event constructor. */
    }
  }

  function setCurrentProfile(profile) {
    currentProfile = profile || null;
    currentAuthUserId = profile ? profile.authUserId || null : null;
    writeCachedProfile(currentProfile);
    notifyAuthChange();
  }

  function publicProfile(row) {
    if (!row) return null;
    return {
      id: row.id,
      authUserId: row.auth_user_id || null,
      firstName: row.first_name || "",
      lastName: row.last_name || "",
      fullName: ((row.first_name || "") + " " + (row.last_name || "")).trim(),
      email: row.email || "",
      phone: row.phone || "",
      address: row.address || "",
      role: row.role === "admin" ? "admin" : "resident",
      createdAt: row.created_at || new Date().toISOString()
    };
  }

  function errorMessage(error, fallback) {
    var raw =
      (error && (error.message || error.error_description || error.msg)) ||
      (typeof error === "string" ? error : "") ||
      "";

    if (/Invalid login credentials/i.test(raw)) {
      return "Incorrect email or password.";
    }
    if (/Email not confirmed/i.test(raw)) {
      return "Please confirm your email address before logging in. Check your inbox for the confirmation link.";
    }
    if (/User already registered/i.test(raw)) {
      return "An account with this email already exists. Try logging in instead.";
    }
    if (/duplicate key value violates unique constraint/i.test(raw)) {
      if (/profiles_email|email/i.test(raw)) {
        return "An account with this email already exists. Try logging in instead.";
      }
      return "A record with the same reference already exists. Please try again.";
    }
    if (/row-level security|permission denied/i.test(raw)) {
      return "You do not have permission to perform this action.";
    }
    if (/JWT expired|invalid JWT|refresh token/i.test(raw)) {
      return "Your session has expired. Please log in again.";
    }
    if (/Failed to fetch|NetworkError|Load failed|fetch failed/i.test(raw)) {
      return "Cannot reach the centralized database. Check your internet connection and the Supabase settings in js/supabase-config.js.";
    }
    return raw || fallback || "The request could not be completed.";
  }

  function reject(error, fallback) {
    return Promise.reject(new Error(errorMessage(error, fallback)));
  }

  function normaliseEmail(value) {
    return String(value == null ? "" : value).trim().toLowerCase();
  }

  function isEmail(value) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value);
  }

  function cleanLine(value, maxLength, label) {
    var text = String(value == null ? "" : value)
      .replace(/\s+/g, " ")
      .trim();

    if (!text) throw new Error(label + " is required.");
    if (text.length > maxLength) {
      throw new Error(label + " must be " + maxLength + " characters or fewer.");
    }
    return text;
  }

  function cleanMessage(value, maxLength, label) {
    var text = String(value == null ? "" : value).trim();

    if (!text) throw new Error(label + " is required.");
    if (text.length > maxLength) {
      throw new Error(label + " must be " + maxLength + " characters or fewer.");
    }
    return text;
  }

  function validatePassword(password) {
    var value = String(password || "");
    if (value.length < 8) {
      throw new Error("Password must be at least 8 characters long.");
    }
    if (!/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) {
      throw new Error("Password must include at least one letter and one number.");
    }
  }

  function requireProfile() {
    if (!currentProfile) {
      throw new Error("Please log in again before continuing.");
    }
    return currentProfile;
  }

  function requireAdmin() {
    var profile = requireProfile();
    if (profile.role !== "admin") {
      throw new Error("Administrator access is required for this action.");
    }
    return profile;
  }

  function mapRequest(row, resident) {
    if (!row) return null;
    var person = resident || row.resident || row.profiles || null;
    return {
      id: row.id,
      referenceNo: row.reference_no,
      userId: row.user_id,
      residentName: person
        ? ((person.first_name || "") + " " + (person.last_name || "")).trim()
        : row.resident_name || "Unknown resident",
      residentEmail: person ? person.email || "" : row.resident_email || "",
      type: row.type,
      purpose: row.purpose,
      contactNumber: row.contact_number || "",
      address: row.address || "",
      status: row.status,
      adminResponse: row.admin_response || "",
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  function mapConcern(row, resident) {
    if (!row) return null;
    var person = resident || row.resident || row.profiles || null;
    return {
      id: row.id,
      referenceNo: row.reference_no,
      userId: row.user_id,
      residentName: person
        ? ((person.first_name || "") + " " + (person.last_name || "")).trim()
        : row.resident_name || "Unknown resident",
      residentEmail: person ? person.email || "" : row.resident_email || "",
      name: row.name,
      contact: row.contact || "",
      category: row.category,
      subject: row.subject,
      message: row.message,
      status: row.status,
      response: row.response || "",
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  function mapAnnouncement(row) {
    return {
      id: row.id,
      title: row.title,
      category: row.category,
      body: row.body,
      publishedAt: row.published_at,
      authorId: row.author_id,
      authorName: row.author_name || "Barangay Office",
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  function mapNotification(row) {
    return {
      id: row.id,
      audience: row.audience,
      recipientId: row.recipient_id,
      type: row.type,
      title: row.title,
      body: row.body,
      recordType: row.record_type,
      recordId: row.record_id,
      createdAt: row.created_at
    };
  }

  function mapActivity(row) {
    return {
      id: row.id,
      actorId: row.actor_id,
      actorName: row.actor_name || "System",
      action: row.action,
      entityType: row.entity_type,
      entityId: row.entity_id,
      description: row.description,
      createdAt: row.created_at
    };
  }

  function loadProfileForAuthUser(authUserId) {
    return client
      .from("profiles")
      .select("*")
      .eq("auth_user_id", authUserId)
      .maybeSingle()
      .then(function (result) {
        if (result.error) throw result.error;
        if (result.data) return publicProfile(result.data);

        return client.rpc("ensure_my_profile").then(function (repair) {
          if (repair.error) throw repair.error;
          var row = Array.isArray(repair.data) ? repair.data[0] : repair.data;
          if (!row) throw new Error("Your resident profile could not be loaded.");
          return publicProfile(row);
        });
      });
  }

  function rememberSession(remember) {
    try {
      global.localStorage.setItem(REMEMBER_KEY, remember ? "1" : "0");
      global.localStorage.setItem(LOGIN_AT_KEY, String(Date.now()));
    } catch (error) {
      /* ignore */
    }
  }

  function shortSessionExpired() {
    try {
      if (global.localStorage.getItem(REMEMBER_KEY) !== "0") return false;
      var started = Number(global.localStorage.getItem(LOGIN_AT_KEY) || 0);
      return started > 0 && Date.now() - started > SHORT_SESSION_MS;
    } catch (error) {
      return false;
    }
  }

  function clearSessionMarkers() {
    try {
      global.localStorage.removeItem(REMEMBER_KEY);
      global.localStorage.removeItem(LOGIN_AT_KEY);
    } catch (error) {
      /* ignore */
    }
  }

  function finishSignedOut() {
    unsubscribeAll();
    setCurrentProfile(null);
    clearSessionMarkers();
  }

  function initialise() {
    client.auth
      .getSession()
      .then(function (result) {
        if (result.error) throw result.error;
        var session = result.data ? result.data.session : null;

        if (!session) {
          finishSignedOut();
          finishReady();
          return null;
        }

        if (shortSessionExpired()) {
          return client.auth.signOut().then(function () {
            finishSignedOut();
            finishReady();
          });
        }

        return loadProfileForAuthUser(session.user.id)
          .then(function (profile) {
            setCurrentProfile(profile);
            finishReady();
          })
          .catch(function (error) {
            cloudError = errorMessage(error, "Your resident profile could not be loaded.");
            if (!currentProfile || currentProfile.authUserId !== session.user.id) {
              setCurrentProfile(null);
            }
            finishReady();
          });
      })
      .catch(function (error) {
        cloudError = errorMessage(error, "The centralized database could not be reached.");
        if (!currentProfile) setCurrentProfile(null);
        finishReady();
      });
  }

  client.auth.onAuthStateChange(function (event, session) {
    global.setTimeout(function () {
      if (event === "SIGNED_OUT" || !session) {
        finishSignedOut();
        return;
      }
      if (
        event === "SIGNED_IN" ||
        event === "TOKEN_REFRESHED" ||
        event === "USER_UPDATED"
      ) {
        loadProfileForAuthUser(session.user.id)
          .then(function (profile) {
            setCurrentProfile(profile);
          })
          .catch(function (error) {
            cloudError = errorMessage(error, "Your resident profile could not be loaded.");
          });
      }
    }, 0);
  });

  /* ---------- Authentication ---------- */

  function registerUser(input) {
    var firstName;
    var lastName;
    var email;
    var phone;
    var address;
    var password;

    try {
      firstName = cleanLine(input.firstName, 60, "First name");
      lastName = cleanLine(input.lastName, 60, "Last name");
      email = normaliseEmail(input.email);
      phone = cleanLine(input.phone, 40, "Mobile number");
      address = cleanLine(input.address, 200, "Address");
      password = String(input.password || "");

      if (!isEmail(email)) {
        throw new Error("Enter a valid email address, for example maria@example.com.");
      }
      if (phone.replace(/\D/g, "").length < 7) {
        throw new Error("Enter a valid mobile or contact number.");
      }
      validatePassword(password);
    } catch (error) {
      return Promise.reject(error);
    }

    return client.auth
      .signUp({
        email: email,
        password: password,
        options: {
          data: {
            first_name: firstName,
            last_name: lastName,
            phone: phone,
            address: address
          }
        }
      })
      .then(function (result) {
        if (result.error) throw result.error;
        if (!result.data.session || !result.data.user) {
          throw new Error(
            "Your account was created, but email confirmation is enabled. Confirm your email address, then log in. An administrator can turn off email confirmation in Supabase Authentication settings."
          );
        }

        return loadProfileForAuthUser(result.data.user.id).then(function (profile) {
          setCurrentProfile(profile);
          rememberSession(true);
          return profile;
        });
      })
      .catch(function (error) {
        return reject(error, "Your account could not be created.");
      });
  }

  function loginUser(emailInput, password, remember) {
    var email = normaliseEmail(emailInput);

    if (!isEmail(email)) {
      return Promise.reject(new Error("Enter a valid email address."));
    }
    if (!password) {
      return Promise.reject(new Error("Enter your password."));
    }

    return client.auth
      .signInWithPassword({ email: email, password: password })
      .then(function (result) {
        if (result.error) throw result.error;
        if (!result.data.session || !result.data.user) {
          throw new Error("Login did not create a session. Please try again.");
        }

        return loadProfileForAuthUser(result.data.user.id).then(function (profile) {
          setCurrentProfile(profile);
          rememberSession(!!remember);
          return profile;
        });
      })
      .catch(function (error) {
        return reject(error, "Login failed. Please try again.");
      });
  }

  function logout() {
    return client.auth
      .signOut()
      .catch(function () {
        /* Clear the local session even if the network call fails. */
      })
      .then(function () {
        finishSignedOut();
        return true;
      });
  }

  function refreshCurrentUser() {
    return client.auth.getSession().then(function (result) {
      var session = result.data ? result.data.session : null;
      if (!session) {
        finishSignedOut();
        return null;
      }
      return loadProfileForAuthUser(session.user.id).then(function (profile) {
        setCurrentProfile(profile);
        return profile;
      });
    });
  }

  /* ---------- Service requests ---------- */

  function createRequest(userId, input) {
    var profile;
    var type;
    var purpose;
    var contactNumber;
    var address;

    try {
      profile = requireProfile();
      type = cleanLine(input.type, 80, "Type of request");
      purpose = cleanMessage(input.purpose, 1000, "Purpose");
      contactNumber = cleanLine(input.contactNumber || profile.phone, 40, "Contact number");
      address = cleanLine(input.address || profile.address, 200, "Address");
    } catch (error) {
      return Promise.reject(error);
    }

    return client
      .from("service_requests")
      .insert({
        user_id: profile.id,
        type: type,
        purpose: purpose,
        contact_number: contactNumber,
        address: address
      })
      .select("*")
      .single()
      .then(function (result) {
        if (result.error) throw result.error;
        return mapRequest(result.data);
      })
      .catch(function (error) {
        return reject(error, "Your service request could not be saved.");
      });
  }

  function createConcern(userId, input) {
    var profile;
    var name;
    var contact;
    var category;
    var subject;
    var message;

    try {
      profile = requireProfile();
      name = cleanLine(input.name || profile.fullName, 120, "Name");
      contact = cleanLine(input.contact || profile.phone, 80, "Contact information");
      category = cleanLine(input.category, 60, "Type of concern");
      subject = cleanLine(input.subject, 120, "Subject");
      message = cleanMessage(input.message, 2000, "Message");
    } catch (error) {
      return Promise.reject(error);
    }

    return client
      .from("concerns")
      .insert({
        user_id: profile.id,
        name: name,
        contact: contact,
        category: category,
        subject: subject,
        message: message
      })
      .select("*")
      .single()
      .then(function (result) {
        if (result.error) throw result.error;
        return mapConcern(result.data);
      })
      .catch(function (error) {
        return reject(error, "Your concern could not be saved.");
      });
  }

  function listRequests(userId) {
    var profile;
    try {
      profile = requireProfile();
    } catch (error) {
      return Promise.reject(error);
    }

    return client
      .from("service_requests")
      .select("*")
      .eq("user_id", profile.id)
      .order("created_at", { ascending: false })
      .then(function (result) {
        if (result.error) throw result.error;
        return (result.data || []).map(function (row) {
          return mapRequest(row);
        });
      })
      .catch(function (error) {
        return reject(error, "Your service requests could not be loaded.");
      });
  }

  function listConcerns(userId) {
    var profile;
    try {
      profile = requireProfile();
    } catch (error) {
      return Promise.reject(error);
    }

    return client
      .from("concerns")
      .select("*")
      .eq("user_id", profile.id)
      .order("created_at", { ascending: false })
      .then(function (result) {
        if (result.error) throw result.error;
        return (result.data || []).map(function (row) {
          return mapConcern(row);
        });
      })
      .catch(function (error) {
        return reject(error, "Your concerns could not be loaded.");
      });
  }

  function cancelRequest(userId, requestId) {
    var profile;
    try {
      profile = requireProfile();
    } catch (error) {
      return Promise.reject(error);
    }

    return client
      .from("service_requests")
      .select("*")
      .eq("id", requestId)
      .eq("user_id", profile.id)
      .maybeSingle()
      .then(function (result) {
        if (result.error) throw result.error;
        if (!result.data) throw new Error("That request could not be found.");
        if (result.data.status !== "Pending") {
          throw new Error(
            "Only requests that are still pending can be cancelled. Please contact the barangay hall."
          );
        }
        return client
          .from("service_requests")
          .delete()
          .eq("id", requestId)
          .eq("user_id", profile.id)
          .select("*")
          .maybeSingle();
      })
      .then(function (result) {
        if (!result || result.error) throw result ? result.error : new Error("Delete failed.");
        if (!result.data) throw new Error("That request could not be cancelled.");
        return mapRequest(result.data);
      })
      .catch(function (error) {
        return reject(error, "The request could not be cancelled.");
      });
  }

  function cancelConcern(userId, concernId) {
    var profile;
    try {
      profile = requireProfile();
    } catch (error) {
      return Promise.reject(error);
    }

    return client
      .from("concerns")
      .select("*")
      .eq("id", concernId)
      .eq("user_id", profile.id)
      .maybeSingle()
      .then(function (result) {
        if (result.error) throw result.error;
        if (!result.data) throw new Error("That concern could not be found.");
        if (result.data.status !== "Open") {
          throw new Error(
            "Only concerns that are still open can be cancelled. Please contact the barangay hall."
          );
        }
        return client
          .from("concerns")
          .delete()
          .eq("id", concernId)
          .eq("user_id", profile.id)
          .select("*")
          .maybeSingle();
      })
      .then(function (result) {
        if (!result || result.error) throw result ? result.error : new Error("Delete failed.");
        if (!result.data) throw new Error("That concern could not be cancelled.");
        return mapConcern(result.data);
      })
      .catch(function (error) {
        return reject(error, "The concern could not be cancelled.");
      });
  }

  /* ---------- Administrator data ---------- */

  function hasAdmin() {
    return client
      .from("profiles")
      .select("id", { count: "exact", head: true })
      .eq("role", "admin")
      .then(function (result) {
        if (result.error) throw result.error;
        return (result.count || 0) > 0;
      })
      .catch(function (error) {
        return reject(error, "Administrator accounts could not be checked.");
      });
  }

  function claimAdmin() {
    return Promise.reject(
      new Error(
        "Administrator access is managed in Supabase. Ask an existing administrator to promote your account from the admin panel."
      )
    );
  }

  function listResidents(adminUserId) {
    try {
      requireAdmin();
    } catch (error) {
      return Promise.reject(error);
    }

    return client
      .from("profiles")
      .select("*")
      .order("created_at", { ascending: true })
      .then(function (result) {
        if (result.error) throw result.error;
        return (result.data || []).map(publicProfile);
      })
      .catch(function (error) {
        return reject(error, "Resident accounts could not be loaded.");
      });
  }

  function residentLookup(userIds) {
    if (!userIds.length) return Promise.resolve({});
    return client
      .from("profiles")
      .select("id, first_name, last_name, email")
      .in("id", userIds)
      .then(function (result) {
        if (result.error) throw result.error;
        var lookup = {};
        (result.data || []).forEach(function (row) {
          lookup[row.id] = row;
        });
        return lookup;
      });
  }

  function listAllRequests(adminUserId) {
    try {
      requireAdmin();
    } catch (error) {
      return Promise.reject(error);
    }

    return client
      .from("service_requests")
      .select("*")
      .order("created_at", { ascending: false })
      .then(function (result) {
        if (result.error) throw result.error;
        var rows = result.data || [];
        var ids = [];
        rows.forEach(function (row) {
          if (ids.indexOf(row.user_id) === -1) ids.push(row.user_id);
        });
        return residentLookup(ids).then(function (lookup) {
          return rows.map(function (row) {
            return mapRequest(row, lookup[row.user_id]);
          });
        });
      })
      .catch(function (error) {
        return reject(error, "Service requests could not be loaded.");
      });
  }

  function listAllConcerns(adminUserId) {
    try {
      requireAdmin();
    } catch (error) {
      return Promise.reject(error);
    }

    return client
      .from("concerns")
      .select("*")
      .order("created_at", { ascending: false })
      .then(function (result) {
        if (result.error) throw result.error;
        var rows = result.data || [];
        var ids = [];
        rows.forEach(function (row) {
          if (ids.indexOf(row.user_id) === -1) ids.push(row.user_id);
        });
        return residentLookup(ids).then(function (lookup) {
          return rows.map(function (row) {
            return mapConcern(row, lookup[row.user_id]);
          });
        });
      })
      .catch(function (error) {
        return reject(error, "Concerns could not be loaded.");
      });
  }

  function updateRequestStatus(adminUserId, requestId, status) {
    try {
      requireAdmin();
      if (REQUEST_STATUSES.indexOf(status) === -1) {
        throw new Error("Choose a valid request status.");
      }
    } catch (error) {
      return Promise.reject(error);
    }

    return client
      .from("service_requests")
      .update({ status: status })
      .eq("id", requestId)
      .select("*")
      .single()
      .then(function (result) {
        if (result.error) throw result.error;
        return mapRequest(result.data);
      })
      .catch(function (error) {
        return reject(error, "The request status could not be updated.");
      });
  }

  function updateConcernStatus(adminUserId, concernId, status, response) {
    var reply;
    try {
      requireAdmin();
      if (CONCERN_STATUSES.indexOf(status) === -1) {
        throw new Error("Choose a valid concern status.");
      }
      reply = String(response == null ? "" : response).trim();
      if (reply.length > 2000) {
        throw new Error("The response must be 2000 characters or fewer.");
      }
    } catch (error) {
      return Promise.reject(error);
    }

    return client
      .from("concerns")
      .update({ status: status, response: reply })
      .eq("id", concernId)
      .select("*")
      .single()
      .then(function (result) {
        if (result.error) throw result.error;
        return mapConcern(result.data);
      })
      .catch(function (error) {
        return reject(error, "The concern could not be updated.");
      });
  }

  function deleteRequestAsAdmin(adminUserId, requestId) {
    try {
      requireAdmin();
    } catch (error) {
      return Promise.reject(error);
    }

    return client
      .from("service_requests")
      .delete()
      .eq("id", requestId)
      .select("*")
      .maybeSingle()
      .then(function (result) {
        if (result.error) throw result.error;
        if (!result.data) throw new Error("That service request could not be found.");
        return mapRequest(result.data);
      })
      .catch(function (error) {
        return reject(error, "The service request could not be deleted.");
      });
  }

  function deleteConcernAsAdmin(adminUserId, concernId) {
    try {
      requireAdmin();
    } catch (error) {
      return Promise.reject(error);
    }

    return client
      .from("concerns")
      .delete()
      .eq("id", concernId)
      .select("*")
      .maybeSingle()
      .then(function (result) {
        if (result.error) throw result.error;
        if (!result.data) throw new Error("That concern could not be found.");
        return mapConcern(result.data);
      })
      .catch(function (error) {
        return reject(error, "The concern could not be deleted.");
      });
  }

  function setUserRole(adminUserId, targetUserId, role) {
    var admin;
    try {
      admin = requireAdmin();
      if (role !== "admin" && role !== "resident") {
        throw new Error("Choose a valid account role.");
      }
      if (admin.id === targetUserId && role !== "admin") {
        throw new Error(
          "You cannot remove your own administrator access. Ask another administrator to do it."
        );
      }
    } catch (error) {
      return Promise.reject(error);
    }

    return client
      .from("profiles")
      .update({ role: role })
      .eq("id", targetUserId)
      .select("*")
      .single()
      .then(function (result) {
        if (result.error) throw result.error;
        return publicProfile(result.data);
      })
      .catch(function (error) {
        return reject(error, "The account role could not be changed.");
      });
  }

  /* ---------- Announcements ---------- */

  function listAnnouncements() {
    return client
      .from("announcements")
      .select("*")
      .order("published_at", { ascending: false })
      .order("created_at", { ascending: false })
      .then(function (result) {
        if (result.error) throw result.error;
        return (result.data || []).map(mapAnnouncement);
      })
      .catch(function (error) {
        return reject(error, "Announcements could not be loaded.");
      });
  }

  function validateAnnouncementInput(input) {
    var title = cleanLine(input.title, 120, "Title");
    var category = cleanLine(input.category, 40, "Category");
    var body = cleanMessage(input.body, 3000, "Announcement text");
    var publishedAt = String(input.publishedAt == null ? "" : input.publishedAt).trim();

    if (ANNOUNCEMENT_CATEGORIES.indexOf(category) === -1) {
      throw new Error("Choose a valid announcement category.");
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(publishedAt)) {
      throw new Error("Choose a valid date for the announcement.");
    }

    return {
      title: title,
      category: category,
      body: body,
      published_at: publishedAt
    };
  }

  function createAnnouncement(adminUserId, input) {
    var admin;
    var values;
    try {
      admin = requireAdmin();
      values = validateAnnouncementInput(input);
    } catch (error) {
      return Promise.reject(error);
    }

    return client
      .from("announcements")
      .insert({
        title: values.title,
        category: values.category,
        body: values.body,
        published_at: values.published_at,
        author_id: admin.id,
        author_name: admin.fullName
      })
      .select("*")
      .single()
      .then(function (result) {
        if (result.error) throw result.error;
        return mapAnnouncement(result.data);
      })
      .catch(function (error) {
        return reject(error, "The announcement could not be saved.");
      });
  }

  function updateAnnouncement(adminUserId, announcementId, input) {
    var values;
    try {
      requireAdmin();
      values = validateAnnouncementInput(input);
    } catch (error) {
      return Promise.reject(error);
    }

    return client
      .from("announcements")
      .update({
        title: values.title,
        category: values.category,
        body: values.body,
        published_at: values.published_at
      })
      .eq("id", announcementId)
      .select("*")
      .single()
      .then(function (result) {
        if (result.error) throw result.error;
        return mapAnnouncement(result.data);
      })
      .catch(function (error) {
        return reject(error, "The announcement could not be updated.");
      });
  }

  function deleteAnnouncement(adminUserId, announcementId) {
    try {
      requireAdmin();
    } catch (error) {
      return Promise.reject(error);
    }

    return client
      .from("announcements")
      .delete()
      .eq("id", announcementId)
      .then(function (result) {
        if (result.error) throw result.error;
        return true;
      })
      .catch(function (error) {
        return reject(error, "The announcement could not be deleted.");
      });
  }

  /* ---------- Notifications ---------- */

  function notificationQuery() {
    var profile = requireProfile();
    var query = client
      .from("notifications")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(100);

    if (profile.role === "admin") {
      query = query.eq("audience", "admin");
    } else {
      query = query.eq("audience", "resident").eq("recipient_id", profile.id);
    }

    return { profile: profile, query: query };
  }

  function listNotifications() {
    var context;
    try {
      context = notificationQuery();
    } catch (error) {
      return Promise.reject(error);
    }

    return context.query.then(function (result) {
      if (result.error) throw result.error;
      var rows = result.data || [];
      if (!rows.length) return [];

      var ids = rows.map(function (row) {
        return row.id;
      });

      return client
        .from("notification_reads")
        .select("notification_id, read_at")
        .eq("user_id", context.profile.id)
        .in("notification_id", ids)
        .then(function (readsResult) {
          if (readsResult.error) throw readsResult.error;
          var readIds = {};
          var dismissed = {};
          (readsResult.data || []).forEach(function (row) {
            if (new Date(row.read_at).getTime() <= 0) {
              dismissed[row.notification_id] = true;
            } else {
              readIds[row.notification_id] = true;
            }
          });
          return rows
            .filter(function (row) {
              return !dismissed[row.id];
            })
            .map(function (row) {
              var item = mapNotification(row);
              item.read = !!readIds[row.id];
              return item;
            });
        });
    }).catch(function (error) {
      return reject(error, "Notifications could not be loaded.");
    });
  }

  function markNotificationRead(notificationId, read) {
    var profile;
    try {
      profile = requireProfile();
    } catch (error) {
      return Promise.reject(error);
    }

    if (read) {
      return client
        .from("notification_reads")
        .upsert(
          {
            notification_id: notificationId,
            user_id: profile.id,
            read_at: new Date().toISOString()
          },
          { onConflict: "notification_id,user_id" }
        )
        .then(function (result) {
          if (result.error) throw result.error;
          return true;
        })
        .catch(function (error) {
          return reject(error, "The notification could not be marked as read.");
        });
    }

    return client
      .from("notification_reads")
      .delete()
      .eq("notification_id", notificationId)
      .eq("user_id", profile.id)
      .then(function (result) {
        if (result.error) throw result.error;
        return true;
      })
      .catch(function (error) {
        return reject(error, "The notification could not be marked as unread.");
      });
  }

  function markAllNotificationsRead() {
    var context;
    try {
      context = notificationQuery();
    } catch (error) {
      return Promise.reject(error);
    }

    return context.query.then(function (result) {
      if (result.error) throw result.error;
      var rows = result.data || [];
      if (!rows.length) return true;

      return client
        .from("notification_reads")
        .select("notification_id, read_at")
        .eq("user_id", context.profile.id)
        .in(
          "notification_id",
          rows.map(function (row) {
            return row.id;
          })
        )
        .then(function (readsResult) {
          if (readsResult.error) throw readsResult.error;
          var existing = {};
          var dismissed = {};
          (readsResult.data || []).forEach(function (row) {
            if (new Date(row.read_at).getTime() <= 0) {
              dismissed[row.notification_id] = true;
            } else {
              existing[row.notification_id] = true;
            }
          });
          var missing = rows
            .filter(function (row) {
              return !existing[row.id] && !dismissed[row.id];
            })
            .map(function (row) {
              return {
                notification_id: row.id,
                user_id: context.profile.id,
                read_at: new Date().toISOString()
              };
            });

          if (!missing.length) return true;

          return client
            .from("notification_reads")
            .upsert(missing, { onConflict: "notification_id,user_id" })
            .then(function (upsertResult) {
              if (upsertResult.error) throw upsertResult.error;
              return true;
            });
        });
    }).catch(function (error) {
      return reject(error, "Notifications could not be marked as read.");
    });
  }

  function deleteNotification(notificationId) {
    return deleteNotifications([notificationId]);
  }

  // Cleanup is per admin: a sentinel read_at row hides the notification from
  // this account without deleting the record or another admin's inbox.
  function deleteNotifications(ids) {
    var profile;
    try {
      profile = requireProfile();
    } catch (error) {
      return Promise.reject(error);
    }

    var unique = [];
    (ids || []).forEach(function (id) {
      if (id && unique.indexOf(id) === -1) unique.push(id);
    });
    if (!unique.length) return Promise.resolve(true);

    return client
      .from("notification_reads")
      .upsert(
        unique.map(function (id) {
          return {
            notification_id: id,
            user_id: profile.id,
            read_at: DISMISSED_READ_AT
          };
        }),
        { onConflict: "notification_id,user_id" }
      )
      .then(function (result) {
        if (result.error) throw result.error;
        return true;
      })
      .catch(function (error) {
        return reject(error, "The notifications could not be removed.");
      });
  }

  function unreadNotificationCount() {
    return listNotifications().then(function (items) {
      return items.filter(function (item) {
        return !item.read;
      }).length;
    });
  }

  function getNotificationMuted() {
    try {
      return global.localStorage.getItem(MUTE_KEY) === "1";
    } catch (error) {
      return false;
    }
  }

  function setNotificationMuted(muted) {
    try {
      global.localStorage.setItem(MUTE_KEY, muted ? "1" : "0");
    } catch (error) {
      /* ignore */
    }
    return !!muted;
  }

  /* ---------- Activity log ---------- */

  function listActivity(limit) {
    try {
      requireAdmin();
    } catch (error) {
      return Promise.reject(error);
    }

    return client
      .from("activity_logs")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(Number(limit) || 20)
      .then(function (result) {
        if (result.error) throw result.error;
        return (result.data || []).map(mapActivity);
      })
      .catch(function (error) {
        return reject(error, "Recent activity could not be loaded.");
      });
  }

  /* ---------- Realtime ---------- */

  function subscribeRealtime(name, options) {
    if (!currentProfile || !options || !Array.isArray(options.tables)) return null;

    if (channels[name]) {
      try {
        client.removeChannel(channels[name]);
      } catch (error) {
        /* ignore */
      }
      delete channels[name];
    }

    var channel = client.channel("bsl-" + name + "-" + currentProfile.id);
    var onChange = typeof options.onChange === "function" ? options.onChange : function () {};

    options.tables.forEach(function (table) {
      var filter = typeof table.filter === "function" ? table.filter(currentProfile) : table.filter;
      var settings = {
        event: table.event || "*",
        schema: "public",
        table: table.table
      };
      if (filter) settings.filter = filter;

      channel.on("postgres_changes", settings, function (payload) {
        onChange(payload, table.table);
      });
    });

    channel.subscribe(function (status) {
      if (typeof options.onStatus === "function") options.onStatus(status);
    });

    channels[name] = channel;
    return channel;
  }

  function unsubscribeRealtime(name) {
    if (!channels[name]) return;
    try {
      client.removeChannel(channels[name]);
    } catch (error) {
      /* ignore */
    }
    delete channels[name];
  }

  function unsubscribeAll() {
    Object.keys(channels).forEach(unsubscribeRealtime);
  }

  /* ---------- One-time import of this browser's local records ---------- */

  function localDatabaseSnapshot() {
    try {
      var raw = global.localStorage.getItem("bsl.db.v1");
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return null;
      return {
        users: Array.isArray(parsed.users) ? parsed.users : [],
        requests: Array.isArray(parsed.requests) ? parsed.requests : [],
        concerns: Array.isArray(parsed.concerns) ? parsed.concerns : [],
        announcements: Array.isArray(parsed.announcements) ? parsed.announcements : []
      };
    } catch (error) {
      return null;
    }
  }

  function migrateLocalData() {
    var admin;
    var snapshot;
    try {
      admin = requireAdmin();
      snapshot = localDatabaseSnapshot();
    } catch (error) {
      return Promise.reject(error);
    }

    if (!snapshot) {
      return Promise.resolve({ users: 0, requests: 0, concerns: 0, announcements: 0 });
    }

    var summary = { users: 0, requests: 0, concerns: 0, announcements: 0 };
    var profileMap = {};

    return client
      .from("profiles")
      .select("*")
      .then(function (result) {
        if (result.error) throw result.error;
        var existingByEmail = {};
        var existingByLegacy = {};
        (result.data || []).forEach(function (row) {
          existingByEmail[normaliseEmail(row.email)] = row;
          if (row.legacy_id) existingByLegacy[row.legacy_id] = row;
        });

        var chain = Promise.resolve();

        snapshot.users.forEach(function (legacyUser) {
          chain = chain.then(function () {
            var email = normaliseEmail(legacyUser.email);
            var existing = existingByEmail[email] || existingByLegacy[legacyUser.id];
            if (existing) {
              profileMap[legacyUser.id] = existing.id;
              return null;
            }

            return client
              .from("profiles")
              .insert({
                first_name: legacyUser.firstName || "",
                last_name: legacyUser.lastName || "",
                email: email,
                phone: legacyUser.phone || "",
                address: legacyUser.address || "",
                role: legacyUser.role === "admin" ? "admin" : "resident",
                is_legacy: true,
                legacy_id: legacyUser.id,
                created_at: legacyUser.createdAt || new Date().toISOString()
              })
              .select("*")
              .single()
              .then(function (inserted) {
                if (inserted.error) throw inserted.error;
                profileMap[legacyUser.id] = inserted.data.id;
                existingByEmail[email] = inserted.data;
                summary.users += 1;
              })
              .catch(function (error) {
                // If a concurrent import created the same profile, use it.
                return client
                  .from("profiles")
                  .select("*")
                  .eq("email", email)
                  .maybeSingle()
                  .then(function (found) {
                    if (found.data) {
                      profileMap[legacyUser.id] = found.data.id;
                    } else {
                      throw error;
                    }
                  });
              });
          });
        });

        return chain.then(function () {
          return importRequests(snapshot.requests, profileMap, summary);
        }).then(function () {
          return importConcerns(snapshot.concerns, profileMap, summary);
        }).then(function () {
          return importAnnouncements(snapshot.announcements, admin, summary);
        });
      })
      .then(function () {
        return markAllNotificationsRead().catch(function () {
          return null;
        });
      })
      .then(function () {
        return summary;
      })
      .catch(function (error) {
        return reject(error, "The local records could not be imported.");
      });
  }

  function importRequests(rows, profileMap, summary) {
    if (!rows.length) return Promise.resolve();
    return client
      .from("service_requests")
      .select("legacy_id, reference_no")
      .then(function (existingResult) {
        if (existingResult.error) throw existingResult.error;
        var imported = {};
        var references = {};
        (existingResult.data || []).forEach(function (row) {
          if (row.legacy_id) imported[row.legacy_id] = true;
          if (row.reference_no) references[row.reference_no] = true;
        });

        var chain = Promise.resolve();
        rows.forEach(function (legacyRequest) {
          if (imported[legacyRequest.id] || !profileMap[legacyRequest.userId]) return;
          var payload = {
            user_id: profileMap[legacyRequest.userId],
            type: legacyRequest.type || "Barangay service",
            purpose: legacyRequest.purpose || "",
            contact_number: legacyRequest.contactNumber || "",
            address: legacyRequest.address || "",
            status: legacyRequest.status || "Pending",
            legacy_id: legacyRequest.id,
            created_at: legacyRequest.createdAt || new Date().toISOString(),
            updated_at: legacyRequest.updatedAt || legacyRequest.createdAt || new Date().toISOString()
          };
          if (legacyRequest.referenceNo && !references[legacyRequest.referenceNo]) {
            payload.reference_no = legacyRequest.referenceNo;
            references[legacyRequest.referenceNo] = true;
          }

          chain = chain.then(function () {
            return client
              .from("service_requests")
              .insert(payload)
              .then(function (result) {
                if (result.error) throw result.error;
                summary.requests += 1;
              });
          });
        });
        return chain;
      });
  }

  function importConcerns(rows, profileMap, summary) {
    if (!rows.length) return Promise.resolve();
    return client
      .from("concerns")
      .select("legacy_id, reference_no")
      .then(function (existingResult) {
        if (existingResult.error) throw existingResult.error;
        var imported = {};
        var references = {};
        (existingResult.data || []).forEach(function (row) {
          if (row.legacy_id) imported[row.legacy_id] = true;
          if (row.reference_no) references[row.reference_no] = true;
        });

        var chain = Promise.resolve();
        rows.forEach(function (legacyConcern) {
          if (imported[legacyConcern.id] || !profileMap[legacyConcern.userId]) return;
          var payload = {
            user_id: profileMap[legacyConcern.userId],
            name: legacyConcern.name || "",
            contact: legacyConcern.contact || "",
            category: legacyConcern.category || "Concern",
            subject: legacyConcern.subject || "Imported concern",
            message: legacyConcern.message || "",
            status: legacyConcern.status || "Open",
            response: legacyConcern.response || "",
            legacy_id: legacyConcern.id,
            created_at: legacyConcern.createdAt || new Date().toISOString(),
            updated_at: legacyConcern.updatedAt || legacyConcern.createdAt || new Date().toISOString()
          };
          if (legacyConcern.referenceNo && !references[legacyConcern.referenceNo]) {
            payload.reference_no = legacyConcern.referenceNo;
            references[legacyConcern.referenceNo] = true;
          }

          chain = chain.then(function () {
            return client
              .from("concerns")
              .insert(payload)
              .then(function (result) {
                if (result.error) throw result.error;
                summary.concerns += 1;
              });
          });
        });
        return chain;
      });
  }

  function importAnnouncements(rows, admin, summary) {
    if (!rows.length) return Promise.resolve();
    return client
      .from("announcements")
      .select("legacy_id")
      .then(function (existingResult) {
        if (existingResult.error) throw existingResult.error;
        var imported = {};
        (existingResult.data || []).forEach(function (row) {
          if (row.legacy_id) imported[row.legacy_id] = true;
        });

        var chain = Promise.resolve();
        rows.forEach(function (legacyAnnouncement) {
          if (imported[legacyAnnouncement.id]) return;
          chain = chain.then(function () {
            return client
              .from("announcements")
              .insert({
                title: legacyAnnouncement.title || "Imported announcement",
                category: legacyAnnouncement.category || "General",
                body: legacyAnnouncement.body || "",
                published_at: legacyAnnouncement.publishedAt || new Date().toISOString().slice(0, 10),
                author_id: admin.id,
                author_name: legacyAnnouncement.authorName || admin.fullName,
                legacy_id: legacyAnnouncement.id,
                created_at: legacyAnnouncement.createdAt || new Date().toISOString(),
                updated_at: legacyAnnouncement.updatedAt || new Date().toISOString()
              })
              .then(function (result) {
                if (result.error) throw result.error;
                summary.announcements += 1;
              });
          });
        });
        return chain;
      });
  }

  /* ---------- Public API overrides ---------- */

  BSL.registerUser = registerUser;
  BSL.loginUser = loginUser;
  BSL.logout = logout;
  BSL.getCurrentUser = function () {
    return currentProfile;
  };
  BSL.refreshCurrentUser = refreshCurrentUser;
  BSL.onAuthChange = function (listener) {
    if (typeof listener !== "function") return function () {};
    authListeners.push(listener);
    return function () {
      var index = authListeners.indexOf(listener);
      if (index !== -1) authListeners.splice(index, 1);
    };
  };

  BSL.createRequest = createRequest;
  BSL.createConcern = createConcern;
  BSL.listRequests = listRequests;
  BSL.listConcerns = listConcerns;
  BSL.cancelRequest = cancelRequest;
  BSL.cancelConcern = cancelConcern;

  BSL.hasAdmin = hasAdmin;
  BSL.claimAdmin = claimAdmin;
  BSL.listResidents = listResidents;
  BSL.listAllRequests = listAllRequests;
  BSL.listAllConcerns = listAllConcerns;
  BSL.updateRequestStatus = updateRequestStatus;
  BSL.updateConcernStatus = updateConcernStatus;
  BSL.deleteRequestAsAdmin = deleteRequestAsAdmin;
  BSL.deleteConcernAsAdmin = deleteConcernAsAdmin;
  BSL.setUserRole = setUserRole;

  BSL.listAnnouncements = listAnnouncements;
  BSL.createAnnouncement = createAnnouncement;
  BSL.updateAnnouncement = updateAnnouncement;
  BSL.deleteAnnouncement = deleteAnnouncement;

  BSL.listNotifications = listNotifications;
  BSL.markNotificationRead = markNotificationRead;
  BSL.markAllNotificationsRead = markAllNotificationsRead;
  BSL.deleteNotification = deleteNotification;
  BSL.deleteNotifications = deleteNotifications;
  BSL.unreadNotificationCount = unreadNotificationCount;
  BSL.getNotificationMuted = getNotificationMuted;
  BSL.setNotificationMuted = setNotificationMuted;
  BSL.listActivity = listActivity;

  BSL.subscribeRealtime = subscribeRealtime;
  BSL.unsubscribeRealtime = unsubscribeRealtime;
  BSL.unsubscribeAll = unsubscribeAll;
  BSL.migrateLocalData = migrateLocalData;

  BSL.resetDatabase = function () {
    return logout();
  };

  initialise();
})(window);
