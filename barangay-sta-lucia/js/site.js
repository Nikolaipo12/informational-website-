/* Shared header behaviour, confirmation dialog, and page helpers. */
(function (global) {
  "use strict";

  var BSL = global.BSL;
  if (!BSL) return;

  var body = document.body;
  var reduceMotion =
    typeof global.matchMedia === "function" &&
    global.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function currentPage() {
    return (body && body.getAttribute("data-page")) || "home";
  }

  /* ---------- Portal links ---------- */

  function updatePortalLinks() {
    var user = BSL.getCurrentUser ? BSL.getCurrentUser() : null;
    var isPortalPage = currentPage() === "portal";

    Array.prototype.forEach.call(
      document.querySelectorAll('a.cta-button[href="portal.html"]'),
      function (link) {
        if (user) {
          link.textContent = "My Portal";
        } else if (!isPortalPage) {
          link.textContent = "Resident Login";
        } else {
          link.textContent = "Resident Portal";
        }
      }
    );
  }

  updatePortalLinks();
  if (BSL.ready && typeof BSL.ready.then === "function") {
    BSL.ready.then(updatePortalLinks);
  }
  if (typeof BSL.onAuthChange === "function") {
    BSL.onAuthChange(updatePortalLinks);
  }

  /* ---------- Shared confirmation dialog ---------- */

  var confirmDialog = null;
  var confirmResolve = null;

  function buildConfirmDialog() {
    var dialog = document.createElement("dialog");
    dialog.className = "form-dialog confirm-dialog";
    dialog.id = "site-confirm-dialog";
    dialog.setAttribute("aria-labelledby", "site-confirm-title");
    dialog.setAttribute("aria-describedby", "site-confirm-message");

    var head = document.createElement("div");
    head.className = "dialog-head";

    var headText = document.createElement("div");
    var tag = document.createElement("span");
    tag.className = "pill";
    tag.id = "site-confirm-tag";
    var title = document.createElement("h2");
    title.id = "site-confirm-title";
    var message = document.createElement("p");
    message.id = "site-confirm-message";
    headText.appendChild(tag);
    headText.appendChild(title);
    headText.appendChild(message);

    var close = document.createElement("button");
    close.type = "button";
    close.className = "dialog-close";
    close.setAttribute("aria-label", "Close confirmation");
    close.setAttribute("data-confirm-cancel", "");
    close.textContent = "×";

    head.appendChild(headText);
    head.appendChild(close);

    var content = document.createElement("div");
    content.className = "dialog-body";
    var item = document.createElement("div");
    item.className = "confirmation-item";
    item.id = "site-confirm-item";
    content.appendChild(item);

    var actions = document.createElement("div");
    actions.className = "dialog-actions";

    var cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "secondary-button";
    cancel.setAttribute("data-confirm-cancel", "");
    cancel.textContent = "Keep";

    var accept = document.createElement("button");
    accept.type = "button";
    accept.className = "form-button danger-button";
    accept.setAttribute("data-confirm-accept", "");
    accept.textContent = "Confirm";

    actions.appendChild(cancel);
    actions.appendChild(accept);

    dialog.appendChild(head);
    dialog.appendChild(content);
    dialog.appendChild(actions);

    function settle(result) {
      if (!confirmResolve) return;
      var resolve = confirmResolve;
      confirmResolve = null;
      if (typeof dialog.close === "function") dialog.close();
      else dialog.removeAttribute("open");
      resolve(result);
    }

    dialog.addEventListener("click", function (event) {
      if (event.target === dialog) settle(false);
    });

    dialog.addEventListener("keydown", function (event) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      settle(false);
    });

    // Covers the browser's native close behaviour.
    dialog.addEventListener("close", function () {
      if (!confirmResolve) return;
      var resolve = confirmResolve;
      confirmResolve = null;
      resolve(false);
    });

    Array.prototype.forEach.call(
      dialog.querySelectorAll("[data-confirm-cancel]"),
      function (button) {
        button.addEventListener("click", function () {
          settle(false);
        });
      }
    );

    accept.addEventListener("click", function () {
      settle(true);
    });

    document.body.appendChild(dialog);
    return dialog;
  }

  function showConfirmDialog(options) {
    var settings = options || {};

    return new Promise(function (resolve) {
      if (!confirmDialog) confirmDialog = buildConfirmDialog();

      if (typeof confirmDialog.showModal !== "function") {
        resolve(global.confirm(settings.message || settings.title || "Are you sure?"));
        return;
      }

      var tag = confirmDialog.querySelector("#site-confirm-tag");
      var title = confirmDialog.querySelector("#site-confirm-title");
      var message = confirmDialog.querySelector("#site-confirm-message");
      var item = confirmDialog.querySelector("#site-confirm-item");
      var cancel = confirmDialog.querySelector("[data-confirm-cancel].secondary-button");
      var accept = confirmDialog.querySelector("[data-confirm-accept]");

      tag.textContent = settings.tag || "Please confirm";
      tag.style.display = settings.tag ? "" : "none";
      title.textContent = settings.title || "Are you sure?";
      message.textContent = settings.message || "";
      message.style.display = settings.message ? "" : "none";
      item.textContent = settings.item || "";
      item.style.display = settings.item ? "" : "none";
      cancel.textContent = settings.cancelLabel || "Keep";
      accept.textContent = settings.confirmLabel || "Confirm";

      confirmResolve = resolve;
      confirmDialog.showModal();
      cancel.focus();
    });
  }

  global.showConfirmDialog = showConfirmDialog;

  /* ---------- Mobile navigation ---------- */

  function menuParts() {
    return {
      toggle: document.getElementById("nav-toggle"),
      button: document.querySelector(".menu-toggle"),
      menu: document.querySelector(".mobile-menu"),
      close: document.querySelector(".mobile-menu-close")
    };
  }

  function menuOpen() {
    var parts = menuParts();
    return !!(parts.toggle && parts.toggle.checked);
  }

  function setMenuState(open, options) {
    var parts = menuParts();
    if (!parts.toggle || !parts.button || !parts.menu) return;

    var settings = options || {};
    var isOpen = !!open;

    parts.toggle.checked = isOpen;
    body.classList.toggle("menu-open", isOpen);

    parts.button.setAttribute("aria-expanded", isOpen ? "true" : "false");
    var label = parts.button.querySelector(".menu-toggle-label");
    if (label) {
      label.textContent = isOpen ? "Close menu" : "Open menu";
    }

    parts.menu.setAttribute("aria-hidden", isOpen ? "false" : "true");
    if ("inert" in parts.menu) parts.menu.inert = !isOpen;

    if (
      !isOpen &&
      (parts.menu.contains(document.activeElement) || document.activeElement === parts.toggle) &&
      parts.button.offsetParent !== null
    ) {
      parts.button.focus({ preventScroll: true });
    }

    if (isOpen && settings.focus) {
      global.setTimeout(function () {
        if (!menuOpen()) return;
        var first = parts.close || parts.menu.querySelector("a");
        if (first) first.focus({ preventScroll: true });
      }, 80);
    }
  }

  function initMenu() {
    var parts = menuParts();
    if (!parts.toggle || !parts.button || !parts.menu) return;

    if (!parts.menu.id) parts.menu.id = "mobile-menu";

    // The checkbox is only the CSS state carrier; the labels are the controls.
    parts.toggle.setAttribute("tabindex", "-1");

    parts.button.setAttribute("role", "button");
    parts.button.setAttribute("tabindex", "0");
    parts.button.setAttribute("aria-controls", parts.menu.id);

    if (parts.close) {
      parts.close.setAttribute("role", "button");
      parts.close.setAttribute("tabindex", "0");
    }

    setMenuState(false, { focus: false });
  }

  document.addEventListener("click", function (event) {
    var button = event.target.closest ? event.target.closest(".menu-toggle") : null;
    if (button) {
      event.preventDefault();
      setMenuState(!menuOpen(), { focus: false });
      return;
    }

    var close = event.target.closest ? event.target.closest(".mobile-menu-close") : null;
    if (close) {
      event.preventDefault();
      setMenuState(false, { focus: false });
      return;
    }

    var scrim = event.target.closest ? event.target.closest(".nav-scrim") : null;
    if (scrim && menuOpen()) {
      event.preventDefault();
      setMenuState(false, { focus: false });
      return;
    }

    if (menuOpen()) {
      var menu = document.querySelector(".mobile-menu");
      var toggleButton = document.querySelector(".menu-toggle");
      if (
        menu &&
        !menu.contains(event.target) &&
        !(toggleButton && toggleButton.contains(event.target))
      ) {
        setMenuState(false, { focus: false });
      }
    }

    var requestLink = event.target.closest
      ? event.target.closest("[data-request-type]")
      : null;
    if (requestLink) {
      selectServiceType(requestLink.getAttribute("data-request-type"));
    }
  });

  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape" && menuOpen()) {
      event.preventDefault();
      setMenuState(false, { focus: false });
      return;
    }

    var button = event.target.closest ? event.target.closest(".menu-toggle") : null;
    if (button && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      setMenuState(!menuOpen(), { focus: true });
      return;
    }

    var close = event.target.closest ? event.target.closest(".mobile-menu-close") : null;
    if (close && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      setMenuState(false, { focus: false });
      return;
    }

    if (event.key !== "Tab" || !menuOpen()) return;

    var menu = document.querySelector(".mobile-menu");
    if (!menu) return;

    var focusables = Array.prototype.filter.call(
      menu.querySelectorAll('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'),
      function (element) {
        return element.offsetParent !== null;
      }
    );
    if (!focusables.length) return;

    var first = focusables[0];
    var last = focusables[focusables.length - 1];

    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  if (typeof global.matchMedia === "function") {
    var desktopQuery = global.matchMedia("(min-width: 1181px)");
    var handleDesktopChange = function (event) {
      if (event.matches && menuOpen()) setMenuState(false, { focus: false });
    };
    if (desktopQuery.addEventListener) desktopQuery.addEventListener("change", handleDesktopChange);
    else if (desktopQuery.addListener) desktopQuery.addListener(handleDesktopChange);
  }

  global.addEventListener("pageshow", function () {
    initMenu();
  });

  /* ---------- Live barangay hall status ---------- */

  var HALL_OPEN_MINUTES = 8 * 60;
  var HALL_CLOSE_MINUTES = 17 * 60;

  function getManilaTimeParts() {
    var now = new Date();
    if (typeof Intl === "undefined" || !Intl.DateTimeFormat) {
      return { weekday: now.getDay(), minutes: now.getHours() * 60 + now.getMinutes() };
    }

    try {
      var parts = new Intl.DateTimeFormat("en-US", {
        timeZone: "Asia/Manila",
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23"
      }).formatToParts(now);
      var values = {};
      parts.forEach(function (part) {
        values[part.type] = part.value;
      });
      var weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
      return {
        weekday: weekdays.indexOf(values.weekday),
        minutes: Number(values.hour) * 60 + Number(values.minute)
      };
    } catch (error) {
      return { weekday: now.getDay(), minutes: now.getHours() * 60 + now.getMinutes() };
    }
  }

  function updateHallStatus() {
    var hallStatuses = document.querySelectorAll("[data-hall-status]");
    if (!hallStatuses.length) return;

    var manila = getManilaTimeParts();
    var isWeekday = manila.weekday >= 1 && manila.weekday <= 5;
    var isOpen =
      isWeekday &&
      manila.minutes >= HALL_OPEN_MINUTES &&
      manila.minutes < HALL_CLOSE_MINUTES;

    Array.prototype.forEach.call(hallStatuses, function (status) {
      var state = status.querySelector("[data-hall-status-state]");
      status.classList.toggle("is-open", isOpen);
      status.classList.toggle("is-closed", !isOpen);
      status.setAttribute("aria-atomic", "true");
      if (state) state.textContent = isOpen ? "Open" : "Closed";
    });
  }

  updateHallStatus();
  global.setInterval(updateHallStatus, 60000);
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) updateHallStatus();
  });

  /* ---------- Service request preselect ---------- */

  function selectServiceType(type) {
    var select = document.getElementById("service-type");
    if (!select || !type) return;

    var matched = false;
    Array.prototype.forEach.call(select.options, function (option) {
      if (option.value === type || option.textContent === type) {
        select.value = option.value;
        matched = true;
      }
    });

    if (matched && typeof Event === "function") {
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }

  function applyRequestedService() {
    try {
      var requestedService = new URLSearchParams(global.location.search).get("request");
      if (requestedService) selectServiceType(requestedService);
    } catch (error) {
      /* URLSearchParams unavailable; the form remains usable */
    }
  }

  /* ---------- Hash navigation ---------- */

  function scrollToHash(hash) {
    if (!hash || hash.length < 2) return;

    var id = hash.slice(1);
    try {
      id = decodeURIComponent(id);
    } catch (error) {
      /* keep the raw fragment */
    }

    var target = document.getElementById(id);
    if (!target) return;

    var header = document.querySelector("header");
    var offset = header ? header.getBoundingClientRect().height + 20 : 0;
    var top = target.getBoundingClientRect().top + global.pageYOffset - offset;
    global.scrollTo(0, Math.max(0, top));
  }

  /* ---------- Page lifecycle ---------- */

  function settlePage() {
    global.setTimeout(function () {
      body.classList.add("page-ready");
    }, 700);
  }

  function initPage() {
    initMenu();
    updatePortalLinks();
    updateHallStatus();
    applyRequestedService();
  }

  var root = document.documentElement;
  var arrivingWithTransition = root.classList.contains("page-arriving");

  function revealArrivingPage() {
    if (!root.classList.contains("page-arriving")) return;
    root.classList.add("page-revealing");
    global.setTimeout(function () {
      root.classList.remove("page-arriving", "page-revealing");
    }, 620);
  }

  if (reduceMotion) {
    root.classList.remove("page-arriving", "page-revealing");
  } else if (arrivingWithTransition) {
    if (global.requestAnimationFrame) global.requestAnimationFrame(revealArrivingPage);
    else global.setTimeout(revealArrivingPage, 30);
  }

  if (global.location.hash) {
    if (document.readyState === "complete") {
      global.setTimeout(function () {
        scrollToHash(global.location.hash);
      }, 0);
    } else {
      global.addEventListener("load", function () {
        global.setTimeout(function () {
          scrollToHash(global.location.hash);
        }, 0);
      });
    }
  }

  BSL.site = {
    initPage: initPage,
    updatePortalLinks: updatePortalLinks,
    updateHallStatus: updateHallStatus,
    scrollToHash: scrollToHash,
    selectServiceType: selectServiceType
  };

  initMenu();
  settlePage();
})(window);
