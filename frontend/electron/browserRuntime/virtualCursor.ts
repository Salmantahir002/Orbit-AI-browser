import type { CdpSession } from './cdpSession.js'
import type { ViewportPoint } from './elementResolver.js'

/**
 * Visual agent overlay for the page the agent is driving: a glossy charcoal
 * navigation pointer styled after the "Glossy Charcoal Navigation Cursor"
 * reference, a spring-driven glide with a soft trail, a click press + ripple,
 * a gently floating idle motion, and the slow blue "breathing" frame around
 * the viewport while a task is running.
 *
 * This is cosmetic only. It is painted alongside — never instead of — the real
 * trusted CDP input events dispatched in nativeInput.ts, every node is
 * `pointer-events: none`, and nothing here is ever read back as page state.
 * Navigation waits for a glide only so the click lands where the pointer is
 * visibly resting; the wait is bounded and never blocks a page that refuses
 * the overlay.
 *
 * Two constraints shape how the injected script is written, both learned the
 * hard way because they fail *silently*:
 *
 *  - **Trusted Types.** Google, YouTube and other CSP-hardened sites enforce
 *    `require-trusted-types-for 'script'`, under which any `innerHTML =` throws.
 *    Every node here is therefore built with `createElement`/`createElementNS`
 *    and `setAttribute`, which are not Trusted Types sinks.
 *  - **CSP `style-src`.** A `<style>` element or a `style="..."` attribute can be
 *    refused outright. Styling goes through CSSOM (`el.style.x = y`) and all
 *    motion through the Web Animations API or `requestAnimationFrame`, neither
 *    of which CSP governs.
 *
 * `Runtime.evaluate` resolves *successfully* when the injected script throws —
 * the error surfaces in `exceptionDetails` — so that field is inspected
 * explicitly. Without it, a page that rejects the overlay looks identical to
 * one that accepted it.
 */

/** On-screen box (px) of the glossy charcoal pointer. */
const CURSOR_SIZE = 42
/** Hotspot inside that box: the rounded upper-right tip of the pointer. */
const HOT_X = 39
const HOT_Y = 2.2
/** Longest a glide may take (in animation seconds) before its wait is force-resolved. */
const MOVE_MAX_MS = 1100
/** Wall-clock fallback for the in-page move promise, in case animation frames stop. */
const MOVE_FALLBACK_MS = 1800
/** Bound on the Node-side wait for a glide, so a frozen page never stalls an action. */
const RESULT_TIMEOUT_MS = 2400
/** Press + ripple duration for a click. */
const PRESS_MS = 340
const RIPPLE_MS = 520
/** Beat of the ambient blue glow. */
const BREATHE_MS = 2600

/**
 * Rounded navigation-pointer silhouette on a 64-unit grid, traced from the
 * Glossy Charcoal reference: rounded upper-right tip, rounded left wing, a
 * concave inner notch and a rounded lower tail.
 */
const CURSOR_PATH =
  'M 56.6 1.6 C 60.2 1.0 62.9 3.9 62.5 7.6 C 61.8 14.2 57.4 25.0 52.2 37.2 ' +
  'C 48.2 46.4 44.2 54.5 41.2 57.8 C 38.0 61.4 32.4 60.0 31.2 54.6 ' +
  'C 30.4 50.9 29.0 44.6 27.6 39.6 C 26.4 35.2 23.8 33.6 19.0 32.9 ' +
  'C 12.8 32.0 7.4 31.2 4.3 28.6 C -0.4 24.8 0.9 18.2 5.4 15.4 ' +
  'C 8.6 13.4 13.8 11.8 21.6 9.6 C 33.4 6.4 46.2 3.4 53.6 2.0 ' +
  'C 54.6 1.8 55.6 1.7 56.6 1.6 Z'

/** Guards against a NaN/Infinity coordinate reaching the injected script. */
function coord(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : 0
}

/** Single-quoted JS string literal, safe for inlining into the bootstrap. */
function jsString(value: string): string {
  return JSON.stringify(String(value))
}

/**
 * Installs `window.__pgAgentOverlay` in the page. Idempotent: it exits early if
 * already present, so it can be prepended to every call as a self-heal after a
 * navigation wipes the document.
 *
 * The pointer position is kept in `sessionStorage` so a same-origin navigation
 * picks the pointer up where it was instead of dropping it in a corner, and the
 * active state lives in the closure so `breathe(true)` before `<body>` exists
 * still applies once the document is ready.
 */
const BOOTSTRAP = `(function () {
  if (window.__pgAgentOverlay) return;

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var STORE_KEY = '__pgAgentCursorPos';
  var SHAPE_PATH = '${CURSOR_PATH}';
  var HOT_X = ${HOT_X};
  var HOT_Y = ${HOT_Y};
  var HALO_R = 64;
  var LABEL_DX = -27;
  var LABEL_DY = 40;
  var MOVE_MAX_MS = ${MOVE_MAX_MS};
  var MOVE_FALLBACK_MS = ${MOVE_FALLBACK_MS};

  var api = {};
  var nodes = null;
  var wantActive = false;

  function styleOf(el, props) {
    for (var key in props) el.style.setProperty(key, props[key]);
    return el;
  }

  function host() { return document.body || document.documentElement; }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function px(v) { return Math.round(v * 100) / 100; }

  function readStored() {
    try {
      var raw = window.sessionStorage.getItem(STORE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (parsed && isFinite(parsed.x) && isFinite(parsed.y)) {
        return { x: Number(parsed.x), y: Number(parsed.y) };
      }
    } catch (e) { }
    return null;
  }

  function storePos(x, y) {
    try {
      window.sessionStorage.setItem(STORE_KEY, JSON.stringify({ x: px(x), y: px(y) }));
    } catch (e) { }
  }

  function viewport() {
    return {
      w: Math.max(0, (window.innerWidth || 1) - 1),
      h: Math.max(0, (window.innerHeight || 1) - 1)
    };
  }

  function initialPos() {
    var vp = viewport();
    var stored = readStored();
    if (stored && stored.x >= -40 && stored.y >= -40 && stored.x <= vp.w + 40 && stored.y <= vp.h + 40) {
      return { x: clamp(stored.x, 0, vp.w), y: clamp(stored.y, 0, vp.h) };
    }
    return { x: Math.max(0, vp.w / 2), y: Math.max(0, vp.h / 2) };
  }

  function svgEl(name, attrs) {
    var el = document.createElementNS(SVG_NS, name);
    for (var key in attrs) el.setAttribute(key, attrs[key]);
    return el;
  }

  function addStop(parent, offset, color, opacity) {
    var stop = svgEl('stop', { offset: offset, 'stop-color': color });
    if (opacity !== undefined) stop.setAttribute('stop-opacity', opacity);
    parent.appendChild(stop);
  }

  function makeShape(ghost) {
    var svg = svgEl('svg', { viewBox: '0 0 64 64', 'aria-hidden': 'true', focusable: 'false' });
    styleOf(svg, {
      position: 'absolute', left: (-HOT_X) + 'px', top: (-HOT_Y) + 'px',
      width: '${CURSOR_SIZE}px', height: '${CURSOR_SIZE}px', display: 'block',
      overflow: 'visible', 'max-width': 'none', 'max-height': 'none',
      filter: ghost
        ? 'blur(1.3px)'
        : 'drop-shadow(0 2px 2.5px rgba(0,0,0,.48)) drop-shadow(0 6px 10px rgba(0,0,0,.26))'
    });

    if (ghost) {
      svg.appendChild(svgEl('path', {
        d: SHAPE_PATH, fill: '#17181c',
        stroke: 'rgba(255,255,255,.10)', 'stroke-width': '0.5'
      }));
      return svg;
    }

    var defs = svgEl('defs', {});
    var body = svgEl('linearGradient', { id: '__pgCursorBody', x1: '80%', y1: '0%', x2: '28%', y2: '100%' });
    addStop(body, '0', '#5c616b');
    addStop(body, '0.2', '#363a41');
    addStop(body, '0.48', '#1d1f23');
    addStop(body, '0.76', '#0c0d0f');
    addStop(body, '1', '#050506');
    defs.appendChild(body);

    var gloss = svgEl('radialGradient', { id: '__pgCursorGloss', cx: '72%', cy: '8%', r: '64%' });
    addStop(gloss, '0', '#ffffff', '0.44');
    addStop(gloss, '0.3', '#ffffff', '0.13');
    addStop(gloss, '0.6', '#ffffff', '0.03');
    addStop(gloss, '1', '#ffffff', '0');
    defs.appendChild(gloss);

    var shade = svgEl('radialGradient', { id: '__pgCursorShade', cx: '36%', cy: '94%', r: '72%' });
    addStop(shade, '0', '#000000', '0.5');
    addStop(shade, '0.55', '#000000', '0.14');
    addStop(shade, '1', '#000000', '0');
    defs.appendChild(shade);
    svg.appendChild(defs);

    svg.appendChild(svgEl('path', { d: SHAPE_PATH, fill: 'url(#__pgCursorBody)' }));
    svg.appendChild(svgEl('path', { d: SHAPE_PATH, fill: 'url(#__pgCursorShade)' }));
    svg.appendChild(svgEl('path', { d: SHAPE_PATH, fill: 'url(#__pgCursorGloss)' }));
    svg.appendChild(svgEl('path', {
      d: SHAPE_PATH, fill: 'none', stroke: 'rgba(255,255,255,.24)',
      'stroke-width': '0.8', 'stroke-linejoin': 'round'
    }));
    return svg;
  }

  function fixedBox(extra) {
    return styleOf(document.createElement('div'), Object.assign({
      position: 'fixed', top: '0', left: '0', width: '0', height: '0',
      'pointer-events': 'none', margin: '0', padding: '0', 'box-sizing': 'border-box'
    }, extra));
  }

  function build() {
    if (nodes && nodes.root.isConnected) return nodes;
    var parent = host();
    if (!parent) return null;
    if (nodes) {
      parent.appendChild(nodes.root);
      return nodes;
    }

    var base = { position: 'fixed', 'pointer-events': 'none', margin: '0', padding: '0', 'box-sizing': 'border-box' };

    var root = fixedBox({ 'z-index': '2147483647', display: 'none', overflow: 'visible' });

    // Ambient frame: inset shadow only, so the page stays readable.
    var glow = styleOf(document.createElement('div'), Object.assign({}, base, {
      top: '0', left: '0', width: '100vw', height: '100vh', opacity: '0',
      'box-shadow': 'inset 0 0 0 2px rgba(47,123,255,.50), inset 0 0 64px 4px rgba(47,123,255,.24)'
    }));

    var halo = styleOf(document.createElement('div'), Object.assign({}, base, {
      top: '0', left: '0', width: (HALO_R * 2) + 'px', height: (HALO_R * 2) + 'px',
      'margin-left': (-HALO_R - 18) + 'px', 'margin-top': (-HALO_R + 20) + 'px',
      'border-radius': '50%', opacity: '0.5',
      background: 'radial-gradient(circle, rgba(70,140,255,.24) 0%, rgba(70,140,255,.09) 40%, rgba(70,140,255,0) 70%)',
      transform: 'translate3d(0,0,0)', 'will-change': 'transform, opacity'
    }));

    var trailA = fixedBox({ opacity: '0', transform: 'translate3d(0,0,0)', 'will-change': 'transform, opacity' });
    trailA.appendChild(makeShape(true));
    var trailB = fixedBox({ opacity: '0', transform: 'translate3d(0,0,0)', 'will-change': 'transform, opacity' });
    trailB.appendChild(makeShape(true));

    var cursor = fixedBox({ opacity: '1', transform: 'translate3d(0,0,0)', 'will-change': 'transform' });
    var shape = styleOf(document.createElement('div'), Object.assign({}, base, {
      position: 'absolute', top: '0', left: '0', width: '0', height: '0',
      'transform-origin': '0 0', 'will-change': 'transform'
    }));
    shape.appendChild(makeShape(false));
    cursor.appendChild(shape);

    var label = styleOf(document.createElement('div'), Object.assign({}, base, {
      top: '0', left: '0', opacity: '0',
      font: '600 11px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif',
      color: '#f7f8fa', background: 'rgba(18,19,22,.92)',
      border: '1px solid rgba(255,255,255,.14)', padding: '3px 9px', 'border-radius': '999px',
      'white-space': 'nowrap', 'max-width': '280px', overflow: 'hidden', 'text-overflow': 'ellipsis',
      'box-shadow': '0 3px 10px rgba(0,0,0,.35)', transform: 'translate3d(0,0,0)',
      transition: 'opacity 160ms ease', 'will-change': 'transform, opacity', 'letter-spacing': '0.01em'
    }));

    root.appendChild(glow);
    root.appendChild(halo);
    root.appendChild(trailB);
    root.appendChild(trailA);
    root.appendChild(cursor);
    root.appendChild(label);
    parent.appendChild(root);

    var start = initialPos();
    var reduced = false;
    try {
      reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) { }

    nodes = {
      root: root, glow: glow, halo: halo, trailA: trailA, trailB: trailB,
      cursor: cursor, shape: shape, label: label,
      x: start.x, y: start.y, vx: 0, vy: 0,
      tx: start.x, ty: start.y, ax: start.x, ay: start.y,
      rx: start.x, ry: start.y,
      trailLag: [
        { x: start.x, y: start.y, vx: 0, vy: 0 },
        { x: start.x, y: start.y, vx: 0, vy: 0 }
      ],
      labelLag: { x: start.x, y: start.y, vx: 0, vy: 0 },
      clock: 0, idleBlend: 0, tilt: 0, stretch: 0, dirX: 0, dirY: 0,
      bobY: 0, bobV: 0,
      moving: false, moveElapsed: 0, pending: [],
      labelText: '', labelVisible: false,
      active: false, rafId: 0, lastTime: 0, glowAnim: null,
      reduced: reduced, onResize: null
    };

    // Keep the pointer inside a resized viewport.
    nodes.onResize = function () {
      var n = nodes;
      if (!n) return;
      var vp = viewport();
      var cx = clamp(n.tx, 0, vp.w), cy = clamp(n.ty, 0, vp.h);
      if (cx !== n.tx || cy !== n.ty) {
        n.tx = n.ax = cx; n.ty = n.ay = cy;
        storePos(cx, cy);
      }
    };
    window.addEventListener('resize', nodes.onResize);

    render(nodes);
    return nodes;
  }

  function render(n) {
    var tf = 'translate3d(' + px(n.rx) + 'px,' + px(n.ry) + 'px,0)';
    if (Math.abs(n.tilt) > 0.01) tf += ' rotate(' + px(n.tilt) + 'deg)';
    if (n.stretch > 0.002) {
      var ang = Math.atan2(n.dirY, n.dirX);
      tf += ' rotate(' + ang.toFixed(4) + 'rad) scale(' + (1 + n.stretch).toFixed(4) + ',' +
        (1 - n.stretch * 0.55).toFixed(4) + ') rotate(' + (-ang).toFixed(4) + 'rad)';
    }
    n.cursor.style.transform = tf;

    n.halo.style.transform = 'translate3d(' + px(n.rx) + 'px,' + px(n.ry) + 'px,0)';
    n.halo.style.opacity = n.reduced ? '0.4' : (0.34 + 0.12 * Math.sin(n.clock * 1.62)).toFixed(3);

    var trailEls = [n.trailA, n.trailB];
    var speed = Math.sqrt(n.vx * n.vx + n.vy * n.vy);
    var wake = n.reduced ? 0 : clamp(speed / 1100, 0, 1);
    var strengths = [0.30, 0.15];
    for (var i = 0; i < 2; i++) {
      var g = n.trailLag[i];
      trailEls[i].style.transform = 'translate3d(' + px(g.x) + 'px,' + px(g.y) + 'px,0)' +
        (Math.abs(n.tilt) > 0.01 ? ' rotate(' + px(n.tilt * 0.8) + 'deg)' : '');
      trailEls[i].style.opacity = (wake * strengths[i]).toFixed(3);
    }

    n.label.style.transform = 'translate3d(' + px(n.labelLag.x + LABEL_DX) + 'px,' +
      px(n.labelLag.y + LABEL_DY) + 'px,0)';
  }

  /**
   * Advances every physical channel by dt seconds:
   *  - a slightly under-damped spring glides the pointer toward its target,
   *    keeping velocity when retargeted mid-flight;
   *  - velocity drives a subtle lean and liquid stretch;
   *  - a slow sinusoidal drift keeps the idle pointer visibly alive;
   *  - a damped spring answers scroll impulses with a soft bob;
   *  - two softer springs leave a fading ghost trail, and the label follows
   *    with a gentle lag of its own.
   */
  function step(n, dt, now) {
    n.clock += dt;
    // Sub-step the integrators so a slow frame (up to 50 ms) cannot make the
    // damped springs overshoot or flip direction.
    var steps = Math.max(1, Math.ceil(dt / 0.008));
    var h = dt / steps;

    if (n.reduced) {
      n.x = n.tx; n.y = n.ty; n.vx = 0; n.vy = 0;
    } else {
      for (var s = 0; s < steps; s++) {
        n.vx += (312 * (n.tx - n.x) - 33 * n.vx) * h;
        n.vy += (312 * (n.ty - n.y) - 33 * n.vy) * h;
        n.x += n.vx * h;
        n.y += n.vy * h;
      }
    }

    var dx = n.tx - n.x, dy = n.ty - n.y;
    var dist = Math.sqrt(dx * dx + dy * dy);
    var speed = Math.sqrt(n.vx * n.vx + n.vy * n.vy);

    if (n.moving) {
      n.moveElapsed += dt;
      if (n.reduced || (dist < 0.6 && speed < 40)) {
        if (dist < 4) {
          n.x = n.tx; n.y = n.ty; n.vx = 0; n.vy = 0; speed = 0;
        }
        n.moving = false;
        resolvePending(n);
      } else if (n.moveElapsed * 1000 > MOVE_MAX_MS) {
        n.moving = false;
        resolvePending(n);
      }
    }

    var idleX = 0, idleY = 0;
    if (n.reduced) {
      n.tilt = 0; n.stretch = 0; n.bobY = 0; n.bobV = 0;
    } else {
      n.idleBlend += ((n.moving ? 0 : 1) - n.idleBlend) * (1 - Math.exp(-dt * 3.4));
      var idleFade = n.idleBlend * clamp(1 - speed / 140, 0, 1);
      idleX = Math.sin(n.clock * 2.15) * 4.6 * idleFade;
      idleY = Math.cos(n.clock * 1.62) * 3.6 * idleFade;

      var targetTilt = clamp(n.vx * 0.01, -10, 10);
      n.tilt += (targetTilt - n.tilt) * (1 - Math.exp(-dt * 11));
      if (Math.abs(n.tilt) < 0.01) n.tilt = 0;

      var targetStretch = clamp(speed / 4200, 0, 0.085);
      n.stretch += (targetStretch - n.stretch) * (1 - Math.exp(-dt * 13));
      if (n.stretch < 0.002) n.stretch = 0;

      if (speed > 30) {
        var blend = 1 - Math.exp(-dt * 14);
        n.dirX += (n.vx / speed - n.dirX) * blend;
        n.dirY += (n.vy / speed - n.dirY) * blend;
        var dl = Math.sqrt(n.dirX * n.dirX + n.dirY * n.dirY) || 1;
        n.dirX /= dl; n.dirY /= dl;
      }

      for (var b = 0; b < steps; b++) {
        n.bobV += (-240 * n.bobY - 19 * n.bobV) * h;
        n.bobY += n.bobV * h;
      }
      if (Math.abs(n.bobY) < 0.01 && Math.abs(n.bobV) < 0.1) { n.bobY = 0; n.bobV = 0; }
    }

    n.rx = n.x + idleX;
    n.ry = n.y + idleY + n.bobY;

    var lagSprings = [{ k: 150, c: 17 }, { k: 86, c: 13 }];
    for (var i = 0; i < 2; i++) {
      var g = n.trailLag[i];
      if (n.reduced) {
        g.x = n.rx; g.y = n.ry; g.vx = 0; g.vy = 0;
        continue;
      }
      for (var t = 0; t < steps; t++) {
        g.vx += (lagSprings[i].k * (n.rx - g.x) - lagSprings[i].c * g.vx) * h;
        g.vy += (lagSprings[i].k * (n.ry - g.y) - lagSprings[i].c * g.vy) * h;
        g.x += g.vx * h;
        g.y += g.vy * h;
      }
    }

    var l = n.labelLag;
    if (n.reduced) {
      l.x = n.rx; l.y = n.ry; l.vx = 0; l.vy = 0;
    } else {
      for (var q = 0; q < steps; q++) {
        l.vx += (210 * (n.rx - l.x) - 24 * l.vx) * h;
        l.vy += (210 * (n.ry - l.y) - 24 * l.vy) * h;
        l.x += l.vx * h;
        l.y += l.vy * h;
      }
    }
  }

  function tick(now) {
    var n = nodes;
    if (!n) return;
    n.rafId = 0;
    if (!n.active) return;
    if (!n.root.isConnected) {
      var parent = host();
      if (parent) parent.appendChild(n.root);
    }
    var dt = n.lastTime ? (now - n.lastTime) / 1000 : 0.016;
    if (!(dt > 0)) dt = 0.016;
    if (dt > 0.05) dt = 0.05;
    n.lastTime = now;
    step(n, dt, now);
    render(n);
    n.rafId = window.requestAnimationFrame(tick);
  }

  function startLoop(n) {
    if (!n.active || n.rafId) return;
    n.lastTime = 0;
    n.rafId = window.requestAnimationFrame(tick);
  }

  function resolvePending(n) {
    var list = n.pending;
    n.pending = [];
    for (var i = 0; i < list.length; i++) {
      try { list[i](); } catch (e) { }
    }
  }

  function snapTo(n, x, y) {
    n.x = x; n.y = y; n.tx = x; n.ty = y; n.ax = x; n.ay = y;
    n.vx = 0; n.vy = 0;
    n.rx = x; n.ry = y;
    n.moving = false;
    n.idleBlend = 0;
    n.tilt = 0; n.stretch = 0; n.bobY = 0; n.bobV = 0;
    for (var i = 0; i < n.trailLag.length; i++) {
      var g = n.trailLag[i];
      g.x = x; g.y = y; g.vx = 0; g.vy = 0;
    }
    n.labelLag.x = x; n.labelLag.y = y; n.labelLag.vx = 0; n.labelLag.vy = 0;
  }

  function activate(n) {
    n.active = true;
    n.root.style.display = 'block';
    n.glow.style.opacity = '1';
    n.lastTime = 0;
    if (n.glow.animate) {
      if (n.glowAnim) { try { n.glowAnim.cancel(); } catch (e) { } }
      n.glowAnim = n.glow.animate(
        [{ opacity: 0.4 }, { opacity: 1 }, { opacity: 0.4 }],
        { duration: ${BREATHE_MS}, iterations: Infinity, easing: 'ease-in-out' }
      );
    }
    if (!n.reduced && n.shape.animate) {
      n.shape.animate(
        [{ opacity: 0, transform: 'scale(.6)' }, { opacity: 1, transform: 'scale(1)' }],
        { duration: 260, easing: 'cubic-bezier(.2,.8,.3,1)' }
      );
    }
    startLoop(n);
  }

  function deactivate(n) {
    n.active = false;
    if (n.glowAnim) { try { n.glowAnim.cancel(); } catch (e) { } n.glowAnim = null; }
    if (n.rafId) {
      try { window.cancelAnimationFrame(n.rafId); } catch (e) { }
      n.rafId = 0;
    }
    n.root.style.display = 'none';
    resolvePending(n);
  }

  function ensure() {
    if (!document.body) return null;
    if (!nodes || !nodes.root.isConnected) {
      var built = build();
      if (!built) return null;
    }
    if (nodes && wantActive && !nodes.active) activate(nodes);
    return nodes;
  }

  function setLabel(text) {
    var n = nodes;
    if (!n) return;
    var value = typeof text === 'string' ? text : '';
    if (value) {
      if (n.labelText !== value) { n.label.textContent = value; n.labelText = value; }
      if (!n.labelVisible) { n.labelVisible = true; n.label.style.opacity = '1'; }
    } else if (n.labelVisible) {
      n.labelVisible = false;
      n.label.style.opacity = '0';
    }
  }

  function press(n) {
    if (!n.active || n.reduced || !n.shape.animate) return;
    n.shape.animate([
      { transform: 'scale(1)' },
      { transform: 'scale(.8)', offset: 0.3 },
      { transform: 'scale(1.03)', offset: 0.66 },
      { transform: 'scale(1)' }
    ], { duration: ${PRESS_MS}, easing: 'cubic-bezier(.3,.7,.4,1)' });
    spawnRipple(n, n.ax, n.ay);
  }

  function spawnRipple(n, x, y) {
    var ring = styleOf(document.createElement('div'), {
      position: 'fixed', left: x + 'px', top: y + 'px', width: '34px', height: '34px',
      'margin-left': '-17px', 'margin-top': '-17px', 'border-radius': '50%',
      'box-sizing': 'border-box', border: '2px solid rgba(255,255,255,.95)',
      'box-shadow': '0 0 0 1px rgba(0,0,0,.35), 0 0 16px rgba(47,123,255,.45)',
      background: 'rgba(255,255,255,.08)', 'pointer-events': 'none', opacity: '0'
    });
    n.root.insertBefore(ring, n.cursor);
    if (!ring.animate) {
      if (ring.parentNode) ring.parentNode.removeChild(ring);
      return;
    }
    var anim = ring.animate([
      { transform: 'scale(.28)', opacity: 0.95 },
      { transform: 'scale(2.0)', opacity: 0, offset: 0.85 },
      { transform: 'scale(2.15)', opacity: 0 }
    ], { duration: ${RIPPLE_MS}, easing: 'cubic-bezier(.2,.7,.3,1)' });
    var remove = function () { if (ring.parentNode) ring.parentNode.removeChild(ring); };
    if (anim.finished && anim.finished.then) anim.finished.then(remove, remove);
    else window.setTimeout(remove, ${RIPPLE_MS} + 120);
  }

  api.moveTo = function (x, y, text) {
    var n = ensure();
    if (!n) return Promise.resolve();
    var vp = viewport();
    x = clamp(Number(x) || 0, 0, vp.w);
    y = clamp(Number(y) || 0, 0, vp.h);
    storePos(x, y);
    setLabel(text);

    // Inactive overlay, reduced motion or a hidden tab: settle instantly.
    if (!n.active || n.reduced || document.hidden) {
      snapTo(n, x, y);
      render(n);
      resolvePending(n);
      return Promise.resolve();
    }

    n.ax = x; n.ay = y; n.tx = x; n.ty = y;
    n.moving = true;
    n.moveElapsed = 0;
    startLoop(n);

    return new Promise(function (resolve) {
      var done = false;
      var timer = window.setTimeout(function () {
        if (done) return;
        done = true;
        resolve();
      }, MOVE_FALLBACK_MS);
      n.pending.push(function () {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        resolve();
      });
    });
  };

  api.park = function (x, y) {
    var n = ensure();
    if (!n) return;
    var vp = viewport();
    x = clamp(Number(x) || 0, 0, vp.w);
    y = clamp(Number(y) || 0, 0, vp.h);
    storePos(x, y);
    snapTo(n, x, y);
    render(n);
    resolvePending(n);
  };

  api.clickAt = function (x, y) {
    var n = ensure();
    if (!n || !n.active) return Promise.resolve();
    var vp = viewport();
    x = clamp(Number(x) || 0, 0, vp.w);
    y = clamp(Number(y) || 0, 0, vp.h);
    var far = Math.abs(x - n.ax) > 1.5 || Math.abs(y - n.ay) > 1.5;
    if (far) {
      // The pointer has not been moved to the click point yet (for example
      // after a navigation): glide there, then press on arrival.
      return api.moveTo(x, y, n.labelVisible ? n.labelText : '').then(function () {
        var cur = nodes;
        if (cur) press(cur);
      });
    }
    press(n);
    return Promise.resolve();
  };

  api.pulse = function (text) {
    var n = ensure();
    if (!n) return;
    setLabel(typeof text === 'string' ? text : '');
    if (!n.active || n.reduced || !n.shape.animate) return;
    n.shape.animate([
      { transform: 'scale(1)' },
      { transform: 'scale(1.07)', offset: 0.45 },
      { transform: 'scale(1)' }
    ], { duration: 230, easing: 'ease-in-out' });
  };

  api.nudge = function (x, y, dy) {
    var n = ensure();
    if (!n || !n.active) return Promise.resolve();
    return api.moveTo(x, y, 'scroll').then(function () {
      var cur = nodes;
      if (cur && cur.active && !cur.reduced) cur.bobV += (Number(dy) >= 0 ? 1 : -1) * 300;
    });
  };

  api.breathe = function (on) {
    wantActive = !!on;
    if (wantActive) {
      ensure();
    } else if (nodes) {
      deactivate(nodes);
    }
  };

  api.destroy = function () {
    var n = nodes;
    if (n) {
      n.active = false;
      if (n.rafId) { try { window.cancelAnimationFrame(n.rafId); } catch (e) { } n.rafId = 0; }
      if (n.glowAnim) { try { n.glowAnim.cancel(); } catch (e) { } n.glowAnim = null; }
      if (n.onResize) window.removeEventListener('resize', n.onResize);
      resolvePending(n);
      if (n.root.parentNode) n.root.parentNode.removeChild(n.root);
    }
    nodes = null;
    wantActive = false;
    try { delete window.__pgAgentOverlay; } catch (e) { window.__pgAgentOverlay = undefined; }
  };

  window.__pgAgentOverlay = api;

  // The document can still be parsing when this runs as a new-document script,
  // in which case there is no body to attach to yet.
  function onReady() {
    if (window.__pgAgentOverlay !== api) return;
    if (wantActive) ensure();
  }
  if (!document.body) {
    document.addEventListener('DOMContentLoaded', onReady, { once: true });
  }
})();`

/**
 * Runs a call against the overlay API, re-installing it first so the call
 * survives a navigation that wiped the previous document.
 *
 * `waitForResult` awaits a returned Promise (the glide engines use it so a
 * click lands where the pointer visibly is), bounded by RESULT_TIMEOUT_MS.
 *
 * Failures are reported, not thrown: the overlay is decoration, and a page that
 * refuses it must still be driveable. They are logged because a silent overlay
 * is indistinguishable from a broken one.
 */
async function evaluate(session: CdpSession, call: string, waitForResult = false): Promise<void> {
  try {
    const result = await session.send(
      'Runtime.evaluate',
      {
        expression: `${BOOTSTRAP}\ntry { window.__pgAgentOverlay && (${call}) } catch (e) { }`,
        awaitPromise: waitForResult,
        returnByValue: false,
        // The overlay is ours, not the page's; keep it out of the page's own world.
        userGesture: false,
      },
      waitForResult ? RESULT_TIMEOUT_MS : 15_000,
    )

    // Runtime.evaluate resolves even when the script throws. Without this the
    // overlay can fail on every page and still look like it succeeded.
    if (result.exceptionDetails) {
      const details = result.exceptionDetails as { text?: string; exception?: { description?: string } }
      console.warn(
        `[virtual-cursor] Overlay script failed on target ${session.targetId}:`,
        details.exception?.description ?? details.text ?? 'unknown error',
      )
    }
  } catch (error) {
    console.warn(`[virtual-cursor] Could not reach target ${session.targetId}:`, error)
  }
}

/** Identifier of the new-document script per target, so it can be removed later. */
const persistentScripts = new Map<number, string>()

/**
 * Turns the agent overlay on or off for a target.
 *
 * While on, the overlay is also registered as a new-document script so the blue
 * breathing frame and the pointer survive every navigation the agent makes
 * rather than vanishing on each page load. The pointer restores its last
 * position from the page's session storage, falling back to the viewport
 * centre, so a fresh document never pins it to the top-left corner.
 */
export async function setAgentOverlayActive(session: CdpSession, active: boolean): Promise<void> {
  const existing = persistentScripts.get(session.targetId)

  if (active) {
    if (!existing) {
      try {
        const registered = await session.send('Page.addScriptToEvaluateOnNewDocument', {
          source: `${BOOTSTRAP}\ntry { window.__pgAgentOverlay && window.__pgAgentOverlay.breathe(true) } catch (e) { }`,
        })
        if (typeof registered.identifier === 'string') {
          persistentScripts.set(session.targetId, registered.identifier)
        }
      } catch (error) {
        console.warn(`[virtual-cursor] Could not persist the overlay across navigations:`, error)
      }
    }
    await evaluate(session, 'window.__pgAgentOverlay.breathe(true)')
    return
  }

  if (existing) {
    persistentScripts.delete(session.targetId)
    await session
      .send('Page.removeScriptToEvaluateOnNewDocument', { identifier: existing })
      .catch(() => undefined)
  }
  await evaluate(session, 'window.__pgAgentOverlay.destroy()')
}

/**
 * Parks the cursor at a point without animating, so the next real move glides
 * from somewhere sensible instead of appearing out of nowhere.
 */
export async function parkVirtualCursor(session: CdpSession, point: ViewportPoint): Promise<void> {
  await evaluate(session, `window.__pgAgentOverlay.park(${coord(point.x)}, ${coord(point.y)})`)
}

/**
 * Glides the cursor to a point and resolves once it has arrived (bounded), so
 * the native action runs where the pointer visibly rests.
 */
export async function moveVirtualCursor(session: CdpSession, point: ViewportPoint, label = ''): Promise<void> {
  await evaluate(session, `window.__pgAgentOverlay.moveTo(${coord(point.x)}, ${coord(point.y)}, ${jsString(label)})`, true)
}

/**
 * Presses the cursor in place and starts the click ripple without cancelling
 * any glide in progress or adding an artificial input delay.
 */
export async function pulseVirtualCursorClick(session: CdpSession, point: ViewportPoint): Promise<void> {
  await evaluate(session, `window.__pgAgentOverlay.clickAt(${coord(point.x)}, ${coord(point.y)})`, true)
}

/** Glides to the scroll point and bobs the cursor in the scroll direction. */
export async function pulseVirtualCursorScroll(session: CdpSession, point: ViewportPoint, deltaY = 0): Promise<void> {
  await evaluate(session, `window.__pgAgentOverlay.nudge(${coord(point.x)}, ${coord(point.y)}, ${coord(deltaY)})`, true)
}

/** Bumps the cursor in place for keyboard actions, which have no click point. */
export async function pulseVirtualCursorTyping(session: CdpSession, label = 'type'): Promise<void> {
  await evaluate(session, `window.__pgAgentOverlay.pulse(${jsString(label)})`)
}
