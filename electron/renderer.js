(() => {
  const SHOT = new URLSearchParams(location.search).has('shot');
  const SOFT = new URLSearchParams(location.search).has('soft');
  const $ = (id) => document.getElementById(id);
  const canvas = $('gl');
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, powerPreference: 'high-performance' });
  const noGL = (why) => {
    if (!SOFT && !SHOT) location.hash = 'nogl';   // main process relaunches with software rendering
    document.body.innerHTML = '<p style="padding:40px">' + (SOFT ? 'WebGL2 is not available on this machine, even in software mode (' + why + ').' : 'Graphics unavailable, switching to software rendering...') + '</p>';
  };
  if (!gl) { noGL('no context'); return; }
  // A lost context (GPU driver reset, waking from sleep) normally comes back by itself: rebuild everything then.
  // Only if it stays gone do we give up on the GPU.
  let lostTimer = null;
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); clearTimeout(lostTimer); lostTimer = setTimeout(() => noGL('context lost'), 8000); });
  canvas.addEventListener('webglcontextrestored', () => {
    clearTimeout(lostTimer);
    try { initGL(); } catch (e) { console.error(e); noGL('could not rebuild after a context loss'); }
  });
  let floatOK = false;

  // ---------- GL helpers ----------
  function program(vs, fs) {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const info = gl.getActiveUniform(p, i); u[info.name] = gl.getUniformLocation(p, info.name); }
    return { p, u };
  }
  let progF, progP, progC, audioTex, W = 0, H = 0, quality = SOFT ? 0 : 1, targets = [], steady = null;
  function initGL() {                    // every GL object; run again after a lost context comes back
    floatOK = !!gl.getExtension('EXT_color_buffer_float') || !!gl.getExtension('EXT_color_buffer_half_float');
    gl.getExtension('OES_texture_float_linear');
    progF = program(SH.vert, SH.feedback); progP = program(SH.pvert, SH.pfrag); progC = program(SH.vert, SH.composite);
    gl.bindVertexArray(gl.createVertexArray());
    audioTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, audioTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, Audio.TEXW, 2, 0, gl.RED, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    W = H = 0; targets = []; steady = null;   // resize() makes fresh render targets on the next frame
  }
  try { initGL(); } catch (e) { console.error(e); noGL('shader compile failed'); return; }

  function makeTarget() {
    const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
    if (floatOK) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, W, H, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT);
    const fbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); gl.generateMipmap(gl.TEXTURE_2D);
    return { tex, fbo };
  }
  function dropSteady() { if (steady) { gl.deleteTexture(steady.tex); gl.deleteFramebuffer(steady.fbo); steady = null; } }
  function resize() {
    const dpr = window.devicePixelRatio || 1;
    let w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
    const cap = SOFT ? [480, 720, 1080][quality] : [720, 1080, 1e5][quality]; // internal render height cap (lower on the CPU renderer)
    if (h > cap) { w = Math.round(w * cap / h); h = cap; }
    w = Math.max(2, w); h = Math.max(2, h);
    if (w === W && h === H) return;
    W = canvas.width = w; H = canvas.height = h;
    for (const t of targets) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fbo); }
    targets = [makeTarget(), makeTarget()]; dropSteady();
  }

  // ---------- settings (remembered between launches) ----------
  const SETTINGS_KEY = 'prismatica.settings';
  const S = Object.assign({ sceneNames: true, auto: true, cycle: 30, quality: SOFT ? 0 : 1, gapless: false, shuffle: false, repeat: 'all', calm: false, skip: [] }, (() => { try { return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}; } catch (e) { return {}; } })());
  const saveSettings = () => { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(S)); } catch (e) {} };
  if (!SHOT) quality = S.quality;

  // ---------- scenes ----------
  const KEYS = Object.keys(BASE);
  let cur = Object.assign({}, SCENES[0].p), from = Object.assign({}, cur), sceneIdx = 0, fade = 1, auto = S.auto, sceneAge = 0;
  function setScene(i, instant) {
    sceneIdx = ((i % SCENES.length) + SCENES.length) % SCENES.length;
    from = Object.assign({}, cur); fade = instant ? 1 : 0; sceneAge = 0;
    if (instant) cur = Object.assign({}, SCENES[sceneIdx].p);
    $('scene').textContent = SCENES[sceneIdx].name; if (S.sceneNames) toast(SCENES[sceneIdx].name);
  }
  // The scenes unticked in Settings (S.skip, by name) are left out of auto-cycle and R; the arrows and number keys reach all of them.
  const inCycle = (i) => !S.skip.includes(SCENES[i].name);
  function nextScene(random) {
    const n = SCENES.length, all = []; for (let d = 1; d < n; d++) { const i = (sceneIdx + d) % n; if (inCycle(i)) all.push(i); }
    if (all.length) setScene(all[random ? Math.floor(Math.random() * all.length) : 0]); else sceneAge = 0;   // the only one left is already showing
  }
  function stepScene(dt, L) {
    sceneAge += dt;
    if (auto && sceneAge > S.cycle * .8 && (L.beat > .9 || sceneAge > S.cycle)) nextScene();   // switch on a beat near the interval
    if (fade < 1) {
      fade = Math.min(1, fade + dt / 3.5);
      const k = fade * fade * (3 - 2 * fade), to = SCENES[sceneIdx].p;
      for (const key of KEYS) cur[key] = from[key] + (to[key] - from[key]) * k;
      cur.kalN = (to.kal > 0 ? to : from).kalN; cur.flowerK = (k > .5 ? to : from).flowerK; // integers don't blend
    }
  }

  // "Reduce flashing" does two things, without touching the shaders. It feeds them calmer levels: no beat kick, no
  // shockwave, and band levels that swell instead of jumping. And it averages the picture over time (STEADY, in
  // seconds), so whatever still flickers, like the waveform and the spectrum, can't change brightness quickly.
  const STEADY = .2;
  const calm = { bass: .3, mid: .3, treb: .3, beat: 0, beatAge: 9, at: 0 };
  function soften(L, dt) {
    const k = 1 - Math.exp(-dt / .5);
    for (const b of ['bass', 'mid', 'treb']) calm[b] += (L[b] - calm[b]) * k;
    calm.at = L.at; return calm;
  }

  // ---------- frame ----------
  let time = 0, flip = 0;
  function setCommon(pr, L, dt) {
    const u = pr.u;
    gl.uniform2f(u.uRes, W, H); gl.uniform1f(u.uTime, time); gl.uniform1f(u.uAT, L.at);
    gl.uniform1f(u.uBass, L.bass); gl.uniform1f(u.uMid, L.mid); gl.uniform1f(u.uTreb, L.treb);
    gl.uniform1f(u.uBeat, L.beat); gl.uniform1f(u.uBeatAge, L.beatAge); gl.uniform1f(u.uDt60, Math.min(3, dt * 60));
    for (const key of KEYS) if (u[key]) gl.uniform1f(u[key], cur[key]);
    if (u.palShift) gl.uniform1f(u.palShift, cur.palShift + time * .011);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, audioTex); if (u.uAudio) gl.uniform1i(u.uAudio, 1);
  }
  function frame(dt, offline) {
    if (gl.isContextLost()) return;
    resize(); time += dt;
    let L = Audio.update(dt, time, offline);
    stepScene(dt, L);
    if (S.calm) L = soften(L, dt);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, audioTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, Audio.TEXW, 2, gl.RED, gl.UNSIGNED_BYTE, Audio.tex);
    const src = targets[flip], dst = targets[1 - flip]; flip = 1 - flip;

    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo); gl.viewport(0, 0, W, H); gl.disable(gl.BLEND);
    gl.useProgram(progF.p); setCommon(progF, L, dt);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, src.tex); gl.uniform1i(progF.u.uPrev, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    if (cur.pStar + cur.pPhyl > .01) {
      const N = 7000;
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR);
      gl.useProgram(progP.p); setCommon(progP, L, dt); gl.uniform1f(progP.u.uN, N);
      gl.drawArrays(gl.POINTS, 0, N); gl.disable(gl.BLEND);
    }

    const fresh = S.calm && !steady;
    if (fresh) steady = makeTarget(); else if (!S.calm) dropSteady();
    gl.bindFramebuffer(gl.FRAMEBUFFER, steady && steady.fbo); gl.viewport(0, 0, W, H);
    gl.useProgram(progC.p); setCommon(progC, L, dt);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, dst.tex); gl.generateMipmap(gl.TEXTURE_2D);
    gl.uniform1i(progC.u.uTex, 0);
    if (steady) { gl.enable(gl.BLEND); gl.blendColor(0, 0, 0, fresh ? 1 : 1 - Math.exp(-dt / STEADY)); gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA); }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (steady) {
      gl.disable(gl.BLEND);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, steady.fbo); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
      gl.blitFramebuffer(0, 0, W, H, 0, 0, W, H, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    }
  }

  // ---------- UI ----------
  let toastTimer; function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2600); }
  const el = Audio.player; let playlist = [], track = -1;   // the <audio> element, or the gapless player (same interface)
  el.setGapless(S.gapless);
  const fmt = (s) => isFinite(s) ? Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0') : '0:00';
  function markSource() { document.querySelectorAll('#bar [data-src]').forEach((b) => b.classList.toggle('on', b.dataset.src === Audio.mode)); $('welcome').hidden = true; $('seek').hidden = $('time').hidden = Audio.mode !== 'files'; mediaTrack(); }   // only files have a length
  // ---- play order: track numbers, shuffled or not
  let order = [];
  function reorder(first) {                                                            // first: the track to start the shuffle from, if any
    order = playlist.map((_, i) => i);
    if (!S.shuffle) return;
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    if (first >= 0) { order.splice(order.indexOf(first), 1); order.unshift(first); }
  }
  const step = (d) => order[(order.indexOf(track) + d + order.length) % order.length];  // next / previous by hand: always wraps
  const upNext = () => S.repeat === 'one' ? track : S.repeat === 'off' && order.indexOf(track) === order.length - 1 ? -1 : step(1);   // by itself; -1 = stop
  const queueNext = () => { if (track >= 0) el.setNext(playlist[upNext()]); };
  function playTrack(i, play = true) {
    if (!playlist.length) return;
    track = i;
    if (Audio.mode !== 'files') Audio.useElement();
    el.load(playlist[track], play);                                                     // failures are handled by the 'error' event
    queueNext();
    $('title').textContent = playlist[track].name; markSource(); markSong();
    if (Lyrics.item !== playlist[track]) loadLyrics();                                  // repeating a song: keep what's there
  }
  // ---- song list: shows the play order, so with shuffle on it's the shuffled one
  function drawSongs() {
    $('listBtn').hidden = !playlist.length;
    if (!playlist.length) toggleSongs(false);
    if ($('songs').hidden) return;
    $('songRows').replaceChildren(...order.map((t) => {
      const row = document.createElement('div'), name = document.createElement('span'), x = document.createElement('button');
      row.className = 'song'; row.draggable = true; row.tabIndex = 0;
      name.textContent = row.title = playlist[t].name; x.innerHTML = '&#10005;'; x.title = 'Remove'; x.tabIndex = -1;
      row.append(name, x); return row;
    }));
    markSong();
  }
  function markSong() { if (!$('songs').hidden) [...$('songRows').children].forEach((r, p) => r.classList.toggle('cur', order[p] === track)); }
  function toggleSongs(show) {
    const p = $('songs'); show = (show === undefined ? p.hidden : show) && playlist.length > 0;
    if (show === !p.hidden) return;
    p.hidden = !show; $('listBtn').classList.toggle('on', show); if (!show) return;
    $('keys').hidden = true; toggleSettings(false); closeSearch(); drawSongs();
    const c = $('songRows').querySelector('.cur'); if (c) c.scrollIntoView({ block: 'center' });
  }
  function moveSong(a, b) {                                                            // positions in the play order
    if (a === b || b < 0 || b >= order.length) return;
    order.splice(b, 0, order.splice(a, 1)[0]);
    if (!S.shuffle) {                                                                  // unshuffled, this is the list's own order: keep it
      const now = playlist[track]; playlist = order.map((t) => playlist[t]); order = playlist.map((_, i) => i); track = playlist.indexOf(now);
    }
    queueNext(); drawSongs();
  }
  function removeSong(p) {
    const t = order[p], gone = playlist[t]; if (!gone) return;
    const last = p === order.length - 1, play = !el.paused && !(last && S.repeat === 'off');
    playlist.splice(t, 1); order.splice(p, 1); order = order.map((i) => i > t ? i - 1 : i);
    if (t !== track) { if (track > t) track--; queueNext(); }
    else if (!playlist.length) {
      track = -1;
      if (Audio.mode === 'files') { Audio.stop(); Lyrics.clear(); $('title').textContent = 'No audio'; $('play').classList.remove('playing'); markSource(); $('lynone').hidden = true; $('welcome').hidden = false; }
    } else {
      track = order[last ? 0 : p];
      if (Audio.mode === 'files') playTrack(track, play);
    }
    URL.revokeObjectURL(gone.url); drawSongs();
  }
  const rowAt = (e) => { const r = e.target.closest && e.target.closest('.song'); return r ? [...$('songRows').children].indexOf(r) : -1; };
  const focusSong = (p) => { const r = $('songRows').children[p]; if (r) { r.focus(); r.scrollIntoView({ block: 'nearest' }); } };
  $('songRows').addEventListener('click', (e) => { const p = rowAt(e); if (p < 0) return; if (e.target.tagName === 'BUTTON') removeSong(p); else playTrack(order[p]); });
  $('songRows').addEventListener('keydown', (e) => {
    const p = rowAt(e), d = { ArrowUp: -1, ArrowDown: 1 }[e.key]; if (p < 0 || e.ctrlKey || e.metaKey) return;
    if (d && e.altKey) { moveSong(p, p + d); focusSong(Math.max(0, Math.min(order.length - 1, p + d))); }
    else if (d) focusSong(p + d);
    else if (e.key === 'Enter') playTrack(order[p]);
    else if (e.key === 'Delete' || e.key === 'Backspace') { removeSong(p); focusSong(Math.min(p, order.length - 1)); }
    else return;
    e.preventDefault(); e.stopPropagation(); wake();
  });
  let dragFrom = -1, dragTo = -1;                                                      // dragTo: the gap it would land in
  const dragMark = (p, cls) => { for (const r of $('songRows').children) r.classList.remove('above', 'below'); if (cls) $('songRows').children[p].classList.add(cls); };
  const dragDone = () => { dragFrom = dragTo = -1; dragMark(); for (const r of $('songRows').children) r.classList.remove('moving'); };
  $('songRows').addEventListener('dragstart', (e) => { dragFrom = rowAt(e); if (dragFrom < 0) return; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', playlist[order[dragFrom]].name); e.target.closest('.song').classList.add('moving'); });
  $('songRows').addEventListener('dragover', (e) => {
    const p = rowAt(e); if (dragFrom < 0 || p < 0) return;
    const r = $('songRows').children[p].getBoundingClientRect(), after = e.clientY > r.top + r.height / 2;
    wake(); dragTo = p + after; dragMark(p, after ? 'below' : 'above'); e.dataTransfer.dropEffect = 'move';
  });
  $('songRows').addEventListener('drop', () => { if (dragFrom >= 0 && dragTo >= 0) moveSong(dragFrom, dragTo > dragFrom ? dragTo - 1 : dragTo); });
  $('songRows').addEventListener('dragend', dragDone);
  $('listBtn').onclick = () => toggleSongs();
  let badRun = 0;                                                                      // unplayable files in a row
  el.addEventListener('playing', () => { badRun = 0; });
  el.addEventListener('error', () => {
    if (Audio.mode !== 'files' || !playlist[track] || !el.getAttribute('src')) return;
    Lyrics.clear(); $('lynone').hidden = true;
    badRun++;
    const i = S.repeat === 'one' ? step(1) : upNext();
    if (badRun >= playlist.length || i < 0) { toast(playlist.length > 1 && i >= 0 ? "None of these files can be played" : "Can't play " + playlist[track].name); badRun = 0; return; }
    toast("Can't play " + playlist[track].name + ', skipping');
    playTrack(i);
  });
  // ---------- lyrics ----------
  const duration = () => new Promise((res) => { if (el.duration > 0 && isFinite(el.duration)) return res(el.duration); const done = () => res(isFinite(el.duration) ? el.duration : 0); el.addEventListener('loadedmetadata', done, { once: true }); setTimeout(done, 4000); });
  function loadLyrics() { $('lynone').hidden = true; if (track >= 0 && playlist[track]) Lyrics.load(playlist[track], duration); }
  Lyrics.onStatus = (s, src, wordTimed, info) => {
    info = info || {};
    $('lynone').hidden = s === 'found' || !Lyrics.enabled;
    if (!Lyrics.enabled) return;
    const what = info.searched ? ' for "' + info.searched + '"' : '';
    if (s === 'found' && info.approx) toast('Lyrics found, but for a different-length version: use [ and ] to fix timing');
    else if (s === 'none') { toast('No timed lyrics found' + what); $('lynoneText').textContent = 'No timed lyrics found'; }
    else if (s === 'unsynced') { toast('Only untimed lyrics exist' + what); $('lynoneText').textContent = 'Only untimed lyrics exist'; }
    else if (s === 'offline') { toast("Couldn't reach the lyrics service (lrclib.net)"); $('lynoneText').textContent = "Couldn't reach lrclib.net"; }
  };
  // ---- manual lyrics search
  function openSearch() {
    if (Audio.mode !== 'files' || !playlist[track]) return toast('Play a music file first');
    const q = Lyrics.query, panel = $('lysearch');
    $('lysq').value = q ? [q.artist, q.title].filter(Boolean).join(' ') : playlist[track].name;
    $('lysres').textContent = ''; $('lysmsg').textContent = 'Press Enter to search';
    toggleSongs(false); panel.hidden = false; $('lysq').focus(); $('lysq').select();
    if ($('lysq').value.trim()) runSearch();
  }
  let searchSeq = 0;
  async function runSearch() {
    const api = window.prismatica; if (!api) return;
    const text = $('lysq').value.trim(); if (!text) return;
    const my = ++searchSeq; $('lysmsg').textContent = 'Searching…'; $('lysres').textContent = '';
    const res = await api.searchLyrics(text, el.duration || 0); if (my !== searchSeq) return;
    if (!Array.isArray(res)) { $('lysmsg').textContent = "Couldn't reach lrclib.net"; return; }
    if (!res.length) { $('lysmsg').textContent = 'Nothing found. Try just the song title, or "artist title".'; return; }
    $('lysmsg').textContent = 'Pick the right one (timed results first, closest length first):';
    for (const r of res) {
      const b = document.createElement('button'); b.disabled = !r.synced;
      const dd = el.duration && r.duration ? Math.round(r.duration - el.duration) : null;
      b.innerHTML = '<b></b><span></span>'; b.querySelector('b').textContent = r.artist + ' - ' + r.title;
      b.querySelector('span').textContent = [r.album, fmt(r.duration) + (dd ? ' (' + (dd > 0 ? '+' : '') + dd + 's)' : ''), r.synced ? 'timed' : 'untimed only'].filter(Boolean).join(' · ');
      b.onclick = async () => { $('lysmsg').textContent = 'Loading…'; if (await Lyrics.choose(r.id)) { closeSearch(); $('lynone').hidden = true; if (!Lyrics.enabled) setLyrics(true); toast('Lyrics: ' + r.artist + ' - ' + r.title); } else $('lysmsg').textContent = "Couldn't load those lyrics"; };
      $('lysres').appendChild(b);
    }
  }
  function closeSearch() { $('lysearch').hidden = true; searchSeq++; }
  $('lysq').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); runSearch(); } else if (e.key === 'Escape') closeSearch(); e.stopPropagation(); });
  $('lysclose').onclick = closeSearch; $('lynoneBtn').onclick = openSearch;
  function nudgeLyrics(d) { if (!Lyrics.has) return; const o = Lyrics.nudge(d); toast('Lyrics timing ' + (o === 0 ? 'reset' : (o > 0 ? 'later by ' : 'earlier by ') + Math.abs(o).toFixed(1) + 's')); }
  function setLyrics(v) {
    Lyrics.setEnabled(v); $('lyr').classList.toggle('on', v); toast(v ? 'Lyrics on' : 'Lyrics off'); syncSettings();
    if (!v) { $('lynone').hidden = true; closeSearch(); }
    if (v && Audio.mode === 'files' && playlist[track] && playlist[track].lyricsPending) loadLyrics();
  }
  $('lyr').classList.toggle('on', Lyrics.enabled); $('lyr').onclick = () => setLyrics(!Lyrics.enabled);
  function addFiles(files) {
    const stem = (n) => n.replace(/\.[^.]+$/, '').toLowerCase();
    const lrcs = new Map([...files].filter((f) => /\.lrc$/i.test(f.name)).map((f) => [stem(f.name), f]));
    const list = [...files].filter((f) => !/\.lrc$/i.test(f.name) && (/^(audio|video)\//.test(f.type) || /\.(mp3|flac|wav|ogg|oga|opus|m4a|aac|webm|mp4)$/i.test(f.name)));
    if (!list.length && lrcs.size && Audio.mode === 'files' && playlist[track]) {   // a .lrc dropped on its own: use it for the song that's playing
      playlist[track].lrc = lrcs.get(stem(playlist[track].file.name)) || [...lrcs.values()][0]; if (!Lyrics.enabled) setLyrics(true); return loadLyrics();
    }
    if (!list.length) return toast('No playable audio files');
    list.sort((a, b) => (a.relPath || a.name).localeCompare(b.relPath || b.name, undefined, { numeric: true }));
    for (const it of playlist) URL.revokeObjectURL(it.url);
    badRun = 0;
    playlist = list.map((f) => ({ name: f.name.replace(/\.[^.]+$/, ''), url: URL.createObjectURL(f), file: f, lrc: lrcs.get(stem(f.name)) }));
    reorder(); playTrack(order[0]); drawSongs();
  }
  async function pick(src) {
    try {
      if (src === 'files') { Audio.unlock(); return $('file').click(); }
      Lyrics.clear(); $('lynone').hidden = true; closeSearch();
      if (src === 'system') { await Audio.useSystem(); $('title').textContent = 'System audio'; }
      if (src === 'mic') { await Audio.useMic(); $('title').textContent = 'Microphone'; }
      if (src === 'demo') { $('title').textContent = 'Rendering demo…'; await Audio.useDemo(); $('title').textContent = 'Demo track'; }
      markSource(); $('play').classList.add('playing');
    } catch (e) { toast(src === 'system' ? 'System audio capture was not allowed or is unavailable' : 'Could not start: ' + e.message); }
  }
  document.querySelectorAll('[data-src]').forEach((b) => b.addEventListener('click', () => pick(b.dataset.src)));
  $('file').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
  el.addEventListener('ended', () => { const i = upNext(); if (i >= 0) playTrack(i); else { $('play').classList.remove('playing'); mediaState(); } });
  // ---- media keys and the system's now-playing panel. Music files only: while Prismatica is listening to another
  // app, the keys have to stay with that app.
  const ms = navigator.mediaSession;
  const seekTo = (t) => { el.currentTime = t; mediaState(); };
  const MEDIA_KEYS = { play: () => el.play(), pause: () => el.pause(), previoustrack: () => playTrack(step(-1)), nexttrack: () => playTrack(step(1)), seekto: (d) => seekTo(d.seekTime) };
  function mediaState() {
    if (!ms) return;
    const on = Audio.mode === 'files', d = on ? el.duration : 0;
    ms.playbackState = !on ? 'none' : el.paused ? 'paused' : 'playing';
    try { if (d > 0 && isFinite(d)) ms.setPositionState({ duration: d, position: Math.min(d, el.currentTime) }); else ms.setPositionState(); } catch (e) {}
  }
  function mediaTrack() {
    if (!ms) return;
    const on = Audio.mode === 'files', it = playlist[track];
    for (const k in MEDIA_KEYS) try { ms.setActionHandler(k, on ? MEDIA_KEYS[k] : null); } catch (e) {}   // not every browser knows every action
    mediaState();
    if (!on) { ms.metadata = null; return; }
    Lyrics.tagsOf(it).then((t) => {
      if (Audio.mode !== 'files' || playlist[track] !== it) return;
      const g = Lyrics.guessFromName(it.file.name);
      ms.metadata = new MediaMetadata({ title: t.title || g.title || it.name, artist: t.artist || g.artist || '', album: t.album || '' });
    });
  }
  for (const t of ['play', 'pause', 'loadedmetadata']) el.addEventListener(t, mediaState);
  el.addEventListener('play', () => $('play').classList.add('playing')); el.addEventListener('pause', () => $('play').classList.remove('playing'));
  el.addEventListener('timeupdate', () => { if (!seeking) $('seek').value = el.duration ? 1000 * el.currentTime / el.duration : 0; $('time').textContent = fmt(el.currentTime); });
  let seeking = false; $('seek').addEventListener('input', () => { seeking = true; }); $('seek').addEventListener('change', () => { if (el.duration) seekTo(el.duration * $('seek').value / 1000); seeking = false; });
  $('vol').addEventListener('input', () => Audio.setVolume($('vol').value / 100));
  function playPause() {
    if (Audio.mode === 'files') el.paused ? el.play() : el.pause();
    else if (Audio.mode !== 'none') $('play').classList.toggle('playing', Audio.toggleDemo());
    else pick('demo');
  }
  function setAuto(v, quiet) { auto = S.auto = v; saveSettings(); $('lock').textContent = auto ? 'Auto' : 'Locked'; $('lock').classList.toggle('on', !auto); if (!quiet) toast(auto ? 'Auto-cycle on' : 'Scene locked'); syncSettings(); }
  function setShuffle(v) { S.shuffle = v; saveSettings(); reorder(track); queueNext(); syncOrder(); drawSongs(); toast(v ? 'Shuffle on' : 'Shuffle off'); }
  function setRepeat(v) { S.repeat = v; saveSettings(); queueNext(); syncOrder(); toast({ all: 'Repeat all', one: 'Repeat one', off: 'Repeat off' }[v]); }
  const cycleRepeat = () => setRepeat({ all: 'one', one: 'off', off: 'all' }[S.repeat] || 'all');
  function syncOrder() { $('shuffle').classList.toggle('on', S.shuffle); $('repeat').classList.toggle('on', S.repeat !== 'off'); $('repeat').classList.toggle('one', S.repeat === 'one'); }
  function setQuality(q, quiet) { quality = S.quality = q; saveSettings(); if (!quiet) toast('Quality: ' + QUALITY_NAMES()[q]); syncSettings(); }
  const QUALITY_NAMES = () => SOFT ? ['480p', '720p', '1080p'] : ['720p', '1080p', 'Native'];
  function setOnline(v) { Lyrics.setOnline(v); toast('Online lyrics lookup ' + (v ? 'on' : 'off')); if (v && Lyrics.enabled && !Lyrics.has && Audio.mode === 'files') loadLyrics(); syncSettings(); }
  // ---- settings panel
  function syncSettings() {
    $('setGapless').checked = S.gapless; $('setCalm').checked = S.calm;
    $('setSceneNames').checked = S.sceneNames; $('setAuto').checked = auto; $('setCycle').value = String(S.cycle); $('setCycle').disabled = !auto;
    $('setLyrics').checked = Lyrics.enabled; $('setOnline').checked = Lyrics.online; $('setOnline').disabled = !Lyrics.enabled;
    QUALITY_NAMES().forEach((n, i) => { $('setQuality').options[i].textContent = n + (i === (SOFT ? 0 : 1) ? ' (default)' : ''); });
    $('setQuality').value = String(quality);
    const ticks = [...$('setScenes').querySelectorAll('input')], on = SCENES.filter((_, i) => inCycle(i)).length;
    ticks.forEach((t, i) => { t.checked = inCycle(i); t.disabled = on === 1 && t.checked; });   // at least one has to stay
  }
  function toggleSettings(show) {
    const p = $('settingsPanel'); show = show === undefined ? p.hidden : show;
    p.hidden = !show; $('settingsBtn').classList.toggle('on', show); if (show) { $('keys').hidden = true; toggleSongs(false); syncSettings(); }
  }
  $('settingsBtn').onclick = (e) => { e.stopPropagation(); toggleSettings(); };
  $('settingsPanel').addEventListener('mousedown', (e) => e.stopPropagation());
  window.addEventListener('mousedown', (e) => { if (!$('settingsPanel').hidden && e.target !== $('settingsBtn')) toggleSettings(false); });
  $('setSceneNames').onchange = (e) => { S.sceneNames = e.target.checked; saveSettings(); };
  $('setGapless').onchange = (e) => { S.gapless = e.target.checked; saveSettings(); el.setGapless(S.gapless); queueNext(); };
  $('setCalm').onchange = (e) => { S.calm = e.target.checked; saveSettings(); };
  $('setAuto').onchange = (e) => setAuto(e.target.checked, true);
  for (const { name } of SCENES) {
    const l = document.createElement('label'), t = document.createElement('input'); t.type = 'checkbox'; l.append(t, name); $('setScenes').append(l);
    t.onchange = () => { S.skip = S.skip.filter((n) => n !== name).concat(t.checked ? [] : name); saveSettings(); syncSettings(); };
  }
  $('setCycle').onchange = (e) => { S.cycle = +e.target.value; saveSettings(); };
  $('setLyrics').onchange = (e) => setLyrics(e.target.checked);
  $('setOnline').onchange = (e) => setOnline(e.target.checked);
  $('setQuality').onchange = (e) => setQuality(+e.target.value, true);
  $('lock').textContent = auto ? 'Auto' : 'Locked'; $('lock').classList.toggle('on', !auto);
  function fullscreen() { document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen(); }
  $('play').onclick = playPause; $('prevT').onclick = () => playTrack(step(-1)); $('nextT').onclick = () => playTrack(step(1));
  $('shuffle').onclick = () => setShuffle(!S.shuffle); $('repeat').onclick = cycleRepeat; syncOrder();
  $('prevS').onclick = () => setScene(sceneIdx - 1); $('nextS').onclick = () => setScene(sceneIdx + 1);
  $('lock').onclick = () => setAuto(!auto); $('full').onclick = fullscreen; $('help').onclick = () => { $('keys').hidden = !$('keys').hidden; if (!$('keys').hidden) { toggleSettings(false); toggleSongs(false); } };
  canvas.addEventListener('dblclick', fullscreen);
  window.addEventListener('keydown', (e) => {
    if (e.target.id === 'lysq') return;
    if (e.target.tagName === 'SELECT') return;
    if (e.target.tagName === 'INPUT' && e.key !== ' ' && e.target.type !== 'checkbox') return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;                                  // leave Cmd+Q, Ctrl+H etc. to the system
    const k = e.key.toLowerCase();
    if (k === 's' || k === ',' || k === 'o') e.preventDefault();                       // these move focus; don't type the key into it
    if (k === ' ') { e.preventDefault(); playPause(); }
    else if (k === 'arrowright') setScene(sceneIdx + 1); else if (k === 'arrowleft') setScene(sceneIdx - 1);
    else if (k >= '0' && k <= '9') setScene(k === '0' ? 9 : +k - 1);
    else if (k === 'r') nextScene(true);
    else if (k === 'l') setAuto(!auto); else if (k === 'n') playTrack(step(1)); else if (k === 'p') playTrack(step(-1));
    else if (k === 'x') setShuffle(!S.shuffle); else if (k === 't') cycleRepeat();
    else if (k === 'u') toggleSongs();
    else if (k === 'o') pick('files'); else if (k === 'f' || k === 'f11') fullscreen();
    else if (k === 'q') setQuality((quality + 1) % 3);
    else if (k === 'y' && e.shiftKey) setOnline(!Lyrics.online);
    else if (k === 'y') setLyrics(!Lyrics.enabled);
    else if (k === 's') openSearch();
    else if (k === '[') nudgeLyrics(-0.2); else if (k === ']') nudgeLyrics(0.2); else if (k === '\\') nudgeLyrics(-Lyrics.offset);
    else if (k === 'h') document.body.classList.toggle('hideui'); else if (k === '?' || k === '/') $('help').click();
    else if (k === ',') toggleSettings();
    else if (k === 'escape') { $('keys').hidden = true; closeSearch(); toggleSettings(false); toggleSongs(false); }
  });
  // keep --bar equal to the control bar's real height (it wraps to two rows in narrow windows)
  const barH = () => document.documentElement.style.setProperty('--bar', $('bar').offsetHeight + 'px');
  if (window.ResizeObserver) new ResizeObserver(barH).observe($('bar')); barH();
  let idleTimer; function wake() { document.body.classList.remove('idle'); clearTimeout(idleTimer); idleTimer = setTimeout(() => { if (!document.querySelector('#bar:hover,#songs:hover') && $('welcome').hidden) document.body.classList.add('idle'); }, 3000); }
  window.addEventListener('mousemove', wake); window.addEventListener('mousedown', wake); wake();
  // "Drop to play" overlay. Browsers don't reliably send a final dragleave when a drag is cancelled (Esc, or
  // dragging back out of the window; Firefox especially), so don't count enter/leave events. While a drag is over
  // the window, dragover keeps firing several times a second even if the pointer is still: hide the overlay when
  // it stops, or straight away when the drag visibly leaves the window or ends.
  let dragTimer = 0;
  const dragOff = () => { clearTimeout(dragTimer); document.body.classList.remove('drag'); };
  const dragOn = (e) => {
    e.preventDefault();
    if (e.dataTransfer && e.dataTransfer.types && ![...e.dataTransfer.types].includes('Files')) return;   // text or links, not files
    document.body.classList.add('drag');
    clearTimeout(dragTimer); dragTimer = setTimeout(dragOff, 1000);
  };
  window.addEventListener('dragenter', dragOn);
  window.addEventListener('dragover', dragOn);
  window.addEventListener('dragleave', (e) => {
    // left the window (or cancelled, which reports 0,0); position only, since Safari never sets relatedTarget here
    const out = e.clientX <= 0 || e.clientY <= 0 || e.clientX >= innerWidth || e.clientY >= innerHeight;
    if (out) dragOff();
  });
  window.addEventListener('dragend', dragOff);
  window.addEventListener('blur', dragOff);
  window.addEventListener('drop', (e) => { e.preventDefault(); dragOff(); if (dragFrom >= 0) return dragDone(); droppedFiles(e.dataTransfer).then(addFiles); });
  // Dropped folders arrive as one empty "file"; read them through the entries API instead (up to 2000 files).
  async function droppedFiles(dt) {
    const entries = [...(dt.items || [])].map((it) => it.webkitGetAsEntry && it.webkitGetAsEntry()).filter(Boolean);
    if (!entries.some((en) => en.isDirectory)) return [...dt.files];
    const out = [];
    const walk = async (en) => {
      if (out.length >= 2000) return;
      if (en.isFile) { try { const f = await new Promise((res, rej) => en.file(res, rej)); f.relPath = en.fullPath; out.push(f); } catch (e) {} return; }
      const rd = en.createReader();
      for (;;) { const batch = await new Promise((res) => rd.readEntries(res, () => res([]))); if (!batch.length) break; for (const c of batch) await walk(c); }
    };
    for (const en of entries) await walk(en);
    return out;
  }

  setScene(0, true);
  if (SOFT) setTimeout(() => toast('Software rendering (GPU unsupported)'), 600);
  if (SOFT && window.prismatica && window.prismatica.tryGPU) { $('softRow').hidden = false; $('tryGPU').onclick = () => window.prismatica.tryGPU(); }

  // ---- keep the screen on while there's sound, whatever the source. A minute of silence lets it sleep as usual.
  let awake = null, wakeLock = null;                                                   // null: nothing asked for yet
  function setAwake(on) {
    awake = on;
    if (window.prismatica && window.prismatica.keepAwake) return window.prismatica.keepAwake(on);
    if (!navigator.wakeLock) return;
    if (!on) { if (wakeLock) wakeLock.release(); wakeLock = null; return; }
    navigator.wakeLock.request('screen').then((l) => { if (awake) wakeLock = l; else l.release(); }, () => {});   // refused on low battery, for example
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') awake = false; });   // browsers drop the lock with the tab hidden: ask again

  // ---------- main loop / screenshot mode ----------
  if (!SHOT) {
    let last = performance.now();
    const loop = (now) => { const dt = Math.max(0, Math.min(.1, (now - last) / 1000)); last = now; try { frame(dt); if (Audio.mode === 'files') Lyrics.update(el.currentTime); const on = Audio.mode !== 'none' && Audio.L.silent < 60; if (on !== awake) setAwake(on); } catch (e) { console.error(e); } requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  } else {
    let buf, simT = 0;
    window.__ready = Audio.renderDemo(44100).then((b) => { buf = b; return true; });
    window.__shot = async (scene, secs, ui) => {
      setScene(scene, true);
      document.body.classList.remove('idle'); document.body.classList.toggle('hideui', !ui || ui === 3);
      if (ui >= 3) {   // lyrics overlay demo (made-up sample lines; the third line carries real per-word times)
        Lyrics.setEnabled(true); $('lyr').classList.add('on');
        Lyrics.build(Lyrics.parseLRC('[00:00.50]Colours folding into sound\n[00:03.20]Every wave a little crown\n[00:06.00]<00:06.00>Hold <00:06.45>the <00:06.70>light <00:07.30>until <00:07.90>it <00:08.10>bends\n[00:09.50]Round the corner, round again\n[00:12.50]Nothing here is standing still\n[00:15.50]Watch the ceiling start to spill'));
        if (ui === 4) { ui = 1; }
      }
      $('toast').style.display = 'none'; $('welcome').hidden = ui !== 2;
      if (ui === 1) { $('title').textContent = 'Demo track'; $('play').classList.add('playing'); document.querySelector('#bar [data-src=demo]').classList.add('on'); }
      for (let i = 0; i < secs * 60; i++) { simT += 1 / 60; sceneAge = 0; frame(1 / 60, { buf, t: simT }); if (i % 30 === 0) await new Promise((r) => setTimeout(r)); }
      if (Lyrics.has) { Lyrics.update(3.3); await new Promise((r) => setTimeout(r, 700)); Lyrics.update(7.62); }
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return SCENES[scene].name;
    };
  }
})();
