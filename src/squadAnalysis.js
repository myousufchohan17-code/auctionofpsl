export const SQUAD_SCORE_WEIGHTS = Object.freeze({
  batting: 0.25,
  bowling: 0.25,
  allRounders: 0.15,
  overseasBalance: 0.10,
  squadDepth: 0.10,
  wicketkeeper: 0.05,
  auctionValue: 0.10,
});

const clamp = (value, min = 0, max = 100) => Math.max(min, Math.min(max, value));
const asNumber = (value) => {
  if (value === null || value === undefined || (typeof value === 'string' && !value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};
const playerRole = (player) => String(player?.role || player?.roleGroup || player?.category || '').toLowerCase();
const hasRole = (player, token) => playerRole(player).includes(token);
const isWicketkeeper = (player) => hasRole(player, 'wicketkeeper') || hasRole(player, 'keeper') || hasRole(player, 'wicket-keeper');
const isAllRounder = (player) => hasRole(player, 'all-rounder') || hasRole(player, 'allrounder');
const isBowler = (player) => hasRole(player, 'bowler');
const isBatter = (player) => !isBowler(player) && !isAllRounder(player)
  && (hasRole(player, 'batter') || isWicketkeeper(player));
const playerKey = (player) => {
  const id = String(player?.id ?? '').trim().toLowerCase();
  if (id) return `id:${id}`;
  const name = String(player?.name ?? '').trim().toLowerCase();
  return name ? `name:${name}` : '';
};

function uniquePlayers(players) {
  if (!Array.isArray(players)) return [];
  const seen = new Set();
  return players.filter((player) => {
    if (!player || typeof player !== 'object') return false;
    const key = playerKey(player);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const cover = (count, target) => target > 0 ? clamp((count / target) * 100) : 0;
const ratingValue = (value) => {
  const number = asNumber(value);
  return number !== null && number >= 0 && number <= 100 ? number : null;
};
const overallRating = (player) => ratingValue(
  player?.ratings?.overall ?? player?.overallRating ?? player?.rating,
);

const ratingKeys = {
  batting: ['batting', 'battingRating', 'battingScore'],
  bowling: ['bowling', 'bowlingRating', 'bowlingScore'],
  allRounders: ['allRounders', 'allRounder', 'allRounderRating'],
  wicketkeeper: ['wicketkeeping', 'wicketkeeper', 'wicketkeepingRating'],
};
const playerRating = (player, category) => {
  for (const key of ratingKeys[category] || []) {
    const value = ratingValue(player?.ratings?.[key] ?? player?.[key]);
    if (value !== null) return value;
  }
  // Overall ratings can inform a player's relevant role, but are never
  // presented as a specialist batting, bowling or keeping statistic.
  return overallRating(player);
};

function roleBlend(roleScore, players, category) {
  if (!players.length) return Math.round(roleScore);
  const ratings = players.map((player) => playerRating(player, category)).filter((value) => value !== null);
  if (!ratings.length) return Math.round(roleScore);
  const coverage = ratings.length / players.length;
  const averageRating = ratings.reduce((total, value) => total + value, 0) / ratings.length;
  return Math.round((roleScore * (1 - coverage)) + (averageRating * coverage));
}

const pointsByBasePrice = Object.freeze({ 2: 50, 1: 40, 0.5: 30, 0.2: 20 });
const acquisitionCost = (player) => asNumber(player?.price ?? player?.soldPrice ?? player?.basePrice);
const pricePoints = (player) => pointsByBasePrice[asNumber(player?.basePrice)] ?? null;
const countryOf = (player) => String(player?.country || player?.nationality || '').trim().toLowerCase();
const overseasStatus = (player) => {
  const country = countryOf(player);
  return country ? country !== 'pakistan' : null;
};
const specialtyText = (player) => [
  player?.specialty, player?.specialities, player?.specialties, player?.skills,
  player?.bowlingType, player?.bowlingStyle, player?.battingPosition,
  player?.battingRole, player?.position,
].flatMap((value) => Array.isArray(value) ? value : [value]).filter(Boolean).join(' ').toLowerCase();
const hasSpecialty = (player, pattern, flags = []) => {
  const value = player?.[flags[0]] ?? player?.[flags[1]];
  if (value === true || value === 'true') return true;
  return pattern.test(specialtyText(player));
};

function categoryScores(standing) {
  const players = uniquePlayers(standing?.players);
  const count = players.length;
  const squadLimit = Math.max(1, asNumber(standing?.squadLimit) || 11);
  const batters = players.filter(isBatter);
  const bowlers = players.filter(isBowler);
  const allRounders = players.filter(isAllRounder);
  const keepers = players.filter(isWicketkeeper);
  const battingOptions = players.filter((player) => isBatter(player) || isAllRounder(player));
  const bowlingOptions = players.filter((player) => isBowler(player) || isAllRounder(player));

  const battingRoles = Math.round((cover(battingOptions.length, 5) * 0.65)
    + (cover(battingOptions.length, 7) * 0.35));
  const bowlingRoles = Math.round((cover(bowlingOptions.length, 5) * 0.55)
    + (cover(bowlingOptions.length, 7) * 0.25)
    + (cover(bowlers.length, 3) * 0.20));
  const batting = roleBlend(battingRoles, battingOptions, 'batting');
  const bowling = roleBlend(bowlingRoles, bowlingOptions, 'bowling');
  const allRounderScore = roleBlend(cover(allRounders.length, 3), allRounders, 'allRounders');

  const overseasLimit = Math.max(0, asNumber(standing?.overseasLimit) ?? (squadLimit === 5 ? 2 : 4));
  const knownOverseas = players.filter((player) => overseasStatus(player) === true).length;
  const knownLocal = players.filter((player) => overseasStatus(player) === false).length;
  const unknownNationality = count - knownOverseas - knownLocal;
  const targetOverseas = Math.min(overseasLimit, Math.round(squadLimit * 0.32));
  const overseasBalance = clamp(100 - Math.abs(knownOverseas - targetOverseas) * 12
    - (knownOverseas > overseasLimit ? 35 : 0)
    - (unknownNationality ? 20 : 0));
  const squadDepth = Math.round((cover(count, squadLimit) * 0.70)
    + (cover(battingOptions.length, 6) * 0.10)
    + (cover(bowlingOptions.length, 5) * 0.10)
    + (cover(keepers.length, 2) * 0.10));
  const keeperRoles = keepers.length ? Math.min(100, 68 + Math.min(keepers.length - 1, 2) * 16) : 20;
  const wicketkeeper = roleBlend(keeperRoles, keepers, 'wicketkeeper');

  // Auction points are price-tier points only. They are a limited value-for-
  // money proxy and never count as an estimate of cricket performance.
  const valueRatios = players.map((player) => {
    const points = pricePoints(player);
    const cost = acquisitionCost(player);
    return points !== null && cost !== null && cost > 0
      ? { player, pointsPerCrore: points / cost, cost, basePrice: asNumber(player?.basePrice), points }
      : null;
  }).filter(Boolean);
  const averageValue = valueRatios.length
    ? valueRatios.reduce((total, value) => total + value.pointsPerCrore, 0) / valueRatios.length
    : null;
  const auctionValue = averageValue === null ? 50 : Math.round(clamp(35 + (averageValue / 50) * 65));
  const bestValue = [...valueRatios].sort((a, b) => b.pointsPerCrore - a.pointsPerCrore
    || String(a.player.name || '').localeCompare(String(b.player.name || '')))[0];
  const highestAcquisition = [...valueRatios].sort((a, b) => b.cost - a.cost
    || String(a.player.name || '').localeCompare(String(b.player.name || '')))[0];
  const pricePremiums = valueRatios.filter(({ cost, basePrice }) => basePrice > 0 && cost >= basePrice * 1.5)
    .sort((a, b) => b.cost / b.basePrice - a.cost / a.basePrice)
    .map(({ player, cost, basePrice }) => ({ name: String(player.name || 'Unnamed player'), cost, basePrice }));

  const profileFields = players.filter((player) => specialtyText(player)
    || ['fastBowler', 'paceBowler', 'spinBowler', 'spinner', 'deathBowling', 'deathOvers', 'powerplayBowling', 'powerplay', 'opener', 'openingBatter', 'finisher', 'finishingBatter']
      .some((field) => player?.[field] === true || player?.[field] === 'true'));
  const paceCount = bowlers.filter((player) => hasSpecialty(player, /\b(fast|pace|seam)\b/, ['fastBowler', 'paceBowler'])).length;
  const spinCount = bowlers.filter((player) => hasSpecialty(player, /\b(spin|spinner|leg[- ]break|off[- ]break|orthodox)\b/, ['spinBowler', 'spinner'])).length;
  const deathCount = bowlers.filter((player) => hasSpecialty(player, /\bdeath[- ]?overs?\b/, ['deathBowling', 'deathOvers'])).length;
  const powerplayCount = bowlers.filter((player) => hasSpecialty(player, /\bpower[- ]?play\b/, ['powerplayBowling', 'powerplay'])).length;
  const openingCount = battingOptions.filter((player) => hasSpecialty(player, /\b(opener|opening)\b/, ['opener', 'openingBatter'])).length;
  const middleOrderCount = battingOptions.filter((player) => hasSpecialty(player, /\bmiddle[- ]?order\b/, ['middleOrderBatter', 'middleOrder'])).length;
  const finishingCount = battingOptions.filter((player) => hasSpecialty(player, /\b(finisher|finishing)\b/, ['finisher', 'finishingBatter'])).length;
  const ratedPlayers = players.filter((player) => overallRating(player) !== null).length;
  const hasPlayerRatings = ratedPlayers > 0;
  const confidence = ratedPlayers / Math.max(count, 1) >= 0.75 ? 'High'
    : ratedPlayers / Math.max(count, 1) >= 0.35 ? 'Moderate' : 'Low';

  return {
    batting, bowling, allRounders: allRounderScore, overseasBalance, squadDepth,
    wicketkeeper, auctionValue, count, batters: batters.length, bowlers: bowlers.length,
    allRounderCount: allRounders.length, keepers: keepers.length, knownOverseas,
    knownLocal, unknownNationality, targetOverseas, overseasLimit,
    ratedPlayers, hasPlayerRatings, confidence,
    profile: {
      paceCount, spinCount, deathCount, powerplayCount, openingCount, middleOrderCount, finishingCount,
      hasSpecialtyData: profileFields.length > 0,
    },
    hasValueData: valueRatios.length > 0,
    valueDetails: {
      bestValuePick: bestValue ? { name: String(bestValue.player.name || 'Unnamed player'), cost: bestValue.cost, pointsPerCrore: Math.round(bestValue.pointsPerCrore * 10) / 10 } : null,
      highestAcquisition: highestAcquisition ? { name: String(highestAcquisition.player.name || 'Unnamed player'), cost: highestAcquisition.cost } : null,
      pricePremiums,
    },
  };
}

const AREA_NAMES = Object.freeze({
  batting: 'Batting', bowling: 'Bowling', allRounders: 'All-rounders',
  overseasBalance: 'Overseas balance', squadDepth: 'Squad depth',
  wicketkeeper: 'Wicketkeeping', auctionValue: 'Auction value',
});

function enrich(standing = {}) {
  const team = String(standing.team || 'Unnamed team');
  const safeStanding = { ...standing, team, players: uniquePlayers(standing.players) };
  const scores = categoryScores(safeStanding);
  const score = Math.round(Object.entries(SQUAD_SCORE_WEIGHTS)
    .reduce((total, [key, weight]) => total + scores[key] * weight, 0));
  const areas = Object.entries(SQUAD_SCORE_WEIGHTS).map(([key]) => [key, scores[key]]);
  const strongest = areas.reduce((best, area) => area[1] > best[1] ? area : best);
  const weakest = areas.reduce((worst, area) => area[1] < worst[1] ? area : worst);
  const componentAverage = areas.reduce((total, area) => total + area[1], 0) / Math.max(areas.length, 1);
  const componentDeviation = Math.sqrt(areas.reduce((total, area) => total + ((area[1] - componentAverage) ** 2), 0) / Math.max(areas.length, 1));
  const balance = Math.round(clamp(((100 - componentDeviation) * 0.6) + (componentAverage * 0.4)));
  const bestPlayer = safeStanding.players
    .map((player) => ({ player, rating: overallRating(player) }))
    .filter(({ rating }) => rating !== null)
    .sort((a, b) => b.rating - a.rating || String(a.player.name || '').localeCompare(String(b.player.name || '')))[0]?.player.name || null;
  const rationale = `${team} scores ${score}/100 from its roster: ${scores.batters} recognized batter(s), ${scores.bowlers} bowler(s), ${scores.allRounderCount} all-rounder(s), ${scores.keepers} wicketkeeper(s), and ${scores.knownOverseas} known overseas player(s). ${AREA_NAMES[strongest[0]]} is the strongest scored category; ${AREA_NAMES[weakest[0]].toLowerCase()} is the weakest. ${scores.hasPlayerRatings ? `${scores.ratedPlayers} of ${scores.count} players have ratings.` : 'The roster has no performance statistics or player ratings; role coverage is used as a limited proxy, and auction price tiers only inform value for money.'}`;
  const dataNotes = [
    scores.profile.hasSpecialtyData
      ? `Roster metadata identifies ${scores.profile.paceCount} pace, ${scores.profile.spinCount} spin, ${scores.profile.deathCount} death-over, and ${scores.profile.powerplayCount} powerplay bowling option(s), plus ${scores.profile.openingCount} opener(s), ${scores.profile.middleOrderCount} middle-order batter(s), and ${scores.profile.finishingCount} finisher(s).`
      : 'Bowling style, over-phase skills, and batting-order specialties are not present in the roster data and were not inferred.',
    scores.unknownNationality ? `${scores.unknownNationality} player(s) have no nationality data and were not assumed to be local.` : '',
    scores.hasValueData ? 'Auction value uses the existing base-price points relative to acquisition cost; it is not a performance rating.' : 'Auction value data is incomplete, so a neutral value score was used.',
  ].filter(Boolean).join(' ');

  return {
    ...safeStanding,
    aiScore: score,
    aiAnalysis: {
      overall: score,
      balance,
      ...Object.fromEntries(Object.keys(SQUAD_SCORE_WEIGHTS).map((key) => [key, scores[key]])),
      biggestStrength: AREA_NAMES[strongest[0]],
      biggestWeakness: AREA_NAMES[weakest[0]],
      weakestArea: AREA_NAMES[weakest[0]],
      bestPlayer,
      potential: score >= 80 ? 'High' : score >= 65 ? 'Competitive' : 'Developing',
      confidence: scores.confidence,
      dataNotes,
      profile: scores.profile,
      playerCount: scores.count,
      knownLocal: scores.knownLocal,
      knownOverseas: scores.knownOverseas,
      unknownNationality: scores.unknownNationality,
      overseasCompliance: scores.unknownNationality ? 'Unverified' : scores.knownOverseas > scores.overseasLimit ? 'Over limit' : 'Compliant',
      auctionValueDetails: scores.valueDetails,
    },
    aiRationale: rationale,
  };
}

export function analyzeSquadStandings(standings) {
  if (!Array.isArray(standings)) return [];
  const ranked = standings.filter((standing) => standing && typeof standing === 'object')
    .map(enrich)
    .sort((a, b) => b.aiScore - a.aiScore || a.team.localeCompare(b.team));
  ranked.forEach((standing, index) => { standing.aiRank = index + 1; });
  return ranked;
}

export function squadHighlights(standings) {
  const analyzed = analyzeSquadStandings(standings || []);
  if (!analyzed.length) {
    return {
      strongestBatting: null,
      strongestBowling: null,
      bestBalanced: null,
      bestAuctionValue: null,
      mostComplete: null,
      strongestOverall: null,
    };
  }
  const highest = (key) => [...analyzed].sort((a, b) => b.aiAnalysis[key] - a.aiAnalysis[key]
    || a.team.localeCompare(b.team))[0]?.team || null;
  const bestBalanced = [...analyzed].sort((a, b) => b.aiAnalysis.balance - a.aiAnalysis.balance
    || b.aiScore - a.aiScore || a.team.localeCompare(b.team))[0]?.team || null;
  return {
    strongestBatting: highest('batting'),
    strongestBowling: highest('bowling'),
    bestBalanced,
    bestAuctionValue: highest('auctionValue'),
    mostComplete: highest('squadDepth'),
    strongestOverall: analyzed[0].team,
  };
}
