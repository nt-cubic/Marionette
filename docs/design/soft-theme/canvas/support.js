/* Minimal stand-in for the design tool's canvas runtime, enough to render the
   Soft boards in a plain browser for side-by-side comparison with the app.
   Supports: <x-dc>, <helmet>, <dc-import name="X" prop="v">, <sc-if value="{{k}}">,
   {{k}} in attributes, and a `class Component extends DCLogic` script whose
   renderVals() returns the template values. Props come from <dc-import>
   attributes, then from the page URL query (?tone=dark&frame=none&page=usage...). */
(function () {
  "use strict";

  class DCLogic {
    constructor(props) {
      this.props = props || {};
      this.state = {};
      this._rerender = null;
    }
    setState(patch) {
      Object.assign(this.state, patch);
      if (this._rerender) this._rerender();
    }
  }
  window.DCLogic = DCLogic;

  function readDefaults(script) {
    const out = {};
    try {
      const spec = JSON.parse(script.getAttribute("data-props") || "{}");
      for (const [k, v] of Object.entries(spec)) {
        if (k.startsWith("$")) continue;
        if (v && typeof v === "object" && "default" in v) out[k] = v.default;
      }
    } catch (_) {
      /* ignore */
    }
    return out;
  }

  function componentClass(script) {
    // eslint-disable-next-line no-new-func
    return new Function("DCLogic", script.textContent + "\nreturn Component;")(DCLogic);
  }

  function lookup(vals, expr) {
    const key = expr.trim();
    if (key === "true") return true;
    if (key === "false") return false;
    return vals[key];
  }

  function applyTemplate(root, vals) {
    // sc-if: keep children when truthy, drop otherwise (deepest first).
    const ifs = Array.from(root.querySelectorAll("sc-if")).reverse();
    for (const node of ifs) {
      const m = /\{\{(.*?)\}\}/.exec(node.getAttribute("value") || "");
      const on = m ? Boolean(lookup(vals, m[1])) : false;
      if (on) node.replaceWith(...Array.from(node.childNodes));
      else node.remove();
    }
    const all = [root, ...root.querySelectorAll("*")];
    for (const el of all) {
      for (const attr of Array.from(el.attributes || [])) {
        if (!attr.value.includes("{{")) continue;
        const whole = /^\s*\{\{(.*?)\}\}\s*$/.exec(attr.value);
        if (whole && attr.name.startsWith("on")) {
          const fn = lookup(vals, whole[1]);
          el.removeAttribute(attr.name);
          if (typeof fn === "function") el.addEventListener(attr.name.slice(2), fn);
          continue;
        }
        el.setAttribute(
          attr.name,
          attr.value.replace(/\{\{(.*?)\}\}/g, (_, k) => {
            const v = lookup(vals, k);
            return v == null ? "" : String(v);
          }),
        );
      }
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const texts = [];
    while (walker.nextNode()) texts.push(walker.currentNode);
    for (const t of texts) {
      if (t.nodeValue.includes("{{")) {
        t.nodeValue = t.nodeValue.replace(/\{\{(.*?)\}\}/g, (_, k) => {
          const v = lookup(vals, k);
          return v == null ? "" : String(v);
        });
      }
    }
  }

  async function fetchDoc(name) {
    const res = await fetch("./" + name + ".dc.html");
    const html = await res.text();
    return new DOMParser().parseFromString(html, "text/html");
  }

  function hoistHelmet(doc) {
    const helmet = doc.querySelector("helmet");
    if (!helmet) return;
    for (const child of Array.from(helmet.children)) {
      document.head.appendChild(document.importNode(child, true));
    }
    helmet.remove();
  }

  function mount(host, xdc, script, props) {
    const Cls = script ? componentClass(script) : class extends DCLogic { renderVals() { return {}; } };
    const logic = new Cls(Object.assign(script ? readDefaults(script) : {}, props));
    const source = document.importNode(xdc, true);
    const render = () => {
      const tree = source.cloneNode(true);
      const vals = logic.renderVals ? logic.renderVals() || {} : {};
      applyTemplate(tree, vals);
      host.replaceChildren(...Array.from(tree.childNodes));
    };
    logic._rerender = render;
    render();
  }

  async function resolveImports(container, query) {
    for (const imp of Array.from(container.querySelectorAll("dc-import"))) {
      const name = imp.getAttribute("name");
      const props = {};
      for (const attr of Array.from(imp.attributes)) {
        if (attr.name === "name" || attr.name.startsWith("hint-")) continue;
        props[attr.name] = attr.value;
      }
      Object.assign(props, query);
      const doc = await fetchDoc(name);
      hoistHelmet(doc);
      const xdc = doc.querySelector("x-dc");
      const script = doc.querySelector('script[type="text/x-dc"]');
      const host = document.createElement("div");
      host.className = "dc-host";
      imp.replaceWith(host);
      mount(host, xdc, script, props);
    }
  }

  async function boot() {
    const query = Object.fromEntries(new URLSearchParams(location.search));
    const xdc = document.querySelector("x-dc");
    if (!xdc) return;
    const helmet = xdc.querySelector("helmet");
    if (helmet) {
      for (const child of Array.from(helmet.children)) document.head.appendChild(child);
      helmet.remove();
    }
    const script = document.querySelector('script[type="text/x-dc"]');
    const host = document.createElement("div");
    host.className = "dc-root";
    xdc.replaceWith(host);
    if (xdc.querySelector("dc-import")) {
      host.append(...Array.from(xdc.childNodes));
      await resolveImports(host, query);
    } else {
      mount(host, xdc, script, query);
    }
    document.documentElement.setAttribute("data-dc-ready", "1");
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
