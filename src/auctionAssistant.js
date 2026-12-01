const normalize = (value) => String(value || '').toLowerCase()

export const playerRole = (player) => {
  const role = normalize(player?.role)
  if (/keeper/.test(role)) return 'wicketkeeper'
  if (/all.?round/.test(role)) return 'all-rounder'
  if (/bowl|spin|pace/.test(role)) return 'bowler'
  if (/batter|bat/.test(role)) return 'batter'
  return 'other'
}

export const assistantRoleFromQuestion = (question) => {
  const text = normalize(question)
  if (/keeper|keeping/.test(text)) return 'wicketkeeper'
  if (/all.?round/.test(text)) return 'all-rounder'
  if (/bowl|fast|pace|spin/.test(text)) return 'bowler'
  if (/bat|open|top order/.test(text)) return 'batter'
  return null
}

const roleLabels = {
  batter: 'Batter',
  bowler: 'Bowler',
  'all-rounder': 'All-rounder',
  wicketkeeper: 'Wicketkeeper',
}

const estimatedValueFor = (player, roleSupply) => {
  const base = Number(player.basePrice) || 0
  const scarcity = roleSupply <= 3 ? 0.35 : roleSupply <= 7 ? 0.2 : 0.1
  const marquee = /marquee/i.test(player.category || '') ? 0.1 : 0
  return Number((base * (1 + scarcity + marquee)).toFixed(2))
}

export const analyzeAuctionRoom = (room, teamName, question = '') => {
  if (!room || !teamName) return null
  const team = (room.teamStats || []).find((item) => item.name === teamName)
  if (!team) return null

  const purchased = team.players || []
  const available = (room.auctionQueue || []).filter((player) => !player.sold && player.status !== 'unsold')
  const counts = Object.fromEntries(Object.keys(roleLabels).map((role) => [role, purchased.filter((player) => playerRole(player) === role).length]))
  const preferredRole = assistantRoleFromQuestion(question)
  const roleGaps = Object.keys(roleLabels)
    .map((role) => ({ role, count: counts[role] }))
    .sort((left, right) => left.count - right.count)
  const recommendedRole = preferredRole || roleGaps[0]?.role || 'batter'
  const roleSupply = available.filter((player) => playerRole(player) === recommendedRole).length
  const remainingSlots = Math.max(0, Number(room.squadLimit || 11) - purchased.length)
  const cheapest = available.map((player) => Number(player.basePrice) || 0).sort((a, b) => a - b)
  const estimatedBudgetNeeded = cheapest.slice(0, remainingSlots).reduce((sum, price) => sum + price, 0)
  const recommendedSpendLimit = remainingSlots > 0
    ? Math.max(0, Number(team.remaining || 0) - Math.max(0, estimatedBudgetNeeded - (Number(team.remaining || 0) / remainingSlots)))
    : 0

  const recommendations = (remainingSlots > 0 ? available : [])
    .filter((player) => playerRole(player) === recommendedRole)
    .map((player) => {
      const estimatedValue = estimatedValueFor(player, roleSupply)
      const maxBid = Math.min(Number(team.remaining || 0), estimatedValue, recommendedSpendLimit)
      const reasons = [`adds ${roleLabels[recommendedRole].toLowerCase()} depth`]
      if (/marquee/i.test(player.category || '')) reasons.push('marquee category')
      if (roleSupply <= 3) reasons.push('few players in this role remain')
      return {
        id: player.id,
        name: player.name,
        role: player.role,
        category: player.category,
        country: player.country || player.nationality || 'Not listed',
        basePrice: Number(player.basePrice) || 0,
        estimatedValue,
        suggestedOpeningBid: Number(player.basePrice) || 0,
        recommendedMaximumBid: Number(Math.max(0, maxBid).toFixed(2)),
        fitScore: Math.min(98, 58 + Math.max(0, 4 - counts[recommendedRole]) * 7 + (roleSupply <= 3 ? 8 : 0)),
        reason: reasons.join('; '),
        statsAvailable: false,
      }
    })
    .sort((left, right) => left.basePrice - right.basePrice || right.fitScore - left.fitScore)
    .slice(0, 6)

  const missingRoles = Object.entries(counts).filter(([, count]) => count === 0).map(([role]) => roleLabels[role])
  const allPlayerPrices = purchased.map((player) => Number(player.price) || 0)
  return {
    mode: 'basic',
    teamName,
    purse: Number(team.remaining) || 0,
    spent: Number(team.spent) || 0,
    purchasedCount: purchased.length,
    targetSquadSize: Number(room.squadLimit || 11),
    remainingSlots,
    estimatedBudgetNeeded: Number(estimatedBudgetNeeded.toFixed(2)),
    recommendedSpendLimit: Number(recommendedSpendLimit.toFixed(2)),
    roleCounts: counts,
    missingRoles,
    availablePlayerCount: available.length,
    roleSupply,
    recommendedRole,
    recommendations,
    averagePurchasePrice: allPlayerPrices.length
      ? Number((allPlayerPrices.reduce((sum, price) => sum + price, 0) / allPlayerPrices.length).toFixed(2))
      : 0,
    dataNotice: 'The current roster has roles, categories, countries, and base prices, but no verified performance statistics or opening/finishing subtype. Values and fit scores are transparent estimates from those fields only.',
  }
}

