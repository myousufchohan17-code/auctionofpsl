import { useEffect, useMemo, useRef, useState } from 'react'
import { io } from 'socket.io-client'
import heroImage from './assets/hero.png'
import pslLogo from './assets/psl.png'
import karachiKingsLogo from './assets/kk.png'
import lahoreQalandarsLogo from './assets/lq.png'
import islamabadUnitedLogo from './assets/isl.png'
import peshawarZalmiLogo from './assets/pz.png'
import quettaGladiatorsLogo from './assets/qg.png'
import multanSultansLogo from './assets/ms.png'
import hyderabadKingsmenLogo from './assets/hk.png'
import rawalpindiPindizLogo from './assets/pindi.png'
import './App.css'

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
const SOCKET_URL = import.meta.env.VITE_SOCKET_URL
  || window.location.origin
const PUBLIC_APP_URL = import.meta.env.VITE_PUBLIC_APP_URL || ''

const isValidEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)

function App() {
  const socketRef = useRef(null)
  const autoJoinAttempted = useRef(false)
  const approvalJoinAttempted = useRef(false)
  const connectionTimeoutRef = useRef(null)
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
  const [auctionName, setAuctionName] = useState('PSL 11 Auction Arena')
  const [auctionFormat, setAuctionFormat] = useState('full')
  const [maxParticipants, setMaxParticipants] = useState(8)
  const [teamCount, setTeamCount] = useState(8)
  const [bidIncrement, setBidIncrement] = useState(1)
  const [activeRoom, setActiveRoom] = useState(null)
  const [roomsByServer, setRoomsByServer] = useState({ server1: [], server2: [] })
  const [statusMessage, setStatusMessage] = useState('')
  const [statusTone, setStatusTone] = useState('info')
  const [manualBid, setManualBid] = useState(0)
  const [connectionStatus, setConnectionStatus] = useState('connecting')
  const [mobileAuctionTab, setMobileAuctionTab] = useState('bid')
  const [showFullQueue, setShowFullQueue] = useState(false)
  const [queueSearch, setQueueSearch] = useState('')
  const [selectedSquadTeam, setSelectedSquadTeam] = useState('')

  useEffect(() => {
    const socket = io(SOCKET_URL, { path: '/api/socket.io', addTrailingSlash: false })
    socketRef.current = socket

    socket.on('connect', () => {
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
      const server = params.get('server') || '1'
      const room = params.get('room')
      if (room && savedProfile?.name) {
        autoJoinAttempted.current = true
        setSelectedServer(server)
        socket.emit('preview-room', { server, roomCode: room, userName: savedProfile.name, profileId })
      }
    })

    const markReconnecting = () => {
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
      setActiveRoom(room)
      setRoomPreview(null)
      setPendingJoinRequest(null)
      setHostJoinRequests([])
      setRoute('auction')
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
      setStatusMessage('Join request sent. You will enter the room after the host approves it.')
    })

    socket.on('room:join-request:declined', ({ message }) => {
      setPendingJoinRequest(null)
      setRoomPreview((preview) => preview ? { ...preview, pendingRequest: null } : preview)
      setStatusTone('danger')
      setStatusMessage(message)
    })

    socket.on('room:join-requests', ({ requests }) => setHostJoinRequests(requests || []))

    socket.on('room:error', ({ message }) => {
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
    if (!activeRoom?.code || !socketRef.current?.connected) return undefined
    const refreshRoom = () => socketRef.current?.emit('request-room-state', {
      server: activeRoom.server,
      roomCode: activeRoom.code,
      profileId,
    })
    refreshRoom()
    const timer = window.setInterval(refreshRoom, 1500)
    return () => window.clearInterval(timer)
  }, [activeRoom?.server, activeRoom?.code, profileId])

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
    const refreshRooms = async () => {
      try {
        const response = await fetch('/api/rooms', { cache: 'no-store' })
        if (response.ok) setRoomsByServer(await response.json())
      } catch {
        // The socket connection reports the current connection state separately.
      }
    }
    refreshRooms()
    const timer = window.setInterval(refreshRooms, 5000)
    return () => window.clearInterval(timer)
  }, [])

  const currentBid = activeRoom?.currentBid || activeRoom?.currentPlayer?.basePrice || 0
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
          : myTeam && nextValidBid > myTeam.remaining
            ? `${myTeam.name} cannot afford the next bid.`
            : ''
  const roomsForServer = useMemo(
    () => (selectedServer === '2' ? roomsByServer.server2 : roomsByServer.server1),
    [roomsByServer, selectedServer],
  )

  const showToast = (message, tone = 'info') => {
    setStatusTone(tone)
    setStatusMessage(message)
  }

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
      showToast('Signed in. Review the room and request to join with an available team.', 'info')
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
    socketRef.current.emit('create-room', {
      server: selectedServer,
      auctionName,
      maxParticipants,
      teams: teamCount,
      auctionFormat,
      bidIncrement,
      privateRoom: true,
      isAutoPick: false,
      playerPool: [],
      clientBaseUrl: PUBLIC_APP_URL || window.location.origin,
    })
    showToast('Room created. Share the invite link with the squad.', 'success')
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
    setProfile(DEFAULT_PROFILE)
    setRoute('signin')
    setActiveRoom(null)
  }

  return (
    <div className="app-shell">
      {route === 'signin' ? (
        <div className="auth-screen">
          <div className="auth-card">
            <div className="eyebrow">PSL 11 AUCTION ARENA</div>
            <h1>Your Team. Your Strategy. Your Auction.</h1>
            <p className="auth-subtext">Guest profile access only. No password or phone number needed.</p>

            <form onSubmit={handleSignIn} className="auth-form">
              <label>
                Your Name
                <input
                  type="text"
                  value={profile.name}
                  onChange={(event) => setProfile((previous) => ({ ...previous, name: event.target.value }))}
                  placeholder="Enter your full name"
                />
              </label>

              <label>
                Your Email Address
                <input
                  type="email"
                  value={profile.email}
                  onChange={(event) => setProfile((previous) => ({ ...previous, email: event.target.value }))}
                  placeholder="name@example.com"
                />
              </label>

              <button type="submit" className="primary-button large-button">Continue / Sign In</button>
            </form>

            {statusMessage ? <div className={`toast ${statusTone}`}>{statusMessage}</div> : null}
          </div>
        </div>
      ) : null}

      {route === 'dashboard' ? (
        <div className="dashboard-screen">
          <header className="topbar">
            <div className="dashboard-title">
              <img src={pslLogo} alt="PSL Auction Arena" />
              <div><div className="eyebrow">PSL 11 AUCTION ARENA</div><h2>Dashboard</h2></div>
            </div>
            <nav className="dashboard-nav" aria-label="Dashboard sections">
              <a className="active" href="#home">⌂ <span>Home</span></a>
              <a href="#auction-rooms">◉ <span>Auction Rooms</span></a>
              <a href="#squad-preview">♜ <span>Teams</span></a>
              <a href="#dashboard-rules">≡ <span>Rules</span></a>
            </nav>
            <div className="topbar-actions">
              <span className={`dashboard-connection ${connectionStatus}`}><i />{connectionStatus === 'connected' ? 'Servers online' : connectionStatus === 'disconnected' ? 'Offline' : 'Connecting'}</span>
              <div className="profile-pill">{profile.name}</div>
              <button type="button" className="ghost-button" onClick={signOut}>Sign Out</button>
            </div>
          </header>

          <section className="welcome-panel dashboard-hero" id="home" style={{ '--hero-image': `url("${heroImage}")` }}>
            <div className="welcome-copy">
              <div className="eyebrow alt">Welcome to PSL Auction Arena</div>
              <h1>{profile.name}</h1>
              <p>Build your dream team in the PSL Auction. Join the action, place bids, and create your champion squad.</p>
              <div className="hero-stats">
                <span><strong>{roomPreview?.teamSlots?.length ?? TEAM_SLOTS.length}</strong> Teams</span>
                <span><strong>{roomPreview ? `${roomPreview.participantCount}/${roomPreview.maxParticipants}` : roomsForServer.length}</strong> {roomPreview ? 'Participants' : 'Rooms on server'}</span>
                <span><i className={roomsForServer.some((room) => room.status === 'auction in progress') ? 'is-live' : ''} />{roomsForServer.some((room) => room.status === 'auction in progress') ? 'Live auction' : 'Ready to play'}</span>
              </div>
            </div>
            <div className="hero-bottom-row">
              <div className="hero-team-logos" aria-label="PSL teams">
                {TEAM_SLOTS.map((team) => <div className="hero-team-logo" key={team} title={team}>{TEAM_LOGOS[team] ? <img src={TEAM_LOGOS[team]} alt={team} /> : <b aria-label={team}>{teamMark(team)}</b>}</div>)}
              </div>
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
                    <p className="join-request-pending">Request pending for {pendingJoinRequest.team}. You will enter after the host approves.</p>
                  ) : (
                    <button type="button" className="primary-button full-width" disabled={!previewTeam} onClick={handleRequestRoomJoin}>Request to Join Auction</button>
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
                  {AUCTION_FORMATS[auctionFormat].players === 'All' ? 'One continuous player list' : `${AUCTION_FORMATS[auctionFormat].players} players`} · {AUCTION_FORMATS[auctionFormat].purse} Cr per team · 10-second bids
                </small>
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
                <h3>Auction Rooms</h3>
                <span>{roomsForServer.length} on Server {selectedServer}</span>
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

            <div className="panel recent-rooms-panel">
              <div className="panel-header">
                <h3>Rooms on this server</h3>
                <span>Live room list</span>
              </div>
              <div className="list-stack">{roomsForServer.slice(0, 4).map((room) => <div key={room.code} className="list-row"><div><strong>{room.name}</strong><small>Room {room.code} · {room.participants}/{room.maxParticipants} participants</small></div><span className={`status-badge ${room.status.toLowerCase().replace(/\s+/g, '-')}`}>{room.status}</span></div>)}{!roomsForServer.length ? <div className="empty-state dashboard-empty">Rooms you can join will appear here.</div> : null}</div>
            </div>

            <div className="panel squad-preview-panel" id="squad-preview">
              <div className="panel-header">
                <h3>Squad Preview</h3>
                <span>{roomPreview ? 'Room data' : 'Join a room to view'}</span>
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
                  <div className="eyebrow alt">Auction completed</div><h2>Final results</h2><p>This invitation is read-only. Review completed sales, unsold players, team squads, and final purses below.</p>
                  <div className="completed-results-list">
                    {activeRoom.auctionQueue.map((player) => (
                      <div className="queue-player-row" key={`${player.id}-${player.order}`}>
                        <span className="queue-player-number">{String(player.order).padStart(2, '0')}</span>
                        <div className="queue-player-copy"><strong>{player.name}</strong><small>{player.category} · {player.nationality}</small></div>
                        <b>{player.soldTo ? `Sold to ${player.soldTo} · ${player.soldPrice} Cr` : player.status === 'unsold' || player.sold ? 'Unsold' : 'Not auctioned'}</b>
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}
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
                        </div>
                        <div className="squad-section-heading"><strong>Signed Players</strong><span>{myTeam.players.length} / {activeRoom.squadLimit || 20}</span></div>
                        <div className="squad-player-list">
                          {myTeam.players.length ? myTeam.players.map((player) => (
                            <div className="squad-player-row" key={`${player.id}-${player.order}`}>
                              <span className="player-initials">{player.name.split(' ').map((part) => part[0]).slice(0, 2).join('')}</span>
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
                          {activeRoom.currentPlayer.image
                            ? <img src={activeRoom.currentPlayer.image} alt={activeRoom.currentPlayer.name} />
                            : <span>{activeRoom.currentPlayer.name.split(' ').map((part) => part[0]).slice(0, 2).join('')}</span>}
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
                                        <span className="player-initials">{player.name.split(' ').map((part) => part[0]).slice(0, 2).join('')}</span>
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
