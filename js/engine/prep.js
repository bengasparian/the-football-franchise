// Weekly game prep (like Madden's weekly training). Every team sets an offensive and a defensive practice plan, an
// intensity, and can give a few young players extra reps. The plan nudges the focused units for the next game (a
// small edge, about what a good week of practice is worth), scaled by the coaches running it, by how much it
// matters against this opponent, and by how well practice actually went. Harder practice means a bit more boost
// and development but more injuries. CPU teams (and your staff, if you don't choose) pick the best plan.
import { G, clamp, gauss, rnd } from './core.js';

// Offensive and defensive plans. eff = which game effects the plan feeds (see prepEffects and sim.js)
export const PREP_FOCUS = {
  pass: { label: 'Passing Game', side: 'off', desc: 'Timing, protections and route concepts. Your QB, receivers and pass protection play sharper.', group: ['QB', 'WR', 'TE', 'OT', 'OG', 'C'], eff: { pass: 1 },
    drills: ['7-on-7 timing', 'Protection calls', 'Hot routes vs. the blitz'] },
  run: { label: 'Run Game', side: 'off', desc: 'Blocking schemes, tracks and cutbacks. Your backs and run blocking play sharper.', group: ['RB', 'FB', 'TE', 'OT', 'OG', 'C'], eff: { run: 1 },
    drills: ['Inside zone tracks', 'Double teams to the 2nd level', 'Short-yardage push'] },
  redzone: { label: 'Red Zone', side: 'off', desc: 'Condensed-field plays and goal-line packages. Better at turning drives into touchdowns.', group: ['QB', 'WR', 'TE', 'RB'], eff: { rz: 1 },
    drills: ['Fade and back-shoulder', 'Goal-line runs', 'Pick plays inside the 10'] },
  ballsec: { label: 'Ball Security', side: 'off', desc: 'Two hands on the ball, smart reads. Fewer fumbles and interceptions.', group: ['QB', 'RB', 'WR', 'TE'], eff: { ballsec: 1 },
    drills: ['Gauntlet', 'High-and-tight carries', 'Throw-it-away decisions'] },
  balO: { label: 'Balanced', side: 'off', desc: 'A normal week. A smaller boost to both the passing and running game.', group: [], eff: { pass: 0.55, run: 0.55 },
    drills: ['Install review', 'Team periods'] },
  rush: { label: 'Pass Rush', side: 'def', desc: 'Get-off, rush plans and stunts. More pressure and sacks.', group: ['EDGE', 'DT', 'LB'], eff: { rush: 1 },
    drills: ['Get-off vs. the snap count', 'Twists and games', 'Hand fighting'] },
  cover: { label: 'Coverage', side: 'def', desc: 'Disguises, zone drops and man technique. Fewer completions and big plays allowed.', group: ['CB', 'S', 'LB'], eff: { cover: 1 },
    drills: ['Press technique', 'Zone match drops', 'Disguise and rotate'] },
  rund: { label: 'Run Defense', side: 'def', desc: 'Gap control, block shedding and tackling. Slows down the run.', group: ['DT', 'EDGE', 'LB', 'S'], eff: { rund: 1 },
    drills: ['Gap fits', 'Shed and tackle', 'Pursuit angles'] },
  takeaways: { label: 'Takeaways', side: 'def', desc: 'Punch-outs, tips and ball drills. More forced fumbles and interceptions.', group: ['CB', 'S', 'LB', 'EDGE'], eff: { take: 1 },
    drills: ['Punch and strip', 'Tip drill', 'Scoop and score'] },
  balD: { label: 'Balanced', side: 'def', desc: 'A normal week. A smaller boost to the pass rush, coverage and run defense.', group: [], eff: { rush: 0.45, cover: 0.45, rund: 0.45 },
    drills: ['Install review', 'Team periods'] },
};
export const OFF_FOCUS = ['pass', 'run', 'redzone', 'ballsec', 'balO'];
export const DEF_FOCUS = ['rush', 'cover', 'rund', 'takeaways', 'balD'];
export const PREP_INT = {
  light: { label: 'Light', desc: 'Walk-throughs and recovery. Smaller boost, fewer injuries.', mult: 0.75, inj: 0.9, xp: 0.5 },
  normal: { label: 'Normal', desc: 'A regular week of practice.', mult: 1, inj: 1, xp: 1 },
  hard: { label: 'Hard', desc: 'Full pads. A bit more boost and development, but more injuries.', mult: 1.2, inj: 1.12, xp: 1.6 },
};
export const SPOT_MAX = 3; // players who can get extra reps each week
const BASE = 1.25; // rating points a perfectly-fitting normal week is worth for the focused unit (before sim scaling)

const key = () => { const Lg = G.L; return `${Lg.meta.season}:${Lg.meta.phase === 'PLAYOFFS' ? Lg.playoffs?.round : Lg.meta.week}`; };
export const prepActive = () => ['REGULAR_SEASON', 'PLAYOFFS'].includes(G.L.meta.phase);

// quick read of a team's healthy starters by unit (what scouts and coaches would see on film)
export function unitProfile(tid) {
  const Lg = G.L;
  const t = Lg.teams[tid];
  const st = (pos, n) => (t.depth[pos] || []).map((pid) => Lg.players[pid]).filter((p) => p && p.tid === tid && p.status === 'ACT' && !(p.inj && p.inj.wk > 0)).slice(0, n);
  const avg = (ps, k) => (ps.length ? ps.reduce((a, p) => a + (k ? p.r.a[k] ?? 50 : p.r.ovr), 0) / ps.length : 55);
  const ol = [...st('OT', 2), ...st('OG', 2), ...st('C', 1)];
  const skill = [...st('RB', 1), ...st('WR', 3), ...st('TE', 1)];
  return {
    pass: avg(st('QB', 1)) * 0.5 + avg([...st('WR', 3), ...st('TE', 1)]) * 0.3 + avg(ol, 'pbk') * 0.2,
    run: avg(st('RB', 1)) * 0.45 + avg(ol, 'rbk') * 0.55,
    rush: avg([...st('EDGE', 2), ...st('DT', 2)], 'prs'),
    cover: avg([...st('CB', 3), ...st('S', 2)]),
    rund: avg([...st('DT', 2), ...st('EDGE', 2), ...st('LB', 2)], 'bsh') * 0.6 + avg(st('LB', 2), 'tak') * 0.4,
    // ball security: QB decisions and how well the skill players carry it
    secure: avg(st('QB', 1), 'dec') * 0.6 + avg(skill, 'car') * 0.4,
    // ball hawks: hands and hits in the secondary and linebackers
    hawk: avg([...st('CB', 3), ...st('S', 2), ...st('LB', 2)], 'hwk'),
  };
}
let AVG = { k: null, v: null };
const UNITS = ['pass', 'run', 'rush', 'cover', 'rund', 'secure', 'hawk'];
function leagueAvg() {
  const Lg = G.L;
  const k = key();
  if (AVG.k === k) return AVG.v;
  const all = Lg.teams.map((t) => unitProfile(t.tid));
  const v = {};
  for (const f of UNITS) v[f] = all.reduce((a, x) => a + x[f], 0) / all.length;
  AVG = { k, v };
  return v;
}
function coachFactor(tid, side) {
  const Lg = G.L;
  const st = Lg.teams[tid].staff || {};
  const C = Lg.coaches || {};
  const r = side === 'off' ? (C[st.oc]?.off ?? 70) * 0.7 + (C[st.hc]?.off ?? 70) * 0.3 : (C[st.dc]?.def ?? 70) * 0.7 + (C[st.hc]?.def ?? 70) * 0.3;
  return clamp(0.8 + (r - 65) / 100, 0.7, 1.2);
}
// How much each plan is worth this week: more against what the opponent does best, and where our own unit needs help.
// Returns { focus: { b, fit, why } }
export function prepOptions(tid, opp) {
  const me = unitProfile(tid), them = unitProfile(opp), avg = leagueAvg();
  const d = (o, k) => (o[k] - avg[k]);
  const fits = {
    pass: [1 + (d(them, 'rush') + d(them, 'cover')) / 2 / 14 - d(me, 'pass') / 28, d(them, 'rush') > 3 ? 'They get after the quarterback' : d(them, 'cover') > 3 ? 'Their secondary is good' : d(me, 'pass') < -3 ? 'Your passing game needs work' : ''],
    run: [1 + d(them, 'rund') / 14 - d(me, 'run') / 28, d(them, 'rund') > 3 ? 'They stop the run well' : d(me, 'run') < -3 ? 'Your run game needs work' : ''],
    redzone: [0.92, 'Helps finish drives in close games'],
    ballsec: [0.9 + d(them, 'hawk') / 16 - d(me, 'secure') / 30, d(them, 'hawk') > 3 ? 'Their defense takes the ball away' : d(me, 'secure') < -3 ? 'You have been careless with the ball' : ''],
    balO: [1, ''],
    rush: [1 + d(them, 'pass') / 14 - d(me, 'rush') / 28, d(them, 'pass') > 3 ? 'Their passing game is dangerous' : d(me, 'rush') < -3 ? 'Your pass rush needs work' : ''],
    cover: [1 + d(them, 'pass') / 14 - d(me, 'cover') / 28, d(them, 'pass') > 3 ? 'Their passing game is dangerous' : d(me, 'cover') < -3 ? 'Your coverage needs work' : ''],
    rund: [1 + d(them, 'run') / 14 - d(me, 'rund') / 28, d(them, 'run') > 3 ? 'They run the ball well' : d(me, 'rund') < -3 ? 'Your run defense needs work' : ''],
    takeaways: [0.85 - d(them, 'secure') / 16, d(them, 'secure') < -3 ? 'They are loose with the ball' : ''],
    balD: [1, ''],
  };
  const out = {};
  for (const [f, F] of Object.entries(PREP_FOCUS)) {
    const fit = clamp(fits[f][0], 0.7, 1.35);
    out[f] = { b: BASE * coachFactor(tid, F.side) * fit, fit, why: fits[f][1] };
  }
  return out;
}
export const gradeFor = (b) => { const x = b / BASE; return x >= 1.3 ? 'A+' : x >= 1.18 ? 'A' : x >= 1.08 ? 'B+' : x >= 0.98 ? 'B' : x >= 0.88 ? 'C+' : x >= 0.78 ? 'C' : 'D'; };
const EXEC = [[1.15, 'Sharp week'], [1.05, 'Good week'], [0.95, 'Solid week'], [0.85, 'Sloppy week']];
const execLabel = (x) => (EXEC.find(([v]) => x >= v - 0.05) || EXEC[3])[1];
// the staff's pick: the best-value plan on each side, intensity by situation
export function autoPrep(tid, opp, { cpu = true } = {}) {
  const Lg = G.L;
  const t = Lg.teams[tid];
  const o = prepOptions(tid, opp);
  const best = (list) => { let bf = list[0], bv = -1; for (const f of list) { const v = o[f].b * (f.startsWith('bal') ? 0.8 : 1) + (cpu ? gauss(0, 0.05) : 0); if (v > bv) { bv = v; bf = f; } } return bf; };
  const hurt = Object.values(Lg.players).filter((p) => p.tid === tid && p.status === 'ACT' && p.inj && p.inj.wk > 0).length;
  const push = (Lg.meta.phase === 'PLAYOFFS' || Lg.meta.week >= 12) && (t.expectWins ?? 8.5) >= 9;
  const int = hurt >= 6 ? 'light' : push && hurt <= 3 ? 'hard' : 'normal';
  return { off: best(OFF_FOCUS), def: best(DEF_FOCUS), int };
}
// the staff's choice of young players for extra reps: the youngest high-potential players who aren't starters yet
export function autoSpot(tid) {
  const Lg = G.L;
  return Object.values(Lg.players).filter((p) => p.tid === tid && p.status === 'ACT' && !(p.inj && p.inj.wk > 0) && (p.r.potEst ?? p.r.pot ?? p.r.ovr) - p.r.ovr >= 6 && (p.exp ?? 0) <= 3)
    .sort((a, b) => ((b.r.potEst ?? b.r.pot) - b.r.ovr) - ((a.r.potEst ?? a.r.pot) - a.r.ovr)).slice(0, SPOT_MAX).map((p) => p.pid);
}
// the plan a team takes into this week's game (creates the staff's choice if nobody picked)
export function prepFor(tid, opp) {
  const Lg = G.L;
  if (!prepActive() || G.noPrep) return null;
  Lg.prep ||= {};
  const k = key();
  let pr = Lg.prep[tid];
  const user = Lg.meta.userTids.includes(tid);
  if (!pr || pr.k !== k || pr.opp !== opp || !pr.off) {
    const a = autoPrep(tid, opp, { cpu: !user });
    pr = { k, opp, off: a.off, def: a.def, int: a.int, auto: true, spot: autoSpot(tid), spotAuto: true };
    Lg.prep[tid] = pr;
  }
  // how practice went: a small random swing, set once per week (good coaching makes bad weeks rarer)
  if (pr.exec == null) pr.exec = Math.round(clamp(1 + gauss(0, 0.07) + (coachFactor(tid, 'off') + coachFactor(tid, 'def') - 2) * 0.1, 0.82, 1.18) * 100) / 100;
  const o = prepOptions(tid, opp);
  const I = PREP_INT[pr.int] || PREP_INT.normal;
  pr.bo = Math.round(o[pr.off].b * I.mult * pr.exec * 100) / 100;
  pr.bd = Math.round(o[pr.def].b * I.mult * pr.exec * 100) / 100;
  const g = (b) => gradeFor(b * (pr.int === 'hard' ? 1.05 : pr.int === 'light' ? 0.92 : 1));
  pr.gradeO = g(o[pr.off].b); pr.gradeD = g(o[pr.def].b);
  pr.grade = gradeFor((o[pr.off].b + o[pr.def].b) / 2 * (pr.int === 'hard' ? 1.05 : pr.int === 'light' ? 0.92 : 1));
  pr.execLabel = execLabel(pr.exec);
  return pr;
}
export function setUserPrep(tid, opp, { off, def, int, spot } = {}) {
  const Lg = G.L;
  Lg.prep ||= {};
  if (off === 'auto') { delete Lg.prep[tid]; return prepFor(tid, opp); }
  const cur = prepFor(tid, opp);
  const nx = { ...cur };
  if (off != null) { if (!OFF_FOCUS.includes(off)) throw new Error('Unknown offensive plan'); nx.off = off; nx.auto = false; }
  if (def != null) { if (!DEF_FOCUS.includes(def)) throw new Error('Unknown defensive plan'); nx.def = def; nx.auto = false; }
  if (int != null) { if (!PREP_INT[int]) throw new Error('Unknown intensity'); nx.int = int; nx.auto = false; }
  if (spot != null) {
    const ok = spot.filter((pid) => Lg.players[pid]?.tid === tid).slice(0, SPOT_MAX);
    nx.spot = ok; nx.spotAuto = false;
  }
  Lg.prep[tid] = nx;
  return prepFor(tid, opp);
}
// applied in the game engine: unit boosts, red-zone and turnover edges, and the injury multiplier
export function prepEffects(pr) {
  if (!pr || !pr.off) return null;
  const eo = PREP_FOCUS[pr.off]?.eff || {}, ed = PREP_FOCUS[pr.def]?.eff || {};
  const bo = pr.bo || 0, bd = pr.bd || 0;
  return { pass: (eo.pass || 0) * bo, run: (eo.run || 0) * bo, rz: (eo.rz || 0) * bo, ballsec: (eo.ballsec || 0) * bo,
    rush: (ed.rush || 0) * bd, cover: (ed.cover || 0) * bd, rund: (ed.rund || 0) * bd, take: (ed.take || 0) * bd, inj: (PREP_INT[pr.int] || PREP_INT.normal).inj };
}
// after the game: players in the focused groups bank a little development (extra-reps players more); keep a history
export function afterPrep(tid, pr, result) {
  const Lg = G.L;
  if (!pr || !pr.off) return;
  const I = PREP_INT[pr.int] || PREP_INT.normal;
  const grpO = PREP_FOCUS[pr.off]?.group || [], grpD = PREP_FOCUS[pr.def]?.group || [];
  const spot = new Set(pr.spot || []);
  for (const p of Object.values(Lg.players)) {
    if (p.tid !== tid || p.status === 'IR') continue;
    let xp = 0;
    if (grpO.includes(p.pos)) xp += I.xp * (pr.bo / BASE) * 0.5;
    if (grpD.includes(p.pos)) xp += I.xp * (pr.bd / BASE) * 0.5;
    if (spot.has(p.pid)) xp += I.xp * 2.2;
    if (xp) p.txp = (p.txp || 0) + xp;
  }
  const t = Lg.teams[tid];
  (t.prepHist ||= []).unshift({ k: pr.k, off: pr.off, def: pr.def, int: pr.int, grade: pr.grade, exec: pr.execLabel, opp: pr.opp, res: result, spot: [...spot].length });
  t.prepHist.length = Math.min(t.prepHist.length, 8);
}
