// Map interaction.
//
// The camera rules are deliberate and easy to regress:
//   - zooming out past the state springs back to the Montana extent;
//   - selecting a station does NOT move the map (the panel floats), except for a
//     targeted nudge when the dot would otherwise sit under the panel;
//   - toggling the sidebar DOES resize the map, because it takes a real column.
import { open, recorder } from '../lib/harness.mjs';

export const name = 'map';

/** Walk a grid hovering for the tooltip; returns screen positions of real dots. */
async function findDots(page, limit = 16) {
  const m = await page.evaluate(() => {
    const r = document.querySelector('.maplibregl-canvas').getBoundingClientRect();
    return { l: r.left, t: r.top, w: r.width, h: r.height };
  });
  const dots = [];
  outer:
  for (let row = 0; row < 40; row++) {
    for (let col = 0; col < 70; col++) {
      const x = Math.round(m.l + m.w * (0.06 + col * 0.0132));
      const y = Math.round(m.t + m.h * (0.22 + row * 0.019));
      await page.mouse.move(x, y);
      const id = await page.evaluate(() => {
        const el = document.getElementById('tooltip');
        return el.classList.contains('visible') ? el.querySelector('.tooltip-sub')?.textContent : null;
      });
      if (id && !dots.some(d => d.id === id)) { dots.push({ x, y, id }); if (dots.length >= limit) break outer; }
    }
  }
  return dots;
}

export async function run({ browser, origin }) {
  const t = recorder();

  // Zoom-out spring-back. Sampled through the URL, where the camera parameters
  // vanish at the default extent — so the trail shows it leaving and returning.
  {
    const { ctx, page, errors } = await open(browser, origin);
    await page.evaluate(() => {
      window.__trail = [];
      window.__timer = setInterval(() => {
        const z = location.search.match(/zoom=([0-9.]+)/);
        const v = z ? z[1] : 'EXTENT';
        if (window.__trail[window.__trail.length - 1] !== v) window.__trail.push(v);
      }, 60);
    });
    for (let i = 0; i < 3; i++) { await page.click('.maplibregl-ctrl-zoom-out'); await page.waitForTimeout(900); }
    await page.waitForTimeout(3000);
    const trail = await page.evaluate(() => { clearInterval(window.__timer); return window.__trail; });
    const springs = trail.filter((v, i) => v === 'EXTENT' && trail[i - 1] && trail[i - 1] !== 'EXTENT').length;
    t.check('zoom-out springs back to the Montana extent', springs === 3, `${springs} of 3 — trail ${trail.join(' -> ')}`);
    t.check('zoom-out button stays enabled',
      !(await page.evaluate(() => document.querySelector('.maplibregl-ctrl-zoom-out').disabled)));
    // Nothing should move the camera on its own.
    await page.evaluate(() => { window.__t2 = []; window.__i2 = setInterval(() => window.__t2.push(location.search), 100); });
    await page.waitForTimeout(6000);
    const idle = await page.evaluate(() => { clearInterval(window.__i2); return new Set(window.__t2).size; });
    t.check('camera is still when idle', idle === 1, `${idle} distinct URLs over 6s`);
    t.check('spring-back: no errors', errors.length === 0, errors.join(' | ') || 'none');
    await ctx.close();
  }

  // Clicking dot to dot: the aimed-at station opens, every time. Confirms what is
  // under the cursor immediately before clicking, so a camera move mid-run can't
  // make the test lie.
  {
    const { ctx, page, errors } = await open(browser, origin);
    const dots = await findDots(page, 12);
    let attempts = 0, hits = 0;
    const misses = [];
    for (const d of dots) {
      await page.mouse.move(d.x, d.y);
      const under = await page.evaluate(() => {
        const el = document.getElementById('tooltip');
        return el.classList.contains('visible') ? el.querySelector('.tooltip-sub')?.textContent : null;
      });
      if (!under) continue;
      await page.mouse.click(d.x, d.y);
      await page.waitForTimeout(750);
      const shown = await page.evaluate(() => {
        const s = document.querySelector('#station-sheet:not([hidden])');
        return s ? s.querySelector('.pop-sub')?.textContent?.split(' ·')[0] : null;
      });
      attempts++;
      if (shown === under) hits++; else misses.push(`${under} -> ${shown}`);
    }
    t.check('clicking a dot opens that station', attempts > 0 && hits === attempts,
      `${hits}/${attempts}${misses.length ? ' — ' + misses.join('; ') : ''}`);
    // The panel DOES cover the eastern strip while it's open — that is the
    // accepted cost of the map holding still. What matters is that the coverage
    // is predictable: a panel docked flush to one edge, full height, so the
    // hidden dots are always the same band rather than wherever you last clicked.
    const dock = await page.evaluate(() => {
      const s = document.querySelector('#station-sheet:not([hidden])');
      if (!s) return null;
      const r = s.getBoundingClientRect();
      const m = document.getElementById('map').getBoundingClientRect();
      return { flushRight: Math.abs(r.right - innerWidth) <= 1,
               fullHeight: Math.abs(r.top - m.top) <= 2 && Math.abs(r.bottom - m.bottom) <= 2 };
    });
    t.check('the panel is docked flush to one edge, so coverage is predictable',
      !!dock && dock.flushRight && dock.fullHeight, JSON.stringify(dock));
    t.check('dot clicking: no errors', errors.length === 0, errors.join(' | ') || 'none');
    await ctx.close();
  }

  // Selecting a station must not move the map; toggling the sidebar must.
  {
    const { ctx, page } = await open(browser, origin);
    const cam = () => page.evaluate(() => location.search.match(/lng=[-0-9.]+&lat=[-0-9.]+&zoom=[0-9.]+/)?.[0] || 'EXTENT');
    const width = () => page.evaluate(() => Math.round(document.getElementById('main').getBoundingClientRect().width));
    const dots = await findDots(page, 3);
    // Pick a westerly dot so the targeted pan has no reason to fire.
    const west = dots.sort((a, b) => a.x - b.x)[0];
    const before = await cam(), widthBefore = await width();
    await page.mouse.click(west.x, west.y);
    await page.waitForTimeout(2200);
    t.check('selecting a station leaves the camera alone', (await cam()) === before, `${before} -> ${await cam()}`);
    t.check('selecting a station does not resize the map', (await width()) === widthBefore);

    await page.click('#sidebar-toggle');
    await page.waitForTimeout(2600);
    const widthAfter = await width();
    t.check('collapsing the sidebar widens the map', widthAfter > widthBefore, `${widthBefore} -> ${widthAfter}`);
    await ctx.close();
  }

  // On a phone the station panel is ONE state (kit 1.0.0): the full area
  // under the bar (left of the rail in landscape) down to the bottom control
  // bar, with the bar still live; it closes from its 44px button and clears
  // the station parameter. Above compact it docks at the right edge with the
  // map live (the camera checks above).
  for (const [label, width, height, query] of [
    ['390x844', 390, 844, '?station=acemocca'],
    ['390x844 hourly', 390, 844, '?mode=hourly&station=acemocca'],
    ['844x390', 844, 390, '?station=acemocca'],
  ]) {
    const { ctx, page, errors } = await open(browser, origin, { query, width, height, touch: true });
    await page.waitForTimeout(600);
    const r = await page.evaluate(() => {
      const R = el => { const b = el.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)]; };
      const sheet = document.getElementById('station-sheet');
      const nav = document.getElementById('navbar');
      const nb = nav.getBoundingClientRect();
      const tab = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--tabbar-h')) || 0;
      const rail = nb.width < innerWidth - 1;   // the rail at the right edge
      const want = rail ? [0, 0, Math.round(nb.left), innerHeight]
                        : [0, Math.round(nb.bottom), innerWidth, Math.round(innerHeight - nb.bottom - tab)];
      const close = sheet.querySelector('[data-close-sheet]');
      const cr = close.getBoundingClientRect();
      const hit = document.elementFromPoint(cr.x + cr.width / 2, cr.y + cr.height / 2);
      return { state: sheet.dataset.state, rect: R(sheet), want, rail, tab,
        navInert: !!nav.closest('[inert]'), barInert: !!document.getElementById('time-bar').closest('[inert]'),
        close: R(close), closeHit: !!hit && (hit === close || close.contains(hit)),
        grip: !!sheet.querySelector('.mco-sheet-grip, [data-peek]') };
    });
    t.check(`phone ${label}: the panel fills the area under the bar`, r.state === 'full' &&
      r.rect.every((v, i) => Math.abs(v - r.want[i]) <= 1), `state=${r.state} rect=${r.rect} want=${r.want} tabbar=${r.tab}`);
    t.check(`phone ${label}: the bar and the control bar stay live`, !r.navInert && !r.barInert, JSON.stringify({ nav: r.navInert, bar: r.barInert }));
    t.check(`phone ${label}: a 44px close button, hittable, no grip or peek`, r.close[2] >= 44 && r.close[3] >= 44 && r.closeHit && !r.grip,
      `close ${r.close} hit=${r.closeHit} grip=${r.grip}`);

    await page.tap('[data-close-sheet]');
    await page.waitForTimeout(1000);
    const closed = await page.evaluate(() => ({
      hidden: document.getElementById('station-sheet').hidden,
      station: /station=/.test(location.search),
    }));
    t.check(`phone ${label}: closing clears the panel and the station parameter`,
      closed.hidden && !closed.station, JSON.stringify(closed));
    t.check(`phone ${label}: no errors`, errors.length === 0, errors.join(' | ') || 'none');
    await ctx.close();
  }

  // Theme, Info and Share pressed while MapLibre is still loading.
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.addInitScript(() => { try { localStorage.setItem('mco-explorer-seen-intro', '1'); } catch {} });
    let release; const gate = new Promise(r => { release = r; });
    await ctx.route(/maplibre-gl@[^/]+\/dist\/maplibre-gl.*\.mjs$/, async route => { await gate; await route.continue(); });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(`${origin}/index.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1500);
    for (const id of ['btn-theme', 'btn-info', 'btn-share']) { await page.click('#' + id); await page.keyboard.press('Escape'); }
    release();
    t.check('controls pressed before the map loads throw nothing', errors.length === 0, errors.join(' | ') || 'none');
    await ctx.close();
  }

  // Place search (MCO.places). Expected points come from the gazetteer the
  // page itself loaded, and expected counts from its own station list, so
  // nothing here is hard-coded from memory.
  {
    const { page, errors, ctx } = await open(browser, origin);
    const cam = () => page.evaluate(() => Object.fromEntries(new URL(location.href).searchParams));
    const live = () => page.evaluate(() => [...document.querySelectorAll('[aria-live]')].map(e => e.textContent).join(' | '));
    async function pick(q, optionText) {
      const input = page.locator('#search-input');
      await input.click(); await input.fill('');
      await input.pressSequentially(q, { delay: 20 });
      await page.waitForSelector('#search-dropdown [role="option"]', { timeout: 15000 });
      await page.waitForTimeout(500);
      const options = await page.$$eval('#search-dropdown [role="option"]', els => els.map(e => e.textContent));
      const opt = page.locator('#search-dropdown [role="option"]', { hasText: optionText }).first();
      if (await opt.count()) { await opt.click(); await page.waitForTimeout(3000); }
      return options;
    }

    const both = await pick('Bozeman', 'City');
    t.check('place search: "Bozeman" lists the station and the town',
      both.some(o => /acebozem/.test(o)) && both.some(o => /City/.test(o)), JSON.stringify(both));
    const boz = await page.evaluate(async () => (await MCO.places.load()).find(p => p.kind === 'city' && p.name === 'Bozeman'));
    let c = await cam();
    t.check('place search: a town flies to zoom 10 on its point',
      boz && c.zoom === '10.00' && Math.abs(+c.lat - boz.lat) < 0.01 && Math.abs(+c.lng - boz.lon) < 0.01,
      `${JSON.stringify(c)} vs ${boz && [boz.lat, boz.lon]}`);
    t.check('place search: a town pick opens no station', !c.station, JSON.stringify(c));

    await pick('Gallatin', 'Gallatin County');
    c = await cam();
    const fc = await (await fetch(`${origin}/data/mt_counties_simple.geojson`)).json();
    const g = fc.features.find(f => f.properties.NAME === 'Gallatin County').geometry;
    const xs = g.coordinates.flat(2).map(p => p[0]), ys = g.coordinates.flat(2).map(p => p[1]);
    t.check('place search: a county fits its boundary',
      +c.lng > Math.min(...xs) && +c.lng < Math.max(...xs) && +c.lat > Math.min(...ys) && +c.lat < Math.max(...ys) && +c.zoom > 6.5,
      JSON.stringify(c));
    const said = await live();
    t.check('place search: a county pick announces its stations', /\d+ stations? in Gallatin County/.test(said), said.slice(0, 200));

    await page.click('.maplibregl-ctrl-fit');
    await page.waitForTimeout(2000);
    c = await cam();
    t.check('place search: Fit returns to the whole state', !c.zoom, JSON.stringify(c));
    t.check('place search: no errors', errors.length === 0, errors.join(' | ') || 'none');
    await ctx.close();
  }

  return t.results;
}
