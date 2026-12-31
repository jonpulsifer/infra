(function radioMeter() {
  const canvas = c.canvas;
  // The rack keeps its three presets. Tap the meter for complete volumes.
  if (local && location.pathname === '/studio') {
    canvas.tabIndex = 0;
    canvas.setAttribute('role', 'button');
    canvas.title = 'Play a volume';
    canvas.setAttribute('aria-label', canvas.title);
    const menu = document.createElement('dialog');
    menu.style.cssText = 'background:#191326;color:white;border:1px solid #ff9063;border-radius:14px';
    const status = document.createElement('p');
    menu.append(status);
    for (const [id, label] of [['mack', 'Mack’s First Shift'], ['vol2', 'You Still On?'], ['', 'Cancel']]) {
      const choice = document.createElement('button');
      choice.textContent = label;
      choice.style.cssText = 'display:block;width:100%;padding:14px;margin:6px 0;font-size:18px';
      choice.onclick = async () => {
        if (id) {
          try {
            const response = await fetch('/cmd/album/' + id, {method:'POST'});
            if (!response.ok) throw Error();
          } catch {
            status.textContent = 'Volume unavailable';
            return;
          }
        }
        menu.close();
      };
      menu.append(choice);
    }
    document.body.append(menu);
    canvas.onclick = () => { status.textContent = canvas.title; menu.showModal(); };
    canvas.onkeydown = event => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); canvas.click(); }
    };
  }
  const count = 80;
  const heights = new Float32Array(count);
  let stream, sample = 0, received = -Infinity, peak = 0, hold = 0;
  let analyser, bins, edges;

  function connect() {
    if (!local || !window.EventSource) return;
    if (document.hidden) {
      stream?.close();
      stream = null;
      received = -Infinity;
    } else if (!stream) {
      stream = new EventSource('/levels');
      stream.onmessage = event => {
        sample = Number(event.data);
        received = performance.now();
      };
    }
  }

  function spectrum() {
    if (analyser !== meter) {
      analyser = meter;
      analyser.fftSize = 4096;
      analyser.smoothingTimeConstant = .55;
      bins = new Uint8Array(analyser.frequencyBinCount);
      edges = [1];
      for (let i = 1; i <= count; i++) {
        edges.push(Math.max(edges[i - 1] + 1, Math.round(bins.length ** (i / count))));
      }
    }
    analyser.getByteFrequencyData(bins);
    for (let i = 0; i < count; i++) {
      let loudest = 0;
      for (let j = edges[i]; j < edges[i + 1]; j++) loudest = Math.max(loudest, bins[j]);
      heights[i] = loudest / 255;
    }
  }

  let idle = false;
  function resize() {
    idle = false;
    canvas.width = Math.round(canvas.clientWidth * devicePixelRatio);
    canvas.height = Math.round(canvas.clientHeight * devicePixelRatio);
  }

  let last = 0;
  function draw(now) {
    requestAnimationFrame(draw);
    const elapsed = now - last;
    if (elapsed < 30) return;
    last = now;
    const active = online && s.volume && (s.playing || s.voice);
    if (!active && idle) return;
    idle = !active;
    if (idle) {
      heights.fill(0);
      peak = 0;
    } else if (local) {
      const level = now - received < 300 ? sample : s.level;
      if (level >= peak) {
        peak = level;
        hold = now + 300;
      } else if (now > hold) peak = Math.max(level, peak - elapsed / 1000);
      for (let i = 0; i < count; i++) heights[i] = Math.min(1, Math.max(0, level * count - i));
    } else if (meter) spectrum();

    const w = canvas.width / count, h = canvas.height;
    c.clearRect(0, 0, canvas.width, h);
    for (let i = 0; i < count; i++) {
      const marker = i === Math.ceil(peak * count) - 1;
      const bar = Math.round(h * (.06 + .88 * (marker ? 1 : heights[i])));
      c.fillStyle = marker ? '#ffe6b6' : i >= 66 ? '#ff9063' : '#9edaaf';
      c.fillRect(Math.round((i + .16) * w), h - bar, Math.max(1, Math.round(.68 * w)), bar);
    }
  }

  resize();
  new ResizeObserver(resize).observe(canvas);
  window.addEventListener('resize', resize);
  document.addEventListener('visibilitychange', connect);
  connect();
  requestAnimationFrame(draw);
})();
