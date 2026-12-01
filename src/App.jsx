import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { io } from 'socket.io-client'
import loginBackground from './assets/login.png'
import heroImage from './assets/realhero.webp'
import mobileHeroImage from './assets/realhero-mobile.webp'
import pslLogo from './assets/psl.png'
import karachiKingsLogo from './assets/kk.png'
import lahoreQalandarsLogo from './assets/lq.png'
import islamabadUnitedLogo from './assets/isl.png'
import peshawarZalmiLogo from './assets/pz.png'
import quettaGladiatorsLogo from './assets/qg.png'
import multanSultansLogo from './assets/ms.png'
import hyderabadKingsmenLogo from './assets/hk.png'
import rawalpindiPindizLogo from './assets/pindi.png'
import babarPortrait from './assets/babar.png'
import fakharPortrait from './assets/fakh.png'
import rizwanPortrait from './assets/riz.png'
import sahibzadaPortrait from './assets/sahib.png'
import saimPortrait from './assets/saim.png'
import shadabPortrait from './assets/shadab.png'
import shaheenPortrait from './assets/shah.png'
import smithPortrait from './assets/smith.png'
import './App.css'
import './theme.css'
import { analyzeAuctionRoom, playerRole } from './auctionAssistant.js'

const TEAM_LOGOS = {
  'Karachi Kings': karachiKingsLogo,
  'Lahore Qalandars': lahoreQalandarsLogo,
  'Islamabad United': islamabadUnitedLogo,
  'Peshawar Zalmi': peshawarZalmiLogo,
  'Quetta Gladiators': quettaGladiatorsLogo,
  'Multan Sultans': multanSultansLogo,
  'Hyderabad Kingsmen': hyderabadKingsmenLogo,
  'Rawalpindi Pindiz': rawalpindiPindizLogo,
}

const teamMark = (team) => team.split(' ').map((word) => word[0]).join('').slice(0, 3)
const PLAYER_PORTRAITS = {
  'Babar Azam': babarPortrait,
  'Mohammad Rizwan': rizwanPortrait,
  'Shadab Khan': shadabPortrait,
  'Shaheen Shah Afridi': shaheenPortrait,
  'Steve Smith': smithPortrait,
  'Fakhar Zaman': fakharPortrait,
  'Saim Ayub': saimPortrait,
  'Sahibzada Farhan': sahibzadaPortrait,
}
const playerInitials = (name) => name.split(' ').map((part) => part[0]).slice(0, 2).join('')

function PlayerAvatar({ player }) {
  const portrait = PLAYER_PORTRAITS[player.name]
  return portrait
    ? <img className="player-initials player-avatar" src={portrait} alt={player.name} />
    : <span className="player-initials">{playerInitials(player.name)}</span>
}

const TEAM_SLOTS = [
  'Karachi Kings',
  'Lahore Qalandars',
  'Islamabad United',
  'Peshawar Zalmi',
  'Quetta Gladiators',
  'Multan Sultans',
  'Hyderabad Kingsmen',
  'Rawalpindi Pindiz',
]

const AUCTION_FORMATS = {
  full: { label: 'PSL Auction Players', players: 'All', purse: 90 },
}
const playerPoints = (player) => ({ 2: 50, 1: 40, 0.5: 30, 0.2: 20 })[Number(player.basePrice)] ?? 0
const basePriceLabel = (player) => ({ 2: '2 Crore', 1: '1 Crore', 0.5: '50 Lakh', 0.2: '20 Lakh' })[Number(player.basePrice)] || `${player.basePrice} Crore`
const isOverseasPlayer = (player) => (player.country || player.nationality) !== 'Pakistan'

const SQUAD_ROLES = [
  { key: 'Batter', label: 'Batters' },
  { key: 'Bowler', label: 'Bowlers' },
  { key: 'Wicketkeeper', label: 'Wicketkeepers' },
  { key: 'All-rounder', label: 'All-rounders' },
]

const matchesSquadRole = (playerRole, roleKey) => {
  if (roleKey === 'Wicketkeeper') return playerRole.toLowerCase().includes('wicketkeeper')
  if (roleKey === 'Bowler') return playerRole.toLowerCase().includes('bowler')
  if (roleKey === 'All-rounder') return playerRole.toLowerCase().includes('all-rounder')
  return playerRole === 'Batter' || (playerRole.toLowerCase().includes('batter') && !playerRole.toLowerCase().includes('wicketkeeper'))
}

const RULES = [
  'Each team gets a capped purse and must keep a balanced squad.',
  'Only the room host can start, pause, resume, or conclude the auction.',
  'Minimum bid increments are enforced to keep the process fair and fast.',
  'Rooms are separated by server to keep competitions distinct and private.',
]

const SETTINGS = [
  'Auto-pick: Off',
  'Auction timer: 10s',
  'Link access: Public invite',
  'Server sync: Live',
]

const DEFAULT_PROFILE = { name: '', email: '' }
const SOCKET_URL = import.meta.env.VITE_SOCKET_URL || __SOCKET_SERVER_URL__ || window.location.origin
const PUBLIC_APP_URL = import.meta.env.VITE_PUBLIC_APP_URL || ''

const isValidEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)

function App() {
  const socketRef = useRef(null)
  const activeRoomRef = useRef(null)
  const autoJoinAttempted = useRef(false)
  const approvalJoinAttempted = useRef(false)
  const connectionTimeoutRef = useRef(null)
  const createPendingRef = useRef(false)
  const roomStateRequestRef = useRef({ inFlight: false, sentAt: 0 })
  const [profileId] = useState(() => {
    try {
      let id = localStorage.getItem('psl-profile-id')
      if (!id) {
        id = crypto.randomUUID()
        localStorage.setItem('psl-profile-id', id)
      }
      return id
    } catch {
      return crypto.randomUUID()
    }
  })
  const requestRoomState = useCallback((server, roomCode) => {
    const socket = socketRef.current
    if (!socket?.connected || !roomCode) return
    const request = roomStateRequestRef.current
    if (request.inFlight && Date.now() - request.sentAt < 5_000) return
    roomStateRequestRef.current = { inFlight: true, sentAt: Date.now() }
    socket.emit('request-room-state', {
      server,
      roomCode,
      profileId,
    })
  }, [profileId])
  const roomCodeInputRef = useRef(null)

  const [profile, setProfile] = useState(() => {
    try {
      const saved = localStorage.getItem('psl-profile')
      return saved ? JSON.parse(saved) : DEFAULT_PROFILE
    } catch {
      return DEFAULT_PROFILE
    }
  })

  const [route, setRoute] = useState(() => {
    try {
      return localStorage.getItem('psl-profile') ? 'dashboard' : 'signin'
    } catch {
      return 'signin'
    }
  })
  const [selectedServer, setSelectedServer] = useState('1')
  const [roomCodeInput, setRoomCodeInput] = useState('')
  const [roomLinkInput, setRoomLinkInput] = useState(() => window.location.search.includes('room=') ? window.location.href : '')
  const [roomPreview, setRoomPreview] = useState(null)
  const [previewTeam, setPreviewTeam] = useState('')
  const [pendingJoinRequest, setPendingJoinRequest] = useState(null)
  const [hostJoinRequests, setHostJoinRequests] = useState([])
  const [auctionName, setAuctionName] = useState('PSL 12 Auction Arena')
  const [auctionFormat, setAuctionFormat] = useState('full')
  const [squadSize, setSquadSize] = useState(11)
  const [maxParticipants, setMaxParticipants] = useState(8)
  const [teamCount, setTeamCount] = useState(8)
  const [bidIncrement, setBidIncrement] = useState(1)
  const [activeRoom, setActiveRoom] = useState(null)
  const [roomsByServer, setRoomsByServer] = useState({ server1: [], server2: [] })
  const [availablePlayerCount, setAvailablePlayerCount] = useState(160)
  const [statusMessage, setStatusMessage] = useState('')
  const [statusTone, setStatusTone] = useState('info')
  const [manualBid, setManualBid] = useState(0)
  const [connectionStatus, setConnectionStatus] = useState('connecting')
  const [mobileAuctionTab, setMobileAuctionTab] = useState('bid')
  const [showFullQueue, setShowFullQueue] = useState(false)
  const [queueSearch, setQueueSearch] = useState('')
  const [selectedSquadTeam, setSelectedSquadTeam] = useState('')
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [assistantQuestion, setAssistantQuestion] = useState('')
  const [assistantSubmittedQuestion, setAssistantSubmittedQuestion] = useState('')
  const [xiSearch, setXiSearch] = useState('')
  const [xiDraft, setXiDraft] = useState({ playerIds: [], captainId: null, viceCaptainId: null, wicketkeeperId: null })
  const [xiNotice, setXiNotice] = useState('')
  const xiDirtyRef = useRef(false)
  const xiContextRef = useRef('')
  const [soundEnabled, setSoundEnabled] = useState(false)
  const [soundVolume, setSoundVolume] = useState(0.45)
  const soundContextRef = useRef(null)
  const auctionSignalRef = useRef(null)

  useEffect(() => {
    const socket = io(SOCKET_URL, {
      path: '/api/socket.io',
      addTrailingSlash: false,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 10000,
      timeout: 10000,
    })
    socketRef.current = socket

    socket.on('connect', () => {
      createPendingRef.current = false
      clearTimeout(connectionTimeoutRef.current)
      setConnectionStatus('connected')
      socket.emit('request-room-list')
      const savedProfile = (() => {
        try {
          return JSON.parse(localStorage.getItem('psl-profile') || 'null')
        } catch {
          return null
        }
      })()
      if (savedProfile?.name) {
        socket.emit('register-profile', { name: savedProfile.name, profileId })
      }
      const params = new URLSearchParams(window.location.search)
      let savedRoom = null
      try { savedRoom = JSON.parse(sessionStorage.getItem('psl-active-room') || 'null') } catch { savedRoom = null }
      const server = params.get('server') || savedRoom?.server || '1'
      const room = params.get('room') || savedRoom?.roomCode
      if (room && savedProfile?.name) {
        autoJoinAttempted.current = true
        setSelectedServer(server)
        socket.emit('preview-room', { server, roomCode: room, userName: savedProfile.name, profileId })
      }
    })

    const markReconnecting = () => {
      roomStateRequestRef.current.inFlight = false
      setConnectionStatus('reconnecting')
      clearTimeout(connectionTimeoutRef.current)
      connectionTimeoutRef.current = setTimeout(() => {
        if (!socket.connected) setConnectionStatus('disconnected')
      }, 8000)
    }
    socket.on('disconnect', markReconnecting)
    socket.on('connect_error', markReconnecting)

    socket.on('rooms:list', (payload) => {
      setRoomsByServer(payload || { server1: [], server2: [] })
    })

    socket.on('room:state', (room) => {
      roomStateRequestRef.current.inFlight = false
      createPendingRef.current = false
      const isFirstRoomState = !activeRoomRef.current || activeRoomRef.current.code !== room.code
      activeRoomRef.current = room
      setActiveRoom(room)
      sessionStorage.setItem('psl-active-room', JSON.stringify({ server: room.server, roomCode: room.code }))
      setRoomPreview(null)
      setPendingJoinRequest(null)
      setHostJoinRequests([])
      if (isFirstRoomState) setRoute('auction')
      const url = new URL(window.location.href)
      url.searchParams.set('server', room.server)
      url.searchParams.set('room', room.code)
      window.history.replaceState({}, '', url)
      const nextBid = room?.currentBid || room?.currentPlayer?.basePrice || 0
      setManualBid(nextBid + (room?.bidIncrement || 1))
    })

    socket.on('room:preview', (preview) => {
      setRoomPreview(preview)
      setRoomCodeInput(preview.code)
      setSelectedServer(preview.server)
      setPreviewTeam(preview.pendingRequest?.team || '')
      setPendingJoinRequest(preview.pendingRequest || null)
      setRoute('dashboard')
    })

    socket.on('room:join-request:sent', (request) => {
      setPendingJoinRequest(request)
      setStatusTone('success')
      setStatusMessage('You joined the room.')
    })

    socket.on('room:join-request:declined', ({ message }) => {
      setPendingJoinRequest(null)
      setRoomPreview((preview) => preview ? { ...preview, pendingRequest: null } : preview)
      setStatusTone('danger')
      setStatusMessage(message)
    })

    socket.on('room:join-requests', ({ requests }) => setHostJoinRequests(requests || []))

    socket.on('playing-xi:saved', ({ team, lineup }) => {
      xiDirtyRef.current = false
      if (lineup) setXiDraft(lineup)
      setXiNotice(`Playing XI draft saved for ${team}.`)
      setStatusTone('success')
      setStatusMessage(`Playing XI draft saved for ${team}.`)
    })

    socket.on('room:error', ({ message }) => {
      roomStateRequestRef.current.inFlight = false
      createPendingRef.current = false
      setStatusTone('danger')
      setStatusMessage(message)
    })

    socket.on('room:closed', () => {
      setActiveRoom(null)
      setRoute('dashboard')
    })

    return () => {
      clearTimeout(connectionTimeoutRef.current)
      socket.disconnect()
    }
  }, [profileId])

  useEffect(() => {
    const resynchronize = () => {
      requestRoomState(activeRoom?.server, activeRoom?.code)
    }
    const onVisibilityChange = () => { if (document.visibilityState === 'visible') resynchronize() }
    window.addEventListener('online', resynchronize)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.removeEventListener('online', resynchronize)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [activeRoom?.server, activeRoom?.code, requestRoomState])

  useEffect(() => {
    if (connectionStatus !== 'connected' || route === 'auction') return undefined
    const refreshRoomList = () => socketRef.current?.emit('request-room-list')
    const timer = window.setInterval(refreshRoomList, 15_000)
    return () => window.clearInterval(timer)
  }, [connectionStatus, route])

  useEffect(() => {
    if (!activeRoom?.code || connectionStatus !== 'connected') return undefined
    const refreshRoom = () => requestRoomState(activeRoom.server, activeRoom.code)
    refreshRoom()
    const timer = window.setInterval(refreshRoom, 2000)
    return () => window.clearInterval(timer)
  }, [activeRoom?.server, activeRoom?.code, connectionStatus, requestRoomState])

  useEffect(() => {
    if (!roomPreview?.code || !pendingJoinRequest) return undefined
    let cancelled = false
    const checkApproval = async () => {
      try {
        const query = new URLSearchParams({
          server: roomPreview.server,
          room: roomPreview.code,
          profileId,
        })
        const response = await fetch(`/api/room-state?${query}`, { cache: 'no-store' })
        if (!response.ok) return
        const { room } = await response.json()
        const participant = room?.participants?.find((item) => item.profileId === profileId)
        if (cancelled || !participant || approvalJoinAttempted.current || !socketRef.current?.connected) return
        approvalJoinAttempted.current = true
        socketRef.current.emit('join-room', {
          server: roomPreview.server,
          roomCode: roomPreview.code,
          userName: profile.name,
          profileId,
        })
      } catch {
        // Keep checking while the host reviews the join request.
      }
    }
    checkApproval()
    const timer = window.setInterval(checkApproval, 1800)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [roomPreview?.server, roomPreview?.code, pendingJoinRequest, profile.name, profileId])

  useEffect(() => {
    if (route !== 'dashboard') return undefined
    const refreshRooms = async () => {
      try {
        const response = await fetch('/api/rooms', { cache: 'no-store' })
        if (response.ok) setRoomsByServer(await response.json())
      } catch {
        // The socket connection reports the current connection state separately.
      }
    }
    refreshRooms()
    const timer = window.setInterval(refreshRooms, 10_000)
    return () => window.clearInterval(timer)
  }, [route])

  useEffect(() => {
    fetch('/api/players', { cache: 'no-store' })
      .then((response) => response.ok ? response.json() : null)
      .then((players) => { if (Number.isFinite(players?.total)) setAvailablePlayerCount(players.total) })
      .catch(() => {})
  }, [])

  useEffect(() => {
    activeRoomRef.current = activeRoom
  }, [activeRoom])

  const currentBid = activeRoom?.currentBid || activeRoom?.currentPlayer?.basePrice || 0
  const squadRankings = activeRoom?.finalResult?.squadStandings || activeRoom?.finalResult?.standings || []
  const currentParticipant = activeRoom?.participants?.find((participant) => participant.profileId === profileId)
  const isHost = Boolean(currentParticipant?.isHost)
  const myTeam = activeRoom?.teamStats?.find((team) => team.name === currentParticipant?.team)
  const allTeams = activeRoom?.teamStats || []
  const selectedSquad = allTeams.find((team) => team.name === selectedSquadTeam) || allTeams[0]
  const currentBidder = activeRoom?.participants?.find((participant) => participant.name === activeRoom?.highestBidder)
  const nextValidBid = currentBid + (activeRoom?.bidIncrement || bidIncrement)
  const auctionQueue = activeRoom?.auctionQueue || []
  const filteredQueue = auctionQueue.filter((player) => !player.sold
    && player.order > (activeRoom?.currentPlayer?.order || 0)
    && `${player.name} ${player.role} ${player.nationality} ${player.category}`.toLowerCase().includes(queueSearch.toLowerCase()))
  const biddingDisabledReason = !currentParticipant?.team
    ? 'Choose a team before bidding.'
    : activeRoom?.status === 'paused'
      ? 'Bidding is paused by the host.'
      : activeRoom?.status !== 'auction in progress'
        ? 'Bidding opens when the host starts the auction.'
        : activeRoom?.lastResult
          ? 'This player has already been finalized.'
          : activeRoom?.highestBidTeam === currentParticipant?.team
            ? 'Your team placed the latest bid. Wait for another team to bid.'
          : myTeam && nextValidBid > myTeam.remaining
            ? `${myTeam.name} cannot afford the next bid.`
            : ''
  const assistantAnalysis = useMemo(
    () => analyzeAuctionRoom(activeRoom, currentParticipant?.team, assistantSubmittedQuestion),
    [activeRoom, currentParticipant?.team, assistantSubmittedQuestion],
  )
  const xiPlayers = myTeam?.players || []
  const xiSelectedPlayers = (xiDraft.playerIds || []).map((id) => xiPlayers.find((player) => String(player.id) === String(id))).filter(Boolean)
  const xiAvailablePlayers = xiPlayers.filter((player) => !(xiDraft.playerIds || []).includes(String(player.id)))
  const filteredXIPlayers = xiAvailablePlayers.filter((player) => `${player.name} ${player.role} ${player.nationality}`.toLowerCase().includes(xiSearch.toLowerCase()))
  const xiRoleCounts = Object.fromEntries(['batter', 'bowler', 'all-rounder', 'wicketkeeper'].map((role) => [role, xiSelectedPlayers.filter((player) => playerRole(player) === role).length]))
  const liveAnnouncement = activeRoom?.lastResult
    ? activeRoom.lastResult.type === 'sold'
      ? `SOLD! ${activeRoom.lastResult.player} to ${activeRoom.lastResult.team} for ${activeRoom.lastResult.price} crore.`
      : `${activeRoom.lastResult.player} went unsold.`
    : activeRoom?.status === 'paused'
      ? `Bidding paused on ${activeRoom.currentPlayer?.name}.`
      : activeRoom?.status === 'auction in progress' && activeRoom.timer <= 2
        ? `Going ${activeRoom.timer === 1 ? 'twice' : 'once'} for ${activeRoom.currentPlayer?.name}.`
    : activeRoom?.bidHistory?.[0]
      ? `${activeRoom.bidHistory[0].team} bids PKR ${activeRoom.bidHistory[0].amount} crore for ${activeRoom.currentPlayer?.name}.`
      : `${activeRoom?.currentPlayer?.name || 'Next player'} is on the auction stage.`
  const roomsForServer = useMemo(
    () => (selectedServer === '2' ? roomsByServer.server2 : roomsByServer.server1),
    [roomsByServer, selectedServer],
  )

  const savedLineupJson = JSON.stringify(myTeam?.playingXI || { playerIds: [], captainId: null, viceCaptainId: null, wicketkeeperId: null })
  useEffect(() => {
    const context = `${activeRoom?.code || ''}:${currentParticipant?.team || ''}`
    if (xiContextRef.current !== context) {
      xiContextRef.current = context
      xiDirtyRef.current = false
      setXiDraft(JSON.parse(savedLineupJson))
      setXiNotice('')
    } else if (!xiDirtyRef.current) {
      setXiDraft(JSON.parse(savedLineupJson))
    }
  }, [activeRoom?.code, currentParticipant?.team, savedLineupJson])

  const showToast = (message, tone = 'info') => {
    setStatusTone(tone)
    setStatusMessage(message)
  }

  const playAuctionTone = useCallback((kind) => {
    const context = soundContextRef.current
    if (!soundEnabled || !context || context.state !== 'running') return
    const frequencies = { bid: 660, sold: 440, unsold: 260, countdown: 880 }
    const oscillator = context.createOscillator()
    const gain = context.createGain()
    oscillator.type = kind === 'sold' ? 'triangle' : 'sine'
    oscillator.frequency.value = frequencies[kind] || 520
    gain.gain.setValueAtTime(Math.max(0.001, soundVolume * 0.16), context.currentTime)
    const duration = kind === 'sold' ? 0.42 : 0.18
    gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + duration)
    oscillator.connect(gain)
    gain.connect(context.destination)
    oscillator.start()
    oscillator.stop(context.currentTime + duration)
  }, [soundEnabled, soundVolume])

  const toggleAuctionSound = async () => {
    const nextEnabled = !soundEnabled
    if (nextEnabled) {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext
      if (!AudioContextClass) {
        showToast('This browser does not support auction sounds.', 'danger')
        return
      }
      if (!soundContextRef.current) soundContextRef.current = new AudioContextClass()
      await soundContextRef.current.resume()
      const oscillator = soundContextRef.current.createOscillator()
      const gain = soundContextRef.current.createGain()
      gain.gain.value = 0
      oscillator.connect(gain)
      gain.connect(soundContextRef.current.destination)
      oscillator.start()
      oscillator.stop(soundContextRef.current.currentTime + 0.01)
    }
    setSoundEnabled(nextEnabled)
  }

  const updateXI = (updater) => {
    xiDirtyRef.current = true
    setXiDraft((current) => updater(current))
  }
  const addPlayerToXI = (playerId) => updateXI((current) => current.playerIds.length >= 11 || current.playerIds.includes(String(playerId))
    ? current
    : { ...current, playerIds: [...current.playerIds, String(playerId)] })
  const removePlayerFromXI = (playerId) => updateXI((current) => ({
    ...current,
    playerIds: current.playerIds.filter((id) => id !== String(playerId)),
    captainId: current.captainId === String(playerId) ? null : current.captainId,
    viceCaptainId: current.viceCaptainId === String(playerId) ? null : current.viceCaptainId,
    wicketkeeperId: current.wicketkeeperId === String(playerId) ? null : current.wicketkeeperId,
  }))
  const moveXIPlayer = (from, to, clampTarget = false) => updateXI((current) => {
    const target = clampTarget ? Math.max(0, Math.min(to, current.playerIds.length - 1)) : to
    if (target < 0 || target >= current.playerIds.length) return current
    const playerIds = [...current.playerIds]
    const [moved] = playerIds.splice(from, 1)
    playerIds.splice(target, 0, moved)
    return { ...current, playerIds }
  })
  const savePlayingXI = (complete = false) => {
    if (!activeRoom || !myTeam || !socketRef.current?.connected) {
      showToast('Join an auction room and select your franchise before saving a Playing XI.', 'danger')
      return
    }
    const selection = { ...xiDraft, complete }
    setXiNotice('Saving lineup…')
    socketRef.current.emit('save-playing-xi', { server: activeRoom.server, roomCode: activeRoom.code, selection })
  }

  useEffect(() => {
    if (!activeRoom?.code) return
    const latestBid = activeRoom.bidHistory?.[0]
    const result = activeRoom.lastResult
    const signalKey = result
      ? `${activeRoom.code}:result:${result.type}:${result.player}`
      : latestBid
        ? `${activeRoom.code}:bid:${latestBid.at}`
        : `${activeRoom.code}:ready`
    if (auctionSignalRef.current?.roomCode !== activeRoom.code) {
      auctionSignalRef.current = { roomCode: activeRoom.code, signalKey, countdownKey: '' }
      return
    }
    if (signalKey !== auctionSignalRef.current.signalKey) {
      auctionSignalRef.current.signalKey = signalKey
      if (result) playAuctionTone(result.type)
      else if (latestBid) playAuctionTone('bid')
    }
    if (activeRoom.status === 'auction in progress' && activeRoom.timer > 0 && activeRoom.timer <= 3) {
      const countdownKey = `${activeRoom.currentPlayer?.id}:${activeRoom.timer}`
      if (countdownKey !== auctionSignalRef.current.countdownKey) {
        auctionSignalRef.current.countdownKey = countdownKey
        playAuctionTone('countdown')
      }
    }
  }, [activeRoom, playAuctionTone])

  useEffect(() => () => {
    soundContextRef.current?.close().catch(() => {})
  }, [])

  const handleSignIn = (event) => {
    event.preventDefault()
    const cleanedName = profile.name.trim()
    if (!cleanedName) {
      showToast('Please enter your name to continue.', 'danger')
      return
    }

    if (!isValidEmail(profile.email)) {
      showToast('Please use a valid email address before sign-in.', 'danger')
      return
    }

    const nextProfile = { ...profile, name: cleanedName, email: profile.email.trim().toLowerCase() }
    setProfile(nextProfile)
    localStorage.setItem('psl-profile', JSON.stringify(nextProfile))
    if (socketRef.current) {
      socketRef.current.emit('register-profile', { name: cleanedName, profileId })
    }
    const params = new URLSearchParams(window.location.search)
    const inviteCode = params.get('room')
    const inviteServer = params.get('server') || '1'
    if (inviteCode && socketRef.current && !autoJoinAttempted.current) {
      autoJoinAttempted.current = true
      setSelectedServer(inviteServer)
      setRoute('dashboard')
      showToast('Signed in. Choose an available team to join the room.', 'info')
      socketRef.current.emit('preview-room', {
        server: inviteServer,
        roomCode: inviteCode,
        userName: cleanedName,
        profileId,
      })
      return
    }
    setRoute('dashboard')
    setStatusTone('success')
    setStatusMessage(`Welcome back, ${cleanedName}. Your profile is ready.`)
  }

  const handleCreateAuction = () => {
    if (!socketRef.current?.connected) {
      showToast('The auction server is reconnecting. Please try again shortly.', 'danger')
      return
    }
    if (createPendingRef.current) return
    createPendingRef.current = true
    socketRef.current.emit('create-room', {
      server: selectedServer,
      auctionName,
      maxParticipants,
      teams: teamCount,
      auctionFormat,
      squadSize,
      bidIncrement,
      privateRoom: true,
      isAutoPick: false,
      playerPool: [],
      clientBaseUrl: PUBLIC_APP_URL || window.location.origin,
    })
    showToast('Creating your auction room…', 'info')
  }

  const handleJoinRoom = (event) => {
    event?.preventDefault()
    if (!roomCodeInput.trim()) {
      showToast('Enter a room code to join the auction.', 'danger')
      return
    }

    if (!socketRef.current) return
    previewRoomByCode(selectedServer, roomCodeInput.trim().toUpperCase())
  }

  const previewRoomByCode = (server, code) => {
    if (!socketRef.current || !code) return
    socketRef.current.emit('preview-room', {
      server,
      roomCode: code,
      userName: profile.name || 'Guest',
      profileId,
    })
    showToast(`Loading Server ${server} room ${code}...`, 'info')
  }

  const handleJoinLink = (event) => {
    event.preventDefault()
    try {
      const url = new URL(roomLinkInput.trim())
      const code = url.searchParams.get('room') || url.pathname.split('/').filter(Boolean).at(-1)
      const server = url.searchParams.get('server') || selectedServer
      if (!code) throw new Error('Missing room code')
      setSelectedServer(server)
      previewRoomByCode(server, code.toUpperCase())
    } catch {
      showToast('Enter a valid auction invite link.', 'danger')
    }
  }

  const handleRequestRoomJoin = () => {
    if (!socketRef.current || !roomPreview || !previewTeam) {
      showToast('Preview a room and select an available team first.', 'danger')
      return
    }
    approvalJoinAttempted.current = false
    socketRef.current.emit('request-room-join', {
      server: roomPreview.server,
      roomCode: roomPreview.code,
      team: previewTeam,
      userName: profile.name,
      profileId,
    })
  }

  const handleViewCompletedRoom = () => {
    if (!socketRef.current || !roomPreview) return
    socketRef.current.emit('join-room', {
      server: roomPreview.server,
      roomCode: roomPreview.code,
      userName: profile.name,
      profileId,
    })
  }

  const handleApproveJoinRequest = (requestId, approved) => {
    if (!socketRef.current || !activeRoom || !isHost) return
    socketRef.current.emit(approved ? 'approve-room-join' : 'decline-room-join', {
      server: activeRoom.server,
      roomCode: activeRoom.code,
      requestId,
    })
  }

  const renderJoinRequests = () => isHost && hostJoinRequests.length ? (
    <section className="panel join-requests-panel">
      <div className="panel-header"><h3>Join requests</h3><span>{hostJoinRequests.length} waiting for approval</span></div>
      <div className="join-request-list">
        {hostJoinRequests.map((request) => (
          <div className="join-request-row" key={request.id}>
            <div><strong>{request.name}</strong><small>Requests {request.team}</small></div>
            <div className="join-request-actions">
              <button type="button" className="primary-button" onClick={() => handleApproveJoinRequest(request.id, true)}>Approve</button>
              <button type="button" className="ghost-button" onClick={() => handleApproveJoinRequest(request.id, false)}>Decline</button>
            </div>
          </div>
        ))}
      </div>
    </section>
  ) : null

  const copyInviteLink = async (inviteLink) => {
    if (!inviteLink) {
      showToast('Create or join a room before copying its invite link.', 'danger')
      return
    }

    let copied = false
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(inviteLink)
        copied = true
      }
    } catch {
      copied = false
    }

    if (!copied) {
      const input = document.createElement('textarea')
      input.value = inviteLink
      input.style.position = 'fixed'
      input.style.opacity = '0'
      document.body.appendChild(input)
      input.focus()
      input.select()
      try {
        copied = document.execCommand('copy')
      } catch {
        copied = false
      }
      input.remove()
    }

    if (copied) {
      showToast('Invite link copied. Participants will sign in before joining.', 'success')
      return
    }

    window.prompt('Clipboard access is unavailable. Copy this invite link:', inviteLink)
    showToast('Could not copy automatically. Copy the invite link from the prompt.', 'danger')
  }

  const handleCopyInvite = () => copyInviteLink(activeRoom?.inviteLink)

  const handleCopyRoomCode = async () => {
    const roomCode = activeRoom?.code
    if (!roomCode) return
    try {
      await navigator.clipboard.writeText(roomCode)
      showToast('Room code copied.', 'success')
    } catch {
      window.prompt('Copy this room code:', roomCode)
    }
  }

  const handleLeaveRoom = () => {
    if (!socketRef.current || !activeRoom) return
    socketRef.current.emit('leave-room', { roomCode: activeRoom.code, server: activeRoom.server })
    sessionStorage.removeItem('psl-active-room')
    setActiveRoom(null)
    setRoute('dashboard')
    const url = new URL(window.location.href)
    url.searchParams.delete('server')
    url.searchParams.delete('room')
    window.history.replaceState({}, '', url)
  }

  const handlePlaceBid = () => {
    if (!socketRef.current || !activeRoom) return
    socketRef.current.emit('place-bid', {
      roomCode: activeRoom.code,
      server: activeRoom.server,
      amount: Number(manualBid),
    })
  }

  const handleSelectTeam = (team) => {
    if (!socketRef.current || !activeRoom) return
    socketRef.current.emit('select-team', {
      roomCode: activeRoom.code,
      server: activeRoom.server,
      team,
    })
  }

  const handleStart = () => {
    if (!socketRef.current || !activeRoom) return
    socketRef.current.emit('start-auction', { roomCode: activeRoom.code, server: activeRoom.server })
  }

  const signOut = () => {
    localStorage.removeItem('psl-profile')
    sessionStorage.removeItem('psl-active-room')
    setProfile(DEFAULT_PROFILE)
    setRoute('signin')
    setActiveRoom(null)
  }

  return (
    <div className="app-shell">
      {route === 'signin' ? (
        <div className="auth-screen" style={{ '--auth-background': `url("${loginBackground}")` }}>
          <div className="auth-card">
            <h1><span>Your Team. Your Strategy.</span><span>Your Auction.</span></h1>
            <p className="auth-subtext">Guest profile access only. No password or phone number needed.</p>

            <form onSubmit={handleSignIn} className="auth-form">
              <label>
                Your Name
                <span className="auth-input-wrap"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 21a8 8 0 0 0-16 0m8-10a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z" /></svg><input
                  type="text"
                  value={profile.name}
                  onChange={(event) => setProfile((previous) => ({ ...previous, name: event.target.value }))}
                  placeholder="Enter your full name"
                  autoComplete="name"
                /></span>
              </label>

              <label>
                Your Email Address
                <span className="auth-input-wrap"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3 7 9 6 9-6" /></svg><input
                  type="email"
                  value={profile.email}
                  onChange={(event) => setProfile((previous) => ({ ...previous, email: event.target.value }))}
                  placeholder="name@example.com"
                  autoComplete="email"
                /></span>
              </label>

              <button type="submit" className="primary-button large-button">Continue / Sign In <span aria-hidden="true">→</span></button>
            </form>

            {statusMessage ? <div className={`toast ${statusTone}`}>{statusMessage}</div> : null}
          </div>
        </div>
      ) : null}

      {['dashboard', 'assistant', 'playing-xi'].includes(route) ? (
        <div className="dashboard-screen">
          <header className="topbar">
            <div className="dashboard-title">
              <img src={pslLogo} alt="PSL Auction Arena" />
              <div><div className="eyebrow">PSL 12</div><h2>Auction Arena</h2></div>
            </div>
            <nav className="dashboard-nav" aria-label="Dashboard sections">
              <a className={route === 'dashboard' ? 'active' : ''} href="#home" onClick={(event) => { event.preventDefault(); setRoute('dashboard') }}>Home</a>
              <a href="#auction-rooms" onClick={(event) => { event.preventDefault(); setRoute(activeRoom ? 'auction' : 'dashboard') }}>Auction</a>
              <a href="#squad-preview" onClick={(event) => { event.preventDefault(); setRoute('dashboard') }}>Teams</a>
              <a href="#assistant" className={route === 'assistant' ? 'active' : ''} onClick={(event) => { event.preventDefault(); setRoute('assistant') }}>AI Assistant</a>
              <a href="#playing-xi" className={route === 'playing-xi' ? 'active' : ''} onClick={(event) => { event.preventDefault(); setRoute('playing-xi') }}>Playing XI</a>
              <a href="#dashboard-rules" onClick={(event) => { event.preventDefault(); setRoute('dashboard') }}>Rules</a>
            </nav>
            <div className="topbar-actions">
              <span className={`dashboard-connection ${connectionStatus}`}><i />{connectionStatus === 'connected' ? 'Servers online' : connectionStatus === 'disconnected' ? 'Offline' : 'Connecting'}</span>
              <div className="profile-pill">{profile.name}</div>
              <button type="button" className="ghost-button" onClick={signOut}>Sign Out</button>
            </div>
            <button type="button" className="mobile-menu-toggle" aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'} aria-expanded={mobileMenuOpen} aria-controls="mobile-navigation" onClick={() => setMobileMenuOpen((open) => !open)}>{mobileMenuOpen ? 'Close' : 'Menu'}</button>
          </header>
          <div id="mobile-navigation" className={`dashboard-mobile-menu${mobileMenuOpen ? ' open' : ''}`} aria-hidden={!mobileMenuOpen}>
            <nav aria-label="Mobile dashboard sections">
              <a href="#home" onClick={(event) => { event.preventDefault(); setMobileMenuOpen(false); setRoute('dashboard') }}>Home</a>
              <a href="#auction-rooms" onClick={(event) => { event.preventDefault(); setMobileMenuOpen(false); setRoute(activeRoom ? 'auction' : 'dashboard') }}>Auction</a>
              <a href="#squad-preview" onClick={(event) => { event.preventDefault(); setMobileMenuOpen(false); setRoute('dashboard') }}>Teams</a>
              <a href="#assistant" onClick={(event) => { event.preventDefault(); setMobileMenuOpen(false); setRoute('assistant') }}>AI Assistant</a>
              <a href="#playing-xi" onClick={(event) => { event.preventDefault(); setMobileMenuOpen(false); setRoute('playing-xi') }}>Playing XI</a>
              <a href="#dashboard-rules" onClick={(event) => { event.preventDefault(); setMobileMenuOpen(false); setRoute('dashboard') }}>Rules</a>
            </nav>
            <div className="mobile-menu-account"><span className={`dashboard-connection ${connectionStatus}`}><i />{connectionStatus === 'connected' ? 'Server connected' : connectionStatus === 'disconnected' ? 'Server offline' : 'Connecting to server'}</span><strong>{profile.name}</strong><button type="button" className="ghost-button" onClick={() => { setMobileMenuOpen(false); signOut() }}>Sign Out</button></div>
          </div>

          {route === 'dashboard' ? <>
          <section className="welcome-panel dashboard-hero" id="home">
            <picture className="dashboard-hero-visual">
              <source media="(max-width: 760px)" srcSet={mobileHeroImage} type="image/webp" />
              <img className="dashboard-hero-art" src={heroImage} alt="Night cricket stadium with the PSL trophy, players, and team crests" fetchPriority="high" />
            </picture>
            <div className="welcome-copy">
              <p className="hero-greeting">Welcome, {profile.name || 'Manager'}</p>
              <div className="eyebrow alt">PSL 12 · AUCTION ARENA</div>
              <h1>Build Your Dream Team.</h1>
              <p>Your Team. Your Strategy. Your Auction.</p>
              <div className="hero-stats">
                <span><strong>{TEAM_SLOTS.length}</strong> Teams</span>
                <span><strong>{availablePlayerCount}</strong> Available Players</span>
                <span><i className={roomsForServer.some((room) => room.status === 'auction in progress') ? 'is-live' : ''} />{roomsForServer.filter((room) => room.status === 'auction in progress').length} Live Auctions</span>
              </div>
            </div>
            <div className="hero-bottom-row">
              <div className="hero-actions dashboard-hero-actions">
                <button type="button" className="primary-button" onClick={handleCreateAuction}>Create Auction <span aria-hidden="true">＋</span></button>
                <button type="button" className="secondary-button" onClick={() => { roomCodeInputRef.current?.focus(); document.getElementById('join-auction-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }}>Join Auction <span aria-hidden="true">→</span></button>
              </div>
            </div>
          </section>

          <section className="content-grid dashboard-grid">
            <div className="panel controls-panel" id="join-auction-card">
              <div className="panel-header">
                <h3>Join Auction Room</h3>
                <span>Server {selectedServer}</span>
              </div>
              <p className="dashboard-card-intro">Create a private room or enter a code or invite link to join an existing auction.</p>

              <div className="server-switcher">
                <button type="button" className={selectedServer === '1' ? 'server active' : 'server'} onClick={() => setSelectedServer('1')}>
                  Server 1
                </button>
                <button type="button" className={selectedServer === '2' ? 'server active' : 'server'} onClick={() => setSelectedServer('2')}>
                  Server 2
                </button>
              </div>

              <form onSubmit={handleJoinLink} className="join-form">
                <input
                  type="url"
                  placeholder="Paste auction invite link"
                  value={roomLinkInput}
                  onChange={(event) => setRoomLinkInput(event.target.value)}
                />
                <button type="submit" className="secondary-button">Continue with Invite Link</button>
              </form>

              <form onSubmit={handleJoinRoom} className="join-form invite-link-form">
                <input
                  ref={roomCodeInputRef}
                  type="text"
                  placeholder="Room code"
                  value={roomCodeInput}
                  onChange={(event) => setRoomCodeInput(event.target.value.toUpperCase())}
                />
                <button type="submit" className="primary-button">Continue with Room Code</button>
              </form>

              {roomPreview ? (
                <div className="room-preview-card">
                  <div className="panel-header"><h3>{roomPreview.auctionName}</h3><span>{roomPreview.status}</span></div>
                  <p>{roomPreview.participantCount}/{roomPreview.maxParticipants} participants · Room {roomPreview.code}</p>
                  {roomPreview.currentPlayer ? <p>Currently auctioning: <strong>{roomPreview.currentPlayer.name}</strong> · player {roomPreview.currentIndex + 1}</p> : null}
                  <div className="preview-team-list">
                    {roomPreview.teamSlots.map((team) => {
                      const owner = roomPreview.participants.find((participant) => participant.team === team)
                      const stats = roomPreview.teamStats.find((entry) => entry.name === team)
                      const available = !owner
                      return (
                        <button
                          type="button"
                          key={team}
                          className={`preview-team-choice${previewTeam === team ? ' selected' : ''}${available ? '' : ' unavailable'}`}
                          disabled={!available || Boolean(roomPreview.pendingRequest) || roomPreview.status === 'completed'}
                          onClick={() => setPreviewTeam(team)}
                        >
                          {TEAM_LOGOS[team] ? <img src={TEAM_LOGOS[team]} alt="" /> : <b className="team-logo-fallback" aria-hidden="true">{teamMark(team)}</b>}
                          <strong>{team}</strong>
                          <small>{previewTeam === team ? 'Selected' : available ? 'Available' : 'Full'}</small>
                          <small>{stats?.players.length || 0} players · {stats?.remaining ?? 0} Cr left</small>
                        </button>
                      )
                    })}
                  </div>
                  {roomPreview.status === 'completed' ? (
                    <button type="button" className="primary-button full-width" onClick={handleViewCompletedRoom}>View completed results</button>
                  ) : pendingJoinRequest ? (
                    <p className="join-request-pending">Joining {pendingJoinRequest.team}…</p>
                  ) : (
                    <button type="button" className="primary-button full-width" disabled={!previewTeam} onClick={handleRequestRoomJoin}>Join Auction</button>
                  )}
                </div>
              ) : null}

              <div className="form-block">
                <label>Auction name</label>
                <input value={auctionName} onChange={(event) => setAuctionName(event.target.value)} />
              </div>

              <div className="form-block">
                <label htmlFor="auction-format">Auction format</label>
                <select id="auction-format" value={auctionFormat} onChange={(event) => setAuctionFormat(event.target.value)}>
                  {Object.entries(AUCTION_FORMATS).map(([formatId, format]) => (
                    <option key={formatId} value={formatId}>{format.label}</option>
                  ))}
                </select>
                <small className="format-description">
                  {AUCTION_FORMATS[auctionFormat].players === 'All' ? 'One continuous player list' : `${AUCTION_FORMATS[auctionFormat].players} players`} · {squadSize === 5 ? 60 : 90} Cr per team · 10-second bids
                </small>
              </div>

              <div className="form-block">
                <label htmlFor="squad-size">Squad size</label>
                <select id="squad-size" value={squadSize} onChange={(event) => setSquadSize(Number(event.target.value))}>
                  <option value={5}>5 players · maximum 2 overseas</option>
                  <option value={11}>11 players · maximum 4 overseas</option>
                </select>
              </div>

              <div className="grid-two">
                <div className="form-block">
                  <label>Participants</label>
                  <input type="number" min="2" max="8" value={maxParticipants} onChange={(event) => setMaxParticipants(Math.min(8, Number(event.target.value)))} />
                </div>
                <div className="form-block">
                  <label>Teams</label>
                  <input type="number" min="2" max="8" value={teamCount} onChange={(event) => setTeamCount(Math.min(8, Number(event.target.value)))} />
                </div>
              </div>

              <div className="form-block">
                <label>Bid increment</label>
                <input type="number" min="1" value={bidIncrement} onChange={(event) => setBidIncrement(Number(event.target.value))} />
              </div>

              <button type="button" className="primary-button full-width" onClick={handleCreateAuction}>Create Auction</button>
            </div>

            <div className="panel active-rooms-panel" id="auction-rooms">
              <div className="panel-header">
                <h3>Active Auction Rooms</h3>
                <div className="rooms-panel-actions">
                  <span className="rooms-live-status"><i />{roomsForServer.some((room) => room.status === 'auction in progress') ? 'LIVE NOW' : 'ROOM WATCH'}</span>
                  <a className="panel-action-link" href="#rooms-on-server">View All <span aria-hidden="true">→</span></a>
                </div>
              </div>

              {roomsForServer.length ? (
                <div className="room-list">
                  {roomsForServer.map((room) => (
                    <div key={`${room.code}-${room.host}`} className="room-item">
                      <button type="button" className="room-open-button" onClick={() => joinRoom(selectedServer, room.code)}>
                        <div><strong>{room.name}</strong><span>{room.status}</span></div>
                        <div className="room-meta"><span>{room.participants}/{room.maxParticipants}</span></div>
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="empty-state">No active rooms on this server yet.</div>
              )}
            </div>

            <div className="panel recent-rooms-panel" id="rooms-on-server">
              <div className="panel-header">
                <h3>Rooms on This Server</h3>
                <a className="panel-action-link" href="#auction-rooms">View All <span aria-hidden="true">→</span></a>
              </div>
              <div className="list-stack">{roomsForServer.slice(0, 4).map((room) => <div key={room.code} className="list-row"><div><strong>{room.name}</strong><small>Room {room.code} · {room.participants}/{room.maxParticipants} participants</small></div><span className={`status-badge ${room.status.toLowerCase().replace(/\s+/g, '-')}`}>{room.status}</span></div>)}{!roomsForServer.length ? <div className="empty-state dashboard-empty">Rooms you can join will appear here.</div> : null}</div>
            </div>

            <div className="panel squad-preview-panel" id="squad-preview">
              <div className="panel-header">
                <h3>Squad Preview</h3>
                <span>Eight PSL franchises</span>
              </div>
              <div className="squad-team-strip" aria-label="PSL teams">
                {TEAM_SLOTS.map((team) => (
                  <div className="squad-team-chip" key={team} title={team}>
                    {TEAM_LOGOS[team] ? <img src={TEAM_LOGOS[team]} alt="" /> : <b>{teamMark(team)}</b>}
                    <span>{team}</span>
                  </div>
                ))}
              </div>
              {roomPreview && previewTeam ? (() => { const squad = roomPreview.teamStats.find((team) => team.name === previewTeam); return squad ? <div className="squad-preview-content">{TEAM_LOGOS[squad.name] ? <img src={TEAM_LOGOS[squad.name]} alt={`${squad.name} logo`} /> : <b className="team-logo-fallback">{teamMark(squad.name)}</b>}<strong>{squad.name}</strong><span>{squad.players.length} players · {squad.spent} Cr spent</span><span>{squad.remaining} Cr remaining</span></div> : <div className="empty-state dashboard-empty">Squad information is not available.</div> })() : <div className="empty-state dashboard-empty">Preview or join a room to see real team squads and purse details.</div>}
            </div>

            <div className="panel dashboard-settings-panel" id="dashboard-rules">
              <div className="panel-header">
                <h3>Auction Rules</h3>
                <span>Live</span>
              </div>
              <ul className="rules-list">
                {RULES.map((rule) => <li key={rule}>{rule}</li>)}
              </ul>
            </div>

            <div className="panel dashboard-rules-panel">
              <div className="panel-header">
                <h3>Settings</h3>
                <span>Sync</span>
              </div>
              <ul className="rules-list settings-list">
                {SETTINGS.map((setting) => <li key={setting}>{setting}</li>)}
              </ul>
            </div>
          </section>

          {statusMessage ? <div className={`toast ${statusTone}`}>{statusMessage}</div> : null}
          </> : null}

          {route === 'assistant' ? (
            <section className="feature-page assistant-page" aria-labelledby="assistant-title">
              <div className="feature-heading">
                <div><span className="eyebrow alt">FRANCHISE STRATEGY</span><h1 id="assistant-title">AI Auction Assistant</h1><p>Room data and the live player pool, turned into clear auction guidance.</p></div>
                <span className="assistant-mode-badge">Basic recommendation mode</span>
              </div>
              {!activeRoom ? <div className="panel empty-state"><h2>Join an auction room to start</h2><p>The assistant uses current room squads, purse balances, and unsold auction records.</p><button type="button" className="primary-button" onClick={() => setRoute('dashboard')}>Find an auction room</button></div> : !myTeam ? <div className="panel empty-state"><h2>Select your franchise team</h2><p>Join the room and select a team to receive budget-aware recommendations.</p><button type="button" className="primary-button" onClick={() => setRoute('auction')}>Open auction room</button></div> : (
                <>
                  <div className="assistant-overview-grid">
                    <article className="panel assistant-budget-card"><span className="eyebrow alt">{myTeam.name}</span><h2>{assistantAnalysis.purse} Cr <small>remaining purse</small></h2><div className="assistant-budget-track"><i style={{ width: `${Math.min(100, assistantAnalysis.purse / Math.max(1, myTeam.budget) * 100)}%` }} /></div><div className="assistant-budget-facts"><span>{assistantAnalysis.purchasedCount} purchased</span><span>{assistantAnalysis.spent} Cr spent</span><span>{assistantAnalysis.remainingSlots} squad spaces left</span></div></article>
                    <article className="panel assistant-summary-card"><span className="eyebrow alt">SQUAD CHECK</span><h2>Strengths &amp; gaps</h2><p>{assistantAnalysis.missingRoles.length ? `No ${assistantAnalysis.missingRoles.join(', ').toLowerCase()} currently in the purchased squad.` : 'Every listed player category is represented in the squad.'}</p><div className="assistant-role-counts">{Object.entries(assistantAnalysis.roleCounts).map(([role, count]) => <span key={role}><b>{count}</b>{role}</span>)}</div></article>
                    <article className="panel assistant-summary-card"><span className="eyebrow alt">BUDGET OUTLOOK</span><h2>{assistantAnalysis.estimatedBudgetNeeded} Cr <small>estimated minimum to fill remaining spots</small></h2><p>Based on the lowest listed base prices among currently available players.</p><div className="assistant-budget-limit">Suggested next-player ceiling: <strong>{assistantAnalysis.recommendedSpendLimit} Cr</strong></div></article>
                  </div>
                  <div className="assistant-chat-layout">
                    <article className="panel assistant-chat-panel">
                      <div className="panel-header"><h2>Ask about your squad</h2><span>Room {activeRoom.code}</span></div>
                      <p className="assistant-disclosure">No external AI provider is configured. This assistant uses transparent roster rules and labels estimates; it does not invent performance statistics.</p>
                      <div className="assistant-suggestions">{['Need an opening batter', 'Need a fast bowler', 'Need an all-rounder', 'Need a wicketkeeper', 'Show purse advice'].map((question) => <button type="button" key={question} onClick={() => { setAssistantQuestion(question); setAssistantSubmittedQuestion(question) }}>{question}</button>)}</div>
                      <label className="assistant-question-label" htmlFor="assistant-question">Your question</label>
                      <div className="assistant-question-row"><input id="assistant-question" value={assistantQuestion} onChange={(event) => setAssistantQuestion(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') setAssistantSubmittedQuestion(assistantQuestion.trim() || 'Show my squad gaps') }} placeholder="Ask for a role or budget recommendation" /><button type="button" className="primary-button" onClick={() => setAssistantSubmittedQuestion(assistantQuestion.trim() || 'Show my squad gaps')}>Analyze</button></div>
                      <div className="assistant-answer"><span className="assistant-icon" aria-hidden="true">✦</span><div><strong>{assistantAnalysis.recommendedRole === 'bowler' && /spin/i.test(assistantSubmittedQuestion) ? 'Bowler options (spin subtype not recorded)' : `${assistantAnalysis.recommendedRole} recommendations`}</strong><p>{assistantAnalysis.recommendations.length ? `There are ${assistantAnalysis.roleSupply} currently available players in this role. Suggested opening bids use listed base prices; maximums are capped by estimated value and your purse.` : 'No currently available players match this role in the auction queue.'}</p></div></div>
                    </article>
                    <aside className="panel assistant-recommendations-panel"><div className="panel-header"><h2>Available players</h2><span>{assistantAnalysis.availablePlayerCount} in queue</span></div>
                      {assistantAnalysis.recommendations.map((player) => <article className="assistant-player-card" key={player.id}><PlayerAvatar player={player} /><div className="assistant-player-copy"><strong>{player.name}</strong><small>{player.role} · {player.category}</small><span>{player.reason}</span></div><div className="assistant-player-value"><strong>{player.estimatedValue} Cr</strong><small>estimated value</small><small>base {player.basePrice} · max {player.recommendedMaximumBid}</small><b>{player.fitScore}% fit</b></div></article>)}
                      {!assistantAnalysis.recommendations.length ? <div className="empty-state assistant-empty">No available players match this role.</div> : null}
                      <p className="assistant-disclosure">{assistantAnalysis.dataNotice}</p>
                    </aside>
                  </div>
                  <div className="assistant-page-actions"><button type="button" className="secondary-button" onClick={() => setRoute('auction')}>Back to live auction</button><button type="button" className="ghost-button" onClick={() => setRoute('playing-xi')}>Build Playing XI</button></div>
                </>
              )}
              {statusMessage ? <div className={`toast ${statusTone}`}>{statusMessage}</div> : null}
            </section>
          ) : null}

          {route === 'playing-xi' ? (
            <section className="feature-page playing-xi-page" aria-labelledby="playing-xi-title">
              <div className="feature-heading"><div><span className="eyebrow alt">FRANCHISE LINEUP</span><h1 id="playing-xi-title">Playing XI Builder</h1><p>Build from players your franchise has actually purchased in this room.</p></div><span className="assistant-mode-badge">Room-backed lineup</span></div>
              {!activeRoom || !currentParticipant?.team ? <div className="panel empty-state"><h2>Join a room and select your franchise</h2><p>Your purchased squad and saved lineup appear here after you join.</p><button type="button" className="primary-button" onClick={() => setRoute(activeRoom ? 'auction' : 'dashboard')}>{activeRoom ? 'Open auction room' : 'Find an auction room'}</button></div> : (
                <>
                  <div className="xi-toolbar panel"><div><strong>{myTeam.name}</strong><span>{xiSelectedPlayers.length} / 11 players selected · {xiPlayers.length} purchased</span></div><div className="xi-toolbar-actions"><button type="button" className="ghost-button" onClick={() => { xiDirtyRef.current = true; setXiDraft({ playerIds: [], captainId: null, viceCaptainId: null, wicketkeeperId: null }); setXiNotice('Clearing stored lineup…'); socketRef.current?.emit('save-playing-xi', { server: activeRoom.server, roomCode: activeRoom.code, selection: { playerIds: [], complete: false } }) }}>Reset XI</button><button type="button" className="secondary-button" onClick={() => savePlayingXI(false)}>Save draft</button><button type="button" className="primary-button" onClick={() => savePlayingXI(true)}>Complete Playing XI</button></div></div>
                  {xiPlayers.length < 11 ? <div className="xi-rule-notice">This room's squad limit is {activeRoom.squadLimit}; an XI needs 11 purchased players. You can still save a draft.</div> : null}
                  <div className="xi-builder-grid">
                    <article className="panel xi-field-panel"><div className="panel-header"><h2>Batting order</h2><span>Reorder with arrows or drag on desktop</span></div><div className="xi-field" onDragOver={(event) => event.preventDefault()}>
                      {Array.from({ length: 11 }, (_, slot) => {
                        const player = xiSelectedPlayers[slot]
                        return <div className={`xi-position${player ? ' filled' : ''}`} key={`xi-slot-${slot}`} onDrop={(event) => { event.preventDefault(); const draggedIndex = event.dataTransfer.getData('xi-index'); if (draggedIndex !== '') moveXIPlayer(Number(draggedIndex), slot, true); else { const id = event.dataTransfer.getData('xi-player'); if (id) { const current = xiDraft.playerIds.filter((item) => item !== id); if (current.length >= 11) return; current.splice(Math.min(slot, current.length), 0, id); updateXI((value) => ({ ...value, playerIds: current })) } } }}>
                          {player ? <div className="xi-player-chip" draggable onDragStart={(event) => event.dataTransfer.setData('xi-index', String(slot))}><span className="xi-order-number">{slot + 1}</span><PlayerAvatar player={player} /><div className="xi-player-info"><strong>{player.name}</strong><small>{player.role}</small><span>{playerRole(player) === 'wicketkeeper' ? 'Wicketkeeper eligible' : (player.country || player.nationality) === 'Pakistan' ? 'Local' : 'Overseas'}</span></div><div className="xi-player-badges">{xiDraft.captainId === String(player.id) ? <b>CAP</b> : null}{xiDraft.viceCaptainId === String(player.id) ? <b>VC</b> : null}{xiDraft.wicketkeeperId === String(player.id) ? <b>WK</b> : null}</div><div className="xi-player-controls"><button type="button" aria-label={`Move ${player.name} up`} disabled={slot === 0} onClick={() => moveXIPlayer(slot, slot - 1)}>↑</button><button type="button" aria-label={`Move ${player.name} down`} disabled={slot === xiSelectedPlayers.length - 1} onClick={() => moveXIPlayer(slot, slot + 1)}>↓</button><button type="button" onClick={() => updateXI((value) => ({ ...value, captainId: value.captainId === String(player.id) ? null : String(player.id), viceCaptainId: value.viceCaptainId === String(player.id) ? null : value.viceCaptainId }))}>C</button><button type="button" onClick={() => updateXI((value) => ({ ...value, viceCaptainId: value.viceCaptainId === String(player.id) ? null : String(player.id), captainId: value.captainId === String(player.id) ? null : value.captainId }))}>VC</button><button type="button" disabled={playerRole(player) !== 'wicketkeeper'} onClick={() => updateXI((value) => ({ ...value, wicketkeeperId: value.wicketkeeperId === String(player.id) ? null : String(player.id) }))}>WK</button></div><button type="button" className="xi-remove-button" onClick={() => removePlayerFromXI(player.id)}>Remove</button></div> : <div className="xi-empty-slot"><span>{String(slot + 1).padStart(2, '0')}</span><strong>Batting position {slot + 1}</strong><small>Choose from your purchased squad</small></div>}
                        </div>
                      })}
                    </div></article>
                    <aside className="xi-side-column"><article className="panel xi-composition-panel"><div className="panel-header"><h2>Combination</h2><span>{myTeam.name}</span></div><div className="xi-composition-grid">{Object.entries(xiRoleCounts).map(([role, count]) => <div key={role}><strong>{count}</strong><span>{role}</span></div>)}<div><strong>{xiSelectedPlayers.filter((player) => player.country === 'Pakistan').length}</strong><span>local</span></div><div><strong>{xiSelectedPlayers.filter((player) => player.country !== 'Pakistan').length}</strong><span>overseas</span></div></div><ul className="xi-validation-list"><li className={xiSelectedPlayers.length === 11 ? 'valid' : ''}>{xiSelectedPlayers.length}/11 players selected</li><li className={xiDraft.captainId ? 'valid' : ''}>{xiDraft.captainId ? 'Captain assigned' : 'Choose a captain'}</li><li className={xiDraft.viceCaptainId && xiDraft.captainId !== xiDraft.viceCaptainId ? 'valid' : ''}>{xiDraft.viceCaptainId && xiDraft.captainId !== xiDraft.viceCaptainId ? 'Vice-captain assigned' : 'Choose a different vice-captain'}</li><li className={xiDraft.wicketkeeperId ? 'valid' : ''}>{xiDraft.wicketkeeperId ? 'Verified wicketkeeper selected' : 'Select a purchased wicketkeeper'}</li></ul><p className="xi-rule-notice">No extra tournament XI role or overseas limits are configured for this room. Wicketkeeper eligibility is checked against the saved player role.</p>{xiNotice ? <div className="xi-save-notice" role="status">{xiNotice}</div> : null}</article>
                      <article className="panel xi-squad-panel"><div className="panel-header"><h2>Available squad</h2><span>{xiAvailablePlayers.length} players</span></div><input className="queue-search" type="search" value={xiSearch} onChange={(event) => setXiSearch(event.target.value)} placeholder="Search purchased players" />{filteredXIPlayers.map((player) => <div className="xi-available-player" key={player.id} draggable onDragStart={(event) => event.dataTransfer.setData('xi-player', String(player.id))}><PlayerAvatar player={player} /><div><strong>{player.name}</strong><small>{player.role} · {player.country}</small></div><button type="button" className="secondary-button" disabled={xiDraft.playerIds.length >= 11} onClick={() => addPlayerToXI(player.id)}>Add</button></div>)}{!filteredXIPlayers.length ? <div className="empty-state assistant-empty">No unselected purchased players.</div> : null}</article></aside>
                  </div>
                  <div className="assistant-page-actions"><button type="button" className="secondary-button" onClick={() => setRoute('assistant')}>Ask Auction Assistant</button><button type="button" className="ghost-button" onClick={() => setRoute('auction')}>Back to live auction</button></div>
                </>
              )}
              {statusMessage ? <div className={`toast ${statusTone}`}>{statusMessage}</div> : null}
            </section>
          ) : null}
        </div>
      ) : null}

      {route === 'auction' ? (
        <div className="auction-screen">
          <header className="auction-header">
            <div className="auction-brand">
              <img className="brand-mark" src={pslLogo} alt="PSL" />
              <div>
                <strong>AUCTION ARENA</strong>
                <small>{activeRoom?.auctionName || 'AUCTION ROOM'} <i /> SERVER {activeRoom?.server || selectedServer}{isHost ? <> <i /> ROOM {activeRoom?.code || 'CONNECTING'}</> : null}</small>
              </div>
            </div>
            <div className="auction-header-actions">
              <span className={`connection-indicator ${connectionStatus}`}>
                <i />{connectionStatus === 'connected' ? 'Connected' : connectionStatus === 'disconnected' ? 'Disconnected' : 'Reconnecting'}
              </span>
              <span className="header-participants">{activeRoom?.participants?.length || 0} participants</span>
              {isHost ? <button type="button" className="ghost-button" onClick={handleCopyInvite} disabled={!activeRoom}>Copy Invite Link</button> : null}
              <button type="button" className="ghost-button" onClick={handleLeaveRoom} disabled={!activeRoom}>Leave Room</button>
            </div>
          </header>

          {!activeRoom ? (
            <div className="panel empty-state">Connecting to the auction room…</div>
          ) : activeRoom.status === 'waiting' ? (
            <>
            {renderJoinRequests()}
            <section className="panel lobby-panel">
              <div className="auction-topline">
                <div>
                  <div className="eyebrow alt">Room lobby</div>
                  <h1>Choose your team</h1>
                </div>
                <span className="timer-pill">{activeRoom.participantCount}/{activeRoom.maxParticipants} connected</span>
              </div>
              <p className="lobby-description">{activeRoom.auctionName} · {activeRoom.status} · {activeRoom.auctionFormat}</p>
              <p className="lobby-description">Each participant claims one team. Team selections are shared live.</p>
              <div className="team-selection-grid">
                {(activeRoom.teamSlots || TEAM_SLOTS).map((team, index) => {
                  const owner = activeRoom.participants.find((participant) => participant.team === team)
                  const teamStats = activeRoom.teamStats.find((item) => item.name === team)
                  const selected = currentParticipant?.team === team
                  const unavailable = Boolean(owner && !selected)
                  return (
                    <button
                      type="button"
                      key={team}
                      className={`team-choice${selected ? ' selected' : ''}${unavailable ? ' unavailable' : ''}`}
                      disabled={unavailable}
                      onClick={() => handleSelectTeam(team)}
                    >
                      <span className="team-choice-number">{String(index + 1).padStart(2, '0')}</span>
                      {TEAM_LOGOS[team] ? <img className="team-choice-logo" src={TEAM_LOGOS[team]} alt={`${team} logo`} /> : <b className="team-choice-logo team-logo-fallback" aria-hidden="true">{teamMark(team)}</b>}
                      <strong>{team}</strong>
                      <small>{selected ? 'Your team' : owner ? `Selected by ${owner.name}${owner.connected ? '' : ' · disconnected'}` : 'Available'} · {teamStats?.players.length || 0} players · {teamStats?.remaining ?? activeRoom.startingPurse} Cr left</small>
                      {teamStats?.captain ? <small>Captain: {teamStats.captain}</small> : null}
                    </button>
                  )
                })}
              </div>
              <div className="lobby-footer">
                <span>{currentParticipant?.team ? `You selected ${currentParticipant.team}` : 'Select one available team to continue.'}</span>
                {isHost ? (
                  <button
                    type="button"
                    className="primary-button"
                    disabled={!currentParticipant?.team}
                    onClick={handleStart}
                  >
                    Start Auction
                  </button>
                ) : <span className="host-waiting">The host will start when everyone has chosen.</span>}
              </div>
              {isHost ? <div className="host-room-code"><span>Share this room code</span><strong>{activeRoom.code}</strong><button type="button" className="ghost-button" onClick={handleCopyRoomCode}>Copy code</button></div> : null}
            </section>
            </>
          ) : (
            <>
              {renderJoinRequests()}
              {activeRoom.status !== 'completed' && !currentParticipant?.team ? (
                <section className="panel late-join-team-panel">
                  <div className="panel-header"><h3>Choose a team to join this auction</h3><span>{activeRoom.status}</span></div>
                  <p className="lobby-description">This auction is already underway. Choosing an available team joins the current player and timer without restarting the round.</p>
                  <div className="team-selection-grid">
                    {(activeRoom.teamSlots || TEAM_SLOTS).map((team, index) => {
                      const owner = activeRoom.participants.find((participant) => participant.team === team)
                      const teamStats = activeRoom.teamStats.find((item) => item.name === team)
                      return (
                        <button type="button" key={team} className={`team-choice${owner ? ' unavailable' : ''}`} disabled={Boolean(owner)} onClick={() => handleSelectTeam(team)}>
                          <span className="team-choice-number">{String(index + 1).padStart(2, '0')}</span>
                          {TEAM_LOGOS[team] ? <img className="team-choice-logo" src={TEAM_LOGOS[team]} alt={`${team} logo`} /> : <b className="team-choice-logo team-logo-fallback" aria-hidden="true">{teamMark(team)}</b>}
                          <strong>{team}</strong>
                          <small>{owner ? `Selected by ${owner.name}${owner.connected ? '' : ' · disconnected'}` : `Available · ${teamStats?.players.length || 0} players · ${teamStats?.remaining ?? activeRoom.startingPurse} Cr left`}</small>
                          <small>Captain: {teamStats?.captain || 'TBC'}</small>
                        </button>
                      )
                    })}
                  </div>
                </section>
              ) : null}
              {activeRoom.status === 'completed' ? (
                <section className="panel completed-room-banner">
                  <div className="eyebrow alt">PSL AUCTION ARENA · AUCTION TO VICTORY</div><h2>Squad Strength Rankings</h2><p>Local squad analysis · Role coverage, balance and auction value</p>
                  <div className="workflow-steps"><span>1 Auction Completed</span><span>2 Local squad analysis</span><span>3 Strongest squad ranked #1</span><span>4 Review every team</span></div>
                  {activeRoom.finalResult ? <>
                    {activeRoom.finalResult.aiStatus === 'completed' ? (
                      <div className="champion-banner"><span>🏆</span><div><strong>TOP SQUAD · RANK #1</strong><h2>{squadRankings[0]?.team}</h2><p>Squad strength: {squadRankings[0]?.aiScore}/100</p></div></div>
                    ) : (
                      <div className={`toast ${activeRoom.finalResult.aiStatus === 'error' ? 'danger' : 'info'}`} role="status">
                        {activeRoom.finalResult.aiStatus === 'pending'
                          ? 'Local engine is comparing the participating squads. Rankings will appear here shortly.'
                          : activeRoom.finalResult.aiStatus === 'error'
                            ? 'The local ranking could not be saved. Recalculate the squad rankings to try again.'
                            : 'Local squad analysis has not run yet.'}
                      </div>
                    )}
                    {activeRoom.finalResult.aiStatus === 'completed' && squadRankings[0]?.aiAnalysis ? <div className="squad-highlights">
                      {[["Strongest batting", "batting"], ["Strongest bowling", "bowling"], ["Best balanced squad", "balance"], ["Best auction value", "auctionValue"], ["Most complete", "squadDepth"]].map(([label, key]) => {
                        const sorted = squadRankings;
                        const pick = key === 'balance'
                          ? [...sorted].sort((a, b) => b.aiAnalysis.balance - a.aiAnalysis.balance || b.aiScore - a.aiScore)[0]
                          : [...sorted].sort((a, b) => b.aiAnalysis[key] - a.aiAnalysis[key])[0];
                        return <div key={key}><small>{label}</small><strong>{pick?.team || '—'}</strong></div>;
                      })}
                    </div> : null}
                    <div className="points-rules"><strong>PLAYER POINTS</strong><span>2 Crore → 50 points</span><span>1 Crore → 40 points</span><span>50 Lakh → 30 points</span><span>20 Lakh → 20 points</span></div>
                    <div className="results-team-grid">{squadRankings.map((standing) => <article className={`result-team-card ${standing.aiRank === 1 ? 'rank-first' : ''}`} key={standing.team}>
                      <div className="result-team-heading">{TEAM_LOGOS[standing.team] ? <img src={TEAM_LOGOS[standing.team]} alt="" /> : null}<div><strong><span className={`rank-badge rank-${standing.aiRank <= 3 ? standing.aiRank : 'other'}`}>#{standing.aiRank || '—'}</span> {standing.team}</strong><small>Owned by {standing.owner}</small></div><b>{standing.aiScore !== undefined ? `${standing.aiScore}/100` : `${standing.points} pts`}</b></div>
                      <div className="result-team-counts">Local: {standing.localCount} · Overseas: {standing.overseasCount}/{standing.overseasLimit} · Squad {standing.players.length}/{activeRoom.squadLimit}</div>
                      {standing.aiRationale ? <p className="ai-ranking-reason">{standing.aiRationale}</p> : null}
                      {standing.aiAnalysis ? <div className="squad-score-bars">{[["Batting", "batting"], ["Bowling", "bowling"], ["All-rounders", "allRounders"], ["Overseas balance", "overseasBalance"], ["Squad depth", "squadDepth"], ["Wicketkeeper", "wicketkeeper"], ["Auction value", "auctionValue"]].map(([label, key]) => <div className="squad-score-row" key={key}><span>{label}</span><div><i style={{ width: `${standing.aiAnalysis[key]}%` }} /></div><b>{standing.aiAnalysis[key]}</b></div>)}</div> : null}
                      {standing.aiAnalysis ? <div className="squad-strength-tags"><span>Strength: {standing.aiAnalysis.biggestStrength}</span><span>Weakness: {standing.aiAnalysis.biggestWeakness}</span><span>Balance: {standing.aiAnalysis.balance}/100</span><span>Potential: {standing.aiAnalysis.potential}</span><span>Confidence: {standing.aiAnalysis.confidence}</span><span>Overseas rules: {standing.aiAnalysis.overseasCompliance}</span>{standing.aiAnalysis.bestPlayer ? <span>Best rated player: {standing.aiAnalysis.bestPlayer}</span> : null}</div> : null}
                      <details className="squad-analysis-details"><summary>Detailed team analysis</summary><p>{standing.aiRationale}</p>{standing.aiAnalysis?.dataNotes ? <p>{standing.aiAnalysis.dataNotes}</p> : null}{standing.aiAnalysis?.auctionValueDetails?.bestValuePick ? <p>Best value proxy: {standing.aiAnalysis.auctionValueDetails.bestValuePick.name} at {standing.aiAnalysis.auctionValueDetails.bestValuePick.cost} Cr ({standing.aiAnalysis.auctionValueDetails.bestValuePick.pointsPerCrore} price-tier points per crore).</p> : null}{standing.aiAnalysis?.auctionValueDetails?.highestAcquisition ? <p>Highest acquisition: {standing.aiAnalysis.auctionValueDetails.highestAcquisition.name} at {standing.aiAnalysis.auctionValueDetails.highestAcquisition.cost} Cr.</p> : null}{standing.aiAnalysis?.auctionValueDetails?.pricePremiums?.length ? <p>Acquisitions at least 1.5× base price: {standing.aiAnalysis.auctionValueDetails.pricePremiums.map((player) => player.name).join(', ')}.</p> : null}</details>
                      <div className="result-player-list">{standing.players.map((player) => <div key={`${standing.team}-${player.id}`}><PlayerAvatar player={player} /><span>{player.name}<small>{basePriceLabel(player)} base price</small></span><b>{playerPoints(player)} pts</b></div>)}</div>
                    </article>)}</div>
                  </> : <div className="toast danger">{activeRoom.completionError || 'Final result validation is unavailable.'}</div>}
                  <div className="panel-header"><h3>Completed auction sales</h3><span>{activeRoom.auctionQueue.length} players</span></div>
                  <div className="completed-results-list">
                    {activeRoom.auctionQueue.map((player) => (
                      <div className="queue-player-row" key={`${player.id}-${player.order}`}>
                        <span className="queue-player-number">{String(player.order).padStart(2, '0')}</span>
                        <div className="queue-player-copy"><strong>{player.name}</strong><small>{player.category} · {player.nationality}</small></div>
                        <b>{player.soldTo ? `Sold to ${player.soldTo} · ${player.soldPrice} Cr` : player.status === 'unsold' || player.sold ? 'Unsold' : 'Not auctioned'}</b>
                      </div>
                    ))}
                  </div>
                  <div className="post-auction-feature-shortcuts">
                    <div><strong>Plan your next move</strong><span>Use your final squads for recommendations and lineup planning.</span></div>
                    <button type="button" className="secondary-button" onClick={() => setRoute('assistant')}>Ask Auction Assistant</button>
                    <button type="button" className="primary-button" onClick={() => setRoute('playing-xi')}>Build Playing XI</button>
                  </div>
                </section>
              ) : null}
              {isHost && ['auction in progress', 'paused'].includes(activeRoom.status) ? <button type="button" className="primary-button full-width" onClick={() => socketRef.current?.emit('end-auction', { roomCode: activeRoom.code, server: activeRoom.server })}>Finish Auction &amp; Predict Squad Strength</button> : null}
              {isHost && activeRoom.status === 'completed' && activeRoom.finalResult && !['pending', 'completed'].includes(activeRoom.finalResult.aiStatus) ? <button type="button" className="primary-button full-width" onClick={() => socketRef.current?.emit('end-auction', { roomCode: activeRoom.code, server: activeRoom.server })}>Recalculate Squad Rankings</button> : null}
              <nav className="auction-mobile-tabs" aria-label="Auction panels">
                <button type="button" className={mobileAuctionTab === 'bid' ? 'active' : ''} onClick={() => setMobileAuctionTab('bid')}>Live Bid</button>
                <button type="button" className={mobileAuctionTab === 'squad' ? 'active' : ''} onClick={() => setMobileAuctionTab('squad')}>My Squad</button>
                <button type="button" className={mobileAuctionTab === 'queue' ? 'active' : ''} onClick={() => setMobileAuctionTab('queue')}>Queue & Teams</button>
              </nav>

              <section className="auction-command-center">
                <aside className={`auction-left auction-tab-panel${mobileAuctionTab === 'squad' ? ' mobile-active' : ''}`}>
                  <article className="panel my-team-panel">
                    <div className="panel-header">
                      <h3>My Team</h3>
                      <span>{myTeam ? 'YOUR FRANCHISE' : 'TEAM NOT SELECTED'}</span>
                    </div>
                    {myTeam ? (
                      <>
                        <div className="my-team-identity">
                          <div className="team-emblem">{myTeam.name.split(' ').map((part) => part[0]).join('').slice(0, 3)}</div>
                          <div><strong>{myTeam.name}</strong><small>{currentParticipant?.name}{currentParticipant?.isHost ? ' · Host' : ''}</small></div>
                        </div>
                        <div className="purse-highlight">
                          <small>Remaining Purse</small>
                          <strong>{myTeam.remaining}<span> Cr</span></strong>
                          <div className="purse-bar"><i style={{ width: `${myTeam.budget ? (myTeam.remaining / myTeam.budget) * 100 : 0}%` }} /></div>
                        </div>
                        <div className="team-stat-grid">
                          <div><small>Total Budget</small><strong>{myTeam.budget} Cr</strong></div>
                          <div><small>Spent</small><strong>{myTeam.spent} Cr</strong></div>
                          <div><small>Players</small><strong>{myTeam.players.length}</strong></div>
                          <div><small>Squad limit</small><strong>{activeRoom.squadLimit || 20}</strong></div>
                          <div><small>Overseas</small><strong>{myTeam.players.filter(isOverseasPlayer).length}/{activeRoom.overseasLimit || (activeRoom.squadLimit === 5 ? 2 : 4)}</strong></div>
                          <div><small>Local</small><strong>{myTeam.players.filter((player) => !isOverseasPlayer(player)).length}</strong></div>
                        </div>
                        <div className="squad-section-heading"><strong>Signed Players</strong><span>{myTeam.players.length} / {activeRoom.squadLimit || 20}</span></div>
                        <div className="squad-player-list">
                          {myTeam.players.length ? myTeam.players.map((player) => (
                            <div className="squad-player-row" key={`${player.id}-${player.order}`}>
                              <PlayerAvatar player={player} />
                              <div className="squad-player-copy"><strong>{player.name}</strong><small>{player.role} · {player.nationality}</small></div>
                              <b>{player.price} Cr</b>
                            </div>
                          )) : <div className="squad-empty">Your squad is waiting for its first signing.</div>}
                        </div>
                      </>
                    ) : <div className="squad-empty">No team selected for this participant.</div>}
                  </article>

                  <article className="panel participant-panel">
                    <div className="panel-header"><h3>Room Participants</h3><span>{activeRoom.participants.length}</span></div>
                    <div className="participant-list">
                      {activeRoom.participants.map((participant) => (
                        <div className="participant-item" key={participant.profileId}>
                          <div><strong>{participant.name}</strong><small>{participant.isHost ? 'Host' : 'Participant'} · {participant.connected ? 'Connected' : 'Disconnected'}</small></div>
                          <span className="participant-team">{participant.team || 'No team'}</span>
                        </div>
                      ))}
                    </div>
                  </article>
                </aside>

                <main className={`auction-center auction-tab-panel${mobileAuctionTab === 'bid' ? ' mobile-active' : ''}`}>
                  <article className="panel current-player-card">
                    <div className="current-player-top">
                      <span className={`status-badge ${activeRoom.status.toLowerCase().replace(/\s+/g, '-')}`}>{activeRoom.status}</span>
                      <span className={`countdown-pill${activeRoom.timerExpired ? ' expired' : ''}`}>
                        {activeRoom.status === 'paused' ? 'PAUSED' : activeRoom.timerExpired ? 'TIME' : `${activeRoom.timer ?? activeRoom.auctionTimer}s`}
                      </span>
                      <span className="player-order">{activeRoom.currentPlayer ? `PLAYER ${activeRoom.currentPlayer.order} / ${auctionQueue.length}` : 'QUEUE COMPLETE'}</span>
                    </div>
                    {activeRoom.currentPlayer ? (
                      <div className="featured-player">
                        <div className="featured-player-image">
                          {activeRoom.currentPlayer.image || PLAYER_PORTRAITS[activeRoom.currentPlayer.name]
                            ? <img src={activeRoom.currentPlayer.image || PLAYER_PORTRAITS[activeRoom.currentPlayer.name]} alt={activeRoom.currentPlayer.name} />
                            : <span>{playerInitials(activeRoom.currentPlayer.name)}</span>}
                          <span className="featured-category">{activeRoom.currentPlayer.category}</span>
                        </div>
                        <div className="featured-player-details">
                          <span className="eyebrow alt">CURRENT PLAYER</span>
                          <h1 className={activeRoom.lastResult ? `sale-announced ${activeRoom.lastResult.type}` : ''} aria-live="polite">
                            {activeRoom.lastResult
                              ? activeRoom.lastResult.type === 'sold'
                                ? `${activeRoom.lastResult.player} Sold To ${activeRoom.lastResult.team}`
                                : `${activeRoom.lastResult.player} went Unsold \u{1F622}`
                              : activeRoom.currentPlayer.name}
                          </h1>
                          {activeRoom.lastResult?.type === 'sold' ? (
                            <div className="sale-team-identity">{TEAM_LOGOS[activeRoom.lastResult.team] ? <img src={TEAM_LOGOS[activeRoom.lastResult.team]} alt={`${activeRoom.lastResult.team} logo`} /> : <b aria-hidden="true">{teamMark(activeRoom.lastResult.team)}</b>}<span>{activeRoom.lastResult.team}</span></div>
                          ) : null}
                          <div className="player-meta">
                            <span>{activeRoom.currentPlayer.nationality}</span>
                            <span>{activeRoom.currentPlayer.role}</span>
                            <span>{activeRoom.currentPlayer.category}</span>
                          </div>
                          <div className={`virtual-hammer${activeRoom.lastResult ? ` striking ${activeRoom.lastResult.type}` : ''}`} key={`${activeRoom.code}-${activeRoom.currentPlayer.id}-${activeRoom.lastResult?.type || 'live'}`} aria-label={activeRoom.lastResult ? `Hammer: ${activeRoom.lastResult.type}` : 'Auction hammer ready'}>
                            <svg viewBox="0 0 84 72" role="img" aria-hidden="true"><path d="m36 43 8-8 21 21-8 8z" /><path d="M22 27 37 12l14 14-15 15z" /><path d="m15 20 15-15 23 23-15 15z" /><path d="M8 64h63v7H8z" /></svg>
                            <span>{activeRoom.lastResult?.type === 'sold' ? 'SOLD' : activeRoom.lastResult?.type === 'unsold' ? 'UNSOLD' : 'LIVE LOT'}</span>
                          </div>
                          <div className="featured-prices">
                            <div><small>Base price</small><strong>{activeRoom.currentPlayer.basePrice} <i>Cr</i></strong></div>
                            <div className="live-price"><small>Current bid</small><strong>{currentBid} <i>Cr</i></strong></div>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="queue-complete-state"><strong>Auction queue complete</strong><span>All players have been processed.</span></div>
                    )}
                  </article>

                  <article className="panel bidding-panel">
                    <div className="bid-summary">
                      <div><small>Highest bid</small><strong>{currentBid} <span>Cr</span></strong></div>
                      <div className="highest-bid-team"><small>Leading team</small><strong>{activeRoom.highestBidTeam || 'No bids yet'}</strong><span>{currentBidder?.name || 'Waiting for first bid'}</span></div>
                      <div className="suggested-bid"><small>Next valid bid</small><strong>{nextValidBid} Cr</strong></div>
                    </div>
                    <div className="auction-live-announcement" role="status" aria-live="polite"><span className="live-pulse" />{liveAnnouncement}</div>
                    <div className="auction-feature-controls"><button type="button" className={`sound-toggle${soundEnabled ? ' enabled' : ''}`} onClick={() => { toggleAuctionSound().catch(() => showToast('Could not start auction audio.', 'danger')) }} aria-pressed={soundEnabled}>{soundEnabled ? 'Sound on' : 'Sound off'}</button><label className="sound-volume-label">Volume<input type="range" min="0" max="1" step="0.05" value={soundVolume} onChange={(event) => setSoundVolume(Number(event.target.value))} disabled={!soundEnabled} /></label><button type="button" className="ghost-button" onClick={() => setRoute('assistant')}>Ask Assistant</button><button type="button" className="ghost-button" onClick={() => setRoute('playing-xi')}>Playing XI</button></div>
                    {isHost ? <div className="host-room-code"><span>Room code</span><strong>{activeRoom.code}</strong><button type="button" className="ghost-button" onClick={handleCopyRoomCode}>Copy code</button></div> : null}
                    {activeRoom.lastResult ? (
                      <div className={`sale-result ${activeRoom.lastResult.type}`}>
                        {activeRoom.lastResult.type === 'sold' ? <>{TEAM_LOGOS[activeRoom.lastResult.team] ? <img className="sale-result-logo" src={TEAM_LOGOS[activeRoom.lastResult.team]} alt={`${activeRoom.lastResult.team} logo`} /> : <b className="sale-result-mark" aria-hidden="true">{teamMark(activeRoom.lastResult.team)}</b>}<span className="sale-result-copy">{activeRoom.lastResult.player} sold to {activeRoom.lastResult.team} for {activeRoom.lastResult.price} Cr</span></> : `${activeRoom.lastResult.player} went unsold`}
                        <span>Next player in {activeRoom.resultCountdown ?? 3}s</span>
                      </div>
                    ) : null}
                    <div className="bid-entry-row">
                      <label className="bid-amount-input">
                        <span>Your bid (Cr)</span>
                        <input type="number" min={nextValidBid} step={activeRoom.bidIncrement} value={manualBid} onChange={(event) => setManualBid(Number(event.target.value))} />
                      </label>
                      <button type="button" className="primary-button place-bid-button" disabled={Boolean(biddingDisabledReason) || activeRoom.timerExpired} title={biddingDisabledReason || (activeRoom.timerExpired ? 'The bidding timer has expired.' : '')} onClick={handlePlaceBid}>Place Bid</button>
                    </div>
                    {biddingDisabledReason || activeRoom.timerExpired ? <p className="bid-hint">{activeRoom.lastResult ? 'The next player will be called automatically.' : activeRoom.timerExpired ? 'The bid window has expired. Finalizing the player…' : biddingDisabledReason}</p> : <p className="bid-hint">10-second bid window · Bids increase by {activeRoom.bidIncrement} Cr. Your team has {myTeam?.remaining ?? 0} Cr remaining.</p>}

                  </article>

                  <article className="panel bid-history-panel">
                    <div className="panel-header"><h3>Recent Bids</h3><span>{activeRoom.bidHistory?.length || 0}</span></div>
                    <div className="bid-history-list">
                      {(activeRoom.bidHistory || []).length ? activeRoom.bidHistory.slice(0, 6).map((bid, index) => (
                        <div className={`bid-history-row${index === 0 ? ' leading' : ''}`} key={`${bid.at}-${index}`}>
                          <span className="history-rank">{String(index + 1).padStart(2, '0')}</span>
                          <div><strong>{bid.team || bid.name}</strong><small>{bid.name} · {new Date(bid.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</small></div>
                          <b>{bid.amount} Cr</b>
                        </div>
                      )) : <div className="squad-empty">No bids on this player yet.</div>}
                    </div>
                    {activeRoom.activity?.length ? (
                      <div className="activity-strip"><span>LIVE ACTIVITY</span>{activeRoom.activity[0].type === 'sold' ? (TEAM_LOGOS[activeRoom.activity[0].team] ? <img className="activity-team-logo" src={TEAM_LOGOS[activeRoom.activity[0].team]} alt={`${activeRoom.activity[0].team} logo`} /> : <b className="activity-team-mark" aria-hidden="true">{teamMark(activeRoom.activity[0].team)}</b>) : null}{activeRoom.activity[0].message}</div>
                    ) : null}
                  </article>
                </main>

                <aside className={`auction-right auction-tab-panel${mobileAuctionTab === 'queue' ? ' mobile-active' : ''}`}>
                  <article className="panel queue-panel">
                    <div className="panel-header"><h3>Up Next</h3><button type="button" className="text-button" onClick={() => setShowFullQueue(true)}>Full Queue</button></div>
                    <div className="queue-list">
                      {(activeRoom.upNext || []).length ? activeRoom.upNext.slice(0, 5).map((player, index) => (
                        <div className={`queue-player-row${index === 0 ? ' next-player' : ''}`} key={`${player.id}-${player.order}`}>
                          <span className="queue-player-number">{index === 0 ? 'NEXT' : String(index + 1).padStart(2, '0')}</span>
                          <div className="queue-player-copy"><strong>{player.name}</strong><small>{player.nationality} · {player.role}</small></div>
                          <b>{player.basePrice} Cr</b>
                        </div>
                      )) : <div className="squad-empty">No upcoming players in the queue.</div>}
                    </div>
                  </article>

                  <article className="panel team-budget-panel">
                    <div className="panel-header"><h3>Team Budgets</h3><span>{activeRoom.teamStats?.length || 0} teams</span></div>
                    <div className="budget-team-list">
                      {(activeRoom.teamStats || []).map((team, index) => {
                        const isMyTeam = team.name === currentParticipant?.team
                        const isLeading = team.name === activeRoom.highestBidTeam
                        const spentPercent = team.budget ? Math.min(100, (team.spent / team.budget) * 100) : 0
                        return (
                          <div className={`budget-team-row${isMyTeam ? ' my-budget-team' : ''}${isLeading ? ' leading-budget-team' : ''}`} key={team.name}>
                            <span className="budget-team-badge">{String(index + 1).padStart(2, '0')}</span>
                            <div className="budget-team-main">
                              <div><strong>{team.name}</strong><small>{team.players.length} players {isLeading ? '· LEADING BID' : ''}</small></div>
                              <strong className="budget-remaining">{team.remaining} <small>Cr</small></strong>
                              <div className="budget-progress"><i style={{ width: `${spentPercent}%` }} /></div>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </article>

                  <article className="panel all-squads-panel">
                    <div className="panel-header"><h3>All Team Squads</h3><span>{allTeams.length} teams</span></div>
                    {selectedSquad ? (
                      <>
                        <label className="all-squads-label" htmlFor="all-squads-team">Choose a team</label>
                        <select
                          id="all-squads-team"
                          className="all-squads-select"
                          value={selectedSquad.name}
                          onChange={(event) => setSelectedSquadTeam(event.target.value)}
                        >
                          {allTeams.map((team) => <option key={team.name} value={team.name}>{team.name}</option>)}
                        </select>
                        <div className="all-squads-budget">
                          {selectedSquad.players.length} / {activeRoom.squadLimit} players · {selectedSquad.spent} Cr spent · {selectedSquad.remaining} Cr remaining
                        </div>
                        <div className="squad-role-list">
                          {SQUAD_ROLES.map((role) => {
                            const players = selectedSquad.players.filter((player) => matchesSquadRole(player.role, role.key))
                            return (
                              <details className="squad-role-dropdown" key={role.key}>
                                <summary>{role.label}<span>{players.length}</span></summary>
                                {players.length ? (
                                  <div className="squad-player-list">
                                    {players.map((player) => (
                                      <div className="squad-player-row" key={`${selectedSquad.name}-${player.id}-${player.order}`}>
                                        <PlayerAvatar player={player} />
                                        <div className="squad-player-copy"><strong>{player.name}</strong><small>{player.nationality}</small></div>
                                        <b>{player.price} Cr</b>
                                      </div>
                                    ))}
                                  </div>
                                ) : <div className="squad-empty">No {role.label.toLowerCase()} signed yet.</div>}
                              </details>
                            )
                          })}
                        </div>
                      </>
                    ) : <div className="squad-empty">Team squads will appear here when the room is ready.</div>}
                  </article>

                  <article className="panel activity-panel">
                    <div className="panel-header"><h3>Live Activity</h3><span>RECENT</span></div>
                    <div className="activity-list">
                      {(activeRoom.activity || []).slice(0, 5).map((activity, index) => (
                        <div className="activity-row" key={`${activity.at}-${index}`}>
                          <i className={`activity-dot ${activity.type}`} />
                          <div className="activity-content">{activity.type === 'sold' ? (TEAM_LOGOS[activity.team] ? <img className="activity-team-logo" src={TEAM_LOGOS[activity.team]} alt={`${activity.team} logo`} /> : <b className="activity-team-mark" aria-hidden="true">{teamMark(activity.team)}</b>) : null}<div><strong>{activity.message}</strong><small>{new Date(activity.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</small></div></div>
                        </div>
                      ))}
                      {!activeRoom.activity?.length ? <div className="squad-empty">Auction updates will appear here.</div> : null}
                    </div>
                  </article>
                </aside>
              </section>
            </>
          )}

          {showFullQueue ? (
            <div className="queue-modal-backdrop" role="presentation" onClick={() => setShowFullQueue(false)}>
              <section className="queue-modal panel" role="dialog" aria-modal="true" aria-labelledby="full-queue-title" onClick={(event) => event.stopPropagation()}>
                <div className="panel-header"><h3 id="full-queue-title">Remaining Auction Queue</h3><button type="button" className="ghost-button" onClick={() => setShowFullQueue(false)}>Close</button></div>
                <input className="queue-search" type="search" placeholder="Search players, role, country…" value={queueSearch} onChange={(event) => setQueueSearch(event.target.value)} />
                <div className="full-queue-list">
                  {filteredQueue.map((player, index) => (
                    <div className="queue-player-row" key={`${player.id}-${player.order}`}>
                      <span className="queue-player-number">{String(index + 1).padStart(2, '0')}</span>
                      <div className="queue-player-copy"><strong>{player.name}</strong><small>{player.nationality} · {player.role} · {player.category}</small></div>
                      <b>{player.basePrice} Cr</b>
                    </div>
                  ))}
                  {!filteredQueue.length ? <div className="squad-empty">No players match that search.</div> : null}
                </div>
              </section>
            </div>
          ) : null}

          {statusMessage ? <div className={`toast ${statusTone}`}>{statusMessage}</div> : null}
        </div>
      ) : null}
    </div>
  )
}

export default App
