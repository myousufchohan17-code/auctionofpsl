const isWicketkeeper = (player) => /keeper/i.test(String(player?.role || ''))

export const validatePlayingXI = (selection, purchasedPlayers = []) => {
  const playerIds = selection?.playerIds
  if (!Array.isArray(playerIds)) return { error: 'Select players from your purchased squad.' }
  if (playerIds.length > 11) return { error: 'A Playing XI can contain no more than 11 players.' }
  if (new Set(playerIds).size !== playerIds.length) return { error: 'A player can only appear once in the Playing XI.' }

  const purchased = new Map(purchasedPlayers.map((player) => [String(player.id), player]))
  if (playerIds.some((id) => !purchased.has(String(id)))) {
    return { error: 'Every selected player must belong to your purchased squad.' }
  }

  const captainId = selection.captainId ? String(selection.captainId) : null
  const viceCaptainId = selection.viceCaptainId ? String(selection.viceCaptainId) : null
  const wicketkeeperId = selection.wicketkeeperId ? String(selection.wicketkeeperId) : null
  const selectedIds = new Set(playerIds.map(String))
  if (captainId && !selectedIds.has(captainId)) return { error: 'Choose the captain from the selected Playing XI.' }
  if (viceCaptainId && !selectedIds.has(viceCaptainId)) return { error: 'Choose the vice-captain from the selected Playing XI.' }
  if (wicketkeeperId && (!selectedIds.has(wicketkeeperId) || !isWicketkeeper(purchased.get(wicketkeeperId)))) {
    return { error: 'Choose a selected player with a wicketkeeper role from your squad.' }
  }
  if (captainId && captainId === viceCaptainId) return { error: 'Captain and vice-captain must be different players.' }

  if (selection.complete) {
    if (playerIds.length !== 11) return { error: 'A completed Playing XI must contain exactly 11 players.' }
    if (!captainId || !viceCaptainId || !wicketkeeperId) {
      return { error: 'Choose a captain, vice-captain, and verified wicketkeeper to complete the XI.' }
    }
  }

  return {
    lineup: {
      playerIds: playerIds.map(String),
      captainId,
      viceCaptainId,
      wicketkeeperId,
      complete: Boolean(selection.complete),
    },
  }
}
