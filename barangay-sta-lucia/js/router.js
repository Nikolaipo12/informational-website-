/* Client-side navigation for the static barangay portal.
   Swaps the header, main content, and page dialogs without asking the
   browser to load a new document. Shared scripts stay loaded once; each
   page script registers a small mount/destroy module. */
(function (global) {
  "use strict";

  var BSL = global.BSL;
  if (!BSL) return;

  // file:// pages cannot be fetched reliably, so keep normal navigation there.
  if (global.location.protocol !== "http:" && global.location.protocol !== "https:") {
    return;
  }

  var SHARED_SCRIPTS = {
    "js/vendor/supabase.js": true,
    "js/supabase-config.js": true,
    "js/db.js": true,
    "js/cloud.js": true,
    "js/site.js": true,
    "js/router.js": true
  };

  var modules = {};
  var waiters = {};
  var loadedScripts = {};
  var cache = {};
  var inFlight = {};
  var currentModule = null;
  var routeSequence = 0;
  var started = false;
  var renderedUrl = global.location.href;
  var CACHE_MS = 30000;
  var reduceMotion =
    typeof global.matchMedia === "function" &&
    global.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var MIN_LOADER_MS = reduceMotion ? 0 : 360;

  function pageKey(body, url) {
    var explicit = body && body.getAttribute("data-page");
    if (explicit) return explicit;

    var path;
    try {
      path = new URL(url || global.location.href, global.location.href).pathname;
    } catch (error) {
      path = global.location.pathname;
    }

    var file = String(path || "").split("/").pop().toLowerCase();
    if (!file || file === "index.html") return "home";
    return file.replace(/\.html$/, "");
  }

  function scriptName(src) {
    var file = String(src || "").split("?")[0].split("#")[0].split("/").pop();
    return file.replace(/\.js$/i, "");
  }

  function absoluteUrl(src) {
    try {
      return new URL(src, global.location.href).href;
    } catch (error) {
      return String(src || "");
    }
  }

  function isSharedScript(src) {
    var path = String(src || "")
      .replace(/^https?:\/\/[^/]+/i, "")
      .replace(/^\.?\//, "");
    return !!SHARED_SCRIPTS[path];
  }

  function markExistingScripts() {
    Array.prototype.forEach.call(document.querySelectorAll("script[src]"), function (script) {
      loadedScripts[absoluteUrl(script.src)] = true;
    });
  }

  function register(name, module, pages) {
    if (!name || !module) return;
    module.name = name;
    module.pages = pages || [];
    modules[name] = module;

    if (waiters[name]) {
      var waiter = waiters[name];
      delete waiters[name];
      waiter.resolve(module);
    }
  }

  function waitForModule(name) {
    if (modules[name]) return Promise.resolve(modules[name]);

    return new Promise(function (resolve, reject) {
      var timer = global.setTimeout(function () {
        delete waiters[name];
        reject(new Error("Page script did not register: " + name));
      }, 6000);

      waiters[name] = {
        resolve: function (module) {
          global.clearTimeout(timer);
          resolve(module);
        },
        reject: function (error) {
          global.clearTimeout(timer);
          reject(error);
        }
      };
    });
  }

  function moduleForPage(key) {
    var names = Object.keys(modules);
    for (var i = 0; i < names.length; i += 1) {
      var module = modules[names[i]];
      if (module.pages && module.pages.indexOf(key) !== -1) return module;
    }
    return null;
  }

  function pageScripts(doc) {
    var scripts = doc.querySelectorAll("script[src]");
    var result = [];

    Array.prototype.forEach.call(scripts, function (script) {
      var src = script.getAttribute("src");
      if (!src || isSharedScript(src)) return;
      result.push(src);
    });

    return result;
  }

  function loadScript(src) {
    var name = scriptName(src);
    if (modules[name]) return Promise.resolve(modules[name]);

    var absolute = absoluteUrl(src);
    if (loadedScripts[absolute]) return waitForModule(name);

    loadedScripts[absolute] = true;

    return new Promise(function (resolve, reject) {
      var script = document.createElement("script");
      script.src = src;
      script.async = false;

      script.onload = function () {
        resolve();
      };

      script.onerror = function () {
        delete loadedScripts[absolute];
        reject(new Error("Could not load page script: " + src));
      };

      document.body.appendChild(script);
    }).then(function () {
      return waitForModule(name);
    });
  }

  function loadPageScripts(scripts) {
    var chain = Promise.resolve();

    scripts.forEach(function (src) {
      chain = chain.then(function () {
        return loadScript(src);
      });
    });

    return chain;
  }

  function fetchPage(url) {
    var cached = cache[url];
    if (cached && Date.now() - cached.time < CACHE_MS) {
      return Promise.resolve(cached.html);
    }

    if (inFlight[url]) return inFlight[url];

    var request = global
      .fetch(url, {
        credentials: "same-origin",
        cache: "no-cache",
        headers: { "X-Requested-With": "BSL-Router" }
      })
      .then(function (response) {
        if (!response.ok) throw new Error("Navigation request failed: " + response.status);
        return response.text();
      })
      .then(function (html) {
        cache[url] = { html: html, time: Date.now() };
        delete inFlight[url];
        return html;
      })
      .catch(function (error) {
        delete inFlight[url];
        throw error;
      });

    inFlight[url] = request;
    return request;
  }

  function scrollToHash(hash) {
    if (BSL.site && typeof BSL.site.scrollToHash === "function") {
      BSL.site.scrollToHash(hash);
      return;
    }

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

  function saveScrollState() {
    try {
      var state = global.history.state || {};
      state.scrollY = global.scrollY;
      global.history.replaceState(state, "", global.location.href);
    } catch (error) {
      /* History can be unavailable in some embedded browsers. */
    }
  }

  function waitForLoader(startedAt) {
    var remaining = Math.max(0, MIN_LOADER_MS - (Date.now() - startedAt));
    if (!remaining) return Promise.resolve();

    return new Promise(function (resolve) {
      global.setTimeout(resolve, remaining);
    });
  }

  function destroyCurrentModule() {
    var module = currentModule;
    currentModule = null;

    if (module && typeof module.destroy === "function") {
      try {
        module.destroy();
      } catch (error) {
        if (global.console && global.console.error) global.console.error(error);
      }
    }

    if (typeof BSL.unsubscribeAll === "function") {
      try {
        BSL.unsubscribeAll();
      } catch (error) {
        /* ignore realtime cleanup errors */
      }
    }
  }

  function mountForPage(key, destination) {
    var module = moduleForPage(key);
    if (!module) return Promise.resolve();

    currentModule = module;

    return Promise.resolve(BSL.ready)
      .then(function () {
        return module.mount({
          page: key,
          url: destination.href
        });
      })
      .catch(function (error) {
        if (global.console && global.console.error) {
          global.console.error("Page module failed to start:", error);
        }
      });
  }

  function applyPage(doc) {
    var targetMain = doc.querySelector("main#main-content") || doc.querySelector("main");
    if (!targetMain) throw new Error("The destination page has no main content.");

    var currentHeader = document.querySelector("header");
    var targetHeader = doc.querySelector("header");
    if (currentHeader && targetHeader) {
      currentHeader.replaceWith(document.importNode(targetHeader, true));
    }

    var currentMain = document.querySelector("main#main-content") || document.querySelector("main");
    if (!currentMain) throw new Error("The current page has no main content.");
    currentMain.replaceWith(document.importNode(targetMain, true));

    var keepDialog = document.getElementById("site-confirm-dialog");
    Array.prototype.slice.call(document.querySelectorAll("body > dialog")).forEach(function (dialog) {
      if (dialog === keepDialog) return;
      if (dialog.open && typeof dialog.close === "function") {
        try {
          dialog.close();
        } catch (error) {
          /* ignore */
        }
      }
      dialog.remove();
    });

    Array.prototype.forEach.call(doc.body.children, function (child) {
      if (child.tagName !== "DIALOG") return;
      if (child.id === "site-confirm-dialog") return;
      document.body.appendChild(document.importNode(child, true));
    });

    var targetPage = doc.body.getAttribute("data-page");
    if (targetPage) document.body.setAttribute("data-page", targetPage);
    else document.body.removeAttribute("data-page");

    document.body.classList.remove("menu-open", "page-ready");

    if (doc.title) document.title = doc.title;

    var targetDescription = doc.querySelector('meta[name="description"]');
    var currentDescription = document.querySelector('meta[name="description"]');
    if (targetDescription) {
      if (!currentDescription) {
        currentDescription = document.createElement("meta");
        currentDescription.setAttribute("name", "description");
        document.head.appendChild(currentDescription);
      }
      currentDescription.setAttribute("content", targetDescription.getAttribute("content") || "");
    }
  }

  function finishRoute(destination, options) {
    var body = document.body;
    var root = document.documentElement;
    var sequence = routeSequence;

    // Keep the branded loader on screen until the new page is mounted, then
    // play the same slide-away reveal the multi-page site used on arrival.
    root.classList.add("page-revealing");
    body.classList.remove("is-leaving", "is-routing");

    global.setTimeout(function () {
      if (sequence !== routeSequence) return;
      root.classList.remove("page-revealing");
    }, 620);

    global.requestAnimationFrame(function () {
      if (options && typeof options.restoreScroll === "number") {
        global.scrollTo(0, options.restoreScroll);
      } else if (destination.hash) {
        scrollToHash(destination.hash);
      } else {
        global.scrollTo(0, 0);
      }

      var main = document.getElementById("main-content");
      if (main && typeof main.focus === "function") {
        try {
          main.focus({ preventScroll: true });
        } catch (error) {
          main.focus();
        }
      }
    });

    global.setTimeout(function () {
      if (sequence !== routeSequence) return;
      body.classList.add("page-ready");
    }, 700);
  }

  function navigate(url, options) {
    var settings = options || {};
    var destination;

    try {
      destination = new URL(url, global.location.href);
    } catch (error) {
      return Promise.resolve();
    }

    if (destination.origin !== global.location.origin) {
      global.location.href = destination.href;
      return Promise.resolve();
    }

    var rendered;
    try {
      rendered = new URL(renderedUrl);
    } catch (error) {
      rendered = global.location;
    }

    if (
      destination.pathname === rendered.pathname &&
      destination.search === rendered.search
    ) {
      if (settings.history !== false) {
        try {
          global.history.pushState(
            { bsl: true, page: pageKey(document.body, destination.href), scrollY: 0 },
            "",
            destination.href
          );
        } catch (error) {
          global.location.hash = destination.hash;
          return Promise.resolve();
        }
      }

      renderedUrl = destination.href;

      if (destination.hash) scrollToHash(destination.hash);
      else global.scrollTo(0, 0);
      return Promise.resolve();
    }

    var sequence = ++routeSequence;
    var startedAt = Date.now();
    if (settings.history !== false) saveScrollState();

    document.documentElement.classList.remove("page-arriving", "page-revealing");
    document.body.classList.add("is-leaving", "is-routing");

    return fetchPage(destination.href)
      .then(function (html) {
        if (sequence !== routeSequence) return null;

        var doc = new DOMParser().parseFromString(html, "text/html");
        var key = pageKey(doc.body, destination.href);
        var scripts = pageScripts(doc);

        return loadPageScripts(scripts).then(function () {
          if (sequence !== routeSequence) return null;

          return waitForLoader(startedAt).then(function () {
            if (sequence !== routeSequence) return null;

            if (settings.history !== false) {
              var state = { bsl: true, page: key, scrollY: 0 };
              try {
                if (settings.replace) {
                  global.history.replaceState(state, "", destination.href);
                } else {
                  global.history.pushState(state, "", destination.href);
                }
              } catch (error) {
                global.location.href = destination.href;
                return null;
              }
            }

            destroyCurrentModule();
            applyPage(doc);
            renderedUrl = destination.href;

            if (BSL.site && typeof BSL.site.initPage === "function") {
              BSL.site.initPage();
            }

            return mountForPage(key, destination).then(function () {
              if (sequence !== routeSequence) return;
              finishRoute(destination, settings);
            });
          });
        });
      })
      .catch(function (error) {
        if (sequence !== routeSequence) return;
        if (global.console && global.console.error) {
          global.console.error("Client-side navigation failed:", error);
        }
        try {
          global.sessionStorage.setItem("bsl.nav", "1");
        } catch (storageError) {
          /* The destination can still load without the arrival animation. */
        }
        global.location.href = destination.href;
      })
      .then(function () {
        if (sequence === routeSequence) {
          document.body.classList.remove("is-routing");
        }
      });
  }

  function prefetch(url) {
    var destination;
    try {
      destination = new URL(url, global.location.href);
    } catch (error) {
      return;
    }

    if (destination.origin !== global.location.origin) return;
    if (!/\.html$/i.test(destination.pathname)) return;
    if (/\/about\.html$/i.test(destination.pathname)) return;

    fetchPage(destination.href).catch(function () {
      /* Prefetch is best effort. */
    });
  }

  function linkFromEvent(event) {
    if (!event.target || !event.target.closest) return null;
    return event.target.closest("a[href]");
  }

  function handleClick(event) {
    if (event.defaultPrevented) return;
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }

    var link = linkFromEvent(event);
    if (!link) return;
    if (link.target && link.target !== "_self") return;
    if (link.hasAttribute("download") || link.hasAttribute("data-no-router")) return;

    var href = link.getAttribute("href");
    if (!href || href.charAt(0) === "#") return;

    var destination;
    try {
      destination = new URL(link.href, global.location.href);
    } catch (error) {
      return;
    }

    if (destination.origin !== global.location.origin) return;
    if (!/\.html$/i.test(destination.pathname)) return;
    if (/\/about\.html$/i.test(destination.pathname)) return;

    // Same-page anchors should scroll natively.
    if (
      destination.pathname === global.location.pathname &&
      destination.search === global.location.search &&
      destination.hash
    ) {
      return;
    }

    event.preventDefault();
    navigate(destination.href);
  }

  function handlePrefetch(event) {
    var link = linkFromEvent(event);
    if (!link || (link.target && link.target !== "_self")) return;
    prefetch(link.href);
  }

  function handlePopState(event) {
    var state = event.state || {};
    navigate(global.location.href, {
      history: false,
      restoreScroll: typeof state.scrollY === "number" ? state.scrollY : undefined
    });
  }

  function start() {
    if (started) return;
    started = true;

    markExistingScripts();

    try {
      global.history.replaceState(
        { bsl: true, page: pageKey(document.body, global.location.href), scrollY: global.scrollY },
        "",
        global.location.href
      );
    } catch (error) {
      /* ignore */
    }

    document.addEventListener("click", handleClick);
    global.addEventListener("popstate", handlePopState);
    document.addEventListener("pointerover", handlePrefetch, { passive: true });
    document.addEventListener("focusin", handlePrefetch);

    var key = pageKey(document.body, global.location.href);
    var module = moduleForPage(key);
    if (!module) return;

    currentModule = module;
    Promise.resolve(BSL.ready)
      .then(function () {
        return module.mount({ page: key, url: global.location.href });
      })
      .catch(function (error) {
        if (global.console && global.console.error) {
          global.console.error("Page module failed to start:", error);
        }
      });
  }

  BSL.router = {
    register: register,
    navigate: navigate,
    prefetch: prefetch,
    page: function () {
      return pageKey(document.body, global.location.href);
    }
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})(window);
