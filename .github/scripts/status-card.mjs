// Draws status.svg: the current GitHub status, a few public numbers, contribution streaks and the most used languages.
// No dependencies. It only uses what the public profile shows as well.
import { writeFile } from 'node:fs/promises';

const USER = process.env.CARD_USER || 'Claniel';
const TOKEN = process.env.GITHUB_TOKEN;
const OUT = process.argv[2] || 'status.svg';

async function gql(query, variables = {}) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', 'user-agent': 'status-card' },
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

// Days in a row with at least one contribution, over the whole life of the account.
async function streaks() {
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
  const active = [...counts].filter(([date]) => date <= today).sort(([a], [b]) => (a < b ? -1 : 1)).map(([, n]) => n > 0);
  let run = 0;
  let longest = 0;
  for (const on of active) {
    run = on ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  if (!active.at(-1)) active.pop(); // today is not over yet, so an empty today does not end the streak
  const current = active.length - 1 - active.lastIndexOf(false);
  return { current, longest };
}

async function load() {
  const [{ user, merged }, elsewhere, streak, status] = await Promise.all([
    gql(`query($login:String!,$q:String!){
      merged: search(type:ISSUE,query:$q){ issueCount }
      user(login:$login){
        repositories(first:100,ownerAffiliations:OWNER,isFork:false,privacy:PUBLIC){ totalCount
          nodes{ languages(first:10,orderBy:{field:SIZE,direction:DESC}){ edges{ size node{ name } } } } } } }`,
      { login: USER, q: `is:pr is:merged is:public author:${USER}` }),
    mergedElsewhere(),
    streaks(),
    // the status is a nice extra, the card is still drawn without it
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
    numbers: [
      [merged.issueCount, 'merged PRs'],
      [elsewhere.count, 'in other repos'],
      [elsewhere.repos, 'projects helped'],
      [user.repositories.totalCount, 'own projects'],
      [streak.current, 'current streak', streak.current === 1 ? 'day' : 'days'],
      [streak.longest, 'longest streak', streak.longest === 1 ? 'day' : 'days'],
    ],
    languages,
  };
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const clip = (s, n) => ([...s].length > n ? [...s].slice(0, n - 1).join('') + '…' : s);
const SHADES = ['#a855f7', '#7c3aed', '#c4b5fd', '#e879f9', '#6366f1'];

function draw({ status, numbers, languages }) {
  const W = 680;
  const H = 462;
  const cell = (W - 48) / 3;
  const cells = numbers.map(([value, label, unit], i) => {
    const x = 24 + cell * (i % 3) + cell / 2;
    const y = 170 + Math.floor(i / 3) * 94;
    return `<text x="${x}" y="${y}" class="num" text-anchor="middle">${esc(value)}${unit ? `<tspan class="unit" dx="8">${unit}</tspan>` : ''}</text>` +
      `<text x="${x}" y="${y + 28}" class="label" text-anchor="middle">${esc(label)}</text>`;
  }).join('\n  ');
  const barW = W - 64;
  const shown = languages.reduce((a, l) => a + l.share, 0) || 1;
  let at = 32;
  const bar = languages.map((l, i) => {
    const w = (l.share / shown) * barW;
    const rect = `<rect x="${at.toFixed(1)}" y="334" width="${w.toFixed(1)}" height="14" fill="${SHADES[i]}"/>`;
    at += w;
    return rect;
  }).join('');
  const legend = languages.map((l, i) => {
    const x = 32 + (i % 3) * 212;
    const y = 386 + Math.floor(i / 3) * 34;
    return `<circle cx="${x + 7}" cy="${y - 6}" r="7" fill="${SHADES[i]}"/>` +
      `<text x="${x + 24}" y="${y}" class="lang">${esc(l.name)} <tspan class="dim">${Math.max(1, Math.round(l.share * 100))}%</tspan></text>`;
  }).join('\n  ');
  const line = status ? clip(status, 44) : 'Code. Build. Repeat.';
  const summary = `${USER}: ${line}. ${numbers.map(([v, l, unit]) => (unit ? `${l} ${v} ${unit}` : `${v} ${l}`)).join(', ')}. ${languages.map((l) => l.name).join(', ')}.`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(summary)}">
  <title>${esc(summary)}</title>
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0b0614"/><stop offset="1" stop-color="#150a28"/></linearGradient>
    <linearGradient id="edge" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#7c3aed"/><stop offset=".5" stop-color="#c084fc"/><stop offset="1" stop-color="#7c3aed"/></linearGradient>
    <clipPath id="bar"><rect x="32" y="334" width="${barW}" height="14" rx="7"/></clipPath>
  </defs>
  <style>
    text { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", "DejaVu Sans Mono", monospace; fill: #ede9fe; }
    .bar { font-size: 16px; fill: #a78bfa; }
    .line { font-size: 21px; }
    .ps { fill: #c084fc; font-weight: 700; }
    .num { font-size: 42px; font-weight: 700; fill: #d8b4fe; }
    .label { font-size: 17px; fill: #c4b5fd; }
    .unit { font-size: 19px; font-weight: 400; fill: #c4b5fd; }
    .lang { font-size: 18px; }
    .dim { fill: #a78bfa; }
    .cursor { fill: #c084fc; animation: blink 1.2s steps(1) infinite; }
    @keyframes blink { 50% { opacity: 0; } }
    @media (prefers-reduced-motion: reduce) { .cursor { animation: none; } }
  </style>
  <rect x="1.5" y="1.5" width="${W - 3}" height="${H - 3}" rx="16" fill="url(#bg)" stroke="url(#edge)" stroke-width="2"/>
  <circle cx="28" cy="25" r="6" fill="#7c3aed"/><circle cx="48" cy="25" r="6" fill="#a855f7"/><circle cx="68" cy="25" r="6" fill="#d8b4fe"/>
  <text x="${W / 2}" y="31" class="bar" text-anchor="middle">claniel ~ status</text>
  <path d="M2 48H${W - 2}" stroke="#4c1d95" stroke-width="1"/>
  <text x="32" y="92" class="line"><tspan class="ps">&gt;</tspan> ${esc(line)}<tspan class="cursor" dx="6">▌</tspan></text>
  ${cells}
  <g clip-path="url(#bar)">${bar}</g>
  ${legend}
</svg>
`;
}

const card = await load();
await writeFile(OUT, draw(card));
console.log(JSON.stringify(card));
