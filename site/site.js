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
  var state = { density: "relaxed", scheme: "light" };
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

  // Sticky scene stage: the step nearest the middle owns the picture -----------
  var steps = Array.prototype.slice.call(document.querySelectorAll("[data-step]"));
  var stickyImgs = document.querySelectorAll("[data-sticky] img");
  function activate(key) {
    steps.forEach(function (s) { s.classList.toggle("is-on", s.getAttribute("data-step") === key); });
    stickyImgs.forEach(function (img) { img.classList.toggle("is-on", img.getAttribute("data-key") === key); });
  }
  if ("IntersectionObserver" in window && steps.length) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) activate(entry.target.getAttribute("data-step"));
      });
    }, { rootMargin: "-45% 0px -45% 0px" });
    steps.forEach(function (s) { io.observe(s); });
    activate(steps[0].getAttribute("data-step"));
  }

  // Subtraction: strike the chores out once the list is well inside the screen.
  var minus = document.querySelector(".minus__list");
  if (minus) {
    if (reduce || !("IntersectionObserver" in window)) {
      minus.classList.add("is-struck");
    } else {
      var mo = new IntersectionObserver(function (entries) {
        if (entries[0].isIntersecting) { minus.classList.add("is-struck"); mo.disconnect(); }
      }, { rootMargin: "0px 0px -30% 0px" });
      mo.observe(minus);
    }
  }

  // Reveal on scroll ---------------------------------------------------------------
  var revealables = document.querySelectorAll(".pitch, .claim, .minus h2, .minus__end, .section-head, .principles li, .switcher, .flist > div, .get");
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
