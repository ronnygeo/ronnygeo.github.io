// The big photos in 3D. A depth model (Depth Anything V2 Small) ran once over each photo, offline,
// and saved how near every pixel is in images/<name>-depth.jpg. The shader below uses that map to
// shift near things more than far things as you scroll or move the mouse, and blends one photo into
// the next between sections. Without WebGL the plain photos cross-fade instead.
(function () {
  'use strict';

  var VERTEX = '#version 300 es\nin vec2 p; out vec2 at; void main() { at = vec2(p.x, -p.y) * .5 + .5; gl_Position = vec4(p, 0., 1.); }';
  var FRAGMENT = [
    '#version 300 es',
    'precision highp float;',
    'in vec2 at; out vec4 color;',
    'uniform sampler2D photoA, depthA, photoB, depthB;',
    'uniform vec2 coverA, coverB, shiftA, shiftB, sweep;',  // sweep: the depth map shows between y = sweep.x and sweep.y
    'uniform float panA, panB, blend, dark, still, soften;',  // still: the depth that does not move; soften: how smooth the contour lines are
    'const float STEPS = 28.;',
    'vec3 scene(sampler2D photo, sampler2D depth, vec2 cover, vec2 shift, float pan) {',
    '  vec2 base = (at - .5) * cover + .5 + vec2(0., pan), uv = base, last = base;',
    '  float layer = 1., near = 0., before = 0.;',
    // Walk from the nearest layer to the farthest and stop at the first surface met.
    '  for (float i = 0.; i <= STEPS; i++) {',
    '    layer = 1. - i / STEPS; uv = base + shift * (layer - still); near = texture(depth, uv).r;',
    '    if (near >= layer) break;',
    '    last = uv; before = layer - near;',
    '  }',
    '  float after = near - layer;',
    '  uv = mix(uv, last, clamp(after / max(after + before, .0001), 0., 1.));',
    '  vec3 seen = texture(photo, uv).rgb * (1. - dark);',
    '  float d = texture(depth, uv).r;',
    '  vec3 map = mix(vec3(.17, .12, .34), vec3(.05, .38, .48), smoothstep(0., .42, d));',
    '  map = mix(map, vec3(.12, .82, .66), smoothstep(.4, 1., d));',
    // The map has 256 steps, so average a small ring of samples to keep the contour lines smooth.
    '  float soft = d * 2.;',
    '  for (int i = 0; i < 16; i++) { float a = float(i) * 2.4; soft += texture(depth, uv + vec2(cos(a), sin(a)) * soften * (.0012 + .0006 * float(i)) * vec2(1., 1.33)).r; }',
    '  soft /= 18.;',
    '  float rings = soft * 18., edge = abs(fract(rings) - .5) / max(fwidth(rings), .0001);',
    '  map += vec3(.48, .36, .78) * (1. - smoothstep(0., 1.2, edge)) * smoothstep(.02, .06, soft);',
    '  map = mix(map, seen, .22) * (1. - dark * .55);',
    '  return mix(seen, map, step(sweep.x, at.y) * step(at.y, sweep.y));',
    '}',
    'void main() {',
    '  vec3 seen = scene(photoA, depthA, coverA, shiftA, panA);',
    '  if (blend > 0.) seen = mix(seen, scene(photoB, depthB, coverB, shiftB, panB), blend);',
    '  vec2 off = abs(at.y - sweep), live = step(.001, sweep) * step(sweep, vec2(.999));',
    '  vec2 glow = live * exp(-off * 90.) * step(.001, sweep.y - sweep.x);',
    '  color = vec4(seen + vec3(.72, .54, 1.) * (glow.x + glow.y), 1.);',
    '}'
  ].join('\n');

  var still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var root = document.documentElement, stage = document.getElementById('stage'), veil = document.getElementById('veil');
  var button = document.getElementById('see-depth'), note = document.getElementById('depth-note');
  var parts = [], photos = {}, names = [];
  var mouse = { x: 0, y: 0 }, eased = { x: 0, y: 0 }, sweep = { x: 0, y: 0 }, showing = false, sweeping = 0, queued = false, noteTimer;
  var gl, canvas, at = {}, width, height, photoDark = 0;
  var tilt = { level: null, asked: false, on: false };

  document.querySelectorAll('main [data-photo]').forEach(function (element) {
    var name = element.dataset.photo;
    if (!photos[name]) { photos[name] = { shot: document.getElementById('shot-' + name), first: element }; names.push(name); }
    photos[name].last = element;
    parts.push({ element: element, name: name, dim: element.hasAttribute('data-dim') ? 1 : 0 });
  });

  function ease(t) { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t); }

  // Which two photos are on screen, how far one has blended into the other, and how dark they are.
  // A change starts as the next section appears at the bottom and is done when it is halfway up.
  function where() {
    var tall = window.innerHeight, from = parts[0].name, now = { a: from, b: from, blend: 0, dim: parts[0].dim };
    for (var i = 1; i < parts.length; i++) {
      var t = ease((1 - parts[i].element.getBoundingClientRect().top / tall) / .55);
      if (t <= 0) break;
      now.dim += (parts[i].dim - now.dim) * t;
      if (parts[i].name !== parts[i - 1].name) { now.a = parts[i - 1].name; now.b = parts[i].name; now.blend = t; }
      if (now.blend === 1) { now.a = now.b; now.blend = 0; }
    }
    return now;
  }

  function compile(gl, type, source) {
    var shader = gl.createShader(type);
    gl.shaderSource(shader, source); gl.compileShader(shader);
    return shader;
  }
  function load(src) { var image = new Image(); image.src = src; return image.decode().then(function () { return image; }); }

  // Prepares a canvas to draw with the shaders above. Gives back where its settings live, or null.
  function prepare(gl) {
    var program = gl.createProgram(), found = {};
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    var p = gl.getAttribLocation(program, 'p');
    gl.enableVertexAttribArray(p); gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0);
    ['photoA', 'depthA', 'photoB', 'depthB', 'coverA', 'coverB', 'shiftA', 'shiftB', 'panA', 'panB', 'blend', 'sweep', 'dark', 'still', 'soften'].forEach(function (key) { found[key] = gl.getUniformLocation(program, key); });
    ['photoA', 'depthA', 'photoB', 'depthB'].forEach(function (key, unit) { gl.uniform1i(found[key], unit); });
    gl.uniform1f(found.still, .35); gl.uniform1f(found.soften, 1);
    return found;
  }

  function setUp() {
    canvas = document.createElement('canvas');
    gl = canvas.getContext('webgl2', { antialias: false, alpha: false });
    at = gl && prepare(gl);
    if (!at) { gl = null; return; }
    canvas.addEventListener('webglcontextlost', function () { gl = null; canvas.remove(); button.hidden = true; frame(); });
  }

  function texture(gl, image) {
    var made = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, made);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, image);
    [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]].forEach(function (set) { gl.texParameteri(gl.TEXTURE_2D, set[0], set[1]); });
    return made;
  }

  // The photo on screen loads first, then the others.
  function loadAll(order) {
    if (!order.length || !gl) return;
    var name = order[0], photo = photos[name];
    Promise.all([load('images/' + name + '.jpg'), load('images/' + name + '-depth.jpg')]).then(function (images) {
      if (!gl) return;
      photo.photo = texture(gl, images[0]); photo.depth = texture(gl, images[1]);
      photo.aspect = images[0].naturalWidth / images[0].naturalHeight;
      photo.ready = true;
      if (!canvas.parentNode) {
        size(); draw(); stage.appendChild(canvas);
        button.hidden = false;
        if (!still && window.scrollY < window.innerHeight / 2) greet();
      }
      frame();
    }).catch(function () {}).then(function () { loadAll(order.slice(1)); });
  }

  function size() {
    width = stage.clientWidth; height = stage.clientHeight;
    photoDark = parseFloat(getComputedStyle(root).getPropertyValue('--photo-dark')) || 0;
    var scale = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(3200000 / (width * height)));
    canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale);
  }

  function use(photo, side, unit) {
    var tall = window.innerHeight, top = photo.first.getBoundingClientRect().top, bottom = photo.last.getBoundingClientRect().bottom;
    // -1 as the photo's first section enters from below, 1 as its last one leaves at the top.
    var passed = still ? 0 : Math.max(-1, Math.min(1, 1 - 2 * bottom / (bottom - top + tall)));
    var shape = width / height, room = .9;  // spare photo at the edges for the shift and the slow pan
    var x = shape > photo.aspect ? room : room * shape / photo.aspect, y = shape > photo.aspect ? room * photo.aspect / shape : room;
    var reach = Math.min(width, height) * (tilt.on ? .05 : .028);
    gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, photo.photo);
    gl.activeTexture(gl.TEXTURE1 + unit); gl.bindTexture(gl.TEXTURE_2D, photo.depth);
    gl.uniform2f(at['cover' + side], x, y);
    gl.uniform2f(at['shift' + side], reach * (eased.x + passed * .5) / width * x, reach * (eased.y * .6 + passed * (tilt.on ? .8 : 1.4)) / height * y);
    gl.uniform1f(at['pan' + side], passed * .025);
  }

  function draw() {
    var now = where(), a = photos[now.a], b = photos[now.b];
    if (!gl || !canvas.width || !(a.ready || b.ready)) { plain(now); return; }
    if (!a.ready) { a = b; now.blend = 0; }
    if (!b.ready) { b = a; now.blend = 0; }
    gl.viewport(0, 0, canvas.width, canvas.height);
    use(a, 'A', 0); use(b, 'B', 2);
    gl.uniform1f(at.blend, now.blend);
    gl.uniform2f(at.sweep, sweep.x, sweep.y);
    gl.uniform1f(at.dark, photoDark * now.dim);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // The portrait gets the same treatment on a small canvas of its own.
  var portrait = { box: document.getElementById('portrait') };
  function startPortrait() {
    Promise.all([load('images/me.jpg'), load('images/me-depth.jpg')]).then(function (images) {
      var own = document.createElement('canvas'), pen = own.getContext('webgl2', { antialias: false, alpha: false });
      var found = pen && prepare(pen);
      if (!found) return;
      own.width = own.height = Math.round(portrait.box.clientWidth * Math.min(window.devicePixelRatio || 1, 3));
      own.setAttribute('aria-hidden', 'true');
      var photo = texture(pen, images[0]), depth = texture(pen, images[1]);
      [photo, depth, photo, depth].forEach(function (made, unit) { pen.activeTexture(pen.TEXTURE0 + unit); pen.bindTexture(pen.TEXTURE_2D, made); });
      pen.viewport(0, 0, own.width, own.height);
      pen.uniform2f(found.coverA, .9, .9);
      pen.uniform1f(found.still, .7); pen.uniform1f(found.soften, .5);  // the person holds still and the street moves behind
      portrait.at = found; portrait.gl = pen;
      own.addEventListener('webglcontextlost', function () { portrait.gl = null; own.remove(); });
      drawPortrait(); portrait.box.appendChild(own);
    }).catch(function () {});
  }
  function drawPortrait() {
    var pen = portrait.gl, gone = still ? 0 : window.scrollY / window.innerHeight;
    if (!pen || gone > 1) return;
    var reach = tilt.on ? .075 : .05;
    pen.uniform2f(portrait.at.shiftA, reach * (eased.x + gone * .5), reach * (eased.y * .5 + gone * .8));
    pen.uniform2f(portrait.at.sweep, sweep.x, sweep.y);
    pen.drawArrays(pen.TRIANGLES, 0, 3);
  }

  // The photo gallery in AI view. One hidden canvas draws every tile and the open photo, and each
  // result is copied to a plain canvas on top of its picture. Nothing loads until AI view is first used.
  var gallery = { tiles: [], asked: false }, viewer = document.getElementById('viewer'), open = null;
  function startGallery() {
    if (gallery.asked || !gl) return;
    gallery.asked = true;
    gallery.source = document.createElement('canvas');
    gallery.source.width = gallery.source.height = 16;
    var pen = gallery.source.getContext('webgl2', { antialias: false, alpha: false });
    gallery.at = pen && prepare(pen);
    if (!gallery.at) return;
    gallery.gl = pen;
    gallery.source.addEventListener('webglcontextlost', function () {
      gallery.gl = null;
      gallery.tiles.concat(open || []).forEach(function (item) { item.canvas.hidden = true; });
    });
    document.querySelectorAll('#photos button').forEach(function (holder) {
      var picture = holder.querySelector('img'), src = picture.getAttribute('src');
      Promise.all([load(src), load(src.replace('.jpg', '-depth.jpg'))]).then(function (images) {
        if (!gallery.gl) return;
        // Tiles are small, so shrink the photo first: it stays smooth and takes little memory.
        var small = document.createElement('canvas'), scale = Math.min(1, 800 / images[0].naturalWidth);
        small.width = Math.round(images[0].naturalWidth * scale); small.height = Math.round(images[0].naturalHeight * scale);
        small.getContext('2d').drawImage(images[0], 0, 0, small.width, small.height);
        var tile = layer(picture, small, images[1], images[0]);
        tile.large = images[0];
        gallery.tiles.push(tile); frame();
      }).catch(function () {});
    });
  }
  function layer(picture, photo, depth, original) {
    var made = document.createElement('canvas');
    made.hidden = true; made.setAttribute('aria-hidden', 'true');
    picture.after(made);
    return { picture: picture, canvas: made, photo: texture(gallery.gl, photo), depth: texture(gallery.gl, depth), map: depth, aspect: original.naturalWidth / original.naturalHeight, began: performance.now() };
  }
  // Draws one picture. Returns true while its own scan is still running.
  function drawLayer(item, from, to) {
    var pen = gallery.gl, spot = gallery.at, grown = still ? 1 : ease((performance.now() - item.began) / 1100);
    to = Math.min(to, grown);
    item.canvas.hidden = to <= from;
    if (item.canvas.hidden) return grown < 1;
    var wide = item.picture.offsetWidth, tall = item.picture.offsetHeight, scale = Math.min(window.devicePixelRatio || 1, 2);
    var w = Math.round(wide * scale), h = Math.round(tall * scale), shape = wide / tall;
    if (!w || !h) return false;
    if (item.canvas.width !== w || item.canvas.height !== h) { item.canvas.width = w; item.canvas.height = h; }
    if (gallery.source.width < w) gallery.source.width = w;
    if (gallery.source.height < h) gallery.source.height = h;
    // The shift, and the room it needs, grow with the scan, so the picture never jumps.
    var amount = to - from, room = 1 - .06 * amount;
    var x = shape > item.aspect ? room : room * shape / item.aspect, y = shape > item.aspect ? room * item.aspect / shape : room;
    [item.photo, item.depth, item.photo, item.depth].forEach(function (made, unit) { pen.activeTexture(pen.TEXTURE0 + unit); pen.bindTexture(pen.TEXTURE_2D, made); });
    pen.viewport(0, gallery.source.height - h, w, h);
    pen.uniform2f(spot.coverA, x, y);
    pen.uniform2f(spot.shiftA, .04 * amount * eased.x * x, .03 * amount * eased.y * y);
    pen.uniform2f(spot.sweep, from, to);
    pen.drawArrays(pen.TRIANGLES, 0, 3);
    item.canvas.getContext('2d').drawImage(gallery.source, 0, 0, w, h, 0, 0, w, h);
    return grown < 1;
  }
  function drawGallery() {
    var busy = false;
    if (!gallery.gl) return busy;
    gallery.tiles.forEach(function (tile) {
      if (sweep.y <= sweep.x) { tile.canvas.hidden = true; return; }
      var box = tile.picture.getBoundingClientRect();
      if (box.bottom > 0 && box.top < window.innerHeight && drawLayer(tile, sweep.x, sweep.y)) busy = true;
    });
    if (open) {
      open.canvas.style.left = open.picture.offsetLeft + 'px'; open.canvas.style.top = open.picture.offsetTop + 'px';
      open.canvas.style.width = open.picture.offsetWidth + 'px'; open.canvas.style.height = open.picture.offsetHeight + 'px';
      if (drawLayer(open, 0, 1)) busy = true;
    }
    return busy;
  }
  // script.js opens the photo first; in AI view the scan then runs over it.
  document.getElementById('photos').addEventListener('click', function (event) {
    var holder = event.target.closest('button'), large = viewer.querySelector('img');
    var tile = holder && gallery.tiles.filter(function (tile) { return holder.contains(tile.picture); })[0];
    if (!showing || !tile || !gallery.gl) return;
    large.decode().then(function () {
      if (!viewer.open || open || !gallery.gl) return;
      open = layer(large, tile.large, tile.map, tile.large);
      open.began += 350;  // a moment to see the photo itself
      frame();
    }).catch(function () {});
  });
  viewer.addEventListener('close', function () {
    if (!open) return;
    open.canvas.remove();
    if (gallery.gl) { gallery.gl.deleteTexture(open.photo); gallery.gl.deleteTexture(open.depth); }
    open = null;
  });

  // Without WebGL: the same blend with the stylesheet's photos.
  function plain(now) {
    names.forEach(function (name) {
      var shown = name === now.a ? 1 : name === now.b ? now.blend : 0;
      photos[name].shot.style.display = shown ? 'block' : 'none'; photos[name].shot.style.opacity = shown;
    });
    veil.style.opacity = 'calc(var(--photo-dark) * ' + now.dim.toFixed(3) + ')';
  }

  // Draws only while something moves.
  function frame() { if (!queued) { queued = true; requestAnimationFrame(tick); } }
  function tick() {
    queued = false;
    var dx = mouse.x - eased.x, dy = mouse.y - eased.y, moving = Math.abs(dx) + Math.abs(dy) > .002;
    eased.x += dx * .08; eased.y += dy * .08;
    draw(); drawPortrait();
    if (tilt.on) { root.style.setProperty('--tilt-x', (-eased.x * 12).toFixed(1) + 'px'); root.style.setProperty('--tilt-y', (-eased.y * 9).toFixed(1) + 'px'); }  // the glass is nearest, so it moves most
    if (showing && !still) { root.style.setProperty('--lean-x', (.6 + eased.x * .9).toFixed(2)); root.style.setProperty('--lean-y', (.6 + eased.y * .3).toFixed(2)); }
    if (drawGallery() || moving || sweeping) frame();
  }

  function run(milliseconds, set, done) {
    var id = ++run.id, began = performance.now();
    sweeping = id;
    (function step(now) {
      if (run.id !== id) return;
      var t = still ? 1 : Math.min(1, Math.max(0, (now - began) / milliseconds));
      set(t); frame();
      if (t < 1) requestAnimationFrame(step); else { sweeping = 0; if (done) done(); }
    })(began);
  }
  run.id = 0;

  // One scan across the first photo when the page opens.
  function greet() { run(3200, function (t) { sweep.y = ease(t / .6); sweep.x = ease((t - .4) / .6); }, function () { sweep.x = sweep.y = 0; }); }

  button.addEventListener('click', function () {
    showing = !showing;
    if (showing) { askTilt(); startGallery(); }
    button.setAttribute('aria-pressed', String(showing));
    button.querySelector('.long').textContent = showing ? 'Back to the photos' : 'See what the AI sees';
    button.querySelector('.short').textContent = showing ? 'Photos' : 'AI view';
    note.hidden = !showing;
    clearTimeout(noteTimer);
    if (showing) noteTimer = setTimeout(function () { note.hidden = true; }, 6000);
    root.classList.toggle('depth-view', showing);
    if (showing) run(1100, function (t) { sweep.x = 0; sweep.y = ease(t); });
    else run(1100, function (t) { sweep.y = 1; sweep.x = ease(t); }, function () { sweep.x = sweep.y = 0; });
  });

  // On phones, tilting does what the mouse does on a computer. How the phone is held counts as level,
  // and that level slowly follows along, so it works sitting, standing or lying down.
  function turn(event) {
    if (event.beta === null || event.gamma === null) return;
    var rad = Math.PI / 180, b = event.beta * rad, g = event.gamma * rad;
    var angle = ((screen.orientation ? screen.orientation.angle : window.orientation) || 0) * rad;
    // Where gravity pulls, turned to match the screen. Unlike the raw angles, it never jumps when the phone is upright.
    var right = Math.cos(b) * Math.sin(g), up = -Math.sin(b);
    var x = Math.asin(Math.max(-1, Math.min(1, right * Math.cos(angle) - up * Math.sin(angle)))) / rad;
    var y = Math.atan2(-(right * Math.sin(angle) + up * Math.cos(angle)), Math.cos(b) * Math.cos(g)) / rad;
    if (!tilt.level || tilt.angle !== angle) { tilt.level = { x: x, y: y }; tilt.angle = angle; }
    var dx = x - tilt.level.x, dy = (y - tilt.level.y + 540) % 360 - 180;
    tilt.level.x += dx * .004; tilt.level.y += dy * .004;
    dx = Math.max(-1, Math.min(1, dx / 10)); dy = Math.max(-1, Math.min(1, dy / 10));
    if (Math.abs(dx - mouse.x) + Math.abs(dy - mouse.y) < .01) return;  // a hand is never quite still
    mouse.x = dx; mouse.y = dy; frame();
  }
  function followTilt() {
    if (tilt.on) return;
    tilt.on = true; root.classList.add('tilts'); window.addEventListener('deviceorientation', turn, { passive: true });
  }
  // iPhones share movement only after a tap and a yes, so the AI view button asks, once.
  function askTilt() {
    if (tilt.asked || tilt.on || !canTilt || !DeviceOrientationEvent.requestPermission) return;
    tilt.asked = true;
    DeviceOrientationEvent.requestPermission().then(function (answer) { if (answer === 'granted') followTilt(); }).catch(function () {});
  }
  var canTilt = !still && 'DeviceOrientationEvent' in window && window.matchMedia('(pointer: coarse)').matches;
  // Where movement is already allowed, start now. Asking without a tap never shows a prompt: the browser just says no.
  if (canTilt) {
    if (!DeviceOrientationEvent.requestPermission) followTilt();
    else DeviceOrientationEvent.requestPermission().then(function (answer) { if (answer === 'granted') followTilt(); }).catch(function () {});
  }

  window.addEventListener('scroll', frame, { passive: true });
  if (!still && window.matchMedia('(hover: hover)').matches) window.addEventListener('pointermove', function (event) {
    mouse.x = event.clientX / window.innerWidth * 2 - 1; mouse.y = event.clientY / window.innerHeight * 2 - 1; frame();
  }, { passive: true });
  window.addEventListener('resize', function () {
    if (gl && canvas.parentNode && (stage.clientWidth !== width || stage.clientHeight !== height)) size();
    frame();
  });

  setUp();
  draw();
  if (gl) startPortrait();
  var first = where().a;
  loadAll([first].concat(names.filter(function (name) { return name !== first; })));
})();
