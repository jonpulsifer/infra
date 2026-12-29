const householdRadio = (() => {
  const records = new Map();
  const overlay = {
    interval: 4,
    spots,
    url(name) {
      const asset = records.get(name);
      return asset && `/api/radio/${asset.sha256}.mp3`;
    },
    display() {
      if (s.voice || !s.playing || records.get(air)?.kind !== 'dj') return;
      $('#lamp').textContent = '● DJ LIVE';
    },
  };
  function install(program) {
    const { assets, stations, ads, dayOnly, songsPerBreak, ui } = program;
    const colors = { mint: '#add7ba', peach: '#ff9368', gold: '#ffdf97' };
    if (
      program.version !== 1 ||
      stations.length !== 3 ||
      !Number.isInteger(songsPerBreak) ||
      songsPerBreak < 2 ||
      songsPerBreak > 12 ||
      !Object.hasOwn(colors, ui.accent) ||
      typeof ui.headline !== 'string'
    )
      return;
    const key = (id) => `studio:${id}`;
    const library = new Map();
    for (const asset of assets) {
      if (
        !/^[a-z][a-z0-9-]{0,47}$/.test(asset.id) ||
        !/^[a-f0-9]{64}$/.test(asset.sha256) ||
        typeof asset.title !== 'string'
      )
        return;
      library.set(asset.id, asset);
    }
    const requireKind = (id, kind) => {
      if (library.get(id)?.kind !== kind) throw Error('Missing recording');
      return key(id);
    };
    const songs = stations.map((list) =>
      list.map((id) => requireKind(id, 'music')),
    );
    const breaks = ads.map((id) => requireKind(id, 'ad'));
    const daytime = dayOnly.map((id) => requireKind(id, 'music'));
    const intros = Object.entries(program.links).map(([song, dj]) => [
      requireKind(song, 'music'),
      requireKind(dj, 'dj'),
    ]);
    const details = document.createElement('details');
    const heading = document.createElement('summary');
    heading.textContent = ui.headline || 'In rotation';
    heading.style.cssText =
      'cursor:pointer;font:bold 20px Georgia;padding:16px 0';
    heading.style.color = colors[ui.accent];
    details.append(heading);
    stations.forEach((list, i) => {
      if (!list.length) return;
      const row = document.createElement('p');
      const titles = list.map(
        (id) => library.get(id).title + (dayOnly.includes(id) ? ' (day)' : ''),
      );
      row.textContent = `${shows[i][1]} · ${titles.join(' → ')}`;
      details.append(row);
    });
    if (ui.headline || songs.flat().length) $('main').append(details);
    $('#play').style.backgroundColor = colors[ui.accent];
    for (const [id, asset] of library) {
      records.set(key(id), asset);
      titles[key(id)] = asset.title;
    }
    for (const [song, dj] of intros) links[song] = dj;
    day.push(...daytime);
    overlay.interval = songsPerBreak;
    overlay.spots = breaks.concat(spots);
    songs.forEach((list, i) => {
      if (air && setIndex < 0 && s.station === i) cuts[i] += list.length;
      rotations[i].unshift(...list);
    });
  }
  if (!local) {
    fetch('/api/radio/program.json', { cache: 'no-store', redirect: 'error' })
      .then((response) => response.ok && response.json())
      .then((program) => program && install(program))
      .catch(() => {});
  }
  return overlay;
})();
