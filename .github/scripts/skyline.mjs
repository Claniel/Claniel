// Draws skyline.svg for the profile: the last 30 days as a night city, one building per day.
// The busier the day, the taller the building. The road is the mix of languages.
// No dependencies. It only uses what the public profile shows as well.
import { readFile, writeFile } from 'node:fs/promises';

const USER = process.env.CARD_USER || 'Claniel';
const TOKEN = process.env.GITHUB_TOKEN;
const OUT = process.argv[2] || 'skyline.svg';
const DAYS = 30;

async function gql(query, variables = {}) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', 'user-agent': 'skyline' },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const { data, errors } = await res.json();
  if (!data) throw new Error(errors?.[0]?.message || 'empty answer');
  return data;
}

async function mergedElsewhere() {
  const q = `is:pr is:merged is:public author:${USER} -user:${USER}`;
  const repos = new Set();
  let after = null;
  let count = 0;
  do {
    const { search } = await gql(
      `query($q:String!,$after:String){ search(type:ISSUE,query:$q,first:100,after:$after){ issueCount
        pageInfo{ hasNextPage endCursor } nodes{ ... on PullRequest{ repository{ nameWithOwner } } } } }`, { q, after });
    count = search.issueCount;
    for (const n of search.nodes) if (n?.repository) repos.add(n.repository.nameWithOwner);
    after = search.pageInfo.hasNextPage ? search.pageInfo.endCursor : null;
  } while (after);
  return { count, repos: repos.size };
}

// Every day since the account exists: the streaks, the best day and the last weeks for the skyline.
async function history() {
  const calendar = 'contributionCalendar{ weeks{ contributionDays{ date contributionCount } } }';
  const { user } = await gql(
    `query($login:String!){ user(login:$login){ contributionsCollection{ contributionYears ${calendar} } } }`, { login: USER });
  const daysOf = (c) => c.contributionCalendar.weeks.flatMap((w) => w.contributionDays);
  const latest = daysOf(user.contributionsCollection);
  const years = await Promise.all(user.contributionsCollection.contributionYears.map((y) => gql(
    `query($login:String!,$from:DateTime!,$to:DateTime!){ user(login:$login){ contributionsCollection(from:$from,to:$to){ ${calendar} } } }`,
    { login: USER, from: `${y}-01-01T00:00:00Z`, to: `${y}-12-31T23:59:59Z` }).then((d) => daysOf(d.user.contributionsCollection))));
  const today = latest.at(-1).date;
  const counts = new Map([...years.flat(), ...latest].map((d) => [d.date, d.contributionCount]));
  const days = [...counts].filter(([date]) => date <= today).sort(([a], [b]) => (a < b ? -1 : 1));
  const best = Math.max(0, ...days.map(([, n]) => n));
  const lately = days.slice(-DAYS);
  const active = days.map(([, n]) => n > 0);
  let run = 0;
  let longest = 0;
  for (const on of active) {
    run = on ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  if (!active.at(-1)) active.pop(); // today is not over yet, so an empty today does not end the streak
  const current = active.length - 1 - active.lastIndexOf(false);
  return { current, longest, best, lately };
}

async function load() {
  const [{ user, merged }, elsewhere, days, status] = await Promise.all([
    gql(`query($login:String!,$q:String!){
      merged: search(type:ISSUE,query:$q){ issueCount }
      user(login:$login){
        repositories(first:100,ownerAffiliations:OWNER,isFork:false,privacy:PUBLIC){ totalCount
          nodes{ languages(first:10,orderBy:{field:SIZE,direction:DESC}){ edges{ size node{ name } } } } } } }`,
      { login: USER, q: `is:pr is:merged is:public author:${USER}` }),
    mergedElsewhere(),
    history(),
    // the status is a nice extra, the picture is still drawn without it
    gql(`query($login:String!){ user(login:$login){ status{ emojiHTML message expiresAt } } }`, { login: USER })
      .then((d) => d.user.status, () => null),
  ]);
  const sizes = new Map();
  for (const repo of user.repositories.nodes)
    for (const { size, node } of repo.languages.edges) sizes.set(node.name, (sizes.get(node.name) || 0) + size);
  const total = [...sizes.values()].reduce((a, b) => a + b, 0) || 1;
  const languages = [...sizes].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, size]) => ({ name, share: size / total }));
  const active = status && (!status.expiresAt || new Date(status.expiresAt) > new Date());
  return {
    status: active ? `${(status.emojiHTML || '').replace(/<[^>]*>/g, '').trim()} ${status.message || ''}`.trim() : '',
    merged: merged.issueCount, elsewhere, own: user.repositories.totalCount, days, languages,
  };
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const clip = (s, n) => ([...s].length > n ? [...s].slice(0, n - 1).join('') + '…' : s);
const plural = (n, one, many) => (n === 1 ? one : many);
// the same day always gets the same building, so a refresh only changes what really changed
function dice(seed) {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

const W = 680;
const H = 484;
const GROUND = 306;
const TALLEST = 160;
const LOW = 14;
// road colour and a lighter one for the name where the road colour is too dark to read
const SHADES = [['#b14bff'], ['#5b5cf0', '#8f97ff'], ['#ecdcff'], ['#f06be8'], ['#5a1fb0', '#a47be8']];

function city(lately) {
  const left = 14;
  const slot = (W - 2 * left) / lately.length;
  const top = Math.max(1, ...lately.map(([, n]) => n));
  let peak = null;
  const buildings = lately.map(([date, n], i) => {
    const roll = dice(date);
    const w = Math.round(slot - 1 - roll() * 4);
    const h = n ? Math.round(34 + (TALLEST - 34) * Math.sqrt(n / top)) : LOW + Math.round(roll() * 14);
    const x = Math.round(left + slot * i + (slot - w) / 2);
    const y = GROUND - h;
    if (n && (!peak || h >= peak.h)) peak = { x: x + w / 2, y, h, i };
    return { x, y, w, h, n, i, roll };
  });
  const shapes = buildings.map((b) => {
    const { x, y, w, h, n, i, roll } = b;
    const crown = i === peak?.i ? 'none' : ['none', 'mast', 'step', 'none'][Math.floor(roll() * 4)];
    let extra = '';
    if (n && crown === 'mast') extra = `<path d="M${x + Math.round(w / 2)} ${y}v-13" class="wire"/>`;
    if (n && crown === 'step') extra = `<rect x="${x + 4}" y="${y - 7}" width="${w - 8}" height="7" class="wall"/>`;
    let lit = '';
    if (n) {
      const cols = w > 17 ? 3 : 2;
      const gap = (w - cols * 3) / (cols + 1);
      for (let wy = y + 7; wy < GROUND - 8; wy += 9)
        for (let c = 0; c < cols; c++) if (roll() < 0.68) lit += `M${(x + gap + c * (3 + gap)).toFixed(1)} ${wy}h3v4h-3z`;
    }
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" class="${n ? 'wall' : 'off'}"/>` +
      (n ? `<path d="M${x + 0.5} ${GROUND}V${y + 0.5}h${w - 1}" class="edge"/>` : '') + extra +
      (lit ? `<path d="${lit}" class="lit" style="animation-delay:${(0.15 + i * 0.05).toFixed(2)}s"/>` : '');
  }).join('\n  ');
  // in an empty month the cat waits on the tallest of the dark houses
  const quiet = buildings.slice(-8).reduce((a, b) => (b.h > a.h ? b : a));
  return { shapes, perch: peak || { x: quiet.x + quiet.w / 2, y: quiet.y } };
}

function far() {
  const roll = dice('far away');
  let d = `M0 ${GROUND}`;
  for (let x = 0; x < W;) {
    const w = 16 + Math.round(roll() * 26);
    d += `V${GROUND - 40 - Math.round(roll() * 62)}H${Math.min(W, x + w)}`;
    x += w;
  }
  return `${d}V${GROUND}z`;
}

// the black cat from the banner, sitting with its back paws at 0,0
const cat = (x, y) => `<g transform="translate(${x} ${y})">
    <path d="M-13 0C-15-12-11-21-7-26C-10-31-10-37-9-46L-3.5-40.5Q0-41.5 3.5-40.5L9-46C10-37 10-31 7-26C11-21 15-12 13 0Z" class="cat"/>
    <path d="M11-2C20-1 21 7 18 15C17 19 19 22 22 21" class="tail"/>
    <g class="eyes"><path d="M-6.5-34.5L-1.5-32Q-4-29.5-6.5-34.5ZM6.5-34.5L1.5-32Q4-29.5 6.5-34.5Z"/></g>
  </g>`;

function draw({ status, merged, elsewhere, own, days, languages }, fonts) {
  const { shapes, perch } = city(days.lately);
  const moon = { x: Math.min(W - 84, Math.max(84, perch.x)), y: Math.min(112, Math.max(84, perch.y - 34)) };
  const textLeft = perch.x > W / 2;
  const tx = textLeft ? 26 : W - 26;
  const anchor = textLeft ? 'start' : 'end';
  const room = (textLeft ? moon.x : W - moon.x) - 58 - 26 - 14;
  const now = clip(status, Math.min(26, Math.floor(room / 18)));
  const hints = room > 360
    ? [`My last ${days.lately.length} days on GitHub.`, 'The busier the day, the taller the building.']
    : [`My last ${days.lately.length} days on GitHub.`, 'The busier the day,', 'the taller the building.'];
  const sky = (now ? `<text x="${tx}" y="56" class="now" text-anchor="${anchor}">${esc(now)}</text>` : '') +
    hints.map((h, i) => `<text x="${tx}" y="${(now ? 87 : 48) + i * 22}" class="hint" text-anchor="${anchor}">${h}</text>`).join('');

  // keep the names on one line: with long ones the smallest language gives way
  languages = languages.slice();
  while (languages.map((l) => l.name).join('').length + languages.length * 4 > 60) languages.pop();
  const shown = languages.reduce((a, l) => a + l.share, 0) || 1;
  let at = 0;
  const road = languages.map((l, i) => {
    const w = (l.share / shown) * W;
    const part = `<rect x="${at.toFixed(1)}" y="${GROUND}" width="${(w + 0.5).toFixed(1)}" height="7" fill="${SHADES[i][0]}"/>`;
    at += w;
    return part;
  }).join('');
  const names = languages.map((l, i) =>
    `<tspan fill="${SHADES[i].at(-1)}"${i ? ' dx="17"' : ''}>${esc(l.name)}</tspan> ${Math.max(1, Math.round(l.share * 100))}%`).join('');

  const facts = [
    [[merged, plural(merged, 'merged pull request', 'merged pull requests')],
      [elsewhere.count, `in ${elsewhere.repos} other ${plural(elsewhere.repos, 'project', 'projects')}`],
      [own, plural(own, 'project of my own', 'projects of my own')]],
    [[days.current, plural(days.current, 'day current streak', 'days current streak')],
      [days.longest, plural(days.longest, 'day longest streak', 'days longest streak')],
      [days.best, 'contributions in one day']],
  ];
  const rows = facts.map((column, c) => column.map(([n, label], r) => {
    const x = c ? 384 : 72;
    const y = 394 + r * 33;
    return `<text x="${x}" y="${y}" class="n" text-anchor="end">${n}</text><text x="${x + 11}" y="${y}" class="fact">${esc(label)}</text>`;
  }).join('')).join('\n  ');
  const summary = `${status ? `${USER} is ${status}. ` : ''}` + facts.flat().map(([n, l]) => `${n} ${l}`).join(', ') +
    `. Languages: ${languages.map((l) => l.name).join(', ')}.`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(summary)}">
  <title>${esc(summary)}</title>
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#030106"/><stop offset=".62" stop-color="#19053a"/><stop offset=".63" stop-color="#0a0415"/><stop offset="1" stop-color="#030106"/></linearGradient>
    <radialGradient id="glow"><stop offset=".45" stop-color="#a855f7" stop-opacity=".5"/><stop offset="1" stop-color="#a855f7" stop-opacity="0"/></radialGradient>
    <radialGradient id="face" cx=".36" cy=".3" r=".85"><stop offset="0" stop-color="#f3e8ff"/><stop offset=".55" stop-color="#d0a2ff"/><stop offset="1" stop-color="#8b3df0"/></radialGradient>
  </defs>
  <style>
    @font-face { font-family: Tektur; font-weight: 500; src: url(data:font/woff2;base64,${fonts[0]}) format('woff2'); }
    @font-face { font-family: Tektur; font-weight: 700; src: url(data:font/woff2;base64,${fonts[1]}) format('woff2'); }
    text { font-family: Tektur, ui-sans-serif, "Segoe UI", sans-serif; font-weight: 500; fill: #d9c8f5; }
    .now { font-size: 31px; font-weight: 700; fill: #f3e8ff; }
    .hint { font-size: 17px; fill: #a98fd0; }
    .langs { font-size: 17.5px; fill: #a98fd0; }
    .n { font-size: 24px; font-weight: 700; fill: #f3e8ff; }
    .fact { font-size: 19.5px; }
    .far { fill: #240c4b; }
    .wall { fill: #0b0318; }
    .off { fill: #0b0318; }
    .edge { fill: none; stroke: #7c3aed; stroke-opacity: .75; }
    .wire { fill: none; stroke: #7c3aed; stroke-width: 1.5; }
    .lit { fill: #e3c6ff; animation: on .5s both; }
    .cat { fill: #030106; }
    .tail { fill: none; stroke: #030106; stroke-width: 4.5; stroke-linecap: round; }
    .eyes { fill: #b14bff; transform-origin: 0 -32px; animation: blink 7s 2.5s infinite; }
    @keyframes on { from { opacity: 0; } }
    @keyframes blink { 0%, 95%, 100% { transform: scaleY(1); } 97.5% { transform: scaleY(.08); } }
    @media (prefers-reduced-motion: reduce) { .lit, .eyes { animation: none; } }
  </style>
  <rect width="${W}" height="${H}" fill="url(#sky)"/>
  <circle cx="${moon.x}" cy="${moon.y}" r="${Math.min(128, moon.y)}" fill="url(#glow)"/>
  <circle cx="${moon.x}" cy="${moon.y}" r="58" fill="url(#face)"/>
  <g fill="#7b2fe0" opacity=".28"><circle cx="${moon.x - 24}" cy="${moon.y - 22}" r="11"/><circle cx="${moon.x + 27}" cy="${moon.y - 30}" r="7"/><circle cx="${moon.x + 33}" cy="${moon.y + 8}" r="12"/><circle cx="${moon.x - 36}" cy="${moon.y + 12}" r="7"/></g>
  <path d="${far()}" class="far"/>
  ${shapes}
  ${cat(perch.x, perch.y)}
  ${sky}
  ${road}
  <text x="${W / 2}" y="342" class="langs" text-anchor="middle">${names}</text>
  ${rows}
</svg>
`;
}

const [card, ...fonts] = await Promise.all([load(),
  ...[500, 700].map((w) => readFile(new URL(`font/tektur-${w}.woff2`, import.meta.url), 'base64'))]);
await writeFile(OUT, draw(card, fonts));
console.log(JSON.stringify({ ...card, days: { ...card.days, lately: card.days.lately.map(([, n]) => n).join(' ') } }));
