const { useState, useEffect, useMemo, useRef } = React;

// ============================================================================
// STORAGE KEYS & INITIAL DEFAULTS
// ============================================================================
const LS_SESSIONS_KEY = "qm_queue_sessions_v1";
const LS_ACTIVE_ID_KEY = "qm_queue_active_id_v1";
const LS_ROSTER_KEY = "qm_queue_club_roster_v1";

const DEFAULT_ROSTER = [
  { id: "r_1", nickname: "Lem", rating: "Upper Intermediate" },
  { id: "r_2", nickname: "Val", rating: "Advanced" },
  { id: "r_3", nickname: "Ace", rating: "Advanced" },
  { id: "r_4", nickname: "Myker", rating: "Intermediate" },
  { id: "r_5", nickname: "Shayne", rating: "Beginner" },
  { id: "r_6", nickname: "Rhaizza", rating: "Low Intermediate" },
  { id: "r_7", nickname: "Leegen", rating: "Low Intermediate" },
  { id: "r_8", nickname: "Aerron", rating: "Intermediate" }
];

function createDefaultSession(name = "Badminton Session", courtCount = 2, fees = {}) {
  const id = "sess_" + Date.now();
  const courts = Array.from({ length: Math.max(1, Number(courtCount) || 2) }, (_, i) => ({
    id: `c_${i + 1}_${Date.now()}`,
    name: `Court ${i + 1}`,
    currentMatch: null
  }));
  return {
    id,
    name,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    fees: {
      courtFeeMode: fees.courtFeeMode || "one_time", // "none" | "one_time" | "per_game"
      courtFeeAmount: Number(fees.courtFeeAmount) || 0,
      qmFeeMode: fees.qmFeeMode || "none", // "none" | "one_time" | "per_game"
      qmFeeAmount: Number(fees.qmFeeAmount) || 0,
      perGameFeeAmount: Number(fees.perGameFeeAmount) || 0
    },
    courts,
    players: [],
    matchQueue: [],
    completedMatches: []
  };
}

function formatDuration(ms) {
  if (!ms || ms < 0) return "0m";
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    return `${hrs}h ${mins % 60}m`;
  }
  return `${mins}m ${secs < 10 ? "0" : ""}${secs}s`;
}

// ============================================================================
// FINANCIAL ENGINE (Itemized: Court Fee, QM Fee, Per-Game Fee, Shuttle Fee)
// ============================================================================
function computePlayerFinancials(session, player) {
  const fees = session?.fees || {};
  const completedMatches = session?.completedMatches || [];

  const playerMatches = completedMatches
    .map((m, idx) => ({ ...m, matchNumber: idx + 1 }))
    .filter(m => [...(m.teamA || []), ...(m.teamB || [])].some(mp => mp.id === player.id));

  const gamesPlayed = playerMatches.length;
  const hasPlayed = gamesPlayed > 0;

  let wins = 0;
  let losses = 0;
  let perGameTotal = 0;
  let shuttleTotal = 0;

  playerMatches.forEach(m => {
    const inTeamA = (m.teamA || []).some(mp => mp.id === player.id);
    const isWin = (inTeamA && m.winner === "A") || (!inTeamA && m.winner === "B");
    if (isWin) wins++;
    else losses++;

    const matchBase = Number(m.basePerGameFee ?? fees.perGameFeeAmount ?? 0);
    const matchShuttle = Number(m.shuttleShares?.[player.id] ?? 0);
    perGameTotal += matchBase;
    shuttleTotal += matchShuttle;
  });

  // Court Fee calculation (One-time triggers only if gamesPlayed >= 1)
  let courtTotal = 0;
  if (fees.courtFeeMode === "one_time" && hasPlayed) {
    courtTotal = Number(fees.courtFeeAmount) || 0;
  } else if (fees.courtFeeMode === "per_game") {
    courtTotal = gamesPlayed * (Number(fees.courtFeeAmount) || 0);
  }

  // QM Fee calculation (One-time triggers only if gamesPlayed >= 1)
  let qmTotal = 0;
  if (fees.qmFeeMode === "one_time" && hasPlayed) {
    qmTotal = Number(fees.qmFeeAmount) || 0;
  } else if (fees.qmFeeMode === "per_game") {
    qmTotal = gamesPlayed * (Number(fees.qmFeeAmount) || 0);
  }

  const totalDue = Math.round((courtTotal + qmTotal + perGameTotal + shuttleTotal) * 100) / 100;
  const totalPaid = Math.round((Number(player.totalPaid) || 0) * 100) / 100;
  const balance = Math.max(0, Math.round((totalDue - totalPaid) * 100) / 100);

  return {
    gamesPlayed,
    wins,
    losses,
    matches: playerMatches,
    courtTotal,
    qmTotal,
    perGameTotal,
    shuttleTotal,
    totalDue,
    totalPaid,
    balance
  };
}

// ============================================================================
// MAIN APPLICATION
// ============================================================================
function App() {
  const urlParams = new URLSearchParams(window.location.search);
  const isPublicView = urlParams.get("view") === "public";
  const publicSessionId = urlParams.get("session");

  // Live clock tick for court & wait timers
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  // Online / Offline indicator
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  // Saved Club Roster (Persistent across sessions)
  const [clubRoster, setClubRoster] = useState(() => {
    try {
      const saved = localStorage.getItem(LS_ROSTER_KEY);
      return saved ? JSON.parse(saved) : DEFAULT_ROSTER;
    } catch {
      return DEFAULT_ROSTER;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(LS_ROSTER_KEY, JSON.stringify(clubRoster));
    } catch {}
  }, [clubRoster]);

  // Sessions State (LocalStorage primary)
  const [sessions, setSessions] = useState(() => {
    try {
      const saved = localStorage.getItem(LS_SESSIONS_KEY);
      const parsed = saved ? JSON.parse(saved) : null;
      if (parsed && Object.keys(parsed).length > 0) return parsed;
    } catch {}
    const initial = createDefaultSession("Session #1", 2, {
      courtFeeMode: "one_time",
      courtFeeAmount: 30,
      qmFeeMode: "none",
      qmFeeAmount: 0,
      perGameFeeAmount: 15
    });
    return { [initial.id]: initial };
  });

  const [activeSessionId, setActiveSessionId] = useState(() => {
    if (publicSessionId) return publicSessionId;
    const savedId = localStorage.getItem(LS_ACTIVE_ID_KEY);
    if (savedId && sessions[savedId]) return savedId;
    return Object.keys(sessions)[0];
  });

  // Public QR View state (from Firebase if opened by player on another device, or local)
  const [publicRemoteSession, setPublicRemoteSession] = useState(null);

  useEffect(() => {
    if (!isPublicView || !publicSessionId || !window.db) return;
    const unsub = window.db.collection("qm_public_boards").doc(publicSessionId).onSnapshot((doc) => {
      if (doc.exists) {
        setPublicRemoteSession(doc.data());
      }
    });
    return () => unsub();
  }, [isPublicView, publicSessionId]);

  // Persist sessions to LocalStorage & mirror public snapshot to Firebase when online
  useEffect(() => {
    if (isPublicView) return;
    try {
      localStorage.setItem(LS_SESSIONS_KEY, JSON.stringify(sessions));
      localStorage.setItem(LS_ACTIVE_ID_KEY, activeSessionId);
    } catch {}

    const current = sessions[activeSessionId];
    if (current && window.db && navigator.onLine) {
      const publicPayload = {
        id: current.id,
        name: current.name,
        updatedAt: Date.now(),
        courts: current.courts || [],
        matchQueue: current.matchQueue || [],
        players: (current.players || []).map(p => ({
          id: p.id,
          nickname: p.nickname,
          rating: p.rating,
          status: p.status,
          waitSince: p.waitSince || p.joinedAt
        }))
      };
      window.db.collection("qm_public_boards").doc(current.id).set(publicPayload).catch(() => {});
    }
  }, [sessions, activeSessionId, isPublicView, isOnline]);

  const session = isPublicView
    ? (publicRemoteSession || sessions[publicSessionId] || sessions[activeSessionId])
    : sessions[activeSessionId];

  const updateSession = (updater) => {
    setSessions(prev => {
      const curr = prev[activeSessionId];
      if (!curr) return prev;
      const next = typeof updater === "function" ? updater(curr) : { ...curr, ...updater };
      return {
        ...prev,
        [activeSessionId]: { ...next, updatedAt: Date.now() }
      };
    });
  };

  // ==========================================================================
  // NAVIGATION & UI STATES
  // ==========================================================================
  const [activeTab, setActiveTab] = useState("courts"); // "courts" | "queue" | "finance" | "session"
  const [voiceEnabled, setVoiceEnabled] = useState(true);

  // Pool & Queue Selection & Sorting
  const [selectedIds, setSelectedIds] = useState([]); // Up to 4 player IDs: [0,1] = Team A, [2,3] = Team B
  const [sortBy, setSortBy] = useState("wait"); // "wait" | "games" | "rating" | "name"
  const [sortAsc, setSortAsc] = useState(false);
  const [poolSearch, setPoolSearch] = useState("");

  // Modals
  const [showAddPlayerModal, setShowAddPlayerModal] = useState(false);
  const [showNewSessionModal, setShowNewSessionModal] = useState(false);
  const [showQRModal, setShowQRModal] = useState(false);
  const [finishModalCourt, setFinishModalCourt] = useState(null);
  const [settleModalPlayer, setSettleModalPlayer] = useState(null);
  const [editingPlayerModal, setEditingPlayerModal] = useState(null);
  const [swapQueueModal, setSwapQueueModal] = useState(null); // { matchId, slotIndex }

  // ==========================================================================
  // PLAYER STATUS DERIVATION (Available, Queued, Playing, Stop, Settled)
  // ==========================================================================
  const enrichedPlayers = useMemo(() => {
    if (!session) return [];
    const playingIds = new Set();
    (session.courts || []).forEach(c => {
      if (c.currentMatch) {
        (c.currentMatch.teamA || []).forEach(p => playingIds.add(p.id));
        (c.currentMatch.teamB || []).forEach(p => playingIds.add(p.id));
      }
    });

    const queuedIds = new Set();
    (session.matchQueue || []).forEach(m => {
      (m.teamA || []).forEach(p => queuedIds.add(p.id));
      (m.teamB || []).forEach(p => queuedIds.add(p.id));
    });

    return (session.players || []).map(p => {
      const fin = computePlayerFinancials(session, p);
      let effectiveStatus = p.status || "available"; // "available" | "stopped"
      if (playingIds.has(p.id)) {
        effectiveStatus = "playing";
      } else if (queuedIds.has(p.id)) {
        effectiveStatus = "queued";
      } else if (p.isSettled && fin.balance === 0 && effectiveStatus === "stopped") {
        effectiveStatus = "settled";
      } else if (p.isSettled && fin.balance === 0 && effectiveStatus !== "available") {
        effectiveStatus = "settled";
      }
      return {
        ...p,
        effectiveStatus,
        fin,
        waitMs: now - (p.waitSince || p.joinedAt || now)
      };
    });
  }, [session, now]);

  // Sorted & Filtered Pool Players
  const sortedPlayers = useMemo(() => {
    const q = poolSearch.trim().toLowerCase();
    const filtered = enrichedPlayers.filter(p => !q || p.nickname.toLowerCase().includes(q));

    const statusRank = { available: 1, queued: 2, playing: 3, stopped: 4, settled: 5 };

    return [...filtered].sort((a, b) => {
      // Keep available players grouped cleanly at top unless sorting explicitly
      const rA = statusRank[a.effectiveStatus] || 9;
      const rB = statusRank[b.effectiveStatus] || 9;
      if (rA !== rB) return rA - rB;

      let cmp = 0;
      if (sortBy === "wait") {
        cmp = b.waitMs - a.waitMs; // Longest wait first by default
      } else if (sortBy === "games") {
        cmp = a.fin.gamesPlayed - b.fin.gamesPlayed; // Fewest games first
      } else if (sortBy === "rating") {
        cmp = window.getSkillInfo(b.rating).weight - window.getSkillInfo(a.rating).weight;
      } else if (sortBy === "name") {
        cmp = a.nickname.localeCompare(b.nickname);
      }
      return sortAsc ? -cmp : cmp;
    });
  }, [enrichedPlayers, poolSearch, sortBy, sortAsc]);

  const handleSortToggle = (field) => {
    if (sortBy === field) {
      setSortAsc(!sortAsc);
    } else {
      setSortBy(field);
      setSortAsc(false);
    }
  };

  // ==========================================================================
  // CORE QM ACTIONS: PLAYERS, QUEUE, AUTO-MATCH, COURTS, SETTLEMENT
  // ==========================================================================
  const handleAddPlayersToSession = (playersToAdd, saveToRoster = true) => {
    if (!playersToAdd || playersToAdd.length === 0) return;
    const timestamp = Date.now();

    updateSession(curr => {
      const existingNicks = new Set((curr.players || []).map(p => p.nickname.trim().toLowerCase()));
      const newEntries = [];

      playersToAdd.forEach((item, idx) => {
        const cleanNick = item.nickname.trim();
        if (!cleanNick || existingNicks.has(cleanNick.toLowerCase())) return;
        existingNicks.add(cleanNick.toLowerCase());
        newEntries.push({
          id: `p_${timestamp}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
          nickname: cleanNick,
          rating: item.rating || "Intermediate",
          status: "available", // "available" | "stopped"
          joinedAt: timestamp + idx,
          waitSince: timestamp + idx,
          totalPaid: 0,
          isSettled: false,
          paymentMethod: ""
        });
      });

      return { ...curr, players: [...(curr.players || []), ...newEntries] };
    });

    if (saveToRoster) {
      setClubRoster(prev => {
        const map = new Map(prev.map(r => [r.nickname.trim().toLowerCase(), r]));
        playersToAdd.forEach(item => {
          const clean = item.nickname.trim();
          if (clean && !map.has(clean.toLowerCase())) {
            map.set(clean.toLowerCase(), {
              id: `r_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              nickname: clean,
              rating: item.rating || "Intermediate"
            });
          }
        });
        return Array.from(map.values());
      });
    }
  };

  const handleDeletePlayerFromSession = (playerId) => {
    setSelectedIds(prev => prev.filter(id => id !== playerId));
    updateSession(curr => ({
      ...curr,
      players: (curr.players || []).filter(p => p.id !== playerId),
      matchQueue: (curr.matchQueue || []).filter(m =>
        ![...(m.teamA || []), ...(m.teamB || [])].some(mp => mp.id === playerId)
      )
    }));
  };

  const handleTogglePlayerStopPlay = (playerId) => {
    setSelectedIds(prev => prev.filter(id => id !== playerId));
    updateSession(curr => ({
      ...curr,
      players: (curr.players || []).map(p => {
        if (p.id !== playerId) return p;
        const nextStatus = p.status === "stopped" ? "available" : "stopped";
        return {
          ...p,
          status: nextStatus,
          isSettled: nextStatus === "available" ? false : p.isSettled,
          waitSince: nextStatus === "available" ? Date.now() : p.waitSince
        };
      })
    }));
  };

  const handleToggleSelectPlayer = (player) => {
    if (player.effectiveStatus !== "available") return;
    setSelectedIds(prev => {
      if (prev.includes(player.id)) {
        return prev.filter(id => id !== player.id);
      }
      if (prev.length >= 4) return prev;
      return [...prev, player.id];
    });
  };

  const handleBuildManualMatch = () => {
    if (selectedIds.length !== 4) return;
    const pObjs = selectedIds.map(id => enrichedPlayers.find(p => p.id === id)).filter(Boolean);
    if (pObjs.length !== 4) return;

    const newMatch = {
      id: "m_" + Date.now(),
      createdAt: Date.now(),
      teamA: [
        { id: pObjs[0].id, nickname: pObjs[0].nickname, rating: pObjs[0].rating },
        { id: pObjs[1].id, nickname: pObjs[1].nickname, rating: pObjs[1].rating }
      ],
      teamB: [
        { id: pObjs[2].id, nickname: pObjs[2].nickname, rating: pObjs[2].rating },
        { id: pObjs[3].id, nickname: pObjs[3].nickname, rating: pObjs[3].rating }
      ]
    };

    updateSession(curr => ({
      ...curr,
      matchQueue: [...(curr.matchQueue || []), newMatch]
    }));
    setSelectedIds([]);
  };

  // Weighted 1-Tap Auto-Match (Balances 6 skill tiers + prioritizes longest wait / fewest games)
  const handleAutoMatch = () => {
    const avail = enrichedPlayers.filter(p => p.effectiveStatus === "available");
    if (avail.length < 4) {
      alert("Need at least 4 Available players to auto-build a match.");
      return;
    }

    // Prioritize top 6 players by longest wait & fewest games, then find best 2v2 skill balance among 4 of them
    const candidates = [...avail]
      .sort((a, b) => (a.fin.gamesPlayed - b.fin.gamesPlayed) || (b.waitMs - a.waitMs))
      .slice(0, Math.min(6, avail.length));

    let bestQuad = candidates.slice(0, 4);
    let bestPairing = {
      teamA: [bestQuad[0], bestQuad[3]],
      teamB: [bestQuad[1], bestQuad[2]]
    };
    let bestDiff = Infinity;

    // Evaluate combinations of 4 from candidates
    for (let i = 0; i < candidates.length; i++) {
      for (let j = i + 1; j < candidates.length; j++) {
        for (let k = j + 1; k < candidates.length; k++) {
          for (let l = k + 1; l < candidates.length; l++) {
            const q = [candidates[i], candidates[j], candidates[k], candidates[l]];
            const w = q.map(x => window.getSkillInfo(x.rating).weight);
            const pairings = [
              { a: [q[0], q[1]], b: [q[2], q[3]], diff: Math.abs((w[0] + w[1]) - (w[2] + w[3])) },
              { a: [q[0], q[2]], b: [q[1], q[3]], diff: Math.abs((w[0] + w[2]) - (w[1] + w[3])) },
              { a: [q[0], q[3]], b: [q[1], q[2]], diff: Math.abs((w[0] + w[3]) - (w[1] + w[2])) }
            ];
            pairings.forEach(pr => {
              if (pr.diff < bestDiff) {
                bestDiff = pr.diff;
                bestPairing = { teamA: pr.a, teamB: pr.b };
              }
            });
          }
        }
      }
    }

    const newMatch = {
      id: "m_" + Date.now(),
      createdAt: Date.now(),
      teamA: bestPairing.teamA.map(p => ({ id: p.id, nickname: p.nickname, rating: p.rating })),
      teamB: bestPairing.teamB.map(p => ({ id: p.id, nickname: p.nickname, rating: p.rating }))
    };

    updateSession(curr => ({
      ...curr,
      matchQueue: [...(curr.matchQueue || []), newMatch]
    }));
    setSelectedIds([]);
  };

  // Dispatch match to court
  const handleDispatchToCourt = (courtId, matchId = null) => {
    if (!session || !(session.matchQueue || []).length) return;
    const idx = matchId
      ? session.matchQueue.findIndex(m => m.id === matchId)
      : 0;
    if (idx === -1) return;

    const match = session.matchQueue[idx];
    const targetCourt = session.courts.find(c => c.id === courtId);
    if (!targetCourt || targetCourt.currentMatch) return;

    const remainingQueue = session.matchQueue.filter((_, i) => i !== idx);

    updateSession(curr => ({
      ...curr,
      matchQueue: remainingQueue,
      courts: curr.courts.map(c =>
        c.id === courtId
          ? { ...c, currentMatch: { ...match, startedAt: Date.now() } }
          : c
      )
    }));

    if (voiceEnabled) {
      window.announceCourtMatch(targetCourt.name, match.teamA, match.teamB);
    }
  };

  // Cancel / Return active court match back to front of queue
  const handleCancelCourtMatch = (courtId) => {
    const court = session.courts.find(c => c.id === courtId);
    if (!court || !court.currentMatch) return;
    const restoredMatch = {
      id: court.currentMatch.id,
      createdAt: court.currentMatch.createdAt || Date.now(),
      teamA: court.currentMatch.teamA,
      teamB: court.currentMatch.teamB
    };
    updateSession(curr => ({
      ...curr,
      matchQueue: [restoredMatch, ...(curr.matchQueue || [])],
      courts: curr.courts.map(c => c.id === courtId ? { ...c, currentMatch: null } : c)
    }));
  };

  // Complete Match (1-Tap W/L Winner + 3-Mode Shuttlecock Split)
  const handleCompleteMatch = ({ courtId, winner, shuttleShares }) => {
    const court = session.courts.find(c => c.id === courtId);
    if (!court || !court.currentMatch) return;
    const match = court.currentMatch;
    const finishedAt = Date.now();
    const basePerGameFee = Number(session.fees?.perGameFeeAmount) || 0;

    const totalShuttle = Object.values(shuttleShares || {}).reduce((s, v) => s + (Number(v) || 0), 0);

    const completedRecord = {
      id: "cm_" + finishedAt,
      courtName: court.name,
      startedAt: match.startedAt || finishedAt,
      finishedAt,
      teamA: match.teamA,
      teamB: match.teamB,
      winner, // "A" | "B"
      basePerGameFee,
      shuttleShares, // { [playerId]: amount }
      totalShuttle
    };

    const participantIds = new Set([...match.teamA, ...match.teamB].map(p => p.id));

    updateSession(curr => ({
      ...curr,
      courts: curr.courts.map(c => c.id === courtId ? { ...c, currentMatch: null } : c),
      completedMatches: [...(curr.completedMatches || []), completedRecord],
      players: (curr.players || []).map(p =>
        participantIds.has(p.id)
          ? { ...p, waitSince: finishedAt, isSettled: false }
          : p
      )
    }));

    setFinishModalCourt(null);
  };

  // Flip W/L on a completed match
  const handleFlipCompletedWinner = (matchId) => {
    updateSession(curr => ({
      ...curr,
      completedMatches: (curr.completedMatches || []).map(m =>
        m.id === matchId ? { ...m, winner: m.winner === "A" ? "B" : "A" } : m
      )
    }));
  };

  // Add / Remove Courts
  const handleAddCourt = () => {
    updateSession(curr => {
      const nextNum = (curr.courts?.length || 0) + 1;
      return {
        ...curr,
        courts: [...(curr.courts || []), { id: `c_${nextNum}_${Date.now()}`, name: `Court ${nextNum}`, currentMatch: null }]
      };
    });
  };

  const handleRemoveCourt = (courtId) => {
    updateSession(curr => {
      if ((curr.courts || []).length <= 1) return curr;
      const target = curr.courts.find(c => c.id === courtId);
      if (target?.currentMatch) return curr;
      return {
        ...curr,
        courts: curr.courts.filter(c => c.id !== courtId)
      };
    });
  };

  // Queue Reorder & Remove
  const handleMoveQueue = (index, dir) => {
    updateSession(curr => {
      const q = [...(curr.matchQueue || [])];
      const targetIdx = index + dir;
      if (targetIdx < 0 || targetIdx >= q.length) return curr;
      [q[index], q[targetIdx]] = [q[targetIdx], q[index]];
      return { ...curr, matchQueue: q };
    });
  };

  const handleDeleteQueuedMatch = (matchId) => {
    updateSession(curr => ({
      ...curr,
      matchQueue: (curr.matchQueue || []).filter(m => m.id !== matchId)
    }));
  };

  const handleSwapQueuedPlayer = (matchId, slotIndex, newPlayer) => {
    updateSession(curr => ({
      ...curr,
      matchQueue: (curr.matchQueue || []).map(m => {
        if (m.id !== matchId) return m;
        const all = [...m.teamA, ...m.teamB];
        all[slotIndex] = { id: newPlayer.id, nickname: newPlayer.nickname, rating: newPlayer.rating };
        return {
          ...m,
          teamA: [all[0], all[1]],
          teamB: [all[2], all[3]]
        };
      })
    }));
    setSwapQueueModal(null);
  };

  // Settlement Actions
  const handleSettlePlayer = (playerId, amountPaid, method, markStopped) => {
    updateSession(curr => ({
      ...curr,
      players: (curr.players || []).map(p => {
        if (p.id !== playerId) return p;
        const fin = computePlayerFinancials(curr, p);
        const newPaid = Math.round(((Number(p.totalPaid) || 0) + Number(amountPaid)) * 100) / 100;
        const fullySettled = newPaid >= fin.totalDue;
        return {
          ...p,
          totalPaid: newPaid,
          isSettled: fullySettled,
          paymentMethod: method || p.paymentMethod || "Cash",
          status: (fullySettled && markStopped) ? "stopped" : p.status
        };
      })
    }));
    setSettleModalPlayer(null);
  };

  const handleUnsettlePlayer = (playerId) => {
    updateSession(curr => ({
      ...curr,
      players: (curr.players || []).map(p =>
        p.id === playerId
          ? { ...p, totalPaid: 0, isSettled: false, status: "available", waitSince: Date.now() }
          : p
      )
    }));
  };

  // Session Financial Aggregates (Divided by Court, QM, Per-Game, Shuttlecock)
  const sessionFinancialSummary = useMemo(() => {
    let courtTotal = 0;
    let qmTotal = 0;
    let perGameTotal = 0;
    let shuttleTotal = 0;
    let grandTotal = 0;
    let collectedTotal = 0;

    enrichedPlayers.forEach(p => {
      courtTotal += p.fin.courtTotal;
      qmTotal += p.fin.qmTotal;
      perGameTotal += p.fin.perGameTotal;
      shuttleTotal += p.fin.shuttleTotal;
      grandTotal += p.fin.totalDue;
      collectedTotal += p.fin.totalPaid;
    });

    const pendingTotal = Math.max(0, Math.round((grandTotal - collectedTotal) * 100) / 100);
    return {
      courtTotal: Math.round(courtTotal * 100) / 100,
      qmTotal: Math.round(qmTotal * 100) / 100,
      perGameTotal: Math.round(perGameTotal * 100) / 100,
      shuttleTotal: Math.round(shuttleTotal * 100) / 100,
      grandTotal: Math.round(grandTotal * 100) / 100,
      collectedTotal: Math.round(collectedTotal * 100) / 100,
      pendingTotal
    };
  }, [enrichedPlayers]);

  // ==========================================================================
  // PUBLIC QR LIVE BOARD (?view=public&session=ID)
  // ==========================================================================
  if (isPublicView) {
    return <PublicLiveBoard session={session} now={now} isOnline={isOnline} />;
  }

  if (!session) return null;

  const availCount = enrichedPlayers.filter(p => p.effectiveStatus === "available").length;
  const stoppedCount = enrichedPlayers.filter(p => p.effectiveStatus === "stopped" || p.effectiveStatus === "settled").length;

  return (
    <div className="max-w-lg mx-auto min-h-screen flex flex-col pb-24 bg-slate-950">
      {/* TOP APP BAR */}
      <header className="sticky top-0 z-30 bg-slate-950/95 backdrop-blur border-b border-slate-800/90 px-4 py-3 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-lg">🏸</span>
            <h1 className="font-black text-base text-white truncate">{session.name}</h1>
          </div>
          <div className="flex items-center gap-2 text-[11px] text-slate-400 mt-0.5">
            <span className={`inline-flex items-center gap-1 font-semibold ${isOnline ? "text-emerald-400" : "text-amber-400"}`}>
              <span className={`w-1.5 h-1.5 rounded-full ${isOnline ? "bg-emerald-400" : "bg-amber-400"}`}></span>
              {isOnline ? "Online (QR Live)" : "Offline Mode"}
            </span>
            <span>•</span>
            <span>{enrichedPlayers.length} Players</span>
            <span>•</span>
            <span>{(session.completedMatches || []).length} Games</span>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            onClick={() => setVoiceEnabled(!voiceEnabled)}
            title="Toggle Voice Court Announcer"
            className={`p-2 rounded-xl border text-xs font-bold transition ${
              voiceEnabled
                ? "bg-amber-500/15 border-amber-500/40 text-amber-400"
                : "bg-slate-900 border-slate-800 text-slate-500"
            }`}
          >
            {voiceEnabled ? "🔊" : "🔇"}
          </button>
          <button
            onClick={() => setShowQRModal(true)}
            className="bg-slate-900 hover:bg-slate-800 border border-slate-700 text-white px-2.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1"
          >
            <span>📱</span> QR
          </button>
          <button
            onClick={() => setShowNewSessionModal(true)}
            className="bg-emerald-600 hover:bg-emerald-500 text-white px-2.5 py-2 rounded-xl text-xs font-bold"
          >
            + Session
          </button>
        </div>
      </header>

      {/* ==================================================================== */}
      {/* TAB 1: COURTS                                                        */}
      {/* ==================================================================== */}
      {activeTab === "courts" && (
        <main className="p-4 space-y-4">
          {/* Quick Status Banner */}
          <div className="flex items-center justify-between bg-slate-900/90 border border-slate-800 px-3.5 py-2.5 rounded-2xl text-xs">
            <div className="flex items-center gap-3">
              <span><strong className="text-emerald-400">{availCount}</strong> Avail</span>
              <span>•</span>
              <span><strong className="text-indigo-400">{(session.matchQueue || []).length}</strong> Queued</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={handleAutoMatch}
                disabled={availCount < 4}
                className="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white font-bold px-2.5 py-1 rounded-lg text-[11px] transition"
              >
                ⚡ Auto-Queue
              </button>
              <button
                onClick={handleAddCourt}
                className="bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold px-2.5 py-1 rounded-lg text-[11px] border border-slate-700"
              >
                + Court
              </button>
            </div>
          </div>

          {/* Courts Grid */}
          <div className="space-y-3.5">
            {(session.courts || []).map(court => {
              const m = court.currentMatch;
              const elapsed = m ? now - (m.startedAt || now) : 0;

              return (
                <div key={court.id} className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-lg">
                  {/* Court Header */}
                  <div className="px-4 py-2.5 bg-slate-900/80 border-b border-slate-800 flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="font-black text-sm text-white uppercase tracking-wide">{court.name}</span>
                      {m ? (
                        <span className="bg-emerald-500/20 text-emerald-400 border border-emerald-500/40 text-[10px] font-black px-2 py-0.5 rounded-full">
                          IN GAME · {formatDuration(elapsed)}
                        </span>
                      ) : (
                        <span className="bg-slate-800 text-slate-400 text-[10px] font-bold px-2 py-0.5 rounded-full">
                          OPEN
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      {m ? (
                        <>
                          <button
                            onClick={() => window.announceCourtMatch(court.name, m.teamA, m.teamB)}
                            className="bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 px-2 py-1 rounded-lg text-[11px] font-bold"
                            title="Re-announce players"
                          >
                            📢 Call
                          </button>
                          <button
                            onClick={() => handleCancelCourtMatch(court.id)}
                            className="bg-slate-800 hover:bg-slate-700 text-slate-400 px-2 py-1 rounded-lg text-[11px] font-bold"
                            title="Return match to queue"
                          >
                            ↩
                          </button>
                        </>
                      ) : (
                        (session.courts || []).length > 1 && (
                          <button
                            onClick={() => handleRemoveCourt(court.id)}
                            className="text-slate-600 hover:text-rose-400 px-1.5 py-0.5 text-xs"
                            title="Remove court"
                          >
                            ✕
                          </button>
                        )
                      )}
                    </div>
                  </div>

                  {/* Court Body */}
                  {m ? (
                    <div className="p-4 space-y-3">
                      <div className="grid grid-cols-11 items-center gap-2 bg-slate-950 p-3 rounded-xl border border-slate-800/90">
                        <div className="col-span-5 space-y-1">
                          <div className="text-[10px] font-black text-sky-400 uppercase">Team A</div>
                          {m.teamA.map(p => (
                            <div key={p.id} className="text-sm font-bold text-white truncate">
                              {p.nickname} <span className="text-[10px] text-slate-500 font-normal">({window.getSkillInfo(p.rating).short})</span>
                            </div>
                          ))}
                        </div>
                        <div className="col-span-1 text-center font-black text-xs text-slate-600">VS</div>
                        <div className="col-span-5 space-y-1 text-right">
                          <div className="text-[10px] font-black text-rose-400 uppercase">Team B</div>
                          {m.teamB.map(p => (
                            <div key={p.id} className="text-sm font-bold text-white truncate">
                              <span className="text-[10px] text-slate-500 font-normal">({window.getSkillInfo(p.rating).short})</span> {p.nickname}
                            </div>
                          ))}
                        </div>
                      </div>

                      <button
                        onClick={() => setFinishModalCourt(court)}
                        className="w-full bg-rose-600 hover:bg-rose-500 text-white font-black py-2.5 rounded-xl text-xs uppercase tracking-wider shadow transition"
                      >
                        🏁 Finish Match & Record Winner
                      </button>
                    </div>
                  ) : (
                    <div className="p-4">
                      {(session.matchQueue || []).length > 0 ? (
                        <div className="space-y-2.5">
                          <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-2.5 text-xs flex items-center justify-between">
                            <div>
                              <span className="text-[10px] font-black text-amber-400 uppercase block">Up Next (#1 in Queue)</span>
                              <span className="font-bold text-slate-200">
                                {session.matchQueue[0].teamA.map(p => p.nickname).join(" & ")}
                              </span>
                              <span className="text-slate-500 mx-1.5">vs</span>
                              <span className="font-bold text-slate-200">
                                {session.matchQueue[0].teamB.map(p => p.nickname).join(" & ")}
                              </span>
                            </div>
                          </div>
                          <button
                            onClick={() => handleDispatchToCourt(court.id)}
                            className="w-full bg-emerald-600 hover:bg-emerald-500 text-white font-black py-2.5 rounded-xl text-xs uppercase tracking-wider shadow transition"
                          >
                            ▶ Call Next Match to {court.name}
                          </button>
                        </div>
                      ) : (
                        <div className="text-center py-4 text-xs text-slate-500">
                          Court is free. Build a match in <strong>Pool & Queue</strong> or tap <strong>⚡ Auto-Queue</strong>.
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Upcoming Queue Preview inside Courts Tab */}
          {(session.matchQueue || []).length > 0 && (
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-black uppercase tracking-wider text-slate-400">
                  Upcoming Queue ({session.matchQueue.length})
                </h3>
                <button
                  onClick={() => setActiveTab("queue")}
                  className="text-[11px] font-bold text-amber-400 hover:underline"
                >
                  Manage Queue →
                </button>
              </div>
              {session.matchQueue.slice(0, 3).map((m, i) => (
                <div key={m.id} className="bg-slate-950 border border-slate-800 px-3 py-2 rounded-xl flex items-center justify-between text-xs">
                  <div className="flex items-center gap-2 truncate">
                    <span className="bg-slate-800 text-amber-400 font-black px-2 py-0.5 rounded text-[11px]">#{i + 1}</span>
                    <span className="font-semibold text-slate-200 truncate">
                      {m.teamA.map(p => p.nickname).join("/")} vs {m.teamB.map(p => p.nickname).join("/")}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </main>
      )}

      {/* ==================================================================== */}
      {/* TAB 2: POOL & QUEUE                                                  */}
      {/* ==================================================================== */}
      {activeTab === "queue" && (
        <main className="flex-1 flex flex-col">
          {/* Sticky Action Bar for Match Building */}
          <div className="sticky top-[57px] z-20 bg-slate-950/95 backdrop-blur border-b border-slate-800 px-4 py-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <button
                onClick={() => setShowAddPlayerModal(true)}
                className="bg-emerald-600 hover:bg-emerald-500 text-white font-black px-3 py-2 rounded-xl text-xs flex items-center gap-1 shadow"
              >
                <span>+</span> Add Players
              </button>

              <button
                onClick={handleAutoMatch}
                disabled={availCount < 4}
                className="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white font-black px-3 py-2 rounded-xl text-xs flex items-center gap-1 shadow"
              >
                <span>⚡</span> Auto (4)
              </button>

              <button
                onClick={handleBuildManualMatch}
                disabled={selectedIds.length !== 4}
                className={`font-black px-3 py-2 rounded-xl text-xs flex items-center gap-1 shadow transition ${
                  selectedIds.length === 4
                    ? "bg-amber-500 hover:bg-amber-400 text-slate-950 animate-pulse"
                    : "bg-slate-800 text-slate-400"
                }`}
              >
                <span>🏸</span> Queue ({selectedIds.length}/4)
              </button>
            </div>

            {/* Selected Preview Strip */}
            {selectedIds.length > 0 && (
              <div className="bg-slate-900 border border-slate-800 rounded-xl px-3 py-1.5 flex items-center justify-between text-[11px]">
                <div className="truncate">
                  <span className="text-sky-400 font-bold">
                    A: {[selectedIds[0], selectedIds[1]].filter(Boolean).map(id => enrichedPlayers.find(p => p.id === id)?.nickname).join(" & ") || "—"}
                  </span>
                  <span className="text-slate-500 mx-2">vs</span>
                  <span className="text-rose-400 font-bold">
                    B: {[selectedIds[2], selectedIds[3]].filter(Boolean).map(id => enrichedPlayers.find(p => p.id === id)?.nickname).join(" & ") || "—"}
                  </span>
                </div>
                <button
                  onClick={() => setSelectedIds([])}
                  className="text-slate-400 hover:text-white font-bold ml-2"
                >
                  Clear
                </button>
              </div>
            )}

            {/* Search & Sort Headers */}
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={poolSearch}
                onChange={e => setPoolSearch(e.target.value)}
                placeholder="Search player..."
                className="flex-1 bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1 text-xs text-white focus:outline-none focus:border-amber-500"
              />
              <div className="flex items-center gap-1 text-[10px] font-bold">
                {[
                  { id: "wait", label: "Wait" },
                  { id: "games", label: "Games" },
                  { id: "rating", label: "Skill" }
                ].map(col => (
                  <button
                    key={col.id}
                    onClick={() => handleSortToggle(col.id)}
                    className={`px-2 py-1 rounded-lg border ${
                      sortBy === col.id
                        ? "bg-amber-500/20 border-amber-500/50 text-amber-300"
                        : "bg-slate-900 border-slate-800 text-slate-400"
                    }`}
                  >
                    {col.label} {sortBy === col.id ? (sortAsc ? "▲" : "▼") : ""}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="p-4 space-y-5">
            {/* UPCOMING MATCH QUEUE */}
            {(session.matchQueue || []).length > 0 && (
              <section className="space-y-2">
                <h2 className="text-xs font-black uppercase tracking-wider text-amber-400">
                  Queued Matches ({session.matchQueue.length})
                </h2>
                <div className="space-y-2">
                  {session.matchQueue.map((m, idx) => {
                    const openCourt = (session.courts || []).find(c => !c.currentMatch);
                    return (
                      <div key={m.id} className="bg-slate-900 border border-slate-800 rounded-2xl p-3 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="bg-amber-500/20 text-amber-400 border border-amber-500/40 font-black px-2 py-0.5 rounded-lg text-xs">
                            #{idx + 1}
                          </span>
                          <div className="flex items-center gap-1">
                            <button
                              onClick={() => handleMoveQueue(idx, -1)}
                              disabled={idx === 0}
                              className="px-2 py-1 bg-slate-800 rounded text-[11px] disabled:opacity-30"
                            >
                              ▲
                            </button>
                            <button
                              onClick={() => handleMoveQueue(idx, 1)}
                              disabled={idx === session.matchQueue.length - 1}
                              className="px-2 py-1 bg-slate-800 rounded text-[11px] disabled:opacity-30"
                            >
                              ▼
                            </button>
                            {openCourt && (
                              <button
                                onClick={() => handleDispatchToCourt(openCourt.id, m.id)}
                                className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-lg text-[11px]"
                              >
                                ▶ {openCourt.name}
                              </button>
                            )}
                            <button
                              onClick={() => handleDeleteQueuedMatch(m.id)}
                              className="px-2 py-1 bg-rose-950/60 text-rose-400 rounded-lg text-[11px] font-bold"
                            >
                              ✕
                            </button>
                          </div>
                        </div>

                        {/* Tappable player chips to swap individual players */}
                        <div className="grid grid-cols-2 gap-2 text-xs">
                          <div className="bg-slate-950 p-2 rounded-xl border border-sky-900/40 space-y-1">
                            <div className="text-[10px] font-bold text-sky-400">TEAM A (Tap to swap)</div>
                            {m.teamA.map((p, sIdx) => (
                              <button
                                key={p.id}
                                onClick={() => setSwapQueueModal({ matchId: m.id, slotIndex: sIdx })}
                                className="w-full text-left font-bold text-slate-200 hover:text-amber-400 flex items-center justify-between"
                              >
                                <span className="truncate">{p.nickname}</span>
                                <span className="text-[10px] text-slate-500">⇄</span>
                              </button>
                            ))}
                          </div>
                          <div className="bg-slate-950 p-2 rounded-xl border border-rose-900/40 space-y-1">
                            <div className="text-[10px] font-bold text-rose-400">TEAM B (Tap to swap)</div>
                            {m.teamB.map((p, sIdx) => (
                              <button
                                key={p.id}
                                onClick={() => setSwapQueueModal({ matchId: m.id, slotIndex: sIdx + 2 })}
                                className="w-full text-left font-bold text-slate-200 hover:text-amber-400 flex items-center justify-between"
                              >
                                <span className="truncate">{p.nickname}</span>
                                <span className="text-[10px] text-slate-500">⇄</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* PLAYER POOL LIST */}
            <section className="space-y-2">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span className="font-black uppercase tracking-wider">
                  Player Pool ({availCount} Avail · {stoppedCount} Stop/Settled)
                </span>
                <span className="text-[11px]">Tap Available to pick</span>
              </div>

              {sortedPlayers.length === 0 ? (
                <div className="bg-slate-900 border border-slate-800 rounded-2xl p-8 text-center space-y-3">
                  <p className="text-sm text-slate-400">No players in this session yet.</p>
                  <button
                    onClick={() => setShowAddPlayerModal(true)}
                    className="bg-emerald-600 hover:bg-emerald-500 text-white font-bold px-4 py-2 rounded-xl text-xs"
                  >
                    + Add Players from Roster or Walk-In
                  </button>
                </div>
              ) : (
                <div className="space-y-2">
                  {sortedPlayers.map(p => {
                    const selIdx = selectedIds.indexOf(p.id);
                    const isSelected = selIdx !== -1;
                    const isTeamA = selIdx === 0 || selIdx === 1;
                    const isAvail = p.effectiveStatus === "available";
                    const skill = window.getSkillInfo(p.rating);

                    let cardStyle = "bg-slate-900 border-slate-800";
                    if (isSelected) {
                      cardStyle = isTeamA
                        ? "bg-sky-950/60 border-sky-500 shadow-md shadow-sky-950"
                        : "bg-rose-950/60 border-rose-500 shadow-md shadow-rose-950";
                    } else if (!isAvail) {
                      cardStyle = "bg-slate-900/50 border-slate-800/60 opacity-75";
                    }

                    const statusBadgeMap = {
                      available: "bg-emerald-950 text-emerald-400 border-emerald-800",
                      queued: "bg-indigo-950 text-indigo-300 border-indigo-800",
                      playing: "bg-sky-950 text-sky-300 border-sky-800",
                      stopped: "bg-amber-950 text-amber-300 border-amber-800",
                      settled: "bg-emerald-900/40 text-emerald-300 border-emerald-700"
                    };

                    return (
                      <div
                        key={p.id}
                        onClick={() => isAvail && handleToggleSelectPlayer(p)}
                        className={`p-3 rounded-2xl border transition flex items-center justify-between gap-2 ${
                          isAvail ? "cursor-pointer" : "cursor-default"
                        } ${cardStyle}`}
                      >
                        {/* Left Info */}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-sm text-white truncate">{p.nickname}</span>
                            <span className={`text-[10px] font-black px-1.5 py-0.5 rounded border ${skill.color}`}>
                              {skill.short}
                            </span>
                            <button
                              type="button"
                              onClick={e => {
                                e.stopPropagation();
                                setEditingPlayerModal(p);
                              }}
                              className="text-slate-500 hover:text-amber-400 text-xs px-1"
                              title="Edit player name/rating"
                            >
                              ✎
                            </button>
                          </div>
                          <div className="flex items-center gap-2.5 text-[11px] text-slate-400 mt-1">
                            <span>Games: <strong className="text-slate-200">{p.fin.gamesPlayed}</strong> ({p.fin.wins}W-{p.fin.losses}L)</span>
                            {isAvail && (
                              <>
                                <span>•</span>
                                <span className="text-amber-400/90">⏳ {formatDuration(p.waitMs)}</span>
                              </>
                            )}
                          </div>
                        </div>

                        {/* Right Controls */}
                        <div className="flex items-center gap-1.5 shrink-0" onClick={e => e.stopPropagation()}>
                          {isSelected ? (
                            <button
                              onClick={() => handleToggleSelectPlayer(p)}
                              className={`px-2.5 py-1.5 rounded-xl text-[10px] font-black uppercase text-white ${
                                isTeamA ? "bg-sky-600" : "bg-rose-600"
                              }`}
                            >
                              {isTeamA ? `Team A #${selIdx + 1}` : `Team B #${selIdx - 1}`}
                            </button>
                          ) : (
                            <button
                              onClick={() => isAvail && handleToggleSelectPlayer(p)}
                              disabled={!isAvail}
                              className={`px-2.5 py-1.5 rounded-xl text-[10px] font-black uppercase border ${
                                statusBadgeMap[p.effectiveStatus] || "bg-slate-800 text-slate-400"
                              }`}
                            >
                              {p.effectiveStatus}
                            </button>
                          )}

                          {/* Stop / Play Toggle (only when not currently on court or queued) */}
                          {(p.effectiveStatus === "available" || p.effectiveStatus === "stopped" || p.effectiveStatus === "settled") && (
                            <button
                              onClick={() => handleTogglePlayerStopPlay(p.id)}
                              className={`px-2 py-1.5 rounded-xl text-[10px] font-bold border ${
                                p.status === "stopped"
                                  ? "bg-emerald-600/20 border-emerald-500/50 text-emerald-300"
                                  : "bg-slate-800 border-slate-700 text-slate-300"
                              }`}
                              title={p.status === "stopped" ? "Resume Play" : "Stop Playing"}
                            >
                              {p.status === "stopped" ? "▶ Play" : "⏹ Stop"}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </main>
      )}

      {/* ==================================================================== */}
      {/* TAB 3: FINANCE & SETTLEMENT (Divided by Court, QM, Per-Game, Shuttle)*/}
      {/* ==================================================================== */}
      {activeTab === "finance" && (
        <main className="p-4 space-y-4">
          {/* Top Grand Summary */}
          <div className="grid grid-cols-3 gap-2.5">
            <div className="bg-slate-900 border border-slate-800 p-3 rounded-2xl">
              <div className="text-[10px] font-bold text-slate-400 uppercase">Total Billed</div>
              <div className="text-lg font-black text-white mt-0.5">₱{sessionFinancialSummary.grandTotal}</div>
            </div>
            <div className="bg-slate-900 border border-slate-800 p-3 rounded-2xl">
              <div className="text-[10px] font-bold text-slate-400 uppercase">Collected</div>
              <div className="text-lg font-black text-emerald-400 mt-0.5">₱{sessionFinancialSummary.collectedTotal}</div>
            </div>
            <div className="bg-slate-900 border border-slate-800 p-3 rounded-2xl">
              <div className="text-[10px] font-bold text-slate-400 uppercase">Pending</div>
              <div className="text-lg font-black text-amber-400 mt-0.5">₱{sessionFinancialSummary.pendingTotal}</div>
            </div>
          </div>

          {/* Itemized Fee Category Breakdown */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2.5">
            <h2 className="text-xs font-black uppercase tracking-wider text-slate-400">
              Revenue Division (By Fee Type)
            </h2>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="bg-slate-950 border border-slate-800 p-2.5 rounded-xl flex justify-between items-center">
                <span className="text-slate-400">Court Fee</span>
                <span className="font-black text-white">₱{sessionFinancialSummary.courtTotal}</span>
              </div>
              <div className="bg-slate-950 border border-slate-800 p-2.5 rounded-xl flex justify-between items-center">
                <span className="text-slate-400">QM Fee</span>
                <span className="font-black text-white">₱{sessionFinancialSummary.qmTotal}</span>
              </div>
              <div className="bg-slate-950 border border-slate-800 p-2.5 rounded-xl flex justify-between items-center">
                <span className="text-slate-400">Per-Game Fee</span>
                <span className="font-black text-white">₱{sessionFinancialSummary.perGameTotal}</span>
              </div>
              <div className="bg-slate-950 border border-slate-800 p-2.5 rounded-xl flex justify-between items-center">
                <span className="text-slate-400">Shuttle / Extra</span>
                <span className="font-black text-amber-400">₱{sessionFinancialSummary.shuttleTotal}</span>
              </div>
            </div>
          </div>

          {/* Player-by-Player Settlement Ledger */}
          <div className="space-y-2">
            <h2 className="text-xs font-black uppercase tracking-wider text-slate-400">
              Player Settlement Ledger ({enrichedPlayers.length})
            </h2>
            {enrichedPlayers.map(p => {
              const { courtTotal, qmTotal, perGameTotal, shuttleTotal, totalDue, totalPaid, balance, gamesPlayed } = p.fin;
              const isSettled = p.isSettled && balance === 0;

              return (
                <div key={p.id} className="bg-slate-900 border border-slate-800 rounded-2xl p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-sm text-white">{p.nickname}</span>
                        <span className="text-[11px] text-slate-400">({gamesPlayed} {gamesPlayed === 1 ? "game" : "games"})</span>
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        Total Due: <strong className="text-slate-200">₱{totalDue}</strong>
                        {totalPaid > 0 && (
                          <span className="ml-2 text-emerald-400">Paid: ₱{totalPaid} ({p.paymentMethod || "Cash"})</span>
                        )}
                      </div>
                    </div>

                    <div>
                      {balance > 0 ? (
                        <button
                          onClick={() => setSettleModalPlayer(p)}
                          className="bg-emerald-600 hover:bg-emerald-500 text-white font-black px-3 py-1.5 rounded-xl text-xs shadow"
                        >
                          Settle ₱{balance}
                        </button>
                      ) : isSettled ? (
                        <div className="flex items-center gap-1.5">
                          <span className="bg-emerald-950 text-emerald-400 border border-emerald-800 px-2.5 py-1 rounded-xl text-[11px] font-black">
                            ✓ Settled
                          </span>
                          <button
                            onClick={() => handleUnsettlePlayer(p.id)}
                            className="text-[10px] text-slate-500 hover:text-amber-400 underline"
                          >
                            Undo
                          </button>
                        </div>
                      ) : (
                        <span className="text-xs text-slate-500 font-semibold">₱0 Due</span>
                      )}
                    </div>
                  </div>

                  {/* Mini Divided Breakdown Pills */}
                  <div className="grid grid-cols-4 gap-1.5 pt-2 border-t border-slate-800/80 text-[10px] text-center">
                    <div className="bg-slate-950 py-1 px-1.5 rounded-lg">
                      <span className="text-slate-500 block">Court</span>
                      <span className="font-bold text-slate-300">₱{courtTotal}</span>
                    </div>
                    <div className="bg-slate-950 py-1 px-1.5 rounded-lg">
                      <span className="text-slate-500 block">QM</span>
                      <span className="font-bold text-slate-300">₱{qmTotal}</span>
                    </div>
                    <div className="bg-slate-950 py-1 px-1.5 rounded-lg">
                      <span className="text-slate-500 block">Game</span>
                      <span className="font-bold text-slate-300">₱{perGameTotal}</span>
                    </div>
                    <div className="bg-slate-950 py-1 px-1.5 rounded-lg">
                      <span className="text-slate-500 block">Shuttle</span>
                      <span className="font-bold text-amber-400">₱{shuttleTotal}</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Completed Match History */}
          {(session.completedMatches || []).length > 0 && (
            <div className="space-y-2 pt-2">
              <h2 className="text-xs font-black uppercase tracking-wider text-slate-400">
                Completed Matches ({session.completedMatches.length})
              </h2>
              {[...session.completedMatches].reverse().map((m, revIdx) => {
                const matchNum = session.completedMatches.length - revIdx;
                return (
                  <div key={m.id} className="bg-slate-900 border border-slate-800 rounded-xl p-3 text-xs space-y-1.5">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className="bg-slate-800 text-amber-400 font-black px-2 py-0.5 rounded">#{matchNum}</span>
                        <span className="text-slate-400 font-semibold">{m.courtName}</span>
                        <button
                          onClick={() => handleFlipCompletedWinner(m.id)}
                          className="text-[10px] bg-slate-800 hover:bg-slate-700 text-slate-300 px-2 py-0.5 rounded font-bold"
                          title="Flip W/L winner"
                        >
                          Flip W/L ⇄
                        </button>
                      </div>
                      <span className="text-[11px] font-bold text-slate-300">
                        Base: ₱{m.basePerGameFee || 0} {m.totalShuttle > 0 ? `+ Shuttle: ₱${m.totalShuttle}` : ""}
                      </span>
                    </div>
                    <div className="flex items-center justify-between pt-1">
                      <span className={m.winner === "A" ? "text-emerald-400 font-bold" : "text-slate-400"}>
                        {m.winner === "A" ? "🏆 [W] " : "[L] "}
                        {m.teamA.map(p => p.nickname).join(" & ")}
                      </span>
                      <span className="text-slate-600 font-bold">vs</span>
                      <span className={m.winner === "B" ? "text-emerald-400 font-bold" : "text-slate-400"}>
                        {m.teamB.map(p => p.nickname).join(" & ")}
                        {m.winner === "B" ? " [W] 🏆" : " [L]"}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </main>
      )}

      {/* ==================================================================== */}
      {/* TAB 4: SESSION SETUP & SAVED CLUB ROSTER                             */}
      {/* ==================================================================== */}
      {activeTab === "session" && (
        <main className="p-4 space-y-5">
          {/* Switch / Create Session */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-black uppercase tracking-wider text-slate-400">Active & Past Sessions</h2>
              <button
                onClick={() => setShowNewSessionModal(true)}
                className="bg-emerald-600 hover:bg-emerald-500 text-white font-bold px-3 py-1.5 rounded-xl text-xs"
              >
                + New Session
              </button>
            </div>
            <select
              value={activeSessionId}
              onChange={e => setActiveSessionId(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2.5 text-sm font-bold text-white"
            >
              {Object.values(sessions).map(s => (
                <option key={s.id} value={s.id}>
                  {s.name} ({(s.players || []).length} players · {(s.completedMatches || []).length} games)
                </option>
              ))}
            </select>
          </div>

          {/* Live Fee Rules Editor for Current Session */}
          <SessionFeeEditor
            fees={session.fees}
            onSaveFees={newFees => updateSession({ fees: newFees })}
          />

          {/* Saved Club Roster Manager */}
          <ClubRosterManager
            roster={clubRoster}
            setRoster={setClubRoster}
            onQuickAddToSession={player => handleAddPlayersToSession([player], false)}
            sessionPlayerNicks={new Set((session.players || []).map(p => p.nickname.trim().toLowerCase()))}
          />
        </main>
      )}

      {/* ==================================================================== */}
      {/* BOTTOM MOBILE NAVIGATION BAR                                         */}
      {/* ==================================================================== */}
      <nav className="fixed bottom-0 inset-x-0 z-30 bg-slate-950/95 backdrop-blur border-t border-slate-800 max-w-lg mx-auto">
        <div className="grid grid-cols-4 py-1.5">
          {[
            { id: "courts", label: "Courts", icon: "🏟️" },
            { id: "queue", label: "Pool & Queue", icon: "📋", badge: (session.matchQueue || []).length },
            { id: "finance", label: "Finance", icon: "💰" },
            { id: "session", label: "Setup & Roster", icon: "⚙️" }
          ].map(tab => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`flex flex-col items-center justify-center py-1 relative transition ${
                activeTab === tab.id ? "text-amber-400 font-black" : "text-slate-400 hover:text-slate-200 font-semibold"
              }`}
            >
              <span className="text-base">{tab.icon}</span>
              <span className="text-[10px] mt-0.5">{tab.label}</span>
              {tab.badge > 0 && (
                <span className="absolute top-0.5 right-5 bg-amber-500 text-slate-950 text-[9px] font-black px-1.5 rounded-full">
                  {tab.badge}
                </span>
              )}
            </button>
          ))}
        </div>
      </nav>

      {/* ==================================================================== */}
      {/* MODALS                                                               */}
      {/* ==================================================================== */}
      {showAddPlayerModal && (
        <AddPlayerModal
          roster={clubRoster}
          existingNicks={new Set((session.players || []).map(p => p.nickname.trim().toLowerCase()))}
          onClose={() => setShowAddPlayerModal(false)}
          onAdd={list => {
            handleAddPlayersToSession(list, true);
            setShowAddPlayerModal(false);
          }}
        />
      )}

      {showNewSessionModal && (
        <NewSessionModal
          onClose={() => setShowNewSessionModal(false)}
          onCreate={(name, courts, fees) => {
            const ns = createDefaultSession(name, courts, fees);
            setSessions(prev => ({ ...prev, [ns.id]: ns }));
            setActiveSessionId(ns.id);
            setShowNewSessionModal(false);
            setActiveTab("queue");
          }}
        />
      )}

      {finishModalCourt && (
        <FinishMatchModal
          court={finishModalCourt}
          basePerGameFee={Number(session.fees?.perGameFeeAmount) || 0}
          onClose={() => setFinishModalCourt(null)}
          onComplete={handleCompleteMatch}
        />
      )}

      {settleModalPlayer && (
        <SettlePlayerModal
          player={settleModalPlayer}
          onClose={() => setSettleModalPlayer(null)}
          onSettle={handleSettlePlayer}
        />
      )}

      {editingPlayerModal && (
        <EditPlayerModal
          player={editingPlayerModal}
          onClose={() => setEditingPlayerModal(null)}
          onSave={(id, newNick, newRating) => {
            updateSession(curr => ({
              ...curr,
              players: (curr.players || []).map(p =>
                p.id === id ? { ...p, nickname: newNick, rating: newRating } : p
              )
            }));
            setEditingPlayerModal(null);
          }}
          onDelete={id => {
            handleDeletePlayerFromSession(id);
            setEditingPlayerModal(null);
          }}
        />
      )}

      {swapQueueModal && (
        <SwapQueuePlayerModal
          availablePlayers={enrichedPlayers.filter(p => p.effectiveStatus === "available")}
          onClose={() => setSwapQueueModal(null)}
          onSelect={newP => handleSwapQueuedPlayer(swapQueueModal.matchId, swapQueueModal.slotIndex, newP)}
        />
      )}

      {showQRModal && (
        <QRCodeModal
          session={session}
          isOnline={isOnline && !!window.db}
          onClose={() => setShowQRModal(false)}
        />
      )}
    </div>
  );
}

// ============================================================================
// SUB-COMPONENT: FINISH MATCH MODAL (1-Tap W/L + 3-Mode Shuttlecock Split)
// ============================================================================
function FinishMatchModal({ court, basePerGameFee, onClose, onComplete }) {
  const m = court.currentMatch;
  const allPlayers = [...m.teamA, ...m.teamB];

  const [winner, setWinner] = useState("A"); // "A" | "B"
  const [splitMode, setSplitMode] = useState("equal"); // "equal" | "select" | "custom"
  const [totalShuttle, setTotalShuttle] = useState("");
  const [selectedPayerIds, setSelectedPayerIds] = useState(() => allPlayers.map(p => p.id));
  const [customAmounts, setCustomAmounts] = useState(() => {
    const map = {};
    allPlayers.forEach(p => { map[p.id] = ""; });
    return map;
  });

  const togglePayer = (id) => {
    setSelectedPayerIds(prev =>
      prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]
    );
  };

  // Compute live per-player shuttlecock share
  const computedShares = useMemo(() => {
    const shares = {};
    allPlayers.forEach(p => { shares[p.id] = 0; });

    if (splitMode === "equal") {
      const total = Math.max(0, Number(totalShuttle) || 0);
      const each = Math.round((total / 4) * 100) / 100;
      allPlayers.forEach(p => { shares[p.id] = each; });
    } else if (splitMode === "select") {
      const total = Math.max(0, Number(totalShuttle) || 0);
      const count = selectedPayerIds.length;
      const each = count > 0 ? Math.round((total / count) * 100) / 100 : 0;
      selectedPayerIds.forEach(id => { shares[id] = each; });
    } else if (splitMode === "custom") {
      allPlayers.forEach(p => {
        shares[p.id] = Math.max(0, Number(customAmounts[p.id]) || 0);
      });
    }
    return shares;
  }, [splitMode, totalShuttle, selectedPayerIds, customAmounts, allPlayers]);

  const totalExtra = Object.values(computedShares).reduce((s, v) => s + v, 0);

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-end sm:items-center justify-center p-3">
      <div className="bg-slate-900 border border-slate-800 rounded-3xl w-full max-w-md p-5 space-y-4 max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <h3 className="font-black text-base text-white">🏁 Finish Match · {court.name}</h3>
          <button onClick={onClose} className="text-slate-400 hover:text-white font-bold px-2">✕</button>
        </div>

        {/* 1-Tap W/L Winner Selector */}
        <div className="space-y-1.5">
          <label className="text-[11px] font-black uppercase tracking-wider text-slate-400">
            Tap Winning Team
          </label>
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => setWinner("A")}
              className={`p-3 rounded-2xl border text-left transition ${
                winner === "A"
                  ? "bg-emerald-950/70 border-emerald-500 ring-1 ring-emerald-500"
                  : "bg-slate-950 border-slate-800 opacity-75"
              }`}
            >
              <div className="flex items-center justify-between mb-1">
                <span className="text-[10px] font-black text-sky-400 uppercase">Team A</span>
                <span className={`text-[10px] font-black px-2 py-0.5 rounded-full ${
                  winner === "A" ? "bg-emerald-500 text-slate-950" : "bg-slate-800 text-slate-400"
                }`}>
                  {winner === "A" ? "🏆 WIN" : "LOSS"}
                </span>
              </div>
              <div className="text-xs font-bold text-white truncate">{m.teamA.map(p => p.nickname).join(" & ")}</div>
            </button>

            <button
              type="button"
              onClick={() => setWinner("B")}
              className={`p-3 rounded-2xl border text-left transition ${
                winner === "B"
                  ? "bg-emerald-950/70 border-emerald-500 ring-1 ring-emerald-500"
                  : "bg-slate-950 border-slate-800 opacity-75"
              }`}
            >
              <div className="flex items-center justify-between mb-1">
                <span className="text-[10px] font-black text-rose-400 uppercase">Team B</span>
                <span className={`text-[10px] font-black px-2 py-0.5 rounded-full ${
                  winner === "B" ? "bg-emerald-500 text-slate-950" : "bg-slate-800 text-slate-400"
                }`}>
                  {winner === "B" ? "🏆 WIN" : "LOSS"}
                </span>
              </div>
              <div className="text-xs font-bold text-white truncate">{m.teamB.map(p => p.nickname).join(" & ")}</div>
            </button>
          </div>
        </div>

        {/* 3-Mode Extra / Shuttlecock Fee Split */}
        <div className="bg-slate-950 border border-slate-800 rounded-2xl p-3.5 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-black text-amber-400">🏸 Extra / Shuttlecock Fee</span>
            <span className="text-[11px] text-slate-400">Base: ₱{basePerGameFee}/player</span>
          </div>

          {/* Mode Tabs */}
          <div className="grid grid-cols-3 gap-1 bg-slate-900 p-1 rounded-xl border border-slate-800 text-[11px] font-bold">
            <button
              type="button"
              onClick={() => setSplitMode("equal")}
              className={`py-1.5 rounded-lg transition ${splitMode === "equal" ? "bg-amber-500 text-slate-950" : "text-slate-400"}`}
            >
              Equal (÷4)
            </button>
            <button
              type="button"
              onClick={() => setSplitMode("select")}
              className={`py-1.5 rounded-lg transition ${splitMode === "select" ? "bg-amber-500 text-slate-950" : "text-slate-400"}`}
            >
              Select Payers
            </button>
            <button
              type="button"
              onClick={() => setSplitMode("custom")}
              className={`py-1.5 rounded-lg transition ${splitMode === "custom" ? "bg-amber-500 text-slate-950" : "text-slate-400"}`}
            >
              Custom ₱
            </button>
          </div>

          {/* Total Shuttle Input for Mode 1 & Mode 2 */}
          {(splitMode === "equal" || splitMode === "select") && (
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-slate-400">Total Cost (₱):</span>
                <input
                  type="number"
                  min="0"
                  step="5"
                  value={totalShuttle}
                  onChange={e => setTotalShuttle(e.target.value)}
                  placeholder="0"
                  className="flex-1 bg-slate-900 border border-slate-700 rounded-xl px-3 py-1.5 text-sm font-bold text-white"
                />
              </div>
              <div className="flex gap-1.5">
                {[0, 20, 40, 60, 80].map(preset => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setTotalShuttle(preset === 0 ? "" : String(preset))}
                    className="flex-1 py-1 bg-slate-900 hover:bg-slate-800 border border-slate-800 rounded-lg text-[11px] font-bold text-slate-300"
                  >
                    {preset === 0 ? "None" : `₱${preset}`}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Player Breakdown Rows */}
          <div className="space-y-1.5 pt-1">
            {allPlayers.map(p => {
              const checked = selectedPayerIds.includes(p.id);
              return (
                <div
                  key={p.id}
                  onClick={() => splitMode === "select" && togglePayer(p.id)}
                  className={`flex items-center justify-between px-3 py-2 rounded-xl border text-xs ${
                    splitMode === "select" ? "cursor-pointer" : ""
                  } ${
                    splitMode === "select" && !checked
                      ? "bg-slate-900/40 border-slate-800/60 text-slate-500"
                      : "bg-slate-900 border-slate-800 text-slate-200"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    {splitMode === "select" && (
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {}}
                        className="accent-amber-500 w-4 h-4"
                      />
                    )}
                    <span className="font-bold">{p.nickname}</span>
                  </div>

                  {splitMode === "custom" ? (
                    <div className="flex items-center gap-1">
                      <span className="text-slate-500">₱</span>
                      <input
                        type="number"
                        min="0"
                        step="5"
                        value={customAmounts[p.id]}
                        onChange={e => setCustomAmounts(prev => ({ ...prev, [p.id]: e.target.value }))}
                        placeholder="0"
                        className="w-20 bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-right font-bold text-white"
                      />
                    </div>
                  ) : (
                    <span className={`font-black ${computedShares[p.id] > 0 ? "text-amber-400" : "text-slate-500"}`}>
                      +₱{computedShares[p.id].toFixed(2)}
                    </span>
                  )}
                </div>
              );
            })}
          </div>

          {totalExtra > 0 && (
            <div className="text-right text-[11px] font-bold text-emerald-400">
              Total Shuttle Billed: ₱{totalExtra.toFixed(2)}
            </div>
          )}
        </div>

        <div className="flex gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="w-1/3 py-3 rounded-xl bg-slate-800 text-slate-300 font-bold text-xs"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onComplete({ courtId: court.id, winner, shuttleShares: computedShares })}
            className="w-2/3 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black text-xs uppercase tracking-wider shadow"
          >
            ✓ Complete & Save
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// SUB-COMPONENT: ADD PLAYER MODAL (Saved Roster, Quick Walk-In, & Bulk Paste)
// ============================================================================
function AddPlayerModal({ roster, existingNicks, onClose, onAdd }) {
  const [mode, setMode] = useState("roster"); // "roster" | "single" | "bulk"
  const [selectedRosterIds, setSelectedRosterIds] = useState([]);
  const [nick, setNick] = useState("");
  const [rating, setRating] = useState("Intermediate");
  const [bulkText, setBulkText] = useState("");

  const availableRoster = roster.filter(r => !existingNicks.has(r.nickname.trim().toLowerCase()));

  const toggleRoster = (id) => {
    setSelectedRosterIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (mode === "roster") {
      const list = availableRoster.filter(r => selectedRosterIds.includes(r.id));
      onAdd(list);
    } else if (mode === "single") {
      if (!nick.trim()) return;
      onAdd([{ nickname: nick.trim(), rating }]);
    } else if (mode === "bulk") {
      const lines = bulkText
        .split(/[\n,]+/)
        .map(s => s.trim())
        .filter(Boolean)
        .map(name => ({ nickname: name, rating: "Intermediate" }));
      onAdd(lines);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-end sm:items-center justify-center p-3">
      <div className="bg-slate-900 border border-slate-800 rounded-3xl w-full max-w-md p-5 space-y-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <h3 className="font-black text-base text-white">+ Add Players to Queue</h3>
          <button onClick={onClose} className="text-slate-400 hover:text-white font-bold px-2">✕</button>
        </div>

        <div className="grid grid-cols-3 gap-1 bg-slate-950 p-1 rounded-xl border border-slate-800 text-xs font-bold">
          <button
            type="button"
            onClick={() => setMode("roster")}
            className={`py-1.5 rounded-lg ${mode === "roster" ? "bg-amber-500 text-slate-950" : "text-slate-400"}`}
          >
            Saved Roster
          </button>
          <button
            type="button"
            onClick={() => setMode("single")}
            className={`py-1.5 rounded-lg ${mode === "single" ? "bg-amber-500 text-slate-950" : "text-slate-400"}`}
          >
            Quick Walk-In
          </button>
          <button
            type="button"
            onClick={() => setMode("bulk")}
            className={`py-1.5 rounded-lg ${mode === "bulk" ? "bg-amber-500 text-slate-950" : "text-slate-400"}`}
          >
            Bulk Paste
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === "roster" && (
            <div className="space-y-2 max-h-60 overflow-y-auto">
              {availableRoster.length === 0 ? (
                <p className="text-xs text-slate-500 text-center py-6">
                  All saved regulars are already in this session! Use Quick Walk-In or Bulk Paste.
                </p>
              ) : (
                availableRoster.map(r => {
                  const active = selectedRosterIds.includes(r.id);
                  const sk = window.getSkillInfo(r.rating);
                  return (
                    <div
                      key={r.id}
                      onClick={() => toggleRoster(r.id)}
                      className={`p-2.5 rounded-xl border flex items-center justify-between cursor-pointer text-xs ${
                        active ? "bg-emerald-950/60 border-emerald-500 text-white" : "bg-slate-950 border-slate-800 text-slate-300"
                      }`}
                    >
                      <span className="font-bold">{r.nickname}</span>
                      <span className={`text-[10px] font-black px-2 py-0.5 rounded border ${sk.color}`}>{sk.short}</span>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {mode === "single" && (
            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-400 font-bold mb-1">Nickname</label>
                <input
                  type="text"
                  required
                  autoFocus
                  value={nick}
                  onChange={e => setNick(e.target.value)}
                  placeholder="e.g. Carlo"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2.5 text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-slate-400 font-bold mb-1">Skill Tier</label>
                <select
                  value={rating}
                  onChange={e => setRating(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2.5 text-sm text-white"
                >
                  {window.SKILL_TIERS.map(t => (
                    <option key={t.id} value={t.id}>{t.id}</option>
                  ))}
                </select>
              </div>
            </div>
          )}

          {mode === "bulk" && (
            <div className="space-y-2 text-xs">
              <label className="block text-slate-400 font-bold">Paste Names (Comma or New Line separated)</label>
              <textarea
                rows="4"
                value={bulkText}
                onChange={e => setBulkText(e.target.value)}
                placeholder={"Juan\nMaria\nPedro, Ana"}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-sm text-white"
              />
            </div>
          )}

          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="w-1/3 py-2.5 rounded-xl bg-slate-800 text-slate-300 font-bold text-xs">
              Cancel
            </button>
            <button type="submit" className="w-2/3 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black text-xs">
              Add to Session
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ============================================================================
// SUB-COMPONENT: NEW SESSION MODAL (Flexible Court, QM, & Per-Game Fees)
// ============================================================================
function NewSessionModal({ onClose, onCreate }) {
  const [name, setName] = useState("");
  const [courts, setCourts] = useState(2);

  const [courtFeeMode, setCourtFeeMode] = useState("one_time");
  const [courtFeeAmount, setCourtFeeAmount] = useState(30);

  const [qmFeeMode, setQmFeeMode] = useState("none");
  const [qmFeeAmount, setQmFeeAmount] = useState(0);

  const [perGameFeeAmount, setPerGameFeeAmount] = useState(15);

  const handleSubmit = (e) => {
    e.preventDefault();
    onCreate(name.trim() || `Session ${new Date().toLocaleDateString()}`, courts, {
      courtFeeMode,
      courtFeeAmount,
      qmFeeMode,
      qmFeeAmount,
      perGameFeeAmount
    });
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-end sm:items-center justify-center p-3">
      <div className="bg-slate-900 border border-slate-800 rounded-3xl w-full max-w-md p-5 space-y-4 max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <h3 className="font-black text-base text-white">Create New Session</h3>
          <button onClick={onClose} className="text-slate-400 hover:text-white font-bold px-2">✕</button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
          <div className="grid grid-cols-3 gap-2">
            <div className="col-span-2">
              <label className="block text-slate-400 font-bold mb-1">Session Name</label>
              <input
                type="text"
                value={name}
                onChange={e => setName(e.target.value)}
                placeholder="e.g. Friday Smash"
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-white"
              />
            </div>
            <div>
              <label className="block text-slate-400 font-bold mb-1">Courts</label>
              <input
                type="number"
                min="1"
                max="12"
                value={courts}
                onChange={e => setCourts(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-white"
              />
            </div>
          </div>

          {/* Option A: Court Fee */}
          <div className="bg-slate-950 border border-slate-800 p-3 rounded-2xl space-y-2">
            <label className="block font-black text-slate-300">A. Court Fee</label>
            <div className="grid grid-cols-3 gap-1.5">
              {[
                { id: "none", label: "None (₱0)" },
                { id: "one_time", label: "One-Time" },
                { id: "per_game", label: "Per Game" }
              ].map(opt => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setCourtFeeMode(opt.id);
                    if (opt.id === "none") setCourtFeeAmount(0);
                  }}
                  className={`py-1.5 rounded-lg font-bold border ${
                    courtFeeMode === opt.id ? "bg-amber-500 text-slate-950 border-amber-500" : "bg-slate-900 border-slate-800 text-slate-400"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            {courtFeeMode !== "none" && (
              <input
                type="number"
                min="0"
                step="5"
                value={courtFeeAmount}
                onChange={e => setCourtFeeAmount(e.target.value)}
                placeholder="Amount (₱)"
                className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-white font-bold"
              />
            )}
          </div>

          {/* Option B: Per-Game Fee */}
          <div className="bg-slate-950 border border-slate-800 p-3 rounded-2xl space-y-2">
            <label className="block font-black text-slate-300">B. Default Per-Game Fee (₱ / Player)</label>
            <input
              type="number"
              min="0"
              step="5"
              value={perGameFeeAmount}
              onChange={e => setPerGameFeeAmount(e.target.value)}
              placeholder="0 (if charging only per match)"
              className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-white font-bold"
            />
            <p className="text-[10px] text-slate-500">Set to 0 if you only add shuttlecock fees on the Finish Match screen.</p>
          </div>

          {/* Option C: QM Fee */}
          <div className="bg-slate-950 border border-slate-800 p-3 rounded-2xl space-y-2">
            <label className="block font-black text-slate-300">C. QM Fee (Optional)</label>
            <div className="grid grid-cols-3 gap-1.5">
              {[
                { id: "none", label: "None (₱0)" },
                { id: "one_time", label: "One-Time" },
                { id: "per_game", label: "Per Game" }
              ].map(opt => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setQmFeeMode(opt.id);
                    if (opt.id === "none") setQmFeeAmount(0);
                  }}
                  className={`py-1.5 rounded-lg font-bold border ${
                    qmFeeMode === opt.id ? "bg-amber-500 text-slate-950 border-amber-500" : "bg-slate-900 border-slate-800 text-slate-400"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            {qmFeeMode !== "none" && (
              <input
                type="number"
                min="0"
                step="5"
                value={qmFeeAmount}
                onChange={e => setQmFeeAmount(e.target.value)}
                placeholder="QM Fee Amount (₱)"
                className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-white font-bold"
              />
            )}
          </div>

          <div className="flex gap-2 pt-2">
            <button type="button" onClick={onClose} className="w-1/3 py-2.5 rounded-xl bg-slate-800 text-slate-300 font-bold">
              Cancel
            </button>
            <button type="submit" className="w-2/3 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black">
              Start Session
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ============================================================================
// SUB-COMPONENT: SETTLE PLAYER MODAL
// ============================================================================
function SettlePlayerModal({ player, onClose, onSettle }) {
  const { balance, courtTotal, qmTotal, perGameTotal, shuttleTotal } = player.fin;
  const [amount, setAmount] = useState(String(balance));
  const [method, setMethod] = useState("Cash");
  const [markStopped, setMarkStopped] = useState(true);

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-end sm:items-center justify-center p-3">
      <div className="bg-slate-900 border border-slate-800 rounded-3xl w-full max-w-sm p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="font-black text-base text-white">Settle Dues · {player.nickname}</h3>
          <button onClick={onClose} className="text-slate-400 hover:text-white font-bold px-2">✕</button>
        </div>

        <div className="bg-slate-950 border border-slate-800 rounded-2xl p-3 space-y-1.5 text-xs">
          <div className="flex justify-between text-slate-400"><span>Court Fee:</span><span>₱{courtTotal}</span></div>
          <div className="flex justify-between text-slate-400"><span>QM Fee:</span><span>₱{qmTotal}</span></div>
          <div className="flex justify-between text-slate-400"><span>Per-Game Fee:</span><span>₱{perGameTotal}</span></div>
          <div className="flex justify-between text-amber-400"><span>Shuttle / Extra:</span><span>₱{shuttleTotal}</span></div>
          <div className="flex justify-between font-black text-sm text-white pt-1.5 border-t border-slate-800">
            <span>Remaining Balance:</span>
            <span className="text-emerald-400">₱{balance}</span>
          </div>
        </div>

        <div className="space-y-3 text-xs">
          <div>
            <label className="block text-slate-400 font-bold mb-1">Amount Collected (₱)</label>
            <input
              type="number"
              min="0"
              step="1"
              value={amount}
              onChange={e => setAmount(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-base font-black text-white"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            {["Cash", "GCash"].map(m => (
              <button
                key={m}
                type="button"
                onClick={() => setMethod(m)}
                className={`py-2 rounded-xl font-bold border ${
                  method === m ? "bg-amber-500 text-slate-950 border-amber-500" : "bg-slate-950 border-slate-800 text-slate-400"
                }`}
              >
                {m}
              </button>
            ))}
          </div>

          <label className="flex items-center gap-2 text-slate-300 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={markStopped}
              onChange={e => setMarkStopped(e.target.checked)}
              className="accent-emerald-500 w-4 h-4"
            />
            <span>Mark player as <strong>Stop / Done</strong> after full payment</span>
          </label>
        </div>

        <div className="flex gap-2">
          <button onClick={onClose} className="w-1/3 py-2.5 rounded-xl bg-slate-800 text-slate-300 font-bold text-xs">
            Cancel
          </button>
          <button
            onClick={() => onSettle(player.id, Number(amount) || 0, method, markStopped)}
            className="w-2/3 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black text-xs"
          >
            ✓ Confirm Payment
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// SUB-COMPONENT: EDIT / DELETE PLAYER MODAL
// ============================================================================
function EditPlayerModal({ player, onClose, onSave, onDelete }) {
  const [nick, setNick] = useState(player.nickname);
  const [rating, setRating] = useState(player.rating);

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-slate-900 border border-slate-800 rounded-3xl w-full max-w-sm p-5 space-y-4 text-xs">
        <div className="flex items-center justify-between">
          <h3 className="font-black text-base text-white">Edit Player</h3>
          <button onClick={onClose} className="text-slate-400 hover:text-white font-bold px-2">✕</button>
        </div>

        <div className="space-y-3">
          <div>
            <label className="block text-slate-400 font-bold mb-1">Nickname</label>
            <input
              type="text"
              value={nick}
              onChange={e => setNick(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white"
            />
          </div>
          <div>
            <label className="block text-slate-400 font-bold mb-1">Skill Tier</label>
            <select
              value={rating}
              onChange={e => setRating(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white"
            >
              {window.SKILL_TIERS.map(t => (
                <option key={t.id} value={t.id}>{t.id}</option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex gap-2 pt-2">
          <button
            type="button"
            onClick={() => onDelete(player.id)}
            className="px-3 py-2.5 rounded-xl bg-rose-950/80 border border-rose-800 text-rose-300 font-bold"
          >
            Delete
          </button>
          <button
            type="button"
            onClick={() => nick.trim() && onSave(player.id, nick.trim(), rating)}
            className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black"
          >
            Save Changes
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// SUB-COMPONENT: SWAP QUEUED PLAYER MODAL
// ============================================================================
function SwapQueuePlayerModal({ availablePlayers, onClose, onSelect }) {
  return (
    <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-slate-900 border border-slate-800 rounded-3xl w-full max-w-sm p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="font-black text-sm text-white">Swap With Available Player</h3>
          <button onClick={onClose} className="text-slate-400 hover:text-white font-bold px-2">✕</button>
        </div>
        <div className="max-h-64 overflow-y-auto space-y-1.5">
          {availablePlayers.length === 0 ? (
            <p className="text-xs text-slate-500 text-center py-4">No other available players right now.</p>
          ) : (
            availablePlayers.map(p => (
              <button
                key={p.id}
                onClick={() => onSelect(p)}
                className="w-full p-2.5 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-800 flex items-center justify-between text-xs"
              >
                <span className="font-bold text-white">{p.nickname}</span>
                <span className="text-slate-400">{window.getSkillInfo(p.rating).short}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// SUB-COMPONENT: SESSION FEE EDITOR (Inside Setup Tab)
// ============================================================================
function SessionFeeEditor({ fees, onSaveFees }) {
  const [localFees, setLocalFees] = useState(fees);
  useEffect(() => { setLocalFees(fees); }, [fees]);

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3 text-xs">
      <h2 className="font-black uppercase tracking-wider text-slate-400">Session Fee Settings</h2>

      <div className="grid grid-cols-2 gap-2.5">
        <div>
          <label className="block text-slate-400 mb-1">Court Fee Mode</label>
          <select
            value={localFees.courtFeeMode}
            onChange={e => setLocalFees({ ...localFees, courtFeeMode: e.target.value })}
            className="w-full bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-2 text-white"
          >
            <option value="none">None</option>
            <option value="one_time">One-Time</option>
            <option value="per_game">Per Game</option>
          </select>
        </div>
        <div>
          <label className="block text-slate-400 mb-1">Court Fee (₱)</label>
          <input
            type="number"
            min="0"
            value={localFees.courtFeeAmount}
            onChange={e => setLocalFees({ ...localFees, courtFeeAmount: Number(e.target.value) || 0 })}
            className="w-full bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-2 text-white font-bold"
          />
        </div>

        <div>
          <label className="block text-slate-400 mb-1">QM Fee Mode</label>
          <select
            value={localFees.qmFeeMode}
            onChange={e => setLocalFees({ ...localFees, qmFeeMode: e.target.value })}
            className="w-full bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-2 text-white"
          >
            <option value="none">None</option>
            <option value="one_time">One-Time</option>
            <option value="per_game">Per Game</option>
          </select>
        </div>
        <div>
          <label className="block text-slate-400 mb-1">QM Fee (₱)</label>
          <input
            type="number"
            min="0"
            value={localFees.qmFeeAmount}
            onChange={e => setLocalFees({ ...localFees, qmFeeAmount: Number(e.target.value) || 0 })}
            className="w-full bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-2 text-white font-bold"
          />
        </div>
      </div>

      <div>
        <label className="block text-slate-400 mb-1">Default Per-Game Fee (₱ / Player)</label>
        <input
          type="number"
          min="0"
          value={localFees.perGameFeeAmount}
          onChange={e => setLocalFees({ ...localFees, perGameFeeAmount: Number(e.target.value) || 0 })}
          className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-white font-bold"
        />
      </div>

      <button
        type="button"
        onClick={() => onSaveFees(localFees)}
        className="w-full py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black"
      >
        Update Session Fee Rules
      </button>
    </div>
  );
}

// ============================================================================
// SUB-COMPONENT: SAVED CLUB ROSTER MANAGER
// ============================================================================
function ClubRosterManager({ roster, setRoster, onQuickAddToSession, sessionPlayerNicks }) {
  const [newNick, setNewNick] = useState("");
  const [newRating, setNewRating] = useState("Intermediate");

  const handleAddRegular = (e) => {
    e.preventDefault();
    if (!newNick.trim()) return;
    setRoster(prev => [
      ...prev,
      { id: "r_" + Date.now(), nickname: newNick.trim(), rating: newRating }
    ]);
    setNewNick("");
  };

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3 text-xs">
      <h2 className="font-black uppercase tracking-wider text-slate-400">
        Saved Club Roster ({roster.length})
      </h2>

      <form onSubmit={handleAddRegular} className="flex gap-1.5">
        <input
          type="text"
          value={newNick}
          onChange={e => setNewNick(e.target.value)}
          placeholder="Regular's nickname..."
          className="flex-1 bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-2 text-white"
        />
        <select
          value={newRating}
          onChange={e => setNewRating(e.target.value)}
          className="bg-slate-950 border border-slate-800 rounded-xl px-2 py-2 text-white"
        >
          {window.SKILL_TIERS.map(t => (
            <option key={t.id} value={t.id}>{t.short}</option>
          ))}
        </select>
        <button type="submit" className="bg-emerald-600 text-white font-black px-3 rounded-xl">
          Save
        </button>
      </form>

      <div className="space-y-1.5 max-h-60 overflow-y-auto">
        {roster.map(r => {
          const alreadyIn = sessionPlayerNicks.has(r.nickname.trim().toLowerCase());
          return (
            <div key={r.id} className="bg-slate-950 border border-slate-800 px-3 py-2 rounded-xl flex items-center justify-between">
              <div>
                <span className="font-bold text-white">{r.nickname}</span>
                <span className="ml-2 text-[10px] text-slate-400">{window.getSkillInfo(r.rating).short}</span>
              </div>
              <div className="flex items-center gap-2">
                {alreadyIn ? (
                  <span className="text-[10px] text-emerald-400 font-bold">In Session</span>
                ) : (
                  <button
                    onClick={() => onQuickAddToSession(r)}
                    className="bg-slate-800 hover:bg-emerald-600 text-slate-200 hover:text-white px-2 py-1 rounded-lg text-[10px] font-bold"
                  >
                    + Queue
                  </button>
                )}
                <button
                  onClick={() => setRoster(prev => prev.filter(x => x.id !== r.id))}
                  className="text-slate-600 hover:text-rose-400"
                >
                  ✕
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ============================================================================
// SUB-COMPONENT: QR CODE MODAL
// ============================================================================
function QRCodeModal({ session, isOnline, onClose }) {
  const qrRef = useRef(null);
  const publicUrl = `${window.location.origin}${window.location.pathname}?view=public&session=${session.id}`;

  useEffect(() => {
    if (qrRef.current && window.QRCode) {
      qrRef.current.innerHTML = "";
      new window.QRCode(qrRef.current, {
        text: publicUrl,
        width: 210,
        height: 210,
        colorDark: "#020617",
        colorLight: "#ffffff"
      });
    }
  }, [publicUrl]);

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-slate-900 border border-slate-800 rounded-3xl w-full max-w-sm p-5 text-center space-y-4">
        <h3 className="font-black text-base text-white">Live Court & Queue QR</h3>
        <p className="text-xs text-slate-400">
          Players scan this QR to see active courts, upcoming matches, and available queue status—no account needed.
        </p>

        <div className="bg-white p-3.5 rounded-2xl w-fit mx-auto">
          <div ref={qrRef}></div>
        </div>

        {!isOnline && (
          <div className="bg-amber-950/70 border border-amber-700/60 text-amber-300 text-[11px] p-2.5 rounded-xl">
            Note: Add your Firebase keys in <code>config.js</code> for cross-device live QR syncing.
          </div>
        )}

        <div className="flex gap-2">
          <a
            href={publicUrl}
            target="_blank"
            rel="noreferrer"
            className="w-1/2 py-2.5 rounded-xl bg-amber-500 text-slate-950 font-black text-xs"
          >
            Preview Board ↗
          </a>
          <button
            onClick={onClose}
            className="w-1/2 py-2.5 rounded-xl bg-slate-800 text-slate-300 font-bold text-xs"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// SUB-COMPONENT: READ-ONLY PUBLIC QR BOARD (?view=public&session=ID)
// ============================================================================
function PublicLiveBoard({ session, now }) {
  const [search, setSearch] = useState("");

  if (!session) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6 text-center text-slate-400 text-sm">
        Waiting for Queue Master to publish live session data...
      </div>
    );
  }

  const playingIds = new Set();
  (session.courts || []).forEach(c => {
    if (c.currentMatch) {
      c.currentMatch.teamA.forEach(p => playingIds.add(p.id));
      c.currentMatch.teamB.forEach(p => playingIds.add(p.id));
    }
  });
  const queuedIds = new Set();
  (session.matchQueue || []).forEach(m => {
    m.teamA.forEach(p => queuedIds.add(p.id));
    m.teamB.forEach(p => queuedIds.add(p.id));
  });

  const availPlayers = (session.players || []).filter(
    p => p.status !== "stopped" && !playingIds.has(p.id) && !queuedIds.has(p.id)
  );

  const highlight = (nick) => search.trim() && nick.toLowerCase().includes(search.trim().toLowerCase());

  return (
    <div className="max-w-lg mx-auto min-h-screen p-4 pb-12 space-y-5 bg-slate-950">
      <header className="border-b border-slate-800 pb-3 flex items-center justify-between">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-xl">🏸</span>
            <h1 className="font-black text-lg text-white">{session.name}</h1>
          </div>
          <p className="text-[11px] text-emerald-400 font-semibold">Live Court & Queue Board (Read-Only)</p>
        </div>
        <span className="bg-emerald-950 text-emerald-400 border border-emerald-800 text-[10px] font-black px-2.5 py-1 rounded-full">
          LIVE
        </span>
      </header>

      <input
        type="text"
        value={search}
        onChange={e => setSearch(e.target.value)}
        placeholder="🔍 Highlight your name..."
        className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-amber-500"
      />

      {/* Active Courts */}
      <section className="space-y-2.5">
        <h2 className="text-xs font-black uppercase tracking-wider text-slate-400">Courts Status</h2>
        {(session.courts || []).map(court => {
          const m = court.currentMatch;
          return (
            <div key={court.id} className="bg-slate-900 border border-slate-800 rounded-2xl p-3.5">
              <div className="flex items-center justify-between mb-2">
                <span className="font-black text-sm text-white">{court.name}</span>
                {m ? (
                  <span className="text-[10px] font-black text-emerald-400 bg-emerald-950 px-2 py-0.5 rounded-full border border-emerald-800">
                    PLAYING · {formatDuration(now - (m.startedAt || now))}
                  </span>
                ) : (
                  <span className="text-[10px] font-bold text-slate-500 bg-slate-800 px-2 py-0.5 rounded-full">OPEN</span>
                )}
              </div>
              {m ? (
                <div className="bg-slate-950 p-2.5 rounded-xl border border-slate-800 flex items-center justify-between text-xs">
                  <div className="font-bold text-sky-300">
                    {m.teamA.map(p => (
                      <span key={p.id} className={highlight(p.nickname) ? "bg-amber-500 text-slate-950 px-1 rounded" : ""}>
                        {p.nickname}{" "}
                      </span>
                    ))}
                  </div>
                  <span className="text-slate-600 font-black">VS</span>
                  <div className="font-bold text-rose-300 text-right">
                    {m.teamB.map(p => (
                      <span key={p.id} className={highlight(p.nickname) ? "bg-amber-500 text-slate-950 px-1 rounded" : ""}>
                        {p.nickname}{" "}
                      </span>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="text-xs text-slate-500">Court ready for next match.</p>
              )}
            </div>
          );
        })}
      </section>

      {/* Upcoming Queue */}
      <section className="space-y-2">
        <h2 className="text-xs font-black uppercase tracking-wider text-amber-400">
          Upcoming Queue ({(session.matchQueue || []).length})
        </h2>
        {(session.matchQueue || []).length === 0 ? (
          <p className="text-xs text-slate-500 bg-slate-900 border border-slate-800 rounded-xl p-4 text-center">
            No matches queued yet.
          </p>
        ) : (
          session.matchQueue.map((m, idx) => (
            <div key={m.id} className="bg-slate-900 border border-slate-800 rounded-xl p-3 flex items-center gap-3 text-xs">
              <span className="bg-amber-500/20 text-amber-400 font-black px-2 py-1 rounded-lg">#{idx + 1}</span>
              <div className="flex-1 flex items-center justify-between">
                <span className="font-bold text-slate-200">{m.teamA.map(p => p.nickname).join(" & ")}</span>
                <span className="text-slate-600 font-bold">vs</span>
                <span className="font-bold text-slate-200">{m.teamB.map(p => p.nickname).join(" & ")}</span>
              </div>
            </div>
          ))
        )}
      </section>

      {/* Available Players */}
      <section className="space-y-2">
        <h2 className="text-xs font-black uppercase tracking-wider text-emerald-400">
          Available Players ({availPlayers.length})
        </h2>
        <div className="flex flex-wrap gap-1.5">
          {availPlayers.map(p => (
            <span
              key={p.id}
              className={`px-2.5 py-1 rounded-xl text-xs font-bold border ${
                highlight(p.nickname)
                  ? "bg-amber-500 text-slate-950 border-amber-400"
                  : "bg-slate-900 border-slate-800 text-slate-300"
              }`}
            >
              {p.nickname}
            </span>
          ))}
        </div>
      </section>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(<App />);
