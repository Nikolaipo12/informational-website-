/* Administrator panel: manage all requests, concerns, and resident roles. */
(function (global) {
  "use strict";

  var BSL = global.BSL;
  if (!BSL) return;

  var RECORD_TYPE_LABELS = {
    service_request: "Service request",
    concern: "Concern",
    profile: "Resident account",
    announcement: "Announcement"
  };

  var NOTIFICATION_TYPE_LABELS = {
    registration: "New resident",
    request: "Service request",
    concern: "Concern",
    status_update: "Status update"
  };

  function startAdminPage() {
    function go(url, replace) {
      if (BSL.router && typeof BSL.router.navigate === "function") {
        BSL.router.navigate(url, { replace: !!replace });
      } else if (replace) {
        global.location.replace(url);
      } else {
        global.location.href = url;
      }
    }

    var user = BSL.getCurrentUser();
    if (!user) {
      go("login.html?next=admin.html", true);
      return;
    }
    if (user.role !== "admin") {
      BSL.flash("Administrator access is required to open the admin panel.", "error");
      go("portal.html", true);
      return;
    }

    var alertEl = document.getElementById("admin-alert");
    var announcementsList = document.getElementById("admin-announcements-list");
    var requestsList = document.getElementById("admin-requests-list");
    var concernsList = document.getElementById("admin-concerns-list");
    var residentsList = document.getElementById("admin-residents-list");
    var announcementDialog = document.getElementById("announcement-dialog");
    var announcementForm = document.getElementById("announcement-form");

    var activityList = document.getElementById("admin-activity-list");
    var activityCount = document.getElementById("admin-activity-count");
    var activityToggle = document.getElementById("admin-activity-toggle");
    var importButton = document.getElementById("admin-import-local");
    var liveStatus = document.getElementById("admin-live-status");
    var liveStatusText = document.getElementById("admin-live-status-text");

    var notificationBell = document.getElementById("admin-notification-bell");
    var notificationBadge = document.getElementById("admin-notification-badge");
    var notificationPanel = document.getElementById("admin-notification-panel");
    var notificationList = document.getElementById("admin-notification-list");
    var notificationSummary = document.getElementById("admin-notification-summary");
    var notificationMute = document.getElementById("admin-notification-mute");
    var notificationMarkAll = document.getElementById("admin-mark-all-read");
    var notificationFilters = document.querySelectorAll("[data-notification-filter]");
    var notificationClearRead = document.getElementById("admin-clear-read");
    var notificationClearAll = document.getElementById("admin-clear-all");
    var notificationDialog = document.getElementById("admin-notification-dialog");
    var notificationDialogType = document.getElementById("admin-notification-dialog-type");
    var notificationDialogTitle = document.getElementById("admin-notification-dialog-title");
    var notificationDialogTime = document.getElementById("admin-notification-dialog-time");
    var notificationDialogBody = document.getElementById("admin-notification-dialog-body");
    var notificationDialogDetails = document.getElementById("admin-notification-dialog-details");
    var notificationOpenRecord = document.getElementById("admin-notification-open-record");

    var state = {
      announcements: [],
      requests: [],
      concerns: [],
      residents: [],
      notifications: [],
      activity: []
    };

    var renderSequence = 0;
    var refreshTimer = null;
    var notificationsLoaded = false;
    var activeNotificationId = null;
    var activityExpanded = false;
    var notificationFilter = "all";
    var audioContext = null;
    var loggingOut = false;
    var lastWarningAt = 0;
    var importedMarkerKey = "bsl.cloud.imported.v1";
    var ACTIVITY_PREVIEW = 5;
    var destroyed = false;
    var intervalId = null;
    var authUnsubscribe = null;
    var documentClickHandler = null;
    var outsideClickHandler = null;
    var documentKeydownHandler = null;
    var resizeHandler = null;
    var visibilityHandler = null;

    function make(tag, className, text) {
      var node = document.createElement(tag);
      if (className) node.className = className;
      if (text != null) node.textContent = text;
      return node;
    }

    function call(fn) {
      try {
        return Promise.resolve(fn());
      } catch (error) {
        return Promise.reject(error);
      }
    }

    function showAlert(message, type, scrollToAlert) {
      alertEl.textContent = message;
      alertEl.className = "alert alert-" + (type || "info");
      alertEl.hidden = false;
      if (scrollToAlert) {
        alertEl.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }

    function cloudWarning(message, error) {
      if (!BSL.isCloud) return;
      var now = Date.now();
      if (now - lastWarningAt < 60000) return;
      lastWarningAt = now;
      showAlert((error && error.message) || message, "error", false);
    }

    function formatDateTime(isoDate) {
      if (!isoDate) return "—";
      var date = new Date(isoDate);
      if (isNaN(date.getTime())) return "—";
      var time;
      try {
        time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
      } catch (error) {
        time = date.toTimeString().slice(0, 5);
      }
      return BSL.formatDate(isoDate) + " · " + time;
    }

    function recordElementId(recordType, recordId) {
      return "record-" + String(recordType || "").replace(/_/g, "-") + "-" + recordId;
    }

    function initialsOf(account) {
      var first = (account.firstName || "").charAt(0);
      var last = (account.lastName || "").charAt(0);
      return (first + last).toUpperCase() || "AD";
    }

    function statusBadge(status) {
      return make("span", "status-badge " + BSL.statusClass(status), status);
    }

    function recordMeta(parts) {
      return make("div", "record-meta", parts.filter(Boolean).join(" · "));
    }

    function emptyState(title, copy) {
      var box = make("div", "panel-empty");
      box.appendChild(make("strong", null, title));
      box.appendChild(make("p", null, copy));
      return box;
    }

    function showDialogAlert(form, message) {
      var alert = form.querySelector("[data-dialog-alert]");
      if (!alert) return;
      alert.textContent = message;
      alert.className = "alert alert-error";
      alert.hidden = false;
    }

    function clearDialogAlert(form) {
      var alert = form.querySelector("[data-dialog-alert]");
      if (!alert) return;
      alert.hidden = true;
      alert.textContent = "";
    }

    function todayValue() {
      var today = new Date();
      return (
        today.getFullYear() +
        "-" +
        String(today.getMonth() + 1).padStart(2, "0") +
        "-" +
        String(today.getDate()).padStart(2, "0")
      );
    }

    function statusField(current, options, attribute, id) {
      var label = make("label", "admin-status-field");
      label.appendChild(make("span", "admin-field-label", "Status"));

      var select = document.createElement("select");
      select.className = "admin-status-select";
      select.setAttribute(attribute, id);

      options.forEach(function (status) {
        var option = document.createElement("option");
        option.value = status;
        option.textContent = status;
        select.appendChild(option);
      });

      select.value = current;
      label.appendChild(select);
      return label;
    }

    function findAnnouncement(id) {
      return (
        state.announcements.filter(function (item) {
          return item.id === id;
        })[0] || null
      );
    }

    function findNotification(id) {
      return (
        state.notifications.filter(function (item) {
          return item.id === id;
        })[0] || null
      );
    }

    function findRecord(recordType, recordId) {
      var list = [];
      if (recordType === "service_request") list = state.requests;
      else if (recordType === "concern") list = state.concerns;
      else if (recordType === "profile") list = state.residents;
      else if (recordType === "announcement") list = state.announcements;

      return (
        list.filter(function (item) {
          return item.id === recordId;
        })[0] || null
      );
    }

    /* ---------- Record rendering ---------- */

    function announcementRecord(announcement) {
      var article = make("article", "record admin-record announcement-record");
      article.id = recordElementId("announcement", announcement.id);

      var top = make("div", "record-top");
      var heading = make("div", "record-heading");
      heading.appendChild(make("h3", null, announcement.title));
      heading.appendChild(
        recordMeta([
          announcement.category,
          "Posted " + BSL.formatDate(announcement.publishedAt),
          "By " + (announcement.authorName || "Barangay Office")
        ])
      );
      top.appendChild(heading);

      var actions = make("div", "admin-record-actions");
      var edit = make("button", "small-button", "Edit");
      edit.type = "button";
      edit.setAttribute("data-edit-announcement", announcement.id);
      actions.appendChild(edit);

      var remove = make("button", "small-button danger-outline", "Delete");
      remove.type = "button";
      remove.setAttribute("data-delete-announcement", announcement.id);
      actions.appendChild(remove);

      top.appendChild(actions);
      article.appendChild(top);
      article.appendChild(make("p", "record-text", announcement.body));

      return article;
    }

    function requestRecord(request) {
      var article = make("article", "record admin-record");
      article.id = recordElementId("service_request", request.id);

      var top = make("div", "record-top");
      var heading = make("div", "record-heading");
      heading.appendChild(make("h3", null, request.type));
      heading.appendChild(
        recordMeta([
          request.referenceNo,
          request.residentName,
          "Filed " + BSL.formatDate(request.createdAt)
        ])
      );
      top.appendChild(heading);
      top.appendChild(statusBadge(request.status));
      article.appendChild(top);

      article.appendChild(make("p", "record-text", request.purpose));

      var details = make("div", "admin-detail-grid");
      var contact = make("div", "admin-detail");
      contact.appendChild(make("span", "admin-field-label", "Contact"));
      contact.appendChild(make("span", null, request.contactNumber));
      details.appendChild(contact);

      var address = make("div", "admin-detail");
      address.appendChild(make("span", "admin-field-label", "Address"));
      address.appendChild(make("span", null, request.address));
      details.appendChild(address);

      var email = make("div", "admin-detail");
      email.appendChild(make("span", "admin-field-label", "Email"));
      email.appendChild(make("span", null, request.residentEmail || "—"));
      details.appendChild(email);
      article.appendChild(details);

      var controls = make("div", "admin-controls");
      controls.appendChild(
        statusField(request.status, BSL.REQUEST_STATUSES, "data-request-status", request.id)
      );
      controls.appendChild(
        make(
          "span",
          "record-note",
          "Saving a new status updates the resident's portal immediately."
        )
      );
      var remove = make("button", "small-button danger-outline", "Delete request");
      remove.type = "button";
      remove.setAttribute("data-delete-admin-request", request.id);
      controls.appendChild(remove);
      article.appendChild(controls);

      return article;
    }

    function concernRecord(concern) {
      var article = make("article", "record admin-record");
      article.id = recordElementId("concern", concern.id);

      var top = make("div", "record-top");
      var heading = make("div", "record-heading");
      heading.appendChild(make("h3", null, concern.subject));
      heading.appendChild(
        recordMeta([
          concern.referenceNo,
          concern.category,
          concern.residentName,
          "Filed " + BSL.formatDate(concern.createdAt)
        ])
      );
      top.appendChild(heading);
      top.appendChild(statusBadge(concern.status));
      article.appendChild(top);

      article.appendChild(make("p", "record-text", concern.message));

      var details = make("div", "admin-detail-grid");
      var contact = make("div", "admin-detail");
      contact.appendChild(make("span", "admin-field-label", "Contact given"));
      contact.appendChild(make("span", null, concern.contact));
      details.appendChild(contact);

      var email = make("div", "admin-detail");
      email.appendChild(make("span", "admin-field-label", "Account email"));
      email.appendChild(make("span", null, concern.residentEmail || "—"));
      details.appendChild(email);
      article.appendChild(details);

      var responseLabel = make("label", "admin-response-field");
      responseLabel.appendChild(make("span", "admin-field-label", "Response to resident (optional)"));
      var response = document.createElement("textarea");
      response.className = "admin-response";
      response.maxLength = 2000;
      response.placeholder = "Write an update the resident will see in their portal.";
      response.value = concern.response || "";
      response.setAttribute("data-concern-response", concern.id);
      responseLabel.appendChild(response);
      article.appendChild(responseLabel);

      var controls = make("div", "admin-controls");
      controls.appendChild(
        statusField(concern.status, BSL.CONCERN_STATUSES, "data-concern-status", concern.id)
      );

      var save = make("button", "form-button form-button-small", "Save concern update");
      save.type = "button";
      save.setAttribute("data-save-concern", concern.id);
      controls.appendChild(save);

      var remove = make("button", "small-button danger-outline", "Delete concern");
      remove.type = "button";
      remove.setAttribute("data-delete-admin-concern", concern.id);
      controls.appendChild(remove);
      article.appendChild(controls);

      return article;
    }

    function residentRecord(resident) {
      var article = make("article", "record admin-record resident-record");
      article.id = recordElementId("profile", resident.id);

      var top = make("div", "record-top");
      var heading = make("div", "record-heading");
      var nameLine = make("h3");
      nameLine.appendChild(document.createTextNode(resident.fullName + " "));
      var roleBadge = make(
        "span",
        "role-badge " + (resident.role === "admin" ? "role-admin" : "role-resident"),
        resident.role === "admin" ? "Administrator" : "Resident"
      );
      nameLine.appendChild(roleBadge);
      heading.appendChild(nameLine);

      heading.appendChild(
        recordMeta([resident.email, resident.phone, "Joined " + BSL.formatDate(resident.createdAt)])
      );
      heading.appendChild(make("div", "record-meta", resident.address));
      top.appendChild(heading);

      if (resident.id === user.id) {
        top.appendChild(make("span", "pill", "You"));
      } else {
        var action = make(
          "button",
          "small-button " + (resident.role === "admin" ? "danger-outline" : ""),
          resident.role === "admin" ? "Remove admin" : "Make admin"
        );
        action.type = "button";
        action.setAttribute("data-set-role", resident.id);
        action.setAttribute("data-next-role", resident.role === "admin" ? "resident" : "admin");
        top.appendChild(action);
      }

      article.appendChild(top);
      return article;
    }

    function renderAnnouncements() {
      announcementsList.textContent = "";
      if (state.announcements.length === 0) {
        announcementsList.appendChild(
          emptyState(
            "No announcements yet",
            "Publish your first announcement to share news on the public website."
          )
        );
        return;
      }

      var fragment = document.createDocumentFragment();
      state.announcements.forEach(function (announcement) {
        fragment.appendChild(announcementRecord(announcement));
      });
      announcementsList.appendChild(fragment);
    }

    function renderRequests() {
      requestsList.textContent = "";
      if (state.requests.length === 0) {
        requestsList.appendChild(
          emptyState("No service requests yet", "Requests filed by residents will appear here.")
        );
        return;
      }

      var fragment = document.createDocumentFragment();
      state.requests.forEach(function (request) {
        fragment.appendChild(requestRecord(request));
      });
      requestsList.appendChild(fragment);
    }

    function renderConcerns() {
      concernsList.textContent = "";
      if (state.concerns.length === 0) {
        concernsList.appendChild(
          emptyState("No concerns yet", "Complaints, suggestions, and community reports will appear here.")
        );
        return;
      }

      var fragment = document.createDocumentFragment();
      state.concerns.forEach(function (concern) {
        fragment.appendChild(concernRecord(concern));
      });
      concernsList.appendChild(fragment);
    }

    function renderResidents() {
      residentsList.textContent = "";
      var fragment = document.createDocumentFragment();
      state.residents.forEach(function (resident) {
        fragment.appendChild(residentRecord(resident));
      });
      residentsList.appendChild(fragment);
    }

    function updateStats() {
      var attention =
        state.requests.filter(function (request) {
          return request.status === "Pending";
        }).length +
        state.concerns.filter(function (concern) {
          return concern.status === "Open";
        }).length;

      document.getElementById("admin-stat-residents").textContent = String(state.residents.length);
      document.getElementById("admin-stat-requests").textContent = String(state.requests.length);
      document.getElementById("admin-stat-concerns").textContent = String(state.concerns.length);
      document.getElementById("admin-stat-attention").textContent = String(attention);
      document.getElementById("admin-announcements-count").textContent = String(
        state.announcements.length
      );
      document.getElementById("admin-requests-count").textContent = String(state.requests.length);
      document.getElementById("admin-concerns-count").textContent = String(state.concerns.length);
      document.getElementById("admin-residents-count").textContent = String(state.residents.length);
    }

    function render() {
      var sequence = ++renderSequence;

      return Promise.all([
        call(function () {
          return BSL.listAnnouncements();
        }),
        call(function () {
          return BSL.listAllRequests(user.id);
        }),
        call(function () {
          return BSL.listAllConcerns(user.id);
        }),
        call(function () {
          return BSL.listResidents(user.id);
        })
      ])
        .then(function (results) {
          if (sequence !== renderSequence) return;
          state.announcements = results[0] || [];
          state.requests = results[1] || [];
          state.concerns = results[2] || [];
          state.residents = results[3] || [];

          renderAnnouncements();
          renderRequests();
          renderConcerns();
          renderResidents();
          updateStats();
          updateImportButton();
        })
        .catch(function (error) {
          if (sequence !== renderSequence) return;
          showAlert(error.message || "The dashboard could not be loaded.", "error", false);
        });
    }

    function scheduleRefresh() {
      if (destroyed) return;
      if (refreshTimer) global.clearTimeout(refreshTimer);
      refreshTimer = global.setTimeout(function () {
        refreshTimer = null;
        render();
      }, 350);
    }

    /* ---------- Recent activity ---------- */

    function activityRecord(activity) {
      var article = make("article", "record activity-record");

      var top = make("div", "record-top");
      var heading = make("div", "record-heading");
      heading.appendChild(make("h3", null, activity.description || activity.action));
      heading.appendChild(
        recordMeta([activity.actorName || "System", formatDateTime(activity.createdAt)])
      );
      top.appendChild(heading);

      if (activity.entityType && activity.entityId) {
        var view = make("button", "small-button", "View");
        view.type = "button";
        view.setAttribute(
          "data-view-activity-record",
          activity.entityType + "|" + activity.entityId
        );
        top.appendChild(view);
      }

      article.appendChild(top);
      return article;
    }

    function renderActivity() {
      activityList.textContent = "";
      var total = state.activity.length;
      activityCount.textContent = String(total);

      if (total === 0) {
        if (activityToggle) activityToggle.hidden = true;
        activityList.appendChild(
          emptyState(
            "No recent activity yet",
            "New registrations, submissions, and status changes will appear here."
          )
        );
        return;
      }

      var visible = activityExpanded
        ? state.activity
        : state.activity.slice(0, ACTIVITY_PREVIEW);

      var fragment = document.createDocumentFragment();
      visible.forEach(function (activity) {
        fragment.appendChild(activityRecord(activity));
      });
      activityList.appendChild(fragment);

      if (activityToggle) {
        activityToggle.hidden = total <= ACTIVITY_PREVIEW;
        activityToggle.textContent = activityExpanded
          ? "Show less"
          : "See all " + total + " activities";
        activityToggle.setAttribute("aria-expanded", activityExpanded ? "true" : "false");
      }
    }

    function loadActivity() {
      return call(function () {
        return BSL.listActivity(500);
      })
        .then(function (items) {
          state.activity = items || [];
          renderActivity();
        })
        .catch(function (error) {
          cloudWarning("Recent activity could not be loaded.", error);
        });
    }

    /* ---------- Notifications ---------- */

    function filteredNotifications() {
      return state.notifications.filter(function (notification) {
        if (notificationFilter === "all") return true;
        if (notificationFilter === "unread") return !notification.read;
        return notification.type === notificationFilter;
      });
    }

    function updateNotificationControls() {
      notificationFilters.forEach(function (button) {
        var active = button.getAttribute("data-notification-filter") === notificationFilter;
        button.classList.toggle("is-active", active);
        button.setAttribute("aria-pressed", active ? "true" : "false");
      });

      if (notificationClearRead) {
        notificationClearRead.disabled = !state.notifications.some(function (notification) {
          return notification.read;
        });
      }
      if (notificationClearAll) {
        notificationClearAll.disabled = state.notifications.length === 0;
      }
    }

    function renderNotifications() {
      var unread = state.notifications.filter(function (item) {
        return !item.read;
      }).length;

      notificationBadge.hidden = unread === 0;
      notificationBadge.textContent = unread > 99 ? "99+" : String(unread);
      notificationSummary.textContent = unread === 0 ? "All caught up" : unread + " unread";
      updateNotificationControls();

      var visible = filteredNotifications();
      notificationList.textContent = "";
      if (state.notifications.length === 0) {
        var empty = make("div", "notification-empty");
        empty.appendChild(make("strong", null, "No notifications yet"));
        empty.appendChild(
          make("p", null, "New registrations, service requests, and concerns will appear here.")
        );
        notificationList.appendChild(empty);
        return;
      }

      if (visible.length === 0) {
        var filteredEmpty = make("div", "notification-empty");
        filteredEmpty.appendChild(make("strong", null, "No matching notifications"));
        filteredEmpty.appendChild(make("p", null, "Try a different filter or choose All."));
        notificationList.appendChild(filteredEmpty);
        return;
      }

      var fragment = document.createDocumentFragment();
      visible.forEach(function (notification) {
        fragment.appendChild(notificationItem(notification));
      });
      notificationList.appendChild(fragment);
    }

    function notificationItem(notification) {
      var item = make(
        "div",
        "notification-item " + (notification.read ? "is-read" : "is-unread")
      );

      var main = make("button", "notification-item-main");
      main.type = "button";
      main.setAttribute("data-open-notification", notification.id);
      main.appendChild(make("span", "notification-dot"));

      var text = make("span", "notification-item-main-text");
      text.appendChild(make("span", "notification-item-title", notification.title));
      text.appendChild(make("span", "notification-item-body", notification.body));
      text.appendChild(
        make("span", "notification-item-meta", formatDateTime(notification.createdAt))
      );
      main.appendChild(text);
      item.appendChild(main);

      var actions = make("div", "notification-item-actions");
      var toggle = make("button", "text-button", notification.read ? "Unread" : "Read");
      toggle.type = "button";
      toggle.setAttribute("data-toggle-notification", notification.id);
      toggle.setAttribute("data-next-read", notification.read ? "0" : "1");
      actions.appendChild(toggle);

      var remove = make("button", "text-button notification-delete", "Delete");
      remove.type = "button";
      remove.setAttribute("data-delete-notification", notification.id);
      remove.setAttribute("aria-label", "Delete notification: " + notification.title);
      actions.appendChild(remove);
      item.appendChild(actions);

      return item;
    }

    function loadNotifications(allowSound) {
      return call(function () {
        return BSL.listNotifications();
      })
        .then(function (items) {
          var list = items || [];
          var known = {};
          state.notifications.forEach(function (notification) {
            known[notification.id] = true;
          });

          var fresh = list.filter(function (notification) {
            return !notification.read && !known[notification.id];
          });
          var wasLoaded = notificationsLoaded;

          state.notifications = list;
          notificationsLoaded = true;

          if (
            activeNotificationId &&
            !list.some(function (notification) {
              return notification.id === activeNotificationId;
            })
          ) {
            activeNotificationId = null;
            closeNotificationDialog();
          }

          renderNotifications();

          if (allowSound && wasLoaded && fresh.length && !BSL.getNotificationMuted()) {
            playNotificationSound();
            ringBell();
            showNotificationToast(fresh[0]);
          }
        })
        .catch(function (error) {
          cloudWarning("Notifications could not be refreshed.", error);
        });
    }

    function setNotificationRead(notificationId, read) {
      state.notifications = state.notifications.map(function (notification) {
        if (notification.id !== notificationId) return notification;
        var copy = {};
        Object.keys(notification).forEach(function (key) {
          copy[key] = notification[key];
        });
        copy.read = !!read;
        return copy;
      });
      renderNotifications();

      return call(function () {
        return BSL.markNotificationRead(notificationId, !!read);
      }).catch(function (error) {
        showAlert(error.message || "The notification could not be updated.", "error", false);
        return loadNotifications(false);
      });
    }

    function markAllNotificationsRead() {
      notificationMarkAll.disabled = true;

      state.notifications = state.notifications.map(function (notification) {
        var copy = {};
        Object.keys(notification).forEach(function (key) {
          copy[key] = notification[key];
        });
        copy.read = true;
        return copy;
      });
      renderNotifications();

      call(function () {
        return BSL.markAllNotificationsRead();
      })
        .then(function () {
          return loadNotifications(false);
        })
        .catch(function (error) {
          showAlert(error.message || "Notifications could not be marked as read.", "error", false);
          return loadNotifications(false);
        })
        .then(function () {
          notificationMarkAll.disabled = false;
        });
    }

    function removeNotifications(ids) {
      if (!ids.length) return Promise.resolve(true);
      if (typeof BSL.deleteNotifications === "function") {
        return BSL.deleteNotifications(ids);
      }
      return Promise.all(
        ids.map(function (id) {
          return BSL.deleteNotification(id);
        })
      );
    }

    function performNotificationDelete(ids) {
      return call(function () {
        return removeNotifications(ids);
      })
        .then(function () {
          var removed = {};
          ids.forEach(function (id) {
            removed[id] = true;
          });
          state.notifications = state.notifications.filter(function (notification) {
            return !removed[notification.id];
          });

          if (activeNotificationId && removed[activeNotificationId]) {
            activeNotificationId = null;
            closeNotificationDialog();
          }

          renderNotifications();
          showAlert(
            ids.length + " notification" + (ids.length === 1 ? "" : "s") + " deleted.",
            "info",
            false
          );
        })
        .catch(function (error) {
          showAlert(error.message || "The notification could not be deleted.", "error", false);
        });
    }

    function deleteNotification(notificationId) {
      var notification = findNotification(notificationId);
      if (!notification) return;

      global
        .showConfirmDialog({
          tag: "Notification",
          title: "Delete this notification?",
          message:
            "This removes it from the admin notification list. The related record is not deleted.",
          item: notification.title,
          confirmLabel: "Delete notification",
          cancelLabel: "Keep notification"
        })
        .then(function (confirmed) {
          if (!confirmed) return;
          performNotificationDelete([notificationId]);
        });
    }

    function deleteReadNotifications() {
      var ids = state.notifications
        .filter(function (notification) {
          return notification.read;
        })
        .map(function (notification) {
          return notification.id;
        });
      if (!ids.length) return;

      global
        .showConfirmDialog({
          tag: "Notifications",
          title: "Delete read notifications?",
          message:
            "This removes " +
            ids.length +
            " read notification" +
            (ids.length === 1 ? "" : "s") +
            " from the admin notification list. The related records are not deleted.",
          item: ids.length + " read notification" + (ids.length === 1 ? "" : "s"),
          confirmLabel: "Delete read",
          cancelLabel: "Keep notifications"
        })
        .then(function (confirmed) {
          if (!confirmed) return;
          performNotificationDelete(ids);
        });
    }

    function deleteAllNotifications() {
      var ids = state.notifications.map(function (notification) {
        return notification.id;
      });
      if (!ids.length) return;

      global
        .showConfirmDialog({
          tag: "Notifications",
          title: "Delete all notifications?",
          message:
            "This removes all " +
            ids.length +
            " notifications from the admin notification list. The related records are not deleted.",
          item: ids.length + " notification" + (ids.length === 1 ? "" : "s"),
          confirmLabel: "Delete all",
          cancelLabel: "Keep notifications"
        })
        .then(function (confirmed) {
          if (!confirmed) return;
          performNotificationDelete(ids);
        });
    }

    function positionNotificationPanel() {
      if (!notificationPanel || notificationPanel.hidden) return;

      var parentRect = notificationPanel.parentElement.getBoundingClientRect();
      var bellRect = notificationBell.getBoundingClientRect();
      var panelWidth = Math.min(390, global.innerWidth - 32);
      var preferredLeft = bellRect.left;
      var maxLeft = global.innerWidth - panelWidth - 16;
      var left = Math.max(16, Math.min(preferredLeft, maxLeft));

      notificationPanel.style.left = left - parentRect.left + "px";
      notificationPanel.style.right = "auto";
    }

    function openNotificationPanel() {
      notificationPanel.hidden = false;
      notificationBell.setAttribute("aria-expanded", "true");
      positionNotificationPanel();
      loadNotifications(false);
    }

    function closeNotificationPanel() {
      notificationPanel.hidden = true;
      notificationBell.setAttribute("aria-expanded", "false");
    }

    function toggleNotificationPanel() {
      if (notificationPanel.hidden) openNotificationPanel();
      else closeNotificationPanel();
    }

    function notificationDetailRows(notification, record) {
      var rows = [];

      if (notification.recordType === "service_request" && record) {
        rows.push(["Resident", record.residentName]);
        rows.push(["Request type", record.type]);
        rows.push(["Date and time", formatDateTime(record.createdAt)]);
        rows.push(["Status", record.status]);
        rows.push(["Purpose", record.purpose]);
        if (record.contactNumber) rows.push(["Contact", record.contactNumber]);
        if (record.address) rows.push(["Address", record.address]);
      } else if (notification.recordType === "concern" && record) {
        rows.push(["Resident", record.residentName]);
        rows.push(["Type of concern", record.category]);
        rows.push(["Date and time", formatDateTime(record.createdAt)]);
        rows.push(["Status", record.status]);
        rows.push(["Subject", record.subject]);
        rows.push(["Message", record.message]);
        if (record.contact) rows.push(["Contact", record.contact]);
      } else if (notification.recordType === "profile" && record) {
        rows.push(["Resident", record.fullName]);
        rows.push(["Email", record.email]);
        rows.push(["Mobile number", record.phone || "—"]);
        rows.push(["Address", record.address || "—"]);
        rows.push(["Registered", formatDateTime(record.createdAt)]);
      } else if (notification.recordType === "announcement" && record) {
        rows.push(["Category", record.category]);
        rows.push(["Date posted", BSL.formatDate(record.publishedAt)]);
        rows.push(["Published by", record.authorName || "Barangay Office"]);
      }

      return rows;
    }

    function openNotificationDialog(notification) {
      if (!notification) return;

      activeNotificationId = notification.id;
      closeNotificationPanel();

      notificationDialogType.textContent =
        NOTIFICATION_TYPE_LABELS[notification.type] ||
        RECORD_TYPE_LABELS[notification.recordType] ||
        "Notification";
      notificationDialogTitle.textContent = notification.title;
      notificationDialogTime.textContent = formatDateTime(notification.createdAt);
      notificationDialogBody.textContent = notification.body || "";

      var record = findRecord(notification.recordType, notification.recordId);
      var rows = notificationDetailRows(notification, record);

      notificationDialogDetails.textContent = "";
      rows.forEach(function (row) {
        var detail = make("div", "admin-detail");
        detail.appendChild(make("span", "admin-field-label", row[0]));
        detail.appendChild(make("span", null, row[1]));
        notificationDialogDetails.appendChild(detail);
      });
      notificationDialogDetails.hidden = rows.length === 0;
      notificationOpenRecord.hidden = !record;

      if (typeof notificationDialog.showModal === "function") {
        if (!notificationDialog.open) notificationDialog.showModal();
      } else {
        notificationDialog.setAttribute("open", "");
      }

      if (!notification.read) {
        setNotificationRead(notification.id, true);
      }
    }

    function closeNotificationDialog() {
      if (!notificationDialog) return;
      if (typeof notificationDialog.close === "function") {
        notificationDialog.close();
      } else {
        notificationDialog.removeAttribute("open");
      }
    }

    function focusRecord(recordType, recordId) {
      var element = document.getElementById(recordElementId(recordType, recordId));
      if (!element) {
        showAlert(
          "The related record is not on this page right now. It may have been deleted.",
          "info",
          false
        );
        return;
      }

      closeNotificationPanel();
      element.scrollIntoView({ behavior: "smooth", block: "center" });
      element.classList.add("is-highlighted");

      global.setTimeout(function () {
        element.classList.remove("is-highlighted");
      }, 4000);

      var focusable = element.querySelector("select, button, textarea, a");
      if (focusable) {
        try {
          focusable.focus({ preventScroll: true });
        } catch (error) {
          /* Older browsers may not support the options object. */
        }
      }
    }

    function renderMuteButton() {
      var muted = BSL.getNotificationMuted();
      notificationMute.textContent = muted ? "Unmute sound" : "Mute sound";
      notificationMute.setAttribute("aria-pressed", muted ? "true" : "false");
    }

    function unlockAudio() {
      try {
        var Context = global.AudioContext || global.webkitAudioContext;
        if (!Context) return;
        if (!audioContext) audioContext = new Context();
        if (audioContext.state === "suspended") audioContext.resume();
      } catch (error) {
        /* Audio is optional. */
      }
    }

    function playNotificationSound() {
      if (BSL.getNotificationMuted()) return;

      try {
        var Context = global.AudioContext || global.webkitAudioContext;
        if (!Context) return;
        if (!audioContext) audioContext = new Context();
        if (audioContext.state === "suspended") audioContext.resume();

        var start = audioContext.currentTime;
        [880, 1174].forEach(function (frequency, index) {
          var oscillator = audioContext.createOscillator();
          var gain = audioContext.createGain();
          var at = start + index * 0.16;

          oscillator.type = "sine";
          oscillator.frequency.value = frequency;
          gain.gain.setValueAtTime(0.0001, at);
          gain.gain.exponentialRampToValueAtTime(0.12, at + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.28);

          oscillator.connect(gain);
          gain.connect(audioContext.destination);
          oscillator.start(at);
          oscillator.stop(at + 0.3);
        });
      } catch (error) {
        /* Sound is optional. */
      }
    }

    function ringBell() {
      notificationBell.classList.add("is-ringing");
      global.setTimeout(function () {
        notificationBell.classList.remove("is-ringing");
      }, 1200);
    }

    function removeNotificationToast() {
      var existing = document.querySelector(".notification-toast");
      if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
    }

    function showNotificationToast(notification) {
      removeNotificationToast();

      var toast = make("div", "notification-toast");
      toast.setAttribute("role", "status");

      var main = make("button", "notification-toast-main");
      main.type = "button";
      main.appendChild(make("span", "notification-toast-label", "New notification"));
      main.appendChild(make("strong", "notification-toast-title", notification.title));
      main.appendChild(make("span", "notification-toast-body", notification.body));
      main.appendChild(
        make("span", "notification-toast-time", formatDateTime(notification.createdAt))
      );
      main.addEventListener("click", function () {
        removeNotificationToast();
        openNotificationDialog(notification);
      });

      var close = make("button", "notification-toast-close", "×");
      close.type = "button";
      close.setAttribute("aria-label", "Dismiss notification");
      close.addEventListener("click", removeNotificationToast);

      toast.appendChild(main);
      toast.appendChild(close);
      document.body.appendChild(toast);

      global.setTimeout(function () {
        if (toast.parentNode) toast.parentNode.removeChild(toast);
      }, 8000);
    }

    /* ---------- Local record import ---------- */

    function localRecordCount() {
      try {
        var raw = global.localStorage.getItem("bsl.db.v1");
        if (!raw) return 0;
        var snapshot = JSON.parse(raw);
        if (!snapshot) return 0;
        return (
          (snapshot.users || []).length +
          (snapshot.requests || []).length +
          (snapshot.concerns || []).length +
          (snapshot.announcements || []).length
        );
      } catch (error) {
        return 0;
      }
    }

    function updateImportButton() {
      if (!importButton) return;

      if (!BSL.isCloud || typeof BSL.migrateLocalData !== "function") {
        importButton.hidden = true;
        return;
      }

      var alreadyImported = false;
      try {
        alreadyImported = global.localStorage.getItem(importedMarkerKey) === "1";
      } catch (error) {
        alreadyImported = false;
      }

      var count = alreadyImported ? 0 : localRecordCount();
      importButton.hidden = count === 0;
      importButton.textContent =
        "Import " + count + " local record" + (count === 1 ? "" : "s");
    }

    function importLocalRecords() {
      global
        .showConfirmDialog({
          tag: "Local records",
          title: "Import this browser's records?",
          message:
            "Resident accounts, requests, concerns, and announcements saved in this browser will be copied to the centralized database. Existing records are skipped, so it is safe to run once.",
          item: localRecordCount() + " local record(s)",
          confirmLabel: "Import records",
          cancelLabel: "Not now"
        })
        .then(function (confirmed) {
          if (!confirmed) return;

          importButton.disabled = true;
          importButton.textContent = "Importing…";

          call(function () {
            return BSL.migrateLocalData();
          })
            .then(function (summary) {
              try {
                global.localStorage.setItem(importedMarkerKey, "1");
              } catch (error) {
                /* The import still succeeded. */
              }
              showAlert(
                "Import complete: " +
                  summary.users +
                  " account(s), " +
                  summary.requests +
                  " request(s), " +
                  summary.concerns +
                  " concern(s), and " +
                  summary.announcements +
                  " announcement(s).",
                "success",
                true
              );
              return Promise.all([render(), loadActivity(), loadNotifications(false)]);
            })
            .catch(function (error) {
              showAlert(error.message || "The local records could not be imported.", "error", true);
            })
            .then(function () {
              importButton.disabled = false;
              updateImportButton();
            });
        });
    }

    /* ---------- Realtime ---------- */

    function setLiveStatus(mode) {
      if (!liveStatus || !liveStatusText) return;

      var config = global.BSL_SUPABASE || {};
      if (!BSL.isCloud || config.showConnectionStatus === false) {
        liveStatus.hidden = true;
        return;
      }

      var labels = {
        live: "Live · updates sync automatically",
        connecting: "Connecting to live updates…",
        offline: "Live updates reconnecting…",
        local: "Local browser mode"
      };

      liveStatus.hidden = false;
      liveStatus.className = "live-status live-" + mode;
      liveStatusText.textContent = labels[mode] || labels.connecting;
    }

    function startRealtime() {
      if (destroyed) return;
      if (!BSL.isCloud || typeof BSL.subscribeRealtime !== "function") {
        setLiveStatus("local");
        return;
      }

      setLiveStatus("connecting");

      BSL.subscribeRealtime("admin", {
        tables: [
          { table: "notifications", filter: "audience=eq.admin" },
          { table: "notification_reads", filter: "user_id=eq." + user.id },
          { table: "service_requests" },
          { table: "concerns" },
          { table: "profiles" },
          { table: "announcements" },
          { table: "activity_logs" }
        ],
        onChange: function (payload, table) {
          if (table === "notifications") {
            loadNotifications(true);
            return;
          }
          if (table === "notification_reads") {
            loadNotifications(false);
            return;
          }
          if (table === "activity_logs") {
            loadActivity();
            scheduleRefresh();
            return;
          }
          loadActivity();
          scheduleRefresh();
        },
        onStatus: function (status) {
          if (status === "SUBSCRIBED") {
            setLiveStatus("live");
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
            setLiveStatus("offline");
          } else {
            setLiveStatus("connecting");
          }
        }
      });
    }

    function refreshEverything() {
      return Promise.all([render(), loadActivity(), loadNotifications(false)]);
    }

    /* ---------- Announcement dialog ---------- */

    function openAnnouncementDialog(announcementId) {
      announcementForm.reset();
      clearDialogAlert(announcementForm);

      var idField = document.getElementById("announcement-id");
      idField.value = "";
      document.getElementById("announcement-date").value = todayValue();
      document.getElementById("announcement-dialog-title").textContent = "New announcement";
      document.getElementById("announcement-submit").textContent = "Publish announcement";

      if (announcementId) {
        var announcement = findAnnouncement(announcementId);
        if (!announcement) {
          showAlert("That announcement could not be found.", "error", true);
          return;
        }

        idField.value = announcement.id;
        document.getElementById("announcement-title").value = announcement.title;
        document.getElementById("announcement-category").value = announcement.category;
        document.getElementById("announcement-date").value = announcement.publishedAt;
        document.getElementById("announcement-body").value = announcement.body;
        document.getElementById("announcement-dialog-title").textContent = "Edit announcement";
        document.getElementById("announcement-submit").textContent = "Save changes";
      }

      if (typeof announcementDialog.showModal === "function") {
        announcementDialog.showModal();
      } else {
        announcementDialog.setAttribute("open", "");
      }
      document.getElementById("announcement-title").focus();
    }

    /* ---------- Header ---------- */

    function updateHeader() {
      document.getElementById("admin-name").textContent = user.fullName;
      document.getElementById("admin-email").textContent = user.email;
      document.getElementById("admin-initials").textContent = initialsOf(user);
    }

    updateHeader();

    /* ---------- Events ---------- */

    documentClickHandler = function (event) {
      var notificationOpen = event.target.closest("[data-open-notification]");
      if (notificationOpen) {
        var notification = findNotification(notificationOpen.getAttribute("data-open-notification"));
        if (notification) openNotificationDialog(notification);
        return;
      }

      var notificationDelete = event.target.closest("[data-delete-notification]");
      if (notificationDelete) {
        deleteNotification(notificationDelete.getAttribute("data-delete-notification"));
        return;
      }

      var notificationToggle = event.target.closest("[data-toggle-notification]");
      if (notificationToggle) {
        setNotificationRead(
          notificationToggle.getAttribute("data-toggle-notification"),
          notificationToggle.getAttribute("data-next-read") === "1"
        );
        return;
      }

      var closeNotification = event.target.closest("[data-close-notification-dialog]");
      if (closeNotification) {
        closeNotificationDialog();
        return;
      }

      var activityView = event.target.closest("[data-view-activity-record]");
      if (activityView) {
        var parts = activityView.getAttribute("data-view-activity-record").split("|");
        focusRecord(parts[0], parts[1]);
        return;
      }

      var opener = event.target.closest("[data-open-announcement-dialog]");
      if (opener) {
        openAnnouncementDialog();
        return;
      }

      var editButton = event.target.closest("[data-edit-announcement]");
      if (editButton) {
        openAnnouncementDialog(editButton.getAttribute("data-edit-announcement"));
        return;
      }

      var deleteButton = event.target.closest("[data-delete-announcement]");
      if (deleteButton) {
        var announcementId = deleteButton.getAttribute("data-delete-announcement");
        var announcement = findAnnouncement(announcementId);
        if (!announcement) return;

        global
          .showConfirmDialog({
            tag: "Announcement",
            title: "Delete this announcement?",
            message:
              "This removes it from the public home page and announcements page. This cannot be undone.",
            item: announcement.title,
            confirmLabel: "Delete announcement",
            cancelLabel: "Keep announcement"
          })
          .then(function (confirmed) {
            if (!confirmed) return;

            call(function () {
              return BSL.deleteAnnouncement(user.id, announcementId);
            })
              .then(function () {
                return refreshEverything();
              })
              .then(function () {
                showAlert("Announcement deleted from the public website.", "info", true);
              })
              .catch(function (error) {
                showAlert(
                  error.message || "The announcement could not be deleted.",
                  "error",
                  true
                );
              });
          });
        return;
      }

      var closer = event.target.closest("[data-close-dialog]");
      if (closer) {
        var dialog = closer.closest("dialog");
        if (dialog && typeof dialog.close === "function") dialog.close();
      }
    };

    document.addEventListener("click", documentClickHandler);

    notificationBell.addEventListener("click", function (event) {
      event.stopPropagation();
      unlockAudio();
      toggleNotificationPanel();
    });

    outsideClickHandler = function (event) {
      if (!notificationPanel.hidden && !event.target.closest(".notification-wrap")) {
        closeNotificationPanel();
      }
    };

    document.addEventListener("click", outsideClickHandler);

    documentKeydownHandler = function (event) {
      if (event.key === "Escape" && !notificationPanel.hidden) {
        closeNotificationPanel();
      }
    };

    document.addEventListener("keydown", documentKeydownHandler);

    resizeHandler = function () {
      if (!notificationPanel.hidden) positionNotificationPanel();
    };

    global.addEventListener("resize", resizeHandler);

    notificationMute.addEventListener("click", function () {
      BSL.setNotificationMuted(!BSL.getNotificationMuted());
      renderMuteButton();
      if (!BSL.getNotificationMuted()) {
        unlockAudio();
        playNotificationSound();
      }
    });

    notificationMarkAll.addEventListener("click", markAllNotificationsRead);

    if (activityToggle) {
      activityToggle.addEventListener("click", function () {
        activityExpanded = !activityExpanded;
        renderActivity();
      });
    }

    notificationFilters.forEach(function (button) {
      button.addEventListener("click", function () {
        notificationFilter = button.getAttribute("data-notification-filter");
        renderNotifications();
      });
    });

    if (notificationClearRead) {
      notificationClearRead.addEventListener("click", deleteReadNotifications);
    }

    if (notificationClearAll) {
      notificationClearAll.addEventListener("click", deleteAllNotifications);
    }

    if (notificationDialog) {
      notificationDialog.addEventListener("click", function (event) {
        if (event.target === notificationDialog) closeNotificationDialog();
      });
    }

    notificationOpenRecord.addEventListener("click", function () {
      var notification = findNotification(activeNotificationId);
      if (!notification) return;
      closeNotificationDialog();
      focusRecord(notification.recordType, notification.recordId);
    });

    if (announcementDialog) {
      announcementDialog.addEventListener("click", function (event) {
        if (event.target === announcementDialog) announcementDialog.close();
      });
    }

    announcementForm.addEventListener("submit", function (event) {
      event.preventDefault();
      clearDialogAlert(announcementForm);

      var announcementId = document.getElementById("announcement-id").value;
      var announcementInput = {
        title: document.getElementById("announcement-title").value,
        category: document.getElementById("announcement-category").value,
        publishedAt: document.getElementById("announcement-date").value,
        body: document.getElementById("announcement-body").value
      };

      var submitButton = document.getElementById("announcement-submit");
      var submitLabel = submitButton.textContent;
      submitButton.disabled = true;
      submitButton.textContent = "Saving…";

      call(function () {
        if (announcementId) {
          return BSL.updateAnnouncement(user.id, announcementId, announcementInput);
        }
        return BSL.createAnnouncement(user.id, announcementInput);
      })
        .then(function () {
          announcementDialog.close();
          return refreshEverything();
        })
        .then(function () {
          showAlert(
            announcementId
              ? "Announcement updated. The public announcements page now shows the new version."
              : "Announcement published. It is now visible on the public announcements page and home page.",
            "success",
            true
          );
        })
        .catch(function (error) {
          showDialogAlert(
            announcementForm,
            error.message || "The announcement could not be saved."
          );
        })
        .then(function () {
          submitButton.disabled = false;
          submitButton.textContent = submitLabel;
        });
    });

    requestsList.addEventListener("change", function (event) {
      var select = event.target.closest("[data-request-status]");
      if (!select) return;

      var nextStatus = select.value;
      var requestId = select.getAttribute("data-request-status");
      select.disabled = true;

      call(function () {
        return BSL.updateRequestStatus(user.id, requestId, nextStatus);
      })
        .then(function () {
          return refreshEverything();
        })
        .then(function () {
          showAlert(
            "Service request status changed to “" +
              nextStatus +
              "”. The resident's portal has been updated.",
            "success",
            true
          );
        })
        .catch(function (error) {
          select.disabled = false;
          showAlert(error.message || "The request status could not be updated.", "error", true);
          return render();
        });
    });

    requestsList.addEventListener("click", function (event) {
      var button = event.target.closest("[data-delete-admin-request]");
      if (!button) return;

      var requestId = button.getAttribute("data-delete-admin-request");
      var request =
        state.requests.filter(function (item) {
          return item.id === requestId;
        })[0] || null;
      if (!request) return;

      global
        .showConfirmDialog({
          tag: "Service request",
          title: "Delete this service request?",
          message:
            "This permanently deletes the request from the database and removes it from the resident's portal. This cannot be undone.",
          item: request.type + " · " + request.referenceNo + " · " + request.residentName,
          confirmLabel: "Delete request",
          cancelLabel: "Keep request"
        })
        .then(function (confirmed) {
          if (!confirmed) return;

          call(function () {
            return BSL.deleteRequestAsAdmin(user.id, requestId);
          })
            .then(function () {
              return refreshEverything();
            })
            .then(function () {
              showAlert("Service request permanently deleted.", "success", true);
            })
            .catch(function (error) {
              showAlert(error.message || "The service request could not be deleted.", "error", true);
            });
        });
    });

    concernsList.addEventListener("click", function (event) {
      var deleteButton = event.target.closest("[data-delete-admin-concern]");
      if (deleteButton) {
        var concernId = deleteButton.getAttribute("data-delete-admin-concern");
        var concern =
          state.concerns.filter(function (item) {
            return item.id === concernId;
          })[0] || null;
        if (!concern) return;

        global
          .showConfirmDialog({
            tag: "Concern",
            title: "Delete this concern?",
            message:
              "This permanently deletes the concern from the database and removes it from the resident's portal. This cannot be undone.",
            item: concern.subject + " · " + concern.referenceNo + " · " + concern.residentName,
            confirmLabel: "Delete concern",
            cancelLabel: "Keep concern"
          })
          .then(function (confirmed) {
            if (!confirmed) return;

            call(function () {
              return BSL.deleteConcernAsAdmin(user.id, concernId);
            })
              .then(function () {
                return refreshEverything();
              })
              .then(function () {
                showAlert("Concern permanently deleted.", "success", true);
              })
              .catch(function (error) {
                showAlert(error.message || "The concern could not be deleted.", "error", true);
              });
          });
        return;
      }

      var button = event.target.closest("[data-save-concern]");
      if (!button) return;

      var saveConcernId = button.getAttribute("data-save-concern");
      var container = button.closest(".admin-record");
      var statusSelect = container.querySelector("[data-concern-status]");
      var responseField = container.querySelector("[data-concern-response]");

      button.disabled = true;
      button.textContent = "Saving…";

      call(function () {
        return BSL.updateConcernStatus(
          user.id,
          saveConcernId,
          statusSelect.value,
          responseField.value
        );
      })
        .then(function () {
          return refreshEverything();
        })
        .then(function () {
          showAlert(
            "Concern updated. The resident can now see the new status and response in their portal.",
            "success",
            true
          );
        })
        .catch(function (error) {
          button.disabled = false;
          button.textContent = "Save concern update";
          showAlert(error.message || "The concern could not be updated.", "error", true);
        });
    });

    residentsList.addEventListener("click", function (event) {
      var button = event.target.closest("[data-set-role]");
      if (!button) return;

      var targetId = button.getAttribute("data-set-role");
      var nextRole = button.getAttribute("data-next-role");
      var residentName = button
        .closest(".admin-record")
        .querySelector("h3")
        .textContent.replace(/\s*(Administrator|Resident)\s*$/, "")
        .trim();

      var isPromotion = nextRole === "admin";

      global
        .showConfirmDialog({
          tag: isPromotion ? "Administrator access" : "Resident account",
          title: isPromotion ? "Give administrator access?" : "Remove administrator access?",
          message: isPromotion
            ? "This lets " +
              residentName +
              " manage all residents, requests, concerns, and announcements."
            : "This removes " +
              residentName +
              "'s access to the admin panel and administrator tools.",
          item: residentName,
          confirmLabel: isPromotion ? "Make admin" : "Remove admin",
          cancelLabel: "Keep current role"
        })
        .then(function (confirmed) {
          if (!confirmed) return;

          button.disabled = true;

          call(function () {
            return BSL.setUserRole(user.id, targetId, nextRole);
          })
            .then(function () {
              return refreshEverything();
            })
            .then(function () {
              showAlert(
                isPromotion
                  ? residentName + " is now an administrator."
                  : residentName + " is now a resident account.",
                "success",
                true
              );
            })
            .catch(function (error) {
              button.disabled = false;
              showAlert(error.message || "The account role could not be changed.", "error", true);
            });
        });
    });

    if (importButton) {
      importButton.addEventListener("click", importLocalRecords);
    }

    document.getElementById("admin-logout").addEventListener("click", function () {
      loggingOut = true;
      call(function () {
        return BSL.logout();
      }).then(function () {
        go("index.html", true);
      });
    });

    if (typeof BSL.onAuthChange === "function") {
      authUnsubscribe = BSL.onAuthChange(function (profile) {
        if (!profile) {
          if (!loggingOut) go("login.html?next=admin.html", true);
          return;
        }

        user = profile;
        updateHeader();

        if (user.role !== "admin") {
          BSL.flash("Administrator access is required to open the admin panel.", "error");
          go("portal.html", true);
          return;
        }

        render();
        loadNotifications(false);
      });
    }

    visibilityHandler = function () {
      if (document.hidden) return;
      loadNotifications(true);
      loadActivity();
      render();
    };

    document.addEventListener("visibilitychange", visibilityHandler);

    renderMuteButton();
    updateImportButton();
    updateHeader();

    refreshEverything().then(startRealtime);

    intervalId = global.setInterval(function () {
      if (document.hidden) return;
      loadNotifications(true);
      loadActivity();
      render();
    }, 45000);

    var flash = BSL.consumeFlash();
    if (flash && flash.message) {
      showAlert(flash.message, flash.type || "info", false);
    }

    return function cleanup() {
      destroyed = true;
      removeNotificationToast();
      if (refreshTimer) {
        global.clearTimeout(refreshTimer);
        refreshTimer = null;
      }
      if (intervalId) {
        global.clearInterval(intervalId);
        intervalId = null;
      }
      if (documentClickHandler) {
        document.removeEventListener("click", documentClickHandler);
        documentClickHandler = null;
      }
      if (outsideClickHandler) {
        document.removeEventListener("click", outsideClickHandler);
        outsideClickHandler = null;
      }
      if (documentKeydownHandler) {
        document.removeEventListener("keydown", documentKeydownHandler);
        documentKeydownHandler = null;
      }
      if (resizeHandler) {
        global.removeEventListener("resize", resizeHandler);
        resizeHandler = null;
      }
      if (visibilityHandler) {
        document.removeEventListener("visibilitychange", visibilityHandler);
        visibilityHandler = null;
      }
      if (authUnsubscribe) {
        authUnsubscribe();
        authUnsubscribe = null;
      }
      if (typeof BSL.unsubscribeRealtime === "function") {
        BSL.unsubscribeRealtime("admin");
      }
      if (audioContext && typeof audioContext.close === "function") {
        try {
          audioContext.close();
        } catch (error) {
          /* ignore */
        }
      }
      audioContext = null;
    };
  }

  var activeCleanup = null;

  function mountAdminPage() {
    if (activeCleanup) {
      activeCleanup();
      activeCleanup = null;
    }
    activeCleanup = startAdminPage();
  }

  function destroyAdminPage() {
    if (!activeCleanup) return;
    var cleanup = activeCleanup;
    activeCleanup = null;
    cleanup();
  }

  if (BSL.router && typeof BSL.router.register === "function") {
    BSL.router.register(
      "admin",
      {
        mount: mountAdminPage,
        destroy: destroyAdminPage
      },
      ["admin"]
    );
  } else if (BSL.ready && typeof BSL.ready.then === "function") {
    BSL.ready.then(startAdminPage, startAdminPage);
  } else {
    startAdminPage();
  }
})(window);
