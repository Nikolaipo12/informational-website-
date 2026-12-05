/* Public announcement lists, rendered from the resident database. */
(function (global) {
  "use strict";

  var BSL = global.BSL;
  if (!BSL) return;

  function startAnnouncementsPage() {
    var announcements = [];
    var applyFilter = function () {};
    var refreshTimer = null;
    var documentClickHandler = null;
    var authUnsubscribe = null;
    var destroyed = false;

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

    function readTime(body) {
      var words = String(body || "").trim().split(/\s+/).filter(Boolean).length;
      return Math.max(1, Math.ceil(words / 200));
    }

    function excerpt(text, maxLength) {
      var value = String(text || "").trim();
      if (value.length <= maxLength) return value;
      return value.slice(0, maxLength).replace(/\s+\S*$/, "") + "…";
    }

    function announcementCard(announcement, withDialog) {
      var card = make("article", "notice");
      card.setAttribute("data-category", announcement.category);

      card.appendChild(make("span", "pill", announcement.category));
      card.appendChild(make("h3", null, announcement.title));
      card.appendChild(
        make("div", "meta", "Post date: " + BSL.formatDate(announcement.publishedAt))
      );
      card.appendChild(make("p", null, excerpt(announcement.body, 190)));

      var footer = make("div", "footer-row");
      footer.appendChild(make("span", null, readTime(announcement.body) + " min read"));

      if (withDialog) {
        var button = make("button", "small-button", "Read more");
        button.type = "button";
        button.setAttribute("data-read-announcement", announcement.id);
        footer.appendChild(button);
      } else {
        var link = make("a", "small-button", "Read update");
        link.href = "announcements.html";
        footer.appendChild(link);
      }

      card.appendChild(footer);
      return card;
    }

    function emptyNotice(message) {
      var box = make("div", "panel-empty announcement-empty");
      box.appendChild(make("strong", null, "No announcements yet"));
      box.appendChild(make("p", null, message || "New barangay announcements will appear here."));
      return box;
    }

    function renderPage() {
      var grid = document.getElementById("announcements-grid");
      if (!grid) return;

      grid.textContent = "";

      if (announcements.length === 0) {
        grid.appendChild(emptyNotice("Please check back soon for community updates."));
        return;
      }

      var fragment = document.createDocumentFragment();
      announcements.forEach(function (announcement) {
        fragment.appendChild(announcementCard(announcement, true));
      });
      grid.appendChild(fragment);
    }

    function renderRecent() {
      var grid = document.getElementById("recent-announcements");
      if (!grid) return;

      var recent = announcements.slice(0, 3);
      grid.textContent = "";

      if (recent.length === 0) {
        grid.appendChild(emptyNotice("New community updates will appear here."));
        return;
      }

      var fragment = document.createDocumentFragment();
      recent.forEach(function (announcement) {
        fragment.appendChild(announcementCard(announcement, false));
      });
      grid.appendChild(fragment);
    }

    function refresh() {
      if (destroyed) return Promise.resolve();
      return call(function () {
        return BSL.listAnnouncements();
      })
        .then(function (items) {
          announcements = items || [];
        })
        .catch(function () {
          announcements = [];
        })
        .then(function () {
          renderPage();
          renderRecent();
          applyFilter();
        });
    }

    function scheduleRefresh() {
      if (refreshTimer) global.clearTimeout(refreshTimer);
      refreshTimer = global.setTimeout(function () {
        refreshTimer = null;
        refresh();
      }, 350);
    }

    function initDialog() {
      var dialog = document.getElementById("announcement-dialog");
      if (!dialog) return;

      var title = document.getElementById("announcement-detail-title");
      var category = document.getElementById("announcement-detail-category");
      var meta = document.getElementById("announcement-detail-meta");
      var body = document.getElementById("announcement-detail-body");

      function closeDialog() {
        if (typeof dialog.close === "function") dialog.close();
        else dialog.removeAttribute("open");
      }

      documentClickHandler = function (event) {
        var button = event.target.closest("[data-read-announcement]");
        if (!button) return;

        var id = button.getAttribute("data-read-announcement");
        var announcement = announcements.filter(function (item) {
          return item.id === id;
        })[0];
        if (!announcement) return;

        title.textContent = announcement.title;
        category.textContent = announcement.category;
        meta.textContent =
          "Posted " +
          BSL.formatDate(announcement.publishedAt) +
          " · " +
          readTime(announcement.body) +
          " min read";
        body.textContent = announcement.body;

        if (typeof dialog.showModal === "function") dialog.showModal();
        else dialog.setAttribute("open", "");
      };

      document.addEventListener("click", documentClickHandler);

      Array.prototype.forEach.call(
        dialog.querySelectorAll("[data-close-announcement]"),
        function (button) {
          button.addEventListener("click", closeDialog);
        }
      );

      dialog.addEventListener("click", function (event) {
        if (event.target === dialog) closeDialog();
      });
    }

    function initFilters() {
      var grid = document.getElementById("announcements-grid");
      var inputs = document.querySelectorAll(".filter-input");
      var status = document.getElementById("announcement-filter-status");
      if (!grid || !inputs.length) return;

      applyFilter = function () {
        var checked = document.querySelector(".filter-input:checked");
        var category = checked ? checked.value : "All";
        var cards = Array.prototype.slice.call(grid.querySelectorAll(".notice"));
        var visible = 0;

        cards.forEach(function (card) {
          var matches =
            category === "All" || card.getAttribute("data-category") === category;
          card.hidden = !matches;
          if (matches) visible += 1;
        });

        var empty = grid.querySelector("[data-filter-empty]");
        if (visible === 0 && cards.length > 0) {
          if (!empty) {
            empty = make("div", "panel-empty announcement-empty");
            empty.setAttribute("data-filter-empty", "");
            empty.appendChild(make("strong", null, "No matching announcements"));
            empty.appendChild(
              make("p", null, "Try another category or choose All.")
            );
            grid.appendChild(empty);
          }
          empty.hidden = false;
        } else if (empty) {
          empty.hidden = true;
        }

        if (status) {
          status.textContent =
            "Showing " +
            visible +
            " announcement" +
            (visible === 1 ? "" : "s") +
            (category === "All" ? "." : " in " + category + ".");
        }
      };

      Array.prototype.forEach.call(inputs, function (input) {
        input.addEventListener("change", applyFilter);
      });
      applyFilter();
    }

    function startRealtime() {
      if (!BSL.isCloud || typeof BSL.subscribeRealtime !== "function") return;
      if (typeof BSL.getCurrentUser === "function" && !BSL.getCurrentUser()) return;

      BSL.subscribeRealtime("announcements", {
        tables: [{ table: "announcements" }],
        onChange: scheduleRefresh
      });
    }

    initFilters();
    initDialog();
    refresh().then(startRealtime);

    if (typeof BSL.onAuthChange === "function") {
      authUnsubscribe = BSL.onAuthChange(function (profile) {
        if (profile) {
          startRealtime();
          refresh();
        }
      });
    }

    return function cleanup() {
      destroyed = true;
      if (refreshTimer) {
        global.clearTimeout(refreshTimer);
        refreshTimer = null;
      }
      if (documentClickHandler) {
        document.removeEventListener("click", documentClickHandler);
        documentClickHandler = null;
      }
      if (authUnsubscribe) {
        authUnsubscribe();
        authUnsubscribe = null;
      }
      if (typeof BSL.unsubscribeRealtime === "function") {
        BSL.unsubscribeRealtime("announcements");
      }
    };
  }

  var activeCleanup = null;

  function mountAnnouncementsPage() {
    if (activeCleanup) {
      activeCleanup();
      activeCleanup = null;
    }
    activeCleanup = startAnnouncementsPage();
  }

  function destroyAnnouncementsPage() {
    if (!activeCleanup) return;
    var cleanup = activeCleanup;
    activeCleanup = null;
    cleanup();
  }

  if (BSL.router && typeof BSL.router.register === "function") {
    BSL.router.register(
      "announcements",
      {
        mount: mountAnnouncementsPage,
        destroy: destroyAnnouncementsPage
      },
      ["home", "announcements"]
    );
  } else if (BSL.ready && typeof BSL.ready.then === "function") {
    BSL.ready.then(startAnnouncementsPage, startAnnouncementsPage);
  } else {
    startAnnouncementsPage();
  }
})(window);
