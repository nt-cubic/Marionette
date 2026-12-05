// Marionette landing page: language toggle, copy buttons, the design
// switcher, the hero tilt, the sticky scene stage and reveal-on-scroll.
(function () {
  "use strict";
  var root = document.documentElement;
  var reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Language ---------------------------------------------------------------
  document.querySelectorAll("[data-lang-toggle]").forEach(function (button) {
    button.addEventListener("click", function () {
      var next = root.getAttribute("data-lang") === "zh" ? "en" : "zh";
      root.setAttribute("data-lang", next);
      root.lang = next === "zh" ? "zh-CN" : "en";
      try { localStorage.setItem("marionette-site-lang", next); } catch (e) {}
    });
  });

  // Copy the install command ---------------------------------------------------
  document.querySelectorAll("[data-copy]").forEach(function (button) {
    button.addEventListener("click", function () {
      var text = button.getAttribute("data-copy");
      var done = function () {
        button.classList.add("is-copied");
        var hint = button.querySelector("[data-copy-hint]");
        var before = hint ? hint.innerHTML : "";
        if (hint) hint.innerHTML = '<span lang="zh">已复制</span><span lang="en">Copied</span>';
        setTimeout(function () {
          button.classList.remove("is-copied");
          if (hint) hint.innerHTML = before;
        }, 1600);
      };
      if (navigator.clipboard) navigator.clipboard.writeText(text).then(done, function () {});
    });
  });

  // Design switcher: density x scheme -------------------------------------------
  var state = { density: "relaxed", scheme: "dark" };
  var switchImgs = document.querySelectorAll("[data-switch] img");
  function paintSwitch() {
    var key = state.density + "-" + state.scheme;
    switchImgs.forEach(function (img) { img.classList.toggle("is-on", img.getAttribute("data-key") === key); });
  }
  ["density", "scheme"].forEach(function (axis) {
    document.querySelectorAll("[data-" + axis + "]").forEach(function (button) {
      button.addEventListener("click", function () {
        state[axis] = button.getAttribute("data-" + axis);
        document.querySelectorAll("[data-" + axis + "]").forEach(function (b) {
          b.setAttribute("aria-pressed", String(b === button));
        });
        paintSwitch();
      });
    });
  });

  // Hero tilt: flat by the time the shot reaches the upper third ---------------
  var stage = document.querySelector("[data-tilt]");
  if (stage && !reduce) {
    var ticking = false;
    var update = function () {
      ticking = false;
      var rect = stage.getBoundingClientRect();
      var vh = window.innerHeight;
      // 1 while the shot's top sits at the bottom of the screen, 0 once it is a third down.
      var t = (rect.top - vh * 0.18) / (vh * 0.6);
      t = Math.max(0, Math.min(1, t));
      stage.style.setProperty("--t", t.toFixed(3));
    };
    window.addEventListener("scroll", function () {
      if (!ticking) { ticking = true; requestAnimationFrame(update); }
    }, { passive: true });
    update();
  }

  // Team tabs: one picture and one line per tab -------------------------------
  var teamTabs = document.querySelectorAll("[data-team]");
  teamTabs.forEach(function (tab) {
    tab.addEventListener("click", function () {
      var key = tab.getAttribute("data-team");
      teamTabs.forEach(function (t) { t.setAttribute("aria-selected", String(t === tab)); });
      document.querySelectorAll("[data-cap]").forEach(function (c) { c.classList.toggle("is-on", c.getAttribute("data-cap") === key); });
      document.querySelectorAll("[data-team-stage] img").forEach(function (img) { img.classList.toggle("is-on", img.getAttribute("data-key") === key); });
    });
  });

  // Run `fn` once when `el` is well inside the screen (at once without motion).
  function once(el, cls) {
    if (!el) return;
    if (reduce || !("IntersectionObserver" in window)) { el.classList.add(cls); return; }
    var o = new IntersectionObserver(function (entries) {
      if (entries[0].isIntersecting) { el.classList.add(cls); o.disconnect(); }
    }, { rootMargin: "0px 0px -30% 0px" });
    o.observe(el);
  }
  once(document.querySelector(".minus__list"), "is-struck");
  once(document.querySelector("[data-size]"), "is-grown");

  // Reveal on scroll ---------------------------------------------------------------
  var revealables = document.querySelectorAll(".chapter h2, .chapter > .lead, .minus__end, .size, .shot--wide, .flist > div");
  if ("IntersectionObserver" in window && !reduce) {
    revealables.forEach(function (el) { el.classList.add("reveal"); });
    var ro = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) { entry.target.classList.add("is-in"); ro.unobserve(entry.target); }
      });
    }, { rootMargin: "0px 0px -8% 0px" });
    revealables.forEach(function (el) { ro.observe(el); });
  }
})();
