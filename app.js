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
    status: "idle", // "idle" | "called" | "active"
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
      clubFeeMode: fees.clubFeeMode || "none", // "none" | "one_time" | "per_game"
      clubFeeAmount: Number(fees.clubFeeAmount) || 0,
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
  if (!ms || ms < 0) return "0m 00s";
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
// SESSION LEADERBOARD ENGINE (Rankings, Win%, Streaks, & Match Logs)
// ============================================================================
function computeSessionLeaderboard(session) {
  const players = session?.players || [];
  const matches = session?.completedMatches || [];

  const statsMap = new Map();
  players.forEach(p => {
    statsMap.set(p.id, {
      id: p.id,
      nickname: p.nickname,
      rating: p.rating,
      wins: 0,
      losses: 0,
      games: 0,
      streak: 0,
      matches: []
    });
  });

  matches.forEach((m, idx) => {
    const matchNumber = idx + 1;
    const teamA = m.teamA || [];
    const teamB = m.teamB || [];

    teamA.forEach(mp => {
      if (!statsMap.has(mp.id)) {
        statsMap.set(mp.id, { id: mp.id, nickname: mp.nickname, rating: mp.rating, wins: 0, losses: 0, games: 0, streak: 0, matches: [] });
      }
      const st = statsMap.get(mp.id);
      const isWin = m.winner === "A";
      st.games += 1;
      if (isWin) {
        st.wins += 1;
        st.streak += 1;
      } else {
        st.losses += 1;
        st.streak = 0;
      }
      st.matches.push({ ...m, matchNumber, isWin, myTeam: teamA, oppTeam: teamB });
    });

    teamB.forEach(mp => {
      if (!statsMap.has(mp.id)) {
        statsMap.set(mp.id, { id: mp.id, nickname: mp.nickname, rating: mp.rating, wins: 0, losses: 0, games: 0, streak: 0, matches: [] });
      }
      const st = statsMap.get(mp.id);
      const isWin = m.winner === "B";
      st.games += 1;
      if (isWin) {
        st.wins += 1;
        st.streak += 1;
      } else {
        st.losses += 1;
        st.streak = 0;
      }
      st.matches.push({ ...m, matchNumber, isWin, myTeam: teamB, oppTeam: teamA });
    });
  });

  return Array.from(statsMap.values())
    .map(st => {
      const winPct = st.games > 0 ? Math.round((st.wins / st.games) * 100) : 0;
      return {
        ...st,
        winPct,
        winPctStr: `${winPct}%`
      };
    })
    .sort((a, b) => {
      if ((a.games > 0) !== (b.games > 0)) return b.games - a.games;
      if (b.winPct !== a.winPct) return b.winPct - a.winPct;
      if (b.wins !== a.wins) return b.wins - a.wins;
      if (a.losses !== b.losses) return a.losses - b.losses;
      if (b.streak !== a.streak) return b.streak - a.streak;
      return a.nickname.localeCompare(b.nickname);
    });
}

// ============================================================================
// FINANCIAL ENGINE (Strictly Separated: Court, Club, QM, Per-Game, Shuttle)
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

  const enrichedMatches = playerMatches.map(m => {
    const inTeamA = (m.teamA || []).some(mp => mp.id === player.id);
    const isWin = (inTeamA && m.winner === "A") || (!inTeamA && m.winner === "B");
    if (isWin) wins++;
    else losses++;

    // Per-Game Fee strictly uses base per-game rate
    const matchBase = Number(m.basePerGameFee ?? fees.perGameFeeAmount ?? 0);
    const matchShuttle = Number(m.shuttleShares?.[player.id] ?? 0);
    const hasPlayerOverride = m.playerTotalOverrides && m.playerTotalOverrides[player.id] !== undefined;
    const matchTotalForPlayer = hasPlayerOverride
      ? Number(m.playerTotalOverrides[player.id])
      : Math.round((matchBase + matchShuttle) * 100) / 100;

    if (hasPlayerOverride) {
      const effectiveBase = Math.min(matchBase, matchTotalForPlayer);
      perGameTotal += effectiveBase;
      shuttleTotal += Math.max(0, Math.round((matchTotalForPlayer - effectiveBase) * 100) / 100);
    } else {
      perGameTotal += matchBase;
      shuttleTotal += matchShuttle;
    }

    return {
      ...m,
      inTeamA,
      isWin,
      matchBase,
      matchShuttle,
      matchTotalForPlayer
    };
  });

  // Court Fee calculation (One-time triggers only if gamesPlayed >= 1)
  let courtTotal = 0;
  const courtRate = Number(fees.courtFeeAmount) || 0;
  if (fees.courtFeeMode === "one_time" && hasPlayed) {
    courtTotal = courtRate;
  } else if (fees.courtFeeMode === "per_game") {
    courtTotal = gamesPlayed * courtRate;
  }

  // Club Fee calculation (One-time triggers only if gamesPlayed >= 1)
  let clubTotal = 0;
  const clubRate = Number(fees.clubFeeAmount) || 0;
  if (fees.clubFeeMode === "one_time" && hasPlayed) {
    clubTotal = clubRate;
  } else if (fees.clubFeeMode === "per_game") {
    clubTotal = gamesPlayed * clubRate;
  }

  // QM Fee calculation (One-time triggers only if gamesPlayed >= 1)
  let qmTotal = 0;
  const qmRate = Number(fees.qmFeeAmount) || 0;
  if (fees.qmFeeMode === "one_time" && hasPlayed) {
    qmTotal = qmRate;
  } else if (fees.qmFeeMode === "per_game") {
    qmTotal = gamesPlayed * qmRate;
  }

  const totalDue = Math.round((courtTotal + clubTotal + qmTotal + perGameTotal + shuttleTotal) * 100) / 100;
  const totalPaid = Math.round((Number(player.totalPaid) || 0) * 100) / 100;
  const balance = Math.max(0, Math.round((totalDue - totalPaid) * 100) / 100);

  return {
    gamesPlayed,
    wins,
    losses,
    matches: enrichedMatches,
    courtTotal,
    clubTotal,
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
  const publicPlayerId = urlParams.get("player");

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
      clubFeeMode: "none",
      clubFeeAmount: 0,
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

  // Public QR View state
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

  // Persist sessions to LocalStorage & mirror public snapshot to Firebase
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
        allowSelfJoin: current.allowSelfJoin !== false,
        updatedAt: Date.now(),
        courts: current.courts || [],
        matchQueue: current.matchQueue || [],
        completedMatches: (current.completedMatches || []).map(m => ({
          id: m.id,
          courtName: m.courtName,
          teamA: m.teamA,
          teamB: m.teamB,
          winner: m.winner
        })),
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
  const [activeTab, setActiveTab] = useState("courts"); // "courts" | "queue" | "leaderboard" | "finance" | "session"
  const [voiceEnabled, setVoiceEnabled] = useState(true);

  // Court Editing & Drag-to-Reorder States
  const [renamingCourtId, setRenamingCourtId] = useState(null);
  const [renamingCourtText, setRenamingCourtText] = useState("");
  const [draggedCourtIdx, setDraggedCourtIdx] = useState(null);
  const [liveFeeModalCourt, setLiveFeeModalCourt] = useState(null);

  // Pool & Queue Selection & Sorting
  const [selectedIds, setSelectedIds] = useState([]);
  const [sortBy, setSortBy] = useState("wait"); // "wait" | "games" | "rating" | "name"
  const [sortAsc, setSortAsc] = useState(false);
  const [poolSearch, setPoolSearch] = useState("");

  // Leaderboard Expandable Rows
  const [expandedLeaderboardIds, setExpandedLeaderboardIds] = useState({});

  // Finance Ledger Accordion, Search, Multi-Select & Completed Match Fee Modal State
  const [expandedPlayerIds, setExpandedPlayerIds] = useState({});
  const [editingHistoryMatch, setEditingHistoryMatch] = useState(null);
  const [financeSearch, setFinanceSearch] = useState("");
  const [financeFilter, setFinanceFilter] = useState("all"); // "all" | "unpaid" | "paid"
  const [showFeeBreakdown, setShowFeeBreakdown] = useState(false);
  const [selectedFinanceIds, setSelectedFinanceIds] = useState([]);
  const [showGroupSettleModal, setShowGroupSettleModal] = useState(false);
  const [playersSubTab, setPlayersSubTab] = useState("queue"); // "queue" | "leaderboard"
  const [showSettingsSheet, setShowSettingsSheet] = useState(false);
  const [joinRequests, setJoinRequests] = useState([]);

  useEffect(() => {
    setSelectedFinanceIds([]);
    setShowGroupSettleModal(false);
    setJoinRequests([]);
  }, [activeSessionId]);

  // Listen live for self-join requests from the public QR board
  useEffect(() => {
    if (isPublicView || !activeSessionId || !window.db || !isOnline) return;
    const ref = window.db
      .collection("qm_public_boards")
      .doc(activeSessionId)
      .collection("join_requests");
    const unsub = ref.onSnapshot(
      (snap) => {
        const pending = [];
        snap.forEach((doc) => {
          const data = doc.data() || {};
          if (data.status === "pending" && data.nickname) {
            pending.push({ id: doc.id, ...data });
          }
        });
        pending.sort((a, b) => (a.requestedAt || 0) - (b.requestedAt || 0));
        setJoinRequests(pending);
      },
      () => {}
    );
    return () => unsub();
  }, [activeSessionId, isPublicView, isOnline]);

  // Auto-approve pending self-join requests when enabled
  useEffect(() => {
    if (isPublicView || !session || !session.autoApproveJoin || joinRequests.length === 0) return;
    joinRequests.forEach((req) => {
      handleAddPlayersToSession(
        [{ id: req.playerId || req.id, nickname: req.nickname, rating: req.rating || "Intermediate" }],
        false
      );
      if (window.db && activeSessionId) {
        window.db
          .collection("qm_public_boards")
          .doc(activeSessionId)
          .collection("join_requests")
          .doc(req.id)
          .set({ status: "approved", handledAt: Date.now() }, { merge: true })
          .catch(() => {});
      }
    });
  }, [joinRequests, session?.autoApproveJoin, isPublicView, activeSessionId]);

  // Modals
  const [showAddPlayerModal, setShowAddPlayerModal] = useState(false);
  const [showNewSessionModal, setShowNewSessionModal] = useState(false);
  const [showEditSessionModal, setShowEditSessionModal] = useState(false);
  const [showQRModal, setShowQRModal] = useState(false);
  const [finishModalCourt, setFinishModalCourt] = useState(null);
  const [settleModalPlayer, setSettleModalPlayer] = useState(null);
  const [editingPlayerModal, setEditingPlayerModal] = useState(null);
  const [swapQueueModal, setSwapQueueModal] = useState(null);

  // ==========================================================================
  // PLAYER STATUS DERIVATION & LEADERBOARD COMPUTATION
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

  const sessionLeaderboard = useMemo(() => computeSessionLeaderboard(session), [session]);

  // Sorted & Filtered Pool Players
  const sortedPlayers = useMemo(() => {
    const q = poolSearch.trim().toLowerCase();
    const filtered = enrichedPlayers.filter(p => !q || p.nickname.toLowerCase().includes(q));
    const statusRank = { available: 1, queued: 2, playing: 3, stopped: 4, settled: 5 };

    return [...filtered].sort((a, b) => {
      const rA = statusRank[a.effectiveStatus] || 9;
      const rB = statusRank[b.effectiveStatus] || 9;
      if (rA !== rB) return rA - rB;

      let cmp = 0;
      if (sortBy === "wait") cmp = b.waitMs - a.waitMs;
      else if (sortBy === "games") cmp = a.fin.gamesPlayed - b.fin.gamesPlayed;
      else if (sortBy === "rating") cmp = window.getSkillInfo(b.rating).weight - window.getSkillInfo(a.rating).weight;
      else if (sortBy === "name") cmp = a.nickname.localeCompare(b.nickname);
      return sortAsc ? -cmp : cmp;
    });
  }, [enrichedPlayers, poolSearch, sortBy, sortAsc]);

  const handleSortToggle = (field) => {
    if (sortBy === field) setSortAsc(!sortAsc);
    else {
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
          id: item.id || `p_${timestamp}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
          nickname: cleanNick,
          rating: item.rating || "Intermediate",
          status: "available",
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
      if (prev.includes(player.id)) return prev.filter(id => id !== player.id);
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

  // Weighted 1-Tap Auto-Match
  const handleAutoMatch = () => {
    const avail = enrichedPlayers.filter(p => p.effectiveStatus === "available");
    if (avail.length < 4) {
      alert("Need at least 4 Available players to auto-build a match.");
      return;
    }

    const candidates = [...avail]
      .sort((a, b) => (a.fin.gamesPlayed - b.fin.gamesPlayed) || (b.waitMs - a.waitMs))
      .slice(0, Math.min(6, avail.length));

    let bestQuad = candidates.slice(0, 4);
    let bestPairing = {
      teamA: [bestQuad[0], bestQuad[3]],
      teamB: [bestQuad[1], bestQuad[2]]
    };
    let bestDiff = Infinity;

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

  // ==========================================================================
  // COURT ACTIONS: CALL -> START MATCH -> LIVE FEE -> FINISH / CANCEL
  // ==========================================================================
  const handleCallMatchToCourt = (courtId, matchId = null) => {
    if (!session || !(session.matchQueue || []).length) return;
    const idx = matchId ? session.matchQueue.findIndex(m => m.id === matchId) : 0;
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
          ? {
              ...c,
              status: "called",
              currentMatch: {
                ...match,
                calledAt: Date.now(),
                startedAt: null,
                liveShuttleConfig: {
                  splitMode: "per_player",
                  inputAmount: "",
                  selectedPayerIds: [...match.teamA, ...match.teamB].map(p => p.id),
                  customAmounts: {},
                  computedShares: {}
                }
              }
            }
          : c
      )
    }));

    if (voiceEnabled) {
      window.announceCourtMatch(targetCourt.name, match.teamA, match.teamB);
    }
  };

  const handleStartCourtMatch = (courtId) => {
    updateSession(curr => ({
      ...curr,
      courts: curr.courts.map(c =>
        c.id === courtId && c.currentMatch
          ? {
              ...c,
              status: "active",
              currentMatch: { ...c.currentMatch, startedAt: Date.now() }
            }
          : c
      )
    }));
  };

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
      courts: curr.courts.map(c =>
        c.id === courtId ? { ...c, status: "idle", currentMatch: null } : c
      )
    }));
  };

  const handleSaveLiveCourtFee = (courtId, liveConfig) => {
    updateSession(curr => ({
      ...curr,
      courts: curr.courts.map(c =>
        c.id === courtId && c.currentMatch
          ? {
              ...c,
              currentMatch: {
                ...c.currentMatch,
                liveShuttleConfig: liveConfig
              }
            }
          : c
      )
    }));
    setLiveFeeModalCourt(null);
  };

  const handleCompleteMatch = ({ courtId, winner, shuttleShares, feeConfig }) => {
    const court = session.courts.find(c => c.id === courtId);
    if (!court || !court.currentMatch) return;
    const match = court.currentMatch;
    const finishedAt = Date.now();
    const basePerGameFee = Number(session.fees?.perGameFeeAmount) || 0;
    const totalShuttle = Object.values(shuttleShares || {}).reduce((s, v) => s + (Number(v) || 0), 0);

    const completedRecord = {
      id: "cm_" + finishedAt,
      courtName: court.name,
      startedAt: match.startedAt || match.calledAt || finishedAt,
      finishedAt,
      teamA: match.teamA,
      teamB: match.teamB,
      winner, // "A" | "B"
      basePerGameFee,
      shuttleShares, // { [playerId]: amount }
      feeConfig: feeConfig || null,
      totalShuttle,
      playerTotalOverrides: {}
    };

    const participantIds = new Set([...match.teamA, ...match.teamB].map(p => p.id));

    updateSession(curr => ({
      ...curr,
      courts: curr.courts.map(c =>
        c.id === courtId ? { ...c, status: "idle", currentMatch: null } : c
      ),
      completedMatches: [...(curr.completedMatches || []), completedRecord],
      players: (curr.players || []).map(p =>
        participantIds.has(p.id)
          ? { ...p, waitSince: finishedAt, isSettled: false }
          : p
      )
    }));

    setFinishModalCourt(null);
  };

  const handleUpdateCompletedMatchFees = ({ matchId, shuttleShares, feeConfig }) => {
    const totalShuttle = Object.values(shuttleShares || {}).reduce((s, v) => s + (Number(v) || 0), 0);
    updateSession(curr => {
      const targetMatch = (curr.completedMatches || []).find(m => m.id === matchId);
      const participantIds = targetMatch
        ? new Set([...(targetMatch.teamA || []), ...(targetMatch.teamB || [])].map(p => p.id))
        : new Set();

      return {
        ...curr,
        completedMatches: (curr.completedMatches || []).map(m =>
          m.id === matchId
            ? {
                ...m,
                shuttleShares,
                feeConfig,
                totalShuttle,
                playerTotalOverrides: {}
              }
            : m
        ),
        players: (curr.players || []).map(p =>
          participantIds.has(p.id) ? { ...p, isSettled: false } : p
        )
      };
    });
    setEditingHistoryMatch(null);
  };

  // Update Session Name & Fees (Reflects immediately across all players, matches & ledgers)
  const handleUpdateSessionSettings = (newName, newFees) => {
    updateSession(curr => {
      const newPerGameRate = Number(newFees?.perGameFeeAmount) || 0;
      const updatedCompletedMatches = (curr.completedMatches || []).map(m => ({
        ...m,
        basePerGameFee: newPerGameRate
      }));
      const updatedSession = {
        ...curr,
        name: newName.trim() || curr.name,
        fees: newFees,
        completedMatches: updatedCompletedMatches
      };
      const updatedPlayers = (curr.players || []).map(p => {
        const fin = computePlayerFinancials(updatedSession, p);
        const stillSettled = p.isSettled && fin.balance === 0 && fin.totalDue > 0;
        return { ...p, isSettled: stillSettled };
      });
      return { ...updatedSession, players: updatedPlayers };
    });
    setShowEditSessionModal(false);
  };

  const handleSaveCourtName = (courtId) => {
    const trimmed = renamingCourtText.trim();
    if (!trimmed) {
      setRenamingCourtId(null);
      return;
    }
    updateSession(curr => ({
      ...curr,
      courts: (curr.courts || []).map(c =>
        c.id === courtId ? { ...c, name: trimmed } : c
      )
    }));
    setRenamingCourtId(null);
  };

  const handleReorderCourts = (fromIdx, toIdx) => {
    if (fromIdx === null || toIdx === null || fromIdx === toIdx) return;
    updateSession(curr => {
      const list = [...(curr.courts || [])];
      if (toIdx < 0 || toIdx >= list.length) return curr;
      const [moved] = list.splice(fromIdx, 1);
      list.splice(toIdx, 0, moved);
      return { ...curr, courts: list };
    });
  };

  const handleAddCourt = () => {
    updateSession(curr => {
      const nextNum = (curr.courts?.length || 0) + 1;
      return {
        ...curr,
        courts: [
          ...(curr.courts || []),
          { id: `c_${nextNum}_${Date.now()}`, name: `Court ${nextNum}`, status: "idle", currentMatch: null }
        ]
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

  const handleFlipCompletedWinner = (matchId) => {
    updateSession(curr => ({
      ...curr,
      completedMatches: (curr.completedMatches || []).map(m =>
        m.id === matchId ? { ...m, winner: m.winner === "A" ? "B" : "A" } : m
      )
    }));
  };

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
        return { ...m, teamA: [all[0], all[1]], teamB: [all[2], all[3]] };
      })
    }));
    setSwapQueueModal(null);
  };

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

  const handleGroupSettlePlayers = (playerIds, method, markStopped) => {
    const idSet = new Set(playerIds);
    updateSession(curr => ({
      ...curr,
      players: (curr.players || []).map(p => {
        if (!idSet.has(p.id)) return p;
        const fin = computePlayerFinancials(curr, p);
        if (fin.balance <= 0) return p;
        return {
          ...p,
          totalPaid: fin.totalDue,
          isSettled: true,
          paymentMethod: method || p.paymentMethod || "Cash",
          status: markStopped ? "stopped" : p.status
        };
      })
    }));
    setSelectedFinanceIds([]);
    setShowGroupSettleModal(false);
  };

  const handleApproveJoinRequest = (req) => {
    handleAddPlayersToSession(
      [{ id: req.playerId || req.id, nickname: req.nickname, rating: req.rating || "Intermediate" }],
      false
    );
    if (window.db && activeSessionId) {
      window.db
        .collection("qm_public_boards")
        .doc(activeSessionId)
        .collection("join_requests")
        .doc(req.id)
        .set({ status: "approved", handledAt: Date.now() }, { merge: true })
        .catch(() => {});
    }
  };

  const handleDeclineJoinRequest = (req) => {
    if (window.db && activeSessionId) {
      window.db
        .collection("qm_public_boards")
        .doc(activeSessionId)
        .collection("join_requests")
        .doc(req.id)
        .set({ status: "declined", handledAt: Date.now() }, { merge: true })
        .catch(() => {});
    }
  };

  // Session Financial Aggregates & Active Fee Category Flags
  const sessionFinancialSummary = useMemo(() => {
    let courtTotal = 0;
    let clubTotal = 0;
    let qmTotal = 0;
    let perGameTotal = 0;
    let shuttleTotal = 0;
    let grandTotal = 0;
    let collectedTotal = 0;
    let totalPlayerGames = 0;

    enrichedPlayers.forEach(p => {
      courtTotal += p.fin.courtTotal;
      clubTotal += p.fin.clubTotal;
      qmTotal += p.fin.qmTotal;
      perGameTotal += p.fin.perGameTotal;
      shuttleTotal += p.fin.shuttleTotal;
      grandTotal += p.fin.totalDue;
      collectedTotal += p.fin.totalPaid;
      totalPlayerGames += p.fin.gamesPlayed;
    });

    const fees = session?.fees || {};
    const courtRate = Number(fees.courtFeeAmount) || 0;
    const clubRate = Number(fees.clubFeeAmount) || 0;
    const qmRate = Number(fees.qmFeeAmount) || 0;
    const perGameRate = Number(fees.perGameFeeAmount) || 0;

    const hasCourtFee = (fees.courtFeeMode !== "none" && courtRate > 0) || courtTotal > 0;
    const hasClubFee = (fees.clubFeeMode !== "none" && clubRate > 0) || clubTotal > 0;
    const hasQmFee = (fees.qmFeeMode !== "none" && qmRate > 0) || qmTotal > 0;
    const hasPerGameFee = perGameRate > 0 || perGameTotal > 0;
    const hasShuttleFee = shuttleTotal > 0;

    const courtModeNote =
      fees.courtFeeMode === "one_time"
        ? `One-Time · ₱${courtRate}`
        : fees.courtFeeMode === "per_game"
        ? `Per Game · ₱${courtRate} × ${totalPlayerGames}G`
        : "";

    const clubModeNote =
      fees.clubFeeMode === "one_time"
        ? `One-Time · ₱${clubRate}`
        : fees.clubFeeMode === "per_game"
        ? `Per Game · ₱${clubRate} × ${totalPlayerGames}G`
        : "";

    const qmModeNote =
      fees.qmFeeMode === "one_time"
        ? `One-Time · ₱${qmRate}`
        : fees.qmFeeMode === "per_game"
        ? `Per Game · ₱${qmRate} × ${totalPlayerGames}G`
        : "";

    const pendingTotal = Math.max(0, Math.round((grandTotal - collectedTotal) * 100) / 100);
    return {
      courtTotal: Math.round(courtTotal * 100) / 100,
      clubTotal: Math.round(clubTotal * 100) / 100,
      qmTotal: Math.round(qmTotal * 100) / 100,
      perGameTotal: Math.round(perGameTotal * 100) / 100,
      shuttleTotal: Math.round(shuttleTotal * 100) / 100,
      grandTotal: Math.round(grandTotal * 100) / 100,
      collectedTotal: Math.round(collectedTotal * 100) / 100,
      pendingTotal,
      totalPlayerGames,
      courtFeeMode: fees.courtFeeMode || "none",
      courtRate,
      clubFeeMode: fees.clubFeeMode || "none",
      clubRate,
      qmFeeMode: fees.qmFeeMode || "none",
      qmRate,
      perGameRate,
      courtModeNote,
      clubModeNote,
      qmModeNote,
      hasCourtFee,
      hasClubFee,
      hasQmFee,
      hasPerGameFee,
      hasShuttleFee
    };
  }, [enrichedPlayers, session]);

  // ==========================================================================
  // PUBLIC QR LIVE BOARD (?view=public&session=ID)
  // ==========================================================================
  if (isPublicView) {
    return <PublicLiveBoard session={session} now={now} initialPlayerId={publicPlayerId} />;
  }

  if (!session) return null;

  const availCount = enrichedPlayers.filter(p => p.effectiveStatus === "available").length;
  const stoppedCount = enrichedPlayers.filter(p => p.effectiveStatus === "stopped" || p.effectiveStatus === "settled").length;

  return (
    <div className="max-w-lg mx-auto min-h-screen flex flex-col pb-16 bg-slate-950 text-xs">
      {/* B + D COMBINED HERO CREST HEADER (QR top-left, Settings top-right) */}
      <header className="sticky top-0 z-30 bg-slate-950/85 backdrop-blur-md border-b border-amber-500/20 px-4 pt-3 pb-2.5 text-center relative">
        <button
          type="button"
          onClick={() => setShowQRModal(true)}
          className="absolute left-3.5 top-3.5 bg-slate-900/90 hover:bg-slate-800 border border-amber-500/30 text-amber-200 px-2.5 py-1.5 rounded-lg text-[10px] font-bold flex items-center gap-1 shadow-sm"
          title="Open Public Live Board QR"
        >
          <span>📱</span> QR
        </button>

        <button
          type="button"
          onClick={() => setShowSettingsSheet(true)}
          title="Session, Fees, Roster & Voice Settings"
          className="absolute right-3.5 top-3.5 bg-slate-900/90 hover:bg-slate-800 border border-amber-500/30 text-amber-200 px-2.5 py-1.5 rounded-lg text-[11px] font-bold shadow-sm"
        >
          ⚙️
        </button>

        <button
          type="button"
          onClick={() => setShowSettingsSheet(true)}
          className="inline-flex flex-col items-center max-w-[68%] group"
          title="Open Session & Settings"
        >
          <svg className="w-11 h-11 mb-1 drop-shadow" viewBox="0 0 100 100" aria-hidden="true">
            <circle cx="50" cy="50" r="45" fill="#061813" stroke="#d4af37" strokeWidth="2.4" />
            <circle cx="50" cy="50" r="39" fill="none" stroke="#d4af37" strokeWidth="1" strokeOpacity="0.6" />
            <g fill="none" stroke="#d4af37" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
              <path d="M38 66 C38 74 62 74 62 66 Z" />
              <path d="M40 66 L30 34 L39 40 L44 26 L50 38 L56 26 L61 40 L70 34 L60 66" />
              <path d="M36 53 Q50 49 64 53" />
              <path d="M33 44 Q50 40 67 44" />
              <line x1="50" y1="38" x2="50" y2="66" strokeWidth="1.4" />
            </g>
          </svg>
          <div className="flex items-center justify-center gap-1 max-w-full">
            <h1 className="font-black text-sm text-slate-50 truncate group-hover:text-amber-300 transition">{session.name}</h1>
            <span className="text-slate-400 text-[10px] group-hover:text-amber-400 shrink-0">▾</span>
          </div>
          <div className="flex items-center justify-center gap-1.5 text-[10px] text-slate-400 mt-0.5">
            <span className={`inline-flex items-center gap-1 font-bold ${isOnline ? "text-emerald-400" : "text-amber-400"}`}>
              <span className={`w-1.5 h-1.5 rounded-full ${isOnline ? "bg-emerald-400" : "bg-amber-400"}`}></span>
              {isOnline ? "Live" : "Offline"}
            </span>
            <span>•</span>
            <span>{(session.courts || []).length}C</span>
            <span>•</span>
            <span>{enrichedPlayers.length}P</span>
            <span>•</span>
            <span>{(session.completedMatches || []).length}G</span>
          </div>
        </button>
      </header>

      {/* ==================================================================== */}
      {/* TAB 1: COURTS                                                        */}
      {/* ==================================================================== */}
      {activeTab === "courts" && (
        <main className="p-2.5 space-y-2.5">
          {joinRequests.length > 0 && !session.autoApproveJoin && (
            <div className="bg-amber-950/60 border border-amber-500/50 rounded-xl p-2.5 space-y-1.5">
              <div className="text-[10px] font-black uppercase tracking-wider text-amber-300">
                Join Requests ({joinRequests.length})
              </div>
              {joinRequests.map((req) => (
                <div key={req.id} className="flex items-center justify-between gap-2 bg-slate-950/70 border border-slate-800 rounded-lg px-2 py-1.5">
                  <div className="min-w-0 truncate">
                    <span className="font-bold text-white text-[11px]">{req.nickname}</span>
                    <span className="ml-1.5 text-[9px] text-slate-400">{req.rating || "Intermediate"}</span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleApproveJoinRequest(req)}
                      className="bg-emerald-600 hover:bg-emerald-500 text-white font-black px-2 py-0.5 rounded text-[9px]"
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeclineJoinRequest(req)}
                      className="bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold px-2 py-0.5 rounded text-[9px]"
                    >
                      Decline
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
          <div className="flex items-center justify-between bg-slate-900 border border-slate-800 px-2.5 py-1.5 rounded-xl text-[10px]">
            <div className="flex items-center gap-2 font-bold">
              <span className="text-emerald-400">AVAIL: {availCount}</span>
              <span className="text-slate-700">|</span>
              <span className="text-indigo-400">QUEUED: {(session.matchQueue || []).length}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                onClick={handleAutoMatch}
                disabled={availCount < 4}
                className="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white font-black px-2 py-1 rounded-lg text-[10px] transition"
              >
                ⚡ Auto
              </button>
              <button
                onClick={handleAddCourt}
                className="bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold px-2 py-1 rounded-lg text-[10px] border border-slate-700"
              >
                + Court
              </button>
            </div>
          </div>

          <div className="space-y-2">
            {(session.courts || []).map((court, cIdx) => {
              const m = court.currentMatch;
              const courtStatus = m ? (court.status === "called" ? "called" : "active") : "idle";
              const elapsed = m && courtStatus === "active" ? now - (m.startedAt || now) : 0;

              const liveShares = m?.liveShuttleConfig?.computedShares || {};
              const liveTotalExtra = Object.values(liveShares).reduce((s, v) => s + (Number(v) || 0), 0);

              return (
                <div
                  key={court.id}
                  draggable
                  onDragStart={() => setDraggedCourtIdx(cIdx)}
                  onDragOver={e => e.preventDefault()}
                  onDrop={() => {
                    handleReorderCourts(draggedCourtIdx, cIdx);
                    setDraggedCourtIdx(null);
                  }}
                  onDragEnd={() => setDraggedCourtIdx(null)}
                  className={`bg-slate-900 border rounded-xl overflow-hidden shadow transition ${
                    draggedCourtIdx === cIdx
                      ? "border-amber-500 opacity-60"
                      : courtStatus === "called"
                      ? "border-amber-500/60"
                      : courtStatus === "active"
                      ? "border-emerald-500/50"
                      : "border-slate-800"
                  }`}
                >
                  <div className="px-2.5 py-1.5 bg-slate-900/90 border-b border-slate-800/80 flex items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className="cursor-grab active:cursor-grabbing text-slate-500 hover:text-amber-400 text-xs select-none"
                        title="Drag to reorder courts"
                      >
                        ⋮⋮
                      </span>

                      {renamingCourtId === court.id ? (
                        <div className="flex items-center gap-1">
                          <input
                            type="text"
                            autoFocus
                            value={renamingCourtText}
                            onChange={e => setRenamingCourtText(e.target.value)}
                            onKeyDown={e => e.key === "Enter" && handleSaveCourtName(court.id)}
                            className="bg-slate-950 border border-amber-500 rounded px-1.5 py-0.5 text-[11px] font-black text-white w-24"
                          />
                          <button
                            onClick={() => handleSaveCourtName(court.id)}
                            className="bg-emerald-600 text-white text-[9px] font-bold px-1.5 py-0.5 rounded"
                          >
                            ✓
                          </button>
                          <button
                            onClick={() => setRenamingCourtId(null)}
                            className="bg-slate-800 text-slate-300 text-[9px] font-bold px-1.5 py-0.5 rounded"
                          >
                            ✕
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1 min-w-0">
                          <span className="font-black text-xs text-white uppercase tracking-wide truncate">
                            {court.name}
                          </span>
                          <button
                            onClick={() => {
                              setRenamingCourtId(court.id);
                              setRenamingCourtText(court.name);
                            }}
                            className="text-slate-500 hover:text-amber-400 text-[10px]"
                            title="Edit court name"
                          >
                            ✎
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {courtStatus === "called" && (
                        <span className="bg-amber-500/20 text-amber-300 border border-amber-500/40 text-[9px] font-black px-1.5 py-0.5 rounded-full animate-pulse">
                          CALLED
                        </span>
                      )}
                      {courtStatus === "active" && (
                        <span className="bg-emerald-500/20 text-emerald-400 border border-emerald-500/40 text-[9px] font-black px-1.5 py-0.5 rounded-full">
                          {formatDuration(elapsed)}
                        </span>
                      )}
                      {courtStatus === "idle" && (
                        <span className="bg-slate-800 text-slate-400 text-[9px] font-bold px-1.5 py-0.5 rounded-full">
                          OPEN
                        </span>
                      )}

                      {(session.courts || []).length > 1 && (
                        <div className="flex items-center gap-0.5">
                          <button
                            onClick={() => handleReorderCourts(cIdx, cIdx - 1)}
                            disabled={cIdx === 0}
                            className="text-[9px] bg-slate-800 hover:bg-slate-700 disabled:opacity-25 text-slate-300 px-1 py-0.5 rounded"
                          >
                            ▲
                          </button>
                          <button
                            onClick={() => handleReorderCourts(cIdx, cIdx + 1)}
                            disabled={cIdx === (session.courts || []).length - 1}
                            className="text-[9px] bg-slate-800 hover:bg-slate-700 disabled:opacity-25 text-slate-300 px-1 py-0.5 rounded"
                          >
                            ▼
                          </button>
                        </div>
                      )}

                      {courtStatus === "idle" && (session.courts || []).length > 1 && (
                        <button
                          onClick={() => handleRemoveCourt(court.id)}
                          className="text-slate-600 hover:text-rose-400 px-1 text-[10px]"
                        >
                          ✕
                        </button>
                      )}
                    </div>
                  </div>

                  {m ? (
                    <div className="p-2.5 space-y-2">
                      <div className="grid grid-cols-11 items-center gap-1.5 bg-slate-950 px-2.5 py-2 rounded-lg border border-slate-800/90">
                        <div className="col-span-5 space-y-0.5">
                          {m.teamA.map(p => (
                            <div key={p.id} className="text-[11px] font-bold text-sky-300 truncate">
                              {p.nickname} <span className="text-[9px] text-slate-500 font-normal">({window.getSkillInfo(p.rating).short})</span>
                            </div>
                          ))}
                        </div>
                        <div className="col-span-1 text-center font-black text-[10px] text-slate-600">VS</div>
                        <div className="col-span-5 space-y-0.5 text-right">
                          {m.teamB.map(p => (
                            <div key={p.id} className="text-[11px] font-bold text-rose-300 truncate">
                              <span className="text-[9px] text-slate-500 font-normal">({window.getSkillInfo(p.rating).short})</span> {p.nickname}
                            </div>
                          ))}
                        </div>
                      </div>

                      {courtStatus === "called" && (
                        <div className="grid grid-cols-12 gap-1.5">
                          <button
                            onClick={() => window.announceCourtMatch(court.name, m.teamA, m.teamB)}
                            className="col-span-4 bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-300 font-black py-1.5 rounded-lg text-[10px] uppercase"
                          >
                            📢 Again
                          </button>
                          <button
                            onClick={() => handleStartCourtMatch(court.id)}
                            className="col-span-5 bg-emerald-600 hover:bg-emerald-500 text-white font-black py-1.5 rounded-lg text-[10px] uppercase shadow"
                          >
                            ▶ Start Match
                          </button>
                          <button
                            onClick={() => handleCancelCourtMatch(court.id)}
                            className="col-span-3 bg-slate-800 hover:bg-rose-950/70 border border-slate-700 text-slate-300 hover:text-rose-300 font-bold py-1.5 rounded-lg text-[10px] uppercase"
                          >
                            ✕ Cancel
                          </button>
                        </div>
                      )}

                      {courtStatus === "active" && (
                        <div className="grid grid-cols-12 gap-1.5">
                          <button
                            onClick={() => setLiveFeeModalCourt(court)}
                            className="col-span-5 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-amber-300 font-bold py-1.5 px-2 rounded-lg text-[10px] flex items-center justify-center gap-1"
                          >
                            <span>🏸</span>
                            <span>{liveTotalExtra > 0 ? `₱${liveTotalExtra}` : "+ Fee"}</span>
                            <span className="text-[9px]">✎</span>
                          </button>

                          <button
                            onClick={() => setFinishModalCourt(court)}
                            className="col-span-5 bg-rose-600 hover:bg-rose-500 text-white font-black py-1.5 px-2 rounded-lg text-[10px] uppercase shadow"
                          >
                            🏁 Finish
                          </button>

                          <button
                            onClick={() => handleCancelCourtMatch(court.id)}
                            className="col-span-2 bg-slate-800 hover:bg-rose-950/70 border border-slate-700 text-slate-400 hover:text-rose-300 font-bold py-1.5 rounded-lg text-[10px]"
                            title="Cancel match"
                          >
                            ✕
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="p-2.5">
                      {(session.matchQueue || []).length > 0 ? (
                        <div className="flex items-center justify-between gap-2 bg-slate-950/80 border border-slate-800 rounded-lg px-2.5 py-1.5">
                          <div className="min-w-0 truncate text-[11px]">
                            <span className="text-[9px] font-black text-amber-400 mr-1.5">#1</span>
                            <span className="font-bold text-slate-200">{session.matchQueue[0].teamA.map(p => p.nickname).join("/")}</span>
                            <span className="text-slate-500 mx-1">vs</span>
                            <span className="font-bold text-slate-200">{session.matchQueue[0].teamB.map(p => p.nickname).join("/")}</span>
                          </div>
                          <button
                            onClick={() => handleCallMatchToCourt(court.id)}
                            className="shrink-0 bg-indigo-600 hover:bg-indigo-500 text-white font-black px-2.5 py-1 rounded-lg text-[10px] uppercase"
                          >
                            📢 Call
                          </button>
                        </div>
                      ) : (
                        <div className="text-center py-1.5 text-[11px] text-slate-500">
                          Court open · Queue a match in <strong>Pool & Queue</strong>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="space-y-1.5 pt-1">
            <div className="flex items-center justify-between">
              <h2 className="text-[10px] font-black uppercase tracking-wider text-slate-400">
                Up Next Queue ({(session.matchQueue || []).length})
              </h2>
              <button
                type="button"
                onClick={() => {
                  setPlayersSubTab("queue");
                  setActiveTab("players");
                }}
                className="text-[10px] font-bold text-amber-400 hover:underline"
              >
                + Build Match →
              </button>
            </div>
            {(session.matchQueue || []).length === 0 ? (
              <div className="bg-slate-900/60 border border-dashed border-slate-800 rounded-xl p-3 text-center text-[11px] text-slate-500">
                No matches queued yet. Tap <strong>⚡ Auto</strong> or <strong>+ Build Match</strong>.
              </div>
            ) : (
              <div>
            {(session.matchQueue || []).length > 0 && (
              <section className="space-y-1.5">
                <h2 className="text-[10px] font-black uppercase tracking-wider text-amber-400">
                  Queued Matches ({session.matchQueue.length})
                </h2>
                <div className="space-y-1.5">
                  {session.matchQueue.map((m, idx) => {
                    const openCourt = (session.courts || []).find(c => !c.currentMatch);
                    return (
                      <div key={m.id} className="bg-slate-900 border border-slate-800 rounded-xl p-2 space-y-1.5">
                        <div className="flex items-center justify-between">
                          <span className="bg-amber-500/20 text-amber-400 font-black px-1.5 py-0.5 rounded text-[10px]">
                            #{idx + 1}
                          </span>
                          <div className="flex items-center gap-1">
                            <button
                              onClick={() => handleMoveQueue(idx, -1)}
                              disabled={idx === 0}
                              className="px-1.5 py-0.5 bg-slate-800 rounded text-[9px] disabled:opacity-30"
                            >
                              ▲
                            </button>
                            <button
                              onClick={() => handleMoveQueue(idx, 1)}
                              disabled={idx === session.matchQueue.length - 1}
                              className="px-1.5 py-0.5 bg-slate-800 rounded text-[9px] disabled:opacity-30"
                            >
                              ▼
                            </button>
                            {openCourt && (
                              <button
                                onClick={() => handleCallMatchToCourt(openCourt.id, m.id)}
                                className="px-2 py-0.5 bg-indigo-600 hover:bg-indigo-500 text-white font-bold rounded text-[9px]"
                              >
                                📢 {openCourt.name}
                              </button>
                            )}
                            <button
                              onClick={() => handleDeleteQueuedMatch(m.id)}
                              className="px-1.5 py-0.5 bg-rose-950/60 text-rose-400 rounded text-[9px] font-bold"
                            >
                              ✕
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                          <div className="bg-slate-950 px-2 py-1 rounded-lg border border-sky-900/40 flex items-center justify-between gap-1">
                            {m.teamA.map((p, sIdx) => (
                              <button
                                key={p.id}
                                onClick={() => setSwapQueueModal({ matchId: m.id, slotIndex: sIdx })}
                                className="font-bold text-sky-300 hover:text-amber-400 truncate flex items-center gap-0.5"
                              >
                                <span className="truncate">{p.nickname}</span>
                                <span className="text-[9px] text-slate-500">⇄</span>
                              </button>
                            ))}
                          </div>
                          <div className="bg-slate-950 px-2 py-1 rounded-lg border border-rose-900/40 flex items-center justify-between gap-1">
                            {m.teamB.map((p, sIdx) => (
                              <button
                                key={p.id}
                                onClick={() => setSwapQueueModal({ matchId: m.id, slotIndex: sIdx + 2 })}
                                className="font-bold text-rose-300 hover:text-amber-400 truncate flex items-center gap-0.5"
                              >
                                <span className="truncate">{p.nickname}</span>
                                <span className="text-[9px] text-slate-500">⇄</span>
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
              </div>
            )}
          </div>
        </main>
      )}

      {/* ==================================================================== */}
      {/* TAB 2: PLAYERS (QUEUE POOL + LEADERBOARD)                            */}
      {/* ==================================================================== */}
      {activeTab === "players" && (
        <main className="flex-1 flex flex-col">
          <div className="sticky top-[104px] z-20 bg-slate-950/90 backdrop-blur-md border-b border-slate-800 px-3 pt-2 pb-1.5">
            <div className="grid grid-cols-2 gap-1 bg-slate-900 border border-slate-800 p-0.5 rounded-xl text-[11px] font-black">
              <button
                type="button"
                onClick={() => setPlayersSubTab("queue")}
                className={`py-1.5 rounded-lg transition ${
                  playersSubTab === "queue" ? "bg-amber-500 text-slate-950" : "text-slate-400 hover:text-white"
                }`}
              >
                Queue Pool ({availCount})
              </button>
              <button
                type="button"
                onClick={() => setPlayersSubTab("leaderboard")}
                className={`py-1.5 rounded-lg transition ${
                  playersSubTab === "leaderboard" ? "bg-amber-500 text-slate-950" : "text-slate-400 hover:text-white"
                }`}
              >
                Leaderboard
              </button>
            </div>
          </div>

          {playersSubTab === "queue" && (
            <div className="flex-1 flex flex-col">
              <div className="bg-slate-950/95 border-b border-slate-800 px-3 py-2 space-y-1.5">
            <div className="flex items-center justify-between gap-1.5">
              <div className="inline-flex items-center gap-1.5 bg-slate-900 border border-slate-800 px-2 py-1 rounded-lg text-[10px] font-black">
                <span className="text-emerald-400">AVAIL: {availCount}</span>
                {stoppedCount > 0 && (
                  <>
                    <span className="text-slate-700">|</span>
                    <span className="text-amber-400">⏹ {stoppedCount}</span>
                  </>
                )}
              </div>

              <div className="flex items-center gap-1">
                <button
                  onClick={() => setShowAddPlayerModal(true)}
                  className="bg-emerald-600 hover:bg-emerald-500 text-white font-black px-2 py-1 rounded-lg text-[10px]"
                >
                  + Add
                </button>
                <button
                  onClick={handleAutoMatch}
                  disabled={availCount < 4}
                  className="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white font-black px-2 py-1 rounded-lg text-[10px]"
                >
                  ⚡ Auto
                </button>
                <button
                  onClick={handleBuildManualMatch}
                  disabled={selectedIds.length !== 4}
                  className={`font-black px-2 py-1 rounded-lg text-[10px] transition ${
                    selectedIds.length === 4
                      ? "bg-amber-500 hover:bg-amber-400 text-slate-950"
                      : "bg-slate-800 text-slate-400"
                  }`}
                >
                  🏸 ({selectedIds.length}/4)
                </button>
              </div>
            </div>

            {selectedIds.length > 0 && (
              <div className="bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1 flex items-center justify-between text-[10px]">
                <div className="truncate">
                  <span className="text-sky-400 font-bold">
                    A: {[selectedIds[0], selectedIds[1]].filter(Boolean).map(id => enrichedPlayers.find(p => p.id === id)?.nickname).join("&") || "—"}
                  </span>
                  <span className="text-slate-500 mx-1.5">vs</span>
                  <span className="text-rose-400 font-bold">
                    B: {[selectedIds[2], selectedIds[3]].filter(Boolean).map(id => enrichedPlayers.find(p => p.id === id)?.nickname).join("&") || "—"}
                  </span>
                </div>
                <button onClick={() => setSelectedIds([])} className="text-rose-400 font-bold ml-2">✕</button>
              </div>
            )}

            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={poolSearch}
                onChange={e => setPoolSearch(e.target.value)}
                placeholder="Search player..."
                className="flex-1 bg-slate-900 border border-slate-800 rounded-lg px-2 py-1 text-[11px] text-white focus:outline-none focus:border-amber-500"
              />
              <div className="flex items-center gap-1 text-[9px] font-bold shrink-0">
                {[
                  { id: "wait", label: "Wait" },
                  { id: "games", label: "Games" },
                  { id: "rating", label: "Skill" },
                  { id: "name", label: "Name" }
                ].map(col => (
                  <button
                    key={col.id}
                    onClick={() => handleSortToggle(col.id)}
                    className={`px-1.5 py-1 rounded-lg border ${
                      sortBy === col.id
                        ? "bg-amber-500/20 border-amber-500/50 text-amber-300"
                        : "bg-slate-900 border-slate-800 text-slate-400"
                    }`}
                  >
                    {col.label}{sortBy === col.id ? (sortAsc ? "▲" : "▼") : ""}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="p-2.5 space-y-3">
            <section className="space-y-1.5">
              <div className="flex items-center justify-between text-[10px] text-slate-400">
                <span className="font-black uppercase tracking-wider">Player Pool ({enrichedPlayers.length})</span>
                <span>Tap Available to pick</span>
              </div>

              {sortedPlayers.length === 0 ? (
                <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 text-center space-y-2">
                  <p className="text-xs text-slate-400">No players in session yet.</p>
                  <button
                    onClick={() => setShowAddPlayerModal(true)}
                    className="bg-emerald-600 hover:bg-emerald-500 text-white font-bold px-3 py-1.5 rounded-lg text-[11px]"
                  >
                    + Add Players
                  </button>
                </div>
              ) : (
                <div className="space-y-1">
                  {sortedPlayers.map(p => {
                    const selIdx = selectedIds.indexOf(p.id);
                    const isSelected = selIdx !== -1;
                    const isTeamA = selIdx === 0 || selIdx === 1;
                    const isAvail = p.effectiveStatus === "available";
                    const skill = window.getSkillInfo(p.rating);

                    let cardStyle = "bg-slate-900 border-slate-800";
                    if (isSelected) {
                      cardStyle = isTeamA
                        ? "bg-sky-950/60 border-sky-500"
                        : "bg-rose-950/60 border-rose-500";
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
                        className={`px-2.5 py-1.5 rounded-xl border transition flex items-center justify-between gap-2 ${
                          isAvail ? "cursor-pointer" : "cursor-default"
                        } ${cardStyle}`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="font-bold text-[11px] text-white truncate">{p.nickname}</span>
                            <span className={`text-[9px] font-black px-1 py-0.2 rounded border ${skill.color}`}>
                              {skill.short}
                            </span>
                            <button
                              type="button"
                              onClick={e => {
                                e.stopPropagation();
                                setEditingPlayerModal(p);
                              }}
                              className="text-slate-500 hover:text-amber-400 text-[10px]"
                            >
                              ✎
                            </button>
                          </div>
                          <div className="flex items-center gap-2 text-[10px] text-slate-400">
                            <span>{p.fin.gamesPlayed}G ({p.fin.wins}W-{p.fin.losses}L)</span>
                            {isAvail && (
                              <>
                                <span>•</span>
                                <span className="text-amber-400/90">⏳ {formatDuration(p.waitMs)}</span>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0" onClick={e => e.stopPropagation()}>
                          {isSelected ? (
                            <button
                              onClick={() => handleToggleSelectPlayer(p)}
                              className={`px-2 py-1 rounded-lg text-[9px] font-black uppercase text-white ${
                                isTeamA ? "bg-sky-600" : "bg-rose-600"
                              }`}
                            >
                              {isTeamA ? `A #${selIdx + 1}` : `B #${selIdx - 1}`}
                            </button>
                          ) : (
                            <button
                              onClick={() => isAvail && handleToggleSelectPlayer(p)}
                              disabled={!isAvail}
                              className={`px-2 py-1 rounded-lg text-[9px] font-black uppercase border ${
                                statusBadgeMap[p.effectiveStatus] || "bg-slate-800 text-slate-400"
                              }`}
                            >
                              {p.effectiveStatus}
                            </button>
                          )}

                          {(p.effectiveStatus === "available" || p.effectiveStatus === "stopped" || p.effectiveStatus === "settled") && (
                            <button
                              onClick={() => handleTogglePlayerStopPlay(p.id)}
                              className={`px-1.5 py-1 rounded-lg text-[9px] font-bold border ${
                                p.status === "stopped"
                                  ? "bg-emerald-600/20 border-emerald-500/50 text-emerald-300"
                                  : "bg-slate-800 border-slate-700 text-slate-300"
                              }`}
                            >
                              {p.status === "stopped" ? "▶" : "⏹"}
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
            </div>
          )}

          {playersSubTab === "leaderboard" && (
            <div className="p-2.5 space-y-2.5">
          <div className="flex items-center justify-between bg-slate-900 border border-slate-800 px-3 py-2 rounded-xl">
            <div>
              <h2 className="text-xs font-black uppercase tracking-wider text-white">Session Leaderboard</h2>
              <p className="text-[10px] text-slate-400">Ranked by Win% & Wins · Tap player for match logs</p>
            </div>
            <span className="bg-amber-500/15 border border-amber-500/40 text-amber-400 font-black px-2 py-0.5 rounded-lg text-[10px]">
              {(session.completedMatches || []).length} Games
            </span>
          </div>

          {sessionLeaderboard.length === 0 ? (
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 text-center text-xs text-slate-500">
              No players in this session yet.
            </div>
          ) : (
            <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
              <table className="w-full text-left text-[11px]">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400 text-[10px] uppercase bg-slate-900/90">
                    <th className="py-2 px-2.5 font-black">Rank</th>
                    <th className="py-2 px-2 font-black">Player</th>
                    <th className="py-2 px-2 font-black text-center">W-L</th>
                    <th className="py-2 px-2 font-black text-center">Win%</th>
                    <th className="py-2 px-2.5 font-black text-right">Streak</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {sessionLeaderboard.map((p, idx) => {
                    const isExpanded = !!expandedLeaderboardIds[p.id];
                    const winRateColor =
                      p.games === 0
                        ? "text-slate-500 bg-slate-950 border-slate-800"
                        : p.winPct >= 70
                        ? "text-emerald-400 bg-emerald-500/10 border-emerald-500/30"
                        : p.winPct >= 50
                        ? "text-indigo-400 bg-indigo-500/10 border-indigo-500/30"
                        : p.winPct >= 35
                        ? "text-amber-400 bg-amber-500/10 border-amber-500/30"
                        : "text-rose-400 bg-rose-500/10 border-rose-500/30";

                    const rankColor =
                      idx === 0 && p.games > 0
                        ? "text-amber-400"
                        : idx === 1 && p.games > 0
                        ? "text-slate-200"
                        : idx === 2 && p.games > 0
                        ? "text-amber-600"
                        : "text-slate-500";

                    return (
                      <React.Fragment key={p.id}>
                        <tr
                          onClick={() => setExpandedLeaderboardIds(prev => ({ ...prev, [p.id]: !prev[p.id] }))}
                          className="hover:bg-slate-800/40 cursor-pointer transition"
                        >
                          <td className={`py-2 px-2.5 font-black ${rankColor}`}>
                            #{idx + 1}
                          </td>
                          <td className="py-2 px-2 font-bold text-white">
                            <div className="flex items-center gap-1">
                              <span className="text-[9px] text-slate-500">{isExpanded ? "▼" : "▶"}</span>
                              <span className="truncate">{p.nickname}</span>
                              <span className="text-[9px] text-slate-500 font-normal">({p.games}G)</span>
                            </div>
                          </td>
                          <td className="py-2 px-2 text-center font-mono font-bold text-slate-200">
                            {p.wins}-{p.losses}
                          </td>
                          <td className="py-2 px-2 text-center">
                            <span className={`inline-block font-mono font-bold text-[10px] px-1.5 py-0.5 rounded border ${winRateColor}`}>
                              {p.winPctStr}
                            </span>
                          </td>
                          <td className="py-2 px-2.5 text-right font-black text-amber-400 text-[10px]">
                            {p.streak >= 2 ? `🔥${p.streak}` : "—"}
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr className="bg-slate-950/80">
                            <td colSpan={5} className="p-2.5 space-y-1.5">
                              <div className="text-[9px] font-black uppercase text-slate-400">
                                {p.nickname}'s Match Log ({p.matches.length})
                              </div>
                              {p.matches.length === 0 ? (
                                <div className="text-[10px] text-slate-500 italic">No matches played yet.</div>
                              ) : (
                                <div className="space-y-1">
                                  {p.matches.map(m => (
                                    <div key={m.id} className="bg-slate-900 border border-slate-800 rounded-lg px-2 py-1.5 flex items-center justify-between gap-2 text-[10px]">
                                      <div className="flex items-center gap-1.5 shrink-0">
                                        <span className="text-amber-400 font-black">#{m.matchNumber}</span>
                                        <span className={`px-1.5 py-0.2 rounded font-black uppercase border ${
                                          m.isWin
                                            ? "bg-emerald-950 text-emerald-400 border-emerald-800"
                                            : "bg-rose-950 text-rose-400 border-rose-800"
                                        }`}>
                                          {m.isWin ? "W" : "L"}
                                        </span>
                                      </div>
                                      <div className="truncate text-slate-300">
                                        <span className="text-sky-300 font-bold">{m.myTeam.map(tp => tp.nickname).join("/")}</span>
                                        <span className="text-slate-600 mx-1">vs</span>
                                        <span className="text-rose-300">{m.oppTeam.map(tp => tp.nickname).join("/")}</span>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
            </div>
          )}
        </main>
      )}

      {/* ==================================================================== */}
      {/* TAB 3: PAY / FINANCE & SETTLEMENT (Court, Club, QM, Game, Shuttle)   */}
      {/* ==================================================================== */}
      {activeTab === "finance" && (
        <main className="p-2.5 space-y-2.5">
          {/* Compact Grand Summary */}
          <div className="grid grid-cols-3 gap-1.5">
            <div className="bg-slate-900 border border-slate-800 px-2.5 py-2 rounded-xl">
              <div className="text-[9px] font-bold text-slate-400 uppercase">Billed</div>
              <div className="text-sm font-black text-white">₱{sessionFinancialSummary.grandTotal}</div>
            </div>
            <div className="bg-slate-900 border border-slate-800 px-2.5 py-2 rounded-xl">
              <div className="text-[9px] font-bold text-slate-400 uppercase">Collected</div>
              <div className="text-sm font-black text-emerald-400">₱{sessionFinancialSummary.collectedTotal}</div>
            </div>
            <div className="bg-slate-900 border border-slate-800 px-2.5 py-2 rounded-xl">
              <div className="text-[9px] font-bold text-slate-400 uppercase">Pending</div>
              <div className="text-sm font-black text-amber-400">₱{sessionFinancialSummary.pendingTotal}</div>
            </div>
          </div>

          {/* Configured Revenue Division (Strictly separated; None is omitted) */}
          {(sessionFinancialSummary.hasCourtFee ||
            sessionFinancialSummary.hasClubFee ||
            sessionFinancialSummary.hasQmFee ||
            sessionFinancialSummary.hasPerGameFee ||
            sessionFinancialSummary.hasShuttleFee) && (
            <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
              <div className="px-2.5 py-2 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setShowFeeBreakdown(v => !v)}
                  className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-slate-300 hover:text-white"
                >
                  <span>Revenue Division</span>
                  <span className="text-slate-500">{showFeeBreakdown ? "▲" : "▼"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowEditSessionModal(true)}
                  className="text-[10px] font-bold text-amber-400 hover:underline"
                >
                  ✎ Edit Fees
                </button>
              </div>
              {showFeeBreakdown && (
              <div className="grid grid-cols-2 gap-1.5 text-[11px] px-2.5 pb-2.5 pt-0.5 border-t border-slate-800/80">
                {sessionFinancialSummary.hasCourtFee && (
                  <div className="bg-slate-950 border border-slate-800 px-2.5 py-1.5 rounded-lg flex justify-between items-center gap-1">
                    <div>
                      <span className="text-slate-300 font-bold block">Court Fee</span>
                      {sessionFinancialSummary.courtModeNote && (
                        <span className="text-[9px] text-slate-500 block">{sessionFinancialSummary.courtModeNote}</span>
                      )}
                    </div>
                    <span className="font-black text-white">₱{sessionFinancialSummary.courtTotal}</span>
                  </div>
                )}
                {sessionFinancialSummary.hasClubFee && (
                  <div className="bg-slate-950 border border-slate-800 px-2.5 py-1.5 rounded-lg flex justify-between items-center gap-1">
                    <div>
                      <span className="text-emerald-300 font-bold block">Club Fee</span>
                      {sessionFinancialSummary.clubModeNote && (
                        <span className="text-[9px] text-emerald-400/80 block">{sessionFinancialSummary.clubModeNote}</span>
                      )}
                    </div>
                    <span className="font-black text-emerald-300">₱{sessionFinancialSummary.clubTotal}</span>
                  </div>
                )}
                {sessionFinancialSummary.hasQmFee && (
                  <div className="bg-slate-950 border border-slate-800 px-2.5 py-1.5 rounded-lg flex justify-between items-center gap-1">
                    <div>
                      <span className="text-sky-300 font-bold block">QM Fee</span>
                      {sessionFinancialSummary.qmModeNote && (
                        <span className="text-[9px] text-sky-400/80 block">{sessionFinancialSummary.qmModeNote}</span>
                      )}
                    </div>
                    <span className="font-black text-sky-300">₱{sessionFinancialSummary.qmTotal}</span>
                  </div>
                )}
                {sessionFinancialSummary.hasPerGameFee && (
                  <div className="bg-slate-950 border border-slate-800 px-2.5 py-1.5 rounded-lg flex justify-between items-center gap-1">
                    <div>
                      <span className="text-slate-300 font-bold block">Per-Game Fee</span>
                      <span className="text-[9px] text-slate-500 block">
                        ₱{sessionFinancialSummary.perGameRate} × {sessionFinancialSummary.totalPlayerGames}G
                      </span>
                    </div>
                    <span className="font-black text-white">₱{sessionFinancialSummary.perGameTotal}</span>
                  </div>
                )}
                {sessionFinancialSummary.hasShuttleFee && (
                  <div className="bg-slate-950 border border-slate-800 px-2.5 py-1.5 rounded-lg flex justify-between items-center gap-1">
                    <div>
                      <span className="text-amber-400 font-bold block">Shuttle / Extra</span>
                      <span className="text-[9px] text-slate-500 block">Match add-ons</span>
                    </div>
                    <span className="font-black text-amber-400">₱{sessionFinancialSummary.shuttleTotal}</span>
                  </div>
                )}
              </div>
              )}
            </div>
          )}

          {/* Player-by-Player Settlement Ledger */}
          {(() => {
            const financeQuery = financeSearch.trim().toLowerCase();
            const unpaidCount = enrichedPlayers.filter(p => p.fin.balance > 0).length;
            const paidCount = enrichedPlayers.filter(p => p.isSettled && p.fin.balance === 0).length;
            const filteredFinancePlayers = enrichedPlayers.filter(p => {
              if (financeFilter === "unpaid" && p.fin.balance <= 0) return false;
              if (financeFilter === "paid" && !(p.isSettled && p.fin.balance === 0)) return false;
              if (financeQuery && !(p.nickname || "").toLowerCase().includes(financeQuery)) return false;
              return true;
            });
            const selectedUnpaidPlayers = enrichedPlayers.filter(
              p => selectedFinanceIds.includes(p.id) && p.fin.balance > 0
            );
            const selectedTotalBalance = Math.round(
              selectedUnpaidPlayers.reduce((sum, p) => sum + p.fin.balance, 0) * 100
            ) / 100;
            const toggleFinanceSelect = (playerId) => {
              setSelectedFinanceIds(prev =>
                prev.includes(playerId) ? prev.filter(id => id !== playerId) : [...prev, playerId]
              );
            };

            return (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <h2 className="text-[10px] font-black uppercase tracking-wider text-slate-400">
                Settlement Ledger ({financeQuery ? `${filteredFinancePlayers.length}/${enrichedPlayers.length}` : enrichedPlayers.length})
              </h2>
              <span className="text-[10px] text-slate-500">Tap row for game history</span>
            </div>

            {/* Search player name */}
            <div className="relative flex items-center">
              <input
                type="text"
                value={financeSearch}
                onChange={e => setFinanceSearch(e.target.value)}
                placeholder="Search player name..."
                className="w-full bg-slate-900 border border-slate-800 rounded-xl pl-3 pr-8 py-1.5 text-[11px] text-white placeholder-slate-500 focus:outline-none focus:border-amber-500"
              />
              {financeSearch && (
                <button
                  type="button"
                  onClick={() => setFinanceSearch("")}
                  aria-label="Clear search"
                  className="absolute right-2.5 text-slate-400 hover:text-white text-xs font-bold"
                >
                  ✕
                </button>
              )}
            </div>

            {/* Quick status filter chips */}
            <div className="flex items-center gap-1.5 text-[10px] font-bold">
              {[
                { id: "all", label: `All (${enrichedPlayers.length})` },
                { id: "unpaid", label: `Unpaid (${unpaidCount})` },
                { id: "paid", label: `Paid (${paidCount})` }
              ].map(f => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFinanceFilter(f.id)}
                  className={`px-2.5 py-1 rounded-full border transition ${
                    financeFilter === f.id
                      ? "bg-amber-500/20 border-amber-500/50 text-amber-300"
                      : "bg-slate-900 border-slate-800 text-slate-400 hover:text-white"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            {/* Multi-Select Group Payment Bar */}
            {selectedUnpaidPlayers.length > 0 && (
              <div className="sticky top-1 z-20 bg-emerald-950/95 backdrop-blur border border-emerald-500/60 rounded-xl px-2.5 py-2 flex items-center justify-between gap-2 shadow-lg">
                <div className="text-[11px] text-emerald-200 min-w-0">
                  <span className="font-black text-white">{selectedUnpaidPlayers.length} selected</span>
                  <span className="mx-1 text-emerald-500">·</span>
                  <span className="font-black text-emerald-300">₱{selectedTotalBalance}</span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setSelectedFinanceIds([])}
                    className="px-2 py-1 rounded-lg bg-slate-900/90 border border-slate-700 text-slate-300 text-[10px] font-bold hover:text-white"
                  >
                    Clear ✕
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowGroupSettleModal(true)}
                    className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] font-black shadow"
                  >
                    Pay Together (₱{selectedTotalBalance})
                  </button>
                </div>
              </div>
            )}

            {filteredFinancePlayers.length === 0 ? (
              <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 text-center text-[11px] text-slate-500">
                No players match "{financeSearch.trim()}".
              </div>
            ) : filteredFinancePlayers.map(p => {
              const { courtTotal, clubTotal, qmTotal, perGameTotal, shuttleTotal, totalDue, totalPaid, balance, gamesPlayed, wins, losses, matches } = p.fin;
              const isSettled = p.isSettled && balance === 0;
              const isExpanded = !!expandedPlayerIds[p.id];
              const isSelected = balance > 0 && selectedFinanceIds.includes(p.id);

              const activePills = [];
              if (sessionFinancialSummary.hasCourtFee) {
                const cNote =
                  sessionFinancialSummary.courtFeeMode === "one_time"
                    ? "1x"
                    : sessionFinancialSummary.courtFeeMode === "per_game"
                    ? `${gamesPlayed}G`
                    : "";
                activePills.push({
                  label: cNote ? `Court (${cNote})` : "Court",
                  val: courtTotal
                });
              }
              if (sessionFinancialSummary.hasClubFee) {
                const clNote =
                  sessionFinancialSummary.clubFeeMode === "one_time"
                    ? "1x"
                    : sessionFinancialSummary.clubFeeMode === "per_game"
                    ? `${gamesPlayed}G`
                    : "";
                activePills.push({
                  label: clNote ? `Club (${clNote})` : "Club",
                  val: clubTotal,
                  isClub: true
                });
              }
              if (sessionFinancialSummary.hasQmFee) {
                const qNote =
                  sessionFinancialSummary.qmFeeMode === "one_time"
                    ? "1x"
                    : sessionFinancialSummary.qmFeeMode === "per_game"
                    ? `${gamesPlayed}G`
                    : "";
                activePills.push({
                  label: qNote ? `QM (${qNote})` : "QM",
                  val: qmTotal,
                  isQm: true
                });
              }
              if (sessionFinancialSummary.hasPerGameFee) {
                activePills.push({
                  label: `Game (${gamesPlayed}G)`,
                  val: perGameTotal
                });
              }
              if (sessionFinancialSummary.hasShuttleFee || shuttleTotal > 0) {
                activePills.push({
                  label: "Shuttle",
                  val: shuttleTotal,
                  highlight: true
                });
              }

              return (
                <div
                  key={p.id}
                  className={`bg-slate-900 border rounded-xl overflow-hidden transition ${
                    isSelected ? "border-emerald-500/70 bg-emerald-950/20" : "border-slate-800"
                  }`}
                >
                  <div
                    onClick={() => setExpandedPlayerIds(prev => ({ ...prev, [p.id]: !prev[p.id] }))}
                    className="p-2.5 space-y-1.5 cursor-pointer hover:bg-slate-900/70 transition"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-start gap-2 min-w-0">
                        {balance > 0 && (
                          <div onClick={e => e.stopPropagation()} className="pt-0.5 shrink-0">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => toggleFinanceSelect(p.id)}
                              aria-label={`Select ${p.nickname} for group payment`}
                              className="w-3.5 h-3.5 accent-emerald-500 cursor-pointer"
                            />
                          </div>
                        )}
                        <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-bold text-xs text-white">{p.nickname}</span>
                          <span className="text-[10px] text-slate-400">
                            ({gamesPlayed}G · {wins}W-{losses}L)
                          </span>
                          <span className="text-[9px] text-slate-500">{isExpanded ? "▲" : "▼"}</span>
                        </div>
                        <div className="text-[10px] text-slate-400">
                          Due: <strong className="text-slate-200">₱{totalDue}</strong>
                          {totalPaid > 0 && (
                            <span className="ml-1.5 text-emerald-400">Paid: ₱{totalPaid} ({p.paymentMethod || "Cash"})</span>
                          )}
                        </div>
                        </div>
                      </div>

                      <div onClick={e => e.stopPropagation()}>
                        {balance > 0 ? (
                          <button
                            onClick={() => setSettleModalPlayer(p)}
                            className="bg-emerald-600 hover:bg-emerald-500 text-white font-black px-2.5 py-1 rounded-lg text-[10px] shadow"
                          >
                            Settle ₱{balance}
                          </button>
                        ) : isSettled ? (
                          <div className="flex items-center gap-1">
                            <span className="bg-emerald-950 text-emerald-400 border border-emerald-800 px-2 py-0.5 rounded-lg text-[10px] font-black">
                              ✓ Settled
                            </span>
                            <button
                              onClick={() => handleUnsettlePlayer(p.id)}
                              className="text-[9px] text-slate-500 hover:text-amber-400 underline"
                            >
                              Undo
                            </button>
                          </div>
                        ) : (
                          <span className="text-[10px] text-slate-500 font-semibold">₱0 Due</span>
                        )}
                      </div>
                    </div>

                    {activePills.length > 0 && (
                      <div
                        style={{ gridTemplateColumns: `repeat(${activePills.length}, minmax(0, 1fr))` }}
                        className="grid gap-1 pt-1.5 border-t border-slate-800/80 text-[9px] text-center"
                      >
                        {activePills.map(pill => (
                          <div key={pill.label} className="bg-slate-950 py-0.5 px-1 rounded">
                            <span
                              className={`block ${
                                pill.isQm
                                  ? "text-sky-400"
                                  : pill.isClub
                                  ? "text-emerald-400"
                                  : "text-slate-500"
                              }`}
                            >
                              {pill.label}
                            </span>
                            <span
                              className={`font-bold ${
                                pill.highlight
                                  ? "text-amber-400"
                                  : pill.isQm
                                  ? "text-sky-300"
                                  : pill.isClub
                                  ? "text-emerald-300"
                                  : "text-slate-300"
                              }`}
                            >
                              ₱{pill.val}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {isExpanded && (
                    <div className="bg-slate-950/90 border-t border-slate-800 p-2.5 space-y-1.5">
                      <div className="text-[9px] font-black uppercase tracking-wider text-slate-400">
                        {p.nickname}'s Game History ({matches.length})
                      </div>

                      {matches.length === 0 ? (
                        <p className="text-[10px] text-slate-500 italic">No games played yet.</p>
                      ) : (
                        <div className="space-y-1.5">
                          {matches.map(m => (
                            <div key={m.id} className="bg-slate-900 border border-slate-800 rounded-lg p-2 text-[11px] space-y-1">
                              <div className="flex items-center justify-between gap-1.5">
                                <div className="flex items-center gap-1.5">
                                  <span className="bg-slate-800 text-amber-400 font-black px-1.5 py-0.2 rounded text-[9px]">
                                    #{m.matchNumber}
                                  </span>
                                  <span className="text-slate-400 text-[10px]">{m.courtName}</span>

                                  <button
                                    type="button"
                                    onClick={() => handleFlipCompletedWinner(m.id)}
                                    title="Tap to flip W / L"
                                    className={`px-1.5 py-0.2 rounded text-[9px] font-black uppercase border transition ${
                                      m.isWin
                                        ? "bg-emerald-950 text-emerald-400 border-emerald-700"
                                        : "bg-rose-950 text-rose-400 border-rose-700"
                                    }`}
                                  >
                                    {m.isWin ? "W" : "L"} ⇄
                                  </button>
                                </div>

                                <button
                                  type="button"
                                  onClick={() => setEditingHistoryMatch(m)}
                                  className="bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 font-bold px-1.5 py-0.2 rounded text-[10px] flex items-center gap-1"
                                  title="Edit fee setup for all 4 players"
                                >
                                  <span>₱{m.matchTotalForPlayer}</span>
                                  <span className="text-[8px]">✎</span>
                                </button>
                              </div>

                              <div className="text-[10px] text-slate-300 flex items-center justify-between">
                                <span className={m.winner === "A" ? "text-emerald-400 font-semibold" : "text-slate-400"}>
                                  {m.teamA.map(tp => tp.nickname).join(" & ")}
                                </span>
                                <span className="text-slate-600 font-bold mx-1">vs</span>
                                <span className={m.winner === "B" ? "text-emerald-400 font-semibold" : "text-slate-400"}>
                                  {m.teamB.map(tp => tp.nickname).join(" & ")}
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
            );
          })()}
        </main>
      )}

      {/* ==================================================================== */}
      {/* SLIDE-UP SESSION & SETTINGS SHEET (Session, Fees, Roster, Voice)     */}
      {/* ==================================================================== */}
      {showSettingsSheet && (
        <div
          className="fixed inset-0 z-40 bg-slate-950/80 backdrop-blur-sm flex items-end sm:items-center justify-center"
          onClick={e => {
            if (e.target === e.currentTarget) setShowSettingsSheet(false);
          }}
        >
          <div className="bg-slate-950 border-t sm:border border-slate-800 rounded-t-2xl sm:rounded-2xl w-full max-w-lg max-h-[86vh] overflow-y-auto p-3 space-y-3 shadow-2xl">
            <div className="flex items-center justify-between pb-1 border-b border-slate-800/80">
              <div>
                <h2 className="text-xs font-black uppercase tracking-wider text-white">Session & Settings</h2>
                <p className="text-[10px] text-slate-400">Switch sessions, edit fees, manage roster & voice</p>
              </div>
              <button
                type="button"
                onClick={() => setShowSettingsSheet(false)}
                className="bg-slate-900 border border-slate-700 text-slate-300 hover:text-white font-bold px-2 py-1 rounded-lg text-[11px]"
              >
                ✕
              </button>
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[10px] font-black uppercase tracking-wider text-slate-400">Active & Past Sessions</h3>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setShowSettingsSheet(false);
                      setShowEditSessionModal(true);
                    }}
                    className="bg-slate-800 hover:bg-slate-700 border border-slate-700 text-amber-400 font-bold px-2.5 py-1 rounded-lg text-[10px]"
                  >
                    ✎ Edit Session
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowSettingsSheet(false);
                      setShowNewSessionModal(true);
                    }}
                    className="bg-emerald-600 hover:bg-emerald-500 text-white font-bold px-2.5 py-1 rounded-lg text-[10px]"
                  >
                    + New Session
                  </button>
                </div>
              </div>
              <select
                value={activeSessionId}
                onChange={e => setActiveSessionId(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs font-bold text-white"
              >
                {Object.values(sessions).map(s => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({(s.players || []).length}P · {(s.completedMatches || []).length}G)
                  </option>
                ))}
              </select>
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-xl px-3 py-2.5 flex items-center justify-between">
              <div>
                <div className="text-[11px] font-bold text-white">🔊 Voice Court Announcer</div>
                <div className="text-[10px] text-slate-400">Announce match calls out loud</div>
              </div>
              <button
                type="button"
                onClick={() => setVoiceEnabled(!voiceEnabled)}
                className={`px-3 py-1 rounded-lg border text-[10px] font-black transition ${
                  voiceEnabled
                    ? "bg-amber-500 text-slate-950 border-amber-500"
                    : "bg-slate-950 border-slate-700 text-slate-400"
                }`}
              >
                {voiceEnabled ? "ON" : "OFF"}
              </button>
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-xl px-3 py-2.5 space-y-2">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-[11px] font-bold text-white">📲 Allow Self-Join via QR</div>
                  <div className="text-[10px] text-slate-400">Let walk-ins join queue from public board</div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    updateSession(curr => ({
                      ...curr,
                      allowSelfJoin: curr.allowSelfJoin === false ? true : false
                    }))
                  }
                  className={`px-3 py-1 rounded-lg border text-[10px] font-black transition ${
                    session.allowSelfJoin !== false
                      ? "bg-amber-500 text-slate-950 border-amber-500"
                      : "bg-slate-950 border-slate-700 text-slate-400"
                  }`}
                >
                  {session.allowSelfJoin !== false ? "ON" : "OFF"}
                </button>
              </div>
              {session.allowSelfJoin !== false && (
                <div className="flex items-center justify-between pt-1.5 border-t border-slate-800/80">
                  <div>
                    <div className="text-[11px] font-semibold text-slate-200">Auto-Approve Walk-Ins</div>
                    <div className="text-[10px] text-slate-400">Skip manual Approve / Decline step</div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      updateSession(curr => ({
                        ...curr,
                        autoApproveJoin: !curr.autoApproveJoin
                      }))
                    }
                    className={`px-3 py-1 rounded-lg border text-[10px] font-black transition ${
                      session.autoApproveJoin
                        ? "bg-emerald-500 text-slate-950 border-emerald-500"
                        : "bg-slate-950 border-slate-700 text-slate-400"
                    }`}
                  >
                    {session.autoApproveJoin ? "AUTO" : "MANUAL"}
                  </button>
                </div>
              )}
            </div>

            <SessionFeeEditor
              fees={session.fees}
              onSaveFees={newFees => handleUpdateSessionSettings(session.name, newFees)}
            />

            <ClubRosterManager
              roster={clubRoster}
              setRoster={setClubRoster}
              onQuickAddToSession={player => handleAddPlayersToSession([player], false)}
              sessionPlayerNicks={new Set((session.players || []).map(p => p.nickname.trim().toLowerCase()))}
            />
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* STREAMLINED 3-TAB MOBILE NAVIGATION BAR                              */}
      {/* ==================================================================== */}
      <nav className="fixed bottom-0 inset-x-0 z-30 bg-slate-950/95 backdrop-blur border-t border-slate-800 max-w-lg mx-auto">
        <div className="grid grid-cols-3 py-1.5 px-2">
          {[
            { id: "courts", label: "Play", icon: "🏸", badge: (session.matchQueue || []).length },
            { id: "players", label: "Players", icon: "👥" },
            { id: "finance", label: "Pay", icon: "₱", badge: enrichedPlayers.filter(p => p.fin.balance > 0).length }
          ].map(tab => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`flex flex-col items-center justify-center py-1 rounded-xl relative transition ${
                activeTab === tab.id ? "text-amber-400 bg-amber-500/10 font-black" : "text-slate-400 hover:text-slate-200 font-semibold"
              }`}
            >
              <span className="text-base leading-none">{tab.icon}</span>
              <span className="text-[10px] mt-0.5">{tab.label}</span>
              {tab.badge > 0 && (
                <span className={`absolute top-0.5 right-[24%] text-[8px] font-black px-1.5 rounded-full ${
                  tab.id === "finance" ? "bg-emerald-500 text-slate-950" : "bg-amber-500 text-slate-950"
                }`}>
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
            setPlayersSubTab("queue");
            setActiveTab("players");
          }}
        />
      )}

      {showEditSessionModal && (
        <EditSessionModal
          session={session}
          onClose={() => setShowEditSessionModal(false)}
          onSave={handleUpdateSessionSettings}
        />
      )}

      {liveFeeModalCourt && (
        <MatchFeeModal
          mode="live"
          court={liveFeeModalCourt}
          basePerGameFee={Number(session.fees?.perGameFeeAmount) || 0}
          onClose={() => setLiveFeeModalCourt(null)}
          onSaveLive={liveConfig => handleSaveLiveCourtFee(liveFeeModalCourt.id, liveConfig)}
        />
      )}

      {finishModalCourt && (
        <MatchFeeModal
          mode="finish"
          court={finishModalCourt}
          basePerGameFee={Number(session.fees?.perGameFeeAmount) || 0}
          onClose={() => setFinishModalCourt(null)}
          onComplete={handleCompleteMatch}
        />
      )}

      {editingHistoryMatch && (
        <MatchFeeModal
          mode="history_edit"
          court={{
            id: editingHistoryMatch.id,
            name: `${editingHistoryMatch.courtName} (#${editingHistoryMatch.matchNumber})`,
            currentMatch: editingHistoryMatch
          }}
          basePerGameFee={Number(editingHistoryMatch.basePerGameFee ?? session.fees?.perGameFeeAmount ?? 0)}
          onClose={() => setEditingHistoryMatch(null)}
          onSaveHistory={handleUpdateCompletedMatchFees}
        />
      )}

      {settleModalPlayer && (
        <SettlePlayerModal
          player={settleModalPlayer}
          activeSummary={sessionFinancialSummary}
          onClose={() => setSettleModalPlayer(null)}
          onSettle={handleSettlePlayer}
        />
      )}

      {showGroupSettleModal && (
        <GroupSettleModal
          players={enrichedPlayers.filter(p => selectedFinanceIds.includes(p.id) && p.fin.balance > 0)}
          onClose={() => setShowGroupSettleModal(false)}
          onConfirm={handleGroupSettlePlayers}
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
// SUB-COMPONENT: EDIT SESSION MODAL (Name + Court, Club, Per-Game, & QM Fees)
// ============================================================================
function EditSessionModal({ session, onClose, onSave }) {
  const fees = session?.fees || {};
  const [name, setName] = useState(session?.name || "");
  const [courtFeeMode, setCourtFeeMode] = useState(fees.courtFeeMode || "none");
  const [courtFeeAmount, setCourtFeeAmount] = useState(fees.courtFeeAmount ?? 0);
  const [clubFeeMode, setClubFeeMode] = useState(fees.clubFeeMode || "none");
  const [clubFeeAmount, setClubFeeAmount] = useState(fees.clubFeeAmount ?? 0);
  const [qmFeeMode, setQmFeeMode] = useState(fees.qmFeeMode || "none");
  const [qmFeeAmount, setQmFeeAmount] = useState(fees.qmFeeAmount ?? 0);
  const [perGameFeeAmount, setPerGameFeeAmount] = useState(fees.perGameFeeAmount ?? 0);

  const handleSubmit = (e) => {
    e.preventDefault();
    onSave(name, {
      courtFeeMode,
      courtFeeAmount: courtFeeMode === "none" ? 0 : Number(courtFeeAmount) || 0,
      clubFeeMode,
      clubFeeAmount: clubFeeMode === "none" ? 0 : Number(clubFeeAmount) || 0,
      qmFeeMode,
      qmFeeAmount: qmFeeMode === "none" ? 0 : Number(qmFeeAmount) || 0,
      perGameFeeAmount: Number(perGameFeeAmount) || 0
    });
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-end sm:items-center justify-center p-2.5">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md p-3.5 space-y-2.5 max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <h3 className="font-black text-xs uppercase text-white">✎ Edit Session & Fees</h3>
          <button onClick={onClose} className="text-slate-400 hover:text-white font-bold px-1.5">✕</button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-2 text-[11px]">
          <div>
            <label className="block text-slate-400 font-bold mb-0.5">Session Name</label>
            <input
              type="text"
              required
              value={name}
              onChange={e => setName(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-white font-bold"
            />
          </div>

          <div className="bg-slate-950 border border-slate-800 p-2.5 rounded-xl space-y-1.5">
            <label className="block font-black text-slate-300">A. Court Fee</label>
            <div className="grid grid-cols-3 gap-1">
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
                  className={`py-1 rounded-md font-bold border text-[10px] ${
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
                step="1"
                value={courtFeeAmount}
                onChange={e => setCourtFeeAmount(e.target.value)}
                placeholder="Amount (₱)"
                className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1 text-white font-bold"
              />
            )}
          </div>

          <div className="bg-slate-950 border border-slate-800 p-2.5 rounded-xl space-y-1.5">
            <label className="block font-black text-emerald-300">B. Club Fee</label>
            <div className="grid grid-cols-3 gap-1">
              {[
                { id: "none", label: "None (₱0)" },
                { id: "one_time", label: "One-Time" },
                { id: "per_game", label: "Per Game" }
              ].map(opt => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setClubFeeMode(opt.id);
                    if (opt.id === "none") setClubFeeAmount(0);
                  }}
                  className={`py-1 rounded-md font-bold border text-[10px] ${
                    clubFeeMode === opt.id ? "bg-emerald-500 text-slate-950 border-emerald-500" : "bg-slate-900 border-slate-800 text-slate-400"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            {clubFeeMode !== "none" && (
              <input
                type="number"
                min="0"
                step="1"
                value={clubFeeAmount}
                onChange={e => setClubFeeAmount(e.target.value)}
                placeholder="Club Fee Amount (₱)"
                className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1 text-white font-bold"
              />
            )}
          </div>

          <div className="bg-slate-950 border border-slate-800 p-2.5 rounded-xl space-y-1">
            <label className="block font-black text-slate-300">C. Default Per-Game Fee (₱ / Player)</label>
            <input
              type="number"
              min="0"
              step="1"
              value={perGameFeeAmount}
              onChange={e => setPerGameFeeAmount(e.target.value)}
              className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1 text-white font-bold"
            />
          </div>

          <div className="bg-slate-950 border border-slate-800 p-2.5 rounded-xl space-y-1.5">
            <label className="block font-black text-sky-300">D. QM Fee (Tracked Separately)</label>
            <div className="grid grid-cols-3 gap-1">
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
                  className={`py-1 rounded-md font-bold border text-[10px] ${
                    qmFeeMode === opt.id ? "bg-sky-500 text-slate-950 border-sky-500" : "bg-slate-900 border-slate-800 text-slate-400"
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
                step="1"
                value={qmFeeAmount}
                onChange={e => setQmFeeAmount(e.target.value)}
                placeholder="QM Fee Amount (₱)"
                className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1 text-white font-bold"
              />
            )}
          </div>

          <div className="flex gap-1.5 pt-1">
            <button type="button" onClick={onClose} className="w-1/3 py-2 rounded-xl bg-slate-800 text-slate-300 font-bold">
              Cancel
            </button>
            <button type="submit" className="w-2/3 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black">
              ✓ Save & Recalculate
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ============================================================================
// SUB-COMPONENT: UNIFIED LIVE, FINISH, & HISTORY-EDIT MATCH FEE MODAL
// ============================================================================
function MatchFeeModal({ mode = "finish", court, basePerGameFee, onClose, onSaveLive, onComplete, onSaveHistory }) {
  const m = court.currentMatch;
  const allPlayers = [...m.teamA, ...m.teamB];

  const savedCfg = useMemo(() => {
    if (m.liveShuttleConfig) return m.liveShuttleConfig;
    if (m.feeConfig) return m.feeConfig;
    if (m.shuttleShares) {
      const customMap = {};
      allPlayers.forEach(p => {
        customMap[p.id] = m.shuttleShares[p.id] ?? 0;
      });
      return {
        splitMode: "custom",
        inputAmount: "",
        selectedPayerIds: allPlayers.map(p => p.id),
        customAmounts: customMap
      };
    }
    return {};
  }, [m]);

  const [winner, setWinner] = useState(m.winner || "A");
  const [splitMode, setSplitMode] = useState(savedCfg.splitMode || "per_player");
  const [inputAmount, setInputAmount] = useState(savedCfg.inputAmount ?? "");
  const [selectedPayerIds, setSelectedPayerIds] = useState(
    () => savedCfg.selectedPayerIds || allPlayers.map(p => p.id)
  );
  const [customAmounts, setCustomAmounts] = useState(() => {
    const map = {};
    allPlayers.forEach(p => {
      map[p.id] = savedCfg.customAmounts?.[p.id] ?? "";
    });
    return map;
  });

  const togglePayer = (id) => {
    setSelectedPayerIds(prev =>
      prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]
    );
  };

  const computedShares = useMemo(() => {
    const shares = {};
    allPlayers.forEach(p => { shares[p.id] = 0; });

    if (splitMode === "per_player") {
      const perPlayer = Math.max(0, Number(inputAmount) || 0);
      allPlayers.forEach(p => { shares[p.id] = perPlayer; });
    } else if (splitMode === "equal") {
      const total = Math.max(0, Number(inputAmount) || 0);
      const each = Math.round((total / 4) * 100) / 100;
      allPlayers.forEach(p => { shares[p.id] = each; });
    } else if (splitMode === "select") {
      const total = Math.max(0, Number(inputAmount) || 0);
      const count = selectedPayerIds.length;
      const each = count > 0 ? Math.round((total / count) * 100) / 100 : 0;
      selectedPayerIds.forEach(id => { shares[id] = each; });
    } else if (splitMode === "custom") {
      allPlayers.forEach(p => {
        shares[p.id] = Math.max(0, Number(customAmounts[p.id]) || 0);
      });
    }
    return shares;
  }, [splitMode, inputAmount, selectedPayerIds, customAmounts, allPlayers]);

  const totalExtra = Object.values(computedShares).reduce((s, v) => s + v, 0);

  const handleAction = () => {
    const currentFeeConfig = {
      splitMode,
      inputAmount,
      selectedPayerIds,
      customAmounts,
      computedShares
    };
    if (mode === "live") {
      onSaveLive(currentFeeConfig);
    } else if (mode === "history_edit") {
      onSaveHistory({
        matchId: m.id,
        shuttleShares: computedShares,
        feeConfig: currentFeeConfig
      });
    } else {
      onComplete({
        courtId: court.id,
        winner,
        shuttleShares: computedShares,
        feeConfig: currentFeeConfig
      });
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-end sm:items-center justify-center p-2.5">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md p-3.5 space-y-3 max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <h3 className="font-black text-xs uppercase text-white">
            {mode === "live"
              ? `🏸 Live Fee · ${court.name}`
              : mode === "history_edit"
              ? `✎ Edit Fee · ${court.name}`
              : `🏁 Finish · ${court.name}`}
          </h3>
          <button onClick={onClose} className="text-slate-400 hover:text-white font-bold px-1.5 text-xs">✕</button>
        </div>

        {mode === "finish" && (
          <div className="space-y-1">
            <label className="text-[10px] font-black uppercase tracking-wider text-slate-400">
              Select Winning Team
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setWinner("A")}
                className={`p-2 rounded-xl border text-left transition ${
                  winner === "A"
                    ? "bg-emerald-950/70 border-emerald-500 ring-1 ring-emerald-500"
                    : "bg-slate-950 border-slate-800 opacity-75"
                }`}
              >
                <div className="flex items-center justify-between mb-0.5">
                  <span className="text-[9px] font-black text-sky-400 uppercase">Team A</span>
                  <span className={`text-[9px] font-black px-1.5 py-0.2 rounded-full ${
                    winner === "A" ? "bg-emerald-500 text-slate-950" : "bg-slate-800 text-slate-400"
                  }`}>
                    {winner === "A" ? "🏆 WIN" : "LOSS"}
                  </span>
                </div>
                <div className="text-[11px] font-bold text-white truncate">{m.teamA.map(p => p.nickname).join(" & ")}</div>
              </button>

              <button
                type="button"
                onClick={() => setWinner("B")}
                className={`p-2 rounded-xl border text-left transition ${
                  winner === "B"
                    ? "bg-emerald-950/70 border-emerald-500 ring-1 ring-emerald-500"
                    : "bg-slate-950 border-slate-800 opacity-75"
                }`}
              >
                <div className="flex items-center justify-between mb-0.5">
                  <span className="text-[9px] font-black text-rose-400 uppercase">Team B</span>
                  <span className={`text-[9px] font-black px-1.5 py-0.2 rounded-full ${
                    winner === "B" ? "bg-emerald-500 text-slate-950" : "bg-slate-800 text-slate-400"
                  }`}>
                    {winner === "B" ? "🏆 WIN" : "LOSS"}
                  </span>
                </div>
                <div className="text-[11px] font-bold text-white truncate">{m.teamB.map(p => p.nickname).join(" & ")}</div>
              </button>
            </div>
          </div>
        )}

        <div className="bg-slate-950 border border-slate-800 rounded-xl p-2.5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-black text-amber-400">🏸 Match / Shuttle Fee</span>
            {basePerGameFee > 0 && (
              <span className="text-[10px] text-slate-400">Base: ₱{basePerGameFee}/player</span>
            )}
          </div>

          <div className="grid grid-cols-4 gap-1 bg-slate-900 p-0.5 rounded-lg border border-slate-800 text-[9px] font-bold">
            <button
              type="button"
              onClick={() => setSplitMode("per_player")}
              className={`py-1 rounded-md transition ${splitMode === "per_player" ? "bg-amber-500 text-slate-950" : "text-slate-400"}`}
            >
              Per Player
            </button>
            <button
              type="button"
              onClick={() => setSplitMode("equal")}
              className={`py-1 rounded-md transition ${splitMode === "equal" ? "bg-amber-500 text-slate-950" : "text-slate-400"}`}
            >
              Share (÷4)
            </button>
            <button
              type="button"
              onClick={() => setSplitMode("select")}
              className={`py-1 rounded-md transition ${splitMode === "select" ? "bg-amber-500 text-slate-950" : "text-slate-400"}`}
            >
              Select
            </button>
            <button
              type="button"
              onClick={() => setSplitMode("custom")}
              className={`py-1 rounded-md transition ${splitMode === "custom" ? "bg-amber-500 text-slate-950" : "text-slate-400"}`}
            >
              Custom ₱
            </button>
          </div>

          {(splitMode === "per_player" || splitMode === "equal" || splitMode === "select") && (
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-bold text-slate-400">
                {splitMode === "per_player" ? "Per Player (₱):" : "Total Cost (₱):"}
              </span>
              <input
                type="number"
                min="0"
                step="1"
                value={inputAmount}
                onChange={e => setInputAmount(e.target.value)}
                placeholder="0"
                className="flex-1 bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1 text-xs font-bold text-white"
              />
            </div>
          )}

          <div className="space-y-1">
            {allPlayers.map(p => {
              const checked = selectedPayerIds.includes(p.id);
              return (
                <div
                  key={p.id}
                  onClick={() => splitMode === "select" && togglePayer(p.id)}
                  className={`flex items-center justify-between px-2.5 py-1.5 rounded-lg border text-[11px] ${
                    splitMode === "select" ? "cursor-pointer" : ""
                  } ${
                    splitMode === "select" && !checked
                      ? "bg-slate-900/40 border-slate-800/60 text-slate-500"
                      : "bg-slate-900 border-slate-800 text-slate-200"
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    {splitMode === "select" && (
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {}}
                        className="accent-amber-500 w-3.5 h-3.5"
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
                        step="1"
                        value={customAmounts[p.id]}
                        onChange={e => setCustomAmounts(prev => ({ ...prev, [p.id]: e.target.value }))}
                        placeholder="0"
                        className="w-16 bg-slate-950 border border-slate-700 rounded px-1.5 py-0.5 text-right font-bold text-white"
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
            <div className="text-right text-[10px] font-bold text-emerald-400">
              Total Extra: ₱{totalExtra.toFixed(2)}
            </div>
          )}
        </div>

        <div className="flex gap-1.5">
          <button
            type="button"
            onClick={onClose}
            className="w-1/3 py-2 rounded-xl bg-slate-800 text-slate-300 font-bold text-[11px]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleAction}
            className="w-2/3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black text-[11px] uppercase tracking-wider shadow"
          >
            {mode === "live"
              ? "✓ Save Fee"
              : mode === "history_edit"
              ? "✓ Update All 4"
              : "✓ Complete & Save"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// SUB-COMPONENT: ADD PLAYER MODAL (Compact)
// ============================================================================
function AddPlayerModal({ roster, existingNicks, onClose, onAdd }) {
  const [mode, setMode] = useState("roster");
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
    <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-end sm:items-center justify-center p-2.5">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md p-3.5 space-y-3 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <h3 className="font-black text-xs uppercase text-white">+ Add Players</h3>
          <button onClick={onClose} className="text-slate-400 hover:text-white font-bold px-1.5">✕</button>
        </div>

        <div className="grid grid-cols-3 gap-1 bg-slate-950 p-0.5 rounded-lg border border-slate-800 text-[10px] font-bold">
          <button
            type="button"
            onClick={() => setMode("roster")}
            className={`py-1 rounded-md ${mode === "roster" ? "bg-amber-500 text-slate-950" : "text-slate-400"}`}
          >
            Saved Roster
          </button>
          <button
            type="button"
            onClick={() => setMode("single")}
            className={`py-1 rounded-md ${mode === "single" ? "bg-amber-500 text-slate-950" : "text-slate-400"}`}
          >
            Walk-In
          </button>
          <button
            type="button"
            onClick={() => setMode("bulk")}
            className={`py-1 rounded-md ${mode === "bulk" ? "bg-amber-500 text-slate-950" : "text-slate-400"}`}
          >
            Bulk Paste
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          {mode === "roster" && (
            <div className="space-y-1 max-h-56 overflow-y-auto">
              {availableRoster.length === 0 ? (
                <p className="text-[11px] text-slate-500 text-center py-4">
                  All saved regulars are already in this session.
                </p>
              ) : (
                availableRoster.map(r => {
                  const active = selectedRosterIds.includes(r.id);
                  const sk = window.getSkillInfo(r.rating);
                  return (
                    <div
                      key={r.id}
                      onClick={() => toggleRoster(r.id)}
                      className={`px-2.5 py-1.5 rounded-lg border flex items-center justify-between cursor-pointer text-[11px] ${
                        active ? "bg-emerald-950/60 border-emerald-500 text-white" : "bg-slate-950 border-slate-800 text-slate-300"
                      }`}
                    >
                      <span className="font-bold">{r.nickname}</span>
                      <span className={`text-[9px] font-black px-1.5 py-0.2 rounded border ${sk.color}`}>{sk.short}</span>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {mode === "single" && (
            <div className="space-y-2 text-[11px]">
              <div>
                <label className="block text-slate-400 font-bold mb-1">Nickname</label>
                <input
                  type="text"
                  required
                  autoFocus
                  value={nick}
                  onChange={e => setNick(e.target.value)}
                  placeholder="e.g. Carlo"
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-slate-400 font-bold mb-1">Skill Tier</label>
                <select
                  value={rating}
                  onChange={e => setRating(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-white"
                >
                  {window.SKILL_TIERS.map(t => (
                    <option key={t.id} value={t.id}>{t.id}</option>
                  ))}
                </select>
              </div>
            </div>
          )}

          {mode === "bulk" && (
            <div className="space-y-1.5 text-[11px]">
              <label className="block text-slate-400 font-bold">Paste Names (Comma or New Line)</label>
              <textarea
                rows="4"
                value={bulkText}
                onChange={e => setBulkText(e.target.value)}
                placeholder={"Juan\nMaria\nPedro, Ana"}
                className="w-full bg-slate-950 border border-slate-800 rounded-lg p-2.5 text-xs text-white"
              />
            </div>
          )}

          <div className="flex gap-1.5">
            <button type="button" onClick={onClose} className="w-1/3 py-2 rounded-xl bg-slate-800 text-slate-300 font-bold text-[11px]">
              Cancel
            </button>
            <button type="submit" className="w-2/3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black text-[11px]">
              Add to Session
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ============================================================================
// SUB-COMPONENT: NEW SESSION MODAL (Includes Court, Club, Per-Game, & QM Fees)
// ============================================================================
function NewSessionModal({ onClose, onCreate }) {
  const [name, setName] = useState("");
  const [courts, setCourts] = useState(2);

  const [courtFeeMode, setCourtFeeMode] = useState("one_time");
  const [courtFeeAmount, setCourtFeeAmount] = useState(30);

  const [clubFeeMode, setClubFeeMode] = useState("none");
  const [clubFeeAmount, setClubFeeAmount] = useState(0);

  const [qmFeeMode, setQmFeeMode] = useState("none");
  const [qmFeeAmount, setQmFeeAmount] = useState(0);

  const [perGameFeeAmount, setPerGameFeeAmount] = useState(15);

  const handleSubmit = (e) => {
    e.preventDefault();
    onCreate(name.trim() || `Session ${new Date().toLocaleDateString()}`, courts, {
      courtFeeMode,
      courtFeeAmount,
      clubFeeMode,
      clubFeeAmount,
      qmFeeMode,
      qmFeeAmount,
      perGameFeeAmount
    });
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-end sm:items-center justify-center p-2.5">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md p-3.5 space-y-2.5 max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <h3 className="font-black text-xs uppercase text-white">Create New Session</h3>
          <button onClick={onClose} className="text-slate-400 hover:text-white font-bold px-1.5">✕</button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-2 text-[11px]">
          <div className="grid grid-cols-3 gap-2">
            <div className="col-span-2">
              <label className="block text-slate-400 font-bold mb-0.5">Session Name</label>
              <input
                type="text"
                value={name}
                onChange={e => setName(e.target.value)}
                placeholder="e.g. Friday Smash"
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-white"
              />
            </div>
            <div>
              <label className="block text-slate-400 font-bold mb-0.5">Courts</label>
              <input
                type="number"
                min="1"
                max="12"
                value={courts}
                onChange={e => setCourts(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-white"
              />
            </div>
          </div>

          <div className="bg-slate-950 border border-slate-800 p-2.5 rounded-xl space-y-1.5">
            <label className="block font-black text-slate-300">A. Court Fee</label>
            <div className="grid grid-cols-3 gap-1">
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
                  className={`py-1 rounded-md font-bold border text-[10px] ${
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
                step="1"
                value={courtFeeAmount}
                onChange={e => setCourtFeeAmount(e.target.value)}
                placeholder="Amount (₱)"
                className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1 text-white font-bold"
              />
            )}
          </div>

          <div className="bg-slate-950 border border-slate-800 p-2.5 rounded-xl space-y-1.5">
            <label className="block font-black text-emerald-300">B. Club Fee</label>
            <div className="grid grid-cols-3 gap-1">
              {[
                { id: "none", label: "None (₱0)" },
                { id: "one_time", label: "One-Time" },
                { id: "per_game", label: "Per Game" }
              ].map(opt => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setClubFeeMode(opt.id);
                    if (opt.id === "none") setClubFeeAmount(0);
                  }}
                  className={`py-1 rounded-md font-bold border text-[10px] ${
                    clubFeeMode === opt.id ? "bg-emerald-500 text-slate-950 border-emerald-500" : "bg-slate-900 border-slate-800 text-slate-400"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            {clubFeeMode !== "none" && (
              <input
                type="number"
                min="0"
                step="1"
                value={clubFeeAmount}
                onChange={e => setClubFeeAmount(e.target.value)}
                placeholder="Club Fee Amount (₱)"
                className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1 text-white font-bold"
              />
            )}
          </div>

          <div className="bg-slate-950 border border-slate-800 p-2.5 rounded-xl space-y-1">
            <label className="block font-black text-slate-300">C. Default Per-Game Fee (₱ / Player)</label>
            <input
              type="number"
              min="0"
              step="1"
              value={perGameFeeAmount}
              onChange={e => setPerGameFeeAmount(e.target.value)}
              placeholder="0 (if charging only per match)"
              className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1 text-white font-bold"
            />
          </div>

          <div className="bg-slate-950 border border-slate-800 p-2.5 rounded-xl space-y-1.5">
            <label className="block font-black text-sky-300">D. QM Fee (Tracked Separately)</label>
            <div className="grid grid-cols-3 gap-1">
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
                  className={`py-1 rounded-md font-bold border text-[10px] ${
                    qmFeeMode === opt.id ? "bg-sky-500 text-slate-950 border-sky-500" : "bg-slate-900 border-slate-800 text-slate-400"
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
                step="1"
                value={qmFeeAmount}
                onChange={e => setQmFeeAmount(e.target.value)}
                placeholder="QM Fee Amount (₱)"
                className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1 text-white font-bold"
              />
            )}
          </div>

          <div className="flex gap-1.5 pt-1">
            <button type="button" onClick={onClose} className="w-1/3 py-2 rounded-xl bg-slate-800 text-slate-300 font-bold">
              Cancel
            </button>
            <button type="submit" className="w-2/3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black">
              Start Session
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ============================================================================
// SUB-COMPONENT: SETTLE PLAYER MODAL (Court, Club, QM, Game, Shuttle Notes)
// ============================================================================
function SettlePlayerModal({ player, activeSummary, onClose, onSettle }) {
  const { balance, courtTotal, clubTotal, qmTotal, perGameTotal, shuttleTotal, gamesPlayed } = player.fin;
  const [amount, setAmount] = useState(String(balance));
  const [method, setMethod] = useState("Cash");
  const [markStopped, setMarkStopped] = useState(true);

  const courtNote =
    activeSummary.courtFeeMode === "one_time"
      ? `(One-Time · ₱${activeSummary.courtRate})`
      : activeSummary.courtFeeMode === "per_game"
      ? `(${gamesPlayed}G × ₱${activeSummary.courtRate})`
      : "";

  const clubNote =
    activeSummary.clubFeeMode === "one_time"
      ? `(One-Time · ₱${activeSummary.clubRate})`
      : activeSummary.clubFeeMode === "per_game"
      ? `(${gamesPlayed}G × ₱${activeSummary.clubRate})`
      : "";

  const qmNote =
    activeSummary.qmFeeMode === "one_time"
      ? `(One-Time · ₱${activeSummary.qmRate})`
      : activeSummary.qmFeeMode === "per_game"
      ? `(${gamesPlayed}G × ₱${activeSummary.qmRate})`
      : "";

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-end sm:items-center justify-center p-2.5">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-sm p-3.5 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="font-black text-xs uppercase text-white">Settle · {player.nickname}</h3>
          <button onClick={onClose} className="text-slate-400 hover:text-white font-bold px-1.5">✕</button>
        </div>

        <div className="bg-slate-950 border border-slate-800 rounded-xl p-2.5 space-y-1 text-[11px]">
          {activeSummary.hasCourtFee && (
            <div className="flex justify-between text-slate-400">
              <span>Court Fee <span className="text-[9px] text-slate-500">{courtNote}</span>:</span>
              <span>₱{courtTotal}</span>
            </div>
          )}
          {activeSummary.hasClubFee && (
            <div className="flex justify-between text-emerald-300">
              <span>Club Fee <span className="text-[9px] text-emerald-400/80">{clubNote}</span>:</span>
              <span>₱{clubTotal}</span>
            </div>
          )}
          {activeSummary.hasQmFee && (
            <div className="flex justify-between text-sky-300">
              <span>QM Fee <span className="text-[9px] text-sky-400/80">{qmNote}</span>:</span>
              <span>₱{qmTotal}</span>
            </div>
          )}
          {activeSummary.hasPerGameFee && (
            <div className="flex justify-between text-slate-400">
              <span>Per-Game Fee <span className="text-[9px] text-slate-500">({gamesPlayed}G × ₱{activeSummary.perGameRate})</span>:</span>
              <span>₱{perGameTotal}</span>
            </div>
          )}
          {(activeSummary.hasShuttleFee || shuttleTotal > 0) && (
            <div className="flex justify-between text-amber-400">
              <span>Shuttle / Extra:</span>
              <span>₱{shuttleTotal}</span>
            </div>
          )}
          <div className="flex justify-between font-black text-xs text-white pt-1 border-t border-slate-800">
            <span>Remaining Balance:</span>
            <span className="text-emerald-400">₱{balance}</span>
          </div>
        </div>

        <div className="space-y-2 text-[11px]">
          <div>
            <label className="block text-slate-400 font-bold mb-0.5">Amount Collected (₱)</label>
            <input
              type="number"
              min="0"
              step="1"
              value={amount}
              onChange={e => setAmount(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-sm font-black text-white"
            />
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            {["Cash", "GCash"].map(m => (
              <button
                key={m}
                type="button"
                onClick={() => setMethod(m)}
                className={`py-1.5 rounded-lg font-bold border ${
                  method === m ? "bg-amber-500 text-slate-950 border-amber-500" : "bg-slate-950 border-slate-800 text-slate-400"
                }`}
              >
                {m}
              </button>
            ))}
          </div>

          <label className="flex items-center gap-2 text-slate-300 cursor-pointer pt-0.5">
            <input
              type="checkbox"
              checked={markStopped}
              onChange={e => setMarkStopped(e.target.checked)}
              className="accent-emerald-500 w-3.5 h-3.5"
            />
            <span>Mark player as <strong>Stop / Done</strong> after full payment</span>
          </label>
        </div>

        <div className="flex gap-1.5">
          <button onClick={onClose} className="w-1/3 py-2 rounded-xl bg-slate-800 text-slate-300 font-bold text-[11px]">
            Cancel
          </button>
          <button
            onClick={() => onSettle(player.id, Number(amount) || 0, method, markStopped)}
            className="w-2/3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black text-[11px]"
          >
            ✓ Confirm Payment
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// SUB-COMPONENT: GROUP SETTLE MODAL (Multi-Select Finance Payment)
// ============================================================================
function GroupSettleModal({ players, onClose, onConfirm }) {
  const [method, setMethod] = useState("Cash");
  const [markStopped, setMarkStopped] = useState(true);

  const totalBalance = Math.round(
    players.reduce((sum, p) => sum + (p.fin?.balance || 0), 0) * 100
  ) / 100;

  if (players.length === 0) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-end sm:items-center justify-center p-2.5">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-sm p-3.5 space-y-3 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <h3 className="font-black text-xs uppercase text-white">
            Group Payment · {players.length} Players
          </h3>
          <button onClick={onClose} className="text-slate-400 hover:text-white font-bold px-1.5">✕</button>
        </div>

        <div className="bg-slate-950 border border-slate-800 rounded-xl p-2.5 space-y-1.5 text-[11px] max-h-48 overflow-y-auto">
          {players.map(p => (
            <div key={p.id} className="flex items-center justify-between gap-2 text-slate-300">
              <div className="min-w-0 truncate">
                <span className="font-bold text-white">{p.nickname}</span>
                <span className="ml-1 text-[9px] text-slate-500">
                  ({p.fin.gamesPlayed}G · {p.fin.wins}W-{p.fin.losses}L)
                </span>
              </div>
              <span className="font-bold text-emerald-400 shrink-0">₱{p.fin.balance}</span>
            </div>
          ))}
          <div className="flex justify-between font-black text-xs text-white pt-1.5 border-t border-slate-800">
            <span>Combined Balance:</span>
            <span className="text-emerald-400">₱{totalBalance}</span>
          </div>
        </div>

        <div className="space-y-2 text-[11px]">
          <div className="grid grid-cols-2 gap-1.5">
            {["Cash", "GCash"].map(m => (
              <button
                key={m}
                type="button"
                onClick={() => setMethod(m)}
                className={`py-1.5 rounded-lg font-bold border ${
                  method === m ? "bg-amber-500 text-slate-950 border-amber-500" : "bg-slate-950 border-slate-800 text-slate-400"
                }`}
              >
                {m}
              </button>
            ))}
          </div>

          <label className="flex items-center gap-2 text-slate-300 cursor-pointer pt-0.5">
            <input
              type="checkbox"
              checked={markStopped}
              onChange={e => setMarkStopped(e.target.checked)}
              className="accent-emerald-500 w-3.5 h-3.5"
            />
            <span>Mark all as <strong>Stop / Done</strong> after full payment</span>
          </label>
        </div>

        <div className="flex gap-1.5">
          <button onClick={onClose} className="w-1/3 py-2 rounded-xl bg-slate-800 text-slate-300 font-bold text-[11px]">
            Cancel
          </button>
          <button
            onClick={() => onConfirm(players.map(p => p.id), method, markStopped)}
            className="w-2/3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black text-[11px]"
          >
            ✓ Confirm Group Payment (₱{totalBalance})
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// SUB-COMPONENT: EDIT / DELETE PLAYER MODAL (Compact)
// ============================================================================
function EditPlayerModal({ player, onClose, onSave, onDelete }) {
  const [nick, setNick] = useState(player.nickname);
  const [rating, setRating] = useState(player.rating);

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-3">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-sm p-3.5 space-y-3 text-[11px]">
        <div className="flex items-center justify-between">
          <h3 className="font-black text-xs uppercase text-white">Edit Player</h3>
          <button onClick={onClose} className="text-slate-400 hover:text-white font-bold px-1.5">✕</button>
        </div>

        <div className="space-y-2">
          <div>
            <label className="block text-slate-400 font-bold mb-0.5">Nickname</label>
            <input
              type="text"
              value={nick}
              onChange={e => setNick(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-white"
            />
          </div>
          <div>
            <label className="block text-slate-400 font-bold mb-0.5">Skill Tier</label>
            <select
              value={rating}
              onChange={e => setRating(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-white"
            >
              {window.SKILL_TIERS.map(t => (
                <option key={t.id} value={t.id}>{t.id}</option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex gap-1.5 pt-1">
          <button
            type="button"
            onClick={() => onDelete(player.id)}
            className="px-3 py-2 rounded-xl bg-rose-950/80 border border-rose-800 text-rose-300 font-bold"
          >
            Delete
          </button>
          <button
            type="button"
            onClick={() => nick.trim() && onSave(player.id, nick.trim(), rating)}
            className="flex-1 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black"
          >
            Save Changes
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// SUB-COMPONENT: SWAP QUEUED PLAYER MODAL (Compact)
// ============================================================================
function SwapQueuePlayerModal({ availablePlayers, onClose, onSelect }) {
  return (
    <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-3">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-sm p-3.5 space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="font-black text-xs uppercase text-white">Swap With Available Player</h3>
          <button onClick={onClose} className="text-slate-400 hover:text-white font-bold px-1.5">✕</button>
        </div>
        <div className="max-h-56 overflow-y-auto space-y-1">
          {availablePlayers.length === 0 ? (
            <p className="text-[11px] text-slate-500 text-center py-4">No other available players right now.</p>
          ) : (
            availablePlayers.map(p => (
              <button
                key={p.id}
                onClick={() => onSelect(p)}
                className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-800 flex items-center justify-between text-[11px]"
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
    <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 space-y-2 text-[11px]">
      <h2 className="text-[10px] font-black uppercase tracking-wider text-slate-400">Session Fee Settings</h2>

      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="block text-[10px] text-slate-400 mb-0.5">Court Fee Mode</label>
          <select
            value={localFees.courtFeeMode}
            onChange={e => {
              const mode = e.target.value;
              setLocalFees({ ...localFees, courtFeeMode: mode, courtFeeAmount: mode === "none" ? 0 : localFees.courtFeeAmount });
            }}
            className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2 py-1.5 text-white"
          >
            <option value="none">None</option>
            <option value="one_time">One-Time</option>
            <option value="per_game">Per Game</option>
          </select>
        </div>
        <div>
          <label className="block text-[10px] text-slate-400 mb-0.5">Court Fee (₱)</label>
          <input
            type="number"
            min="0"
            disabled={localFees.courtFeeMode === "none"}
            value={localFees.courtFeeAmount}
            onChange={e => setLocalFees({ ...localFees, courtFeeAmount: Number(e.target.value) || 0 })}
            className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2 py-1.5 text-white font-bold disabled:opacity-40"
          />
        </div>

        <div>
          <label className="block text-[10px] text-emerald-400 mb-0.5">Club Fee Mode</label>
          <select
            value={localFees.clubFeeMode || "none"}
            onChange={e => {
              const mode = e.target.value;
              setLocalFees({ ...localFees, clubFeeMode: mode, clubFeeAmount: mode === "none" ? 0 : localFees.clubFeeAmount });
            }}
            className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2 py-1.5 text-white"
          >
            <option value="none">None</option>
            <option value="one_time">One-Time</option>
            <option value="per_game">Per Game</option>
          </select>
        </div>
        <div>
          <label className="block text-[10px] text-emerald-400 mb-0.5">Club Fee (₱)</label>
          <input
            type="number"
            min="0"
            disabled={(localFees.clubFeeMode || "none") === "none"}
            value={localFees.clubFeeAmount ?? 0}
            onChange={e => setLocalFees({ ...localFees, clubFeeAmount: Number(e.target.value) || 0 })}
            className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2 py-1.5 text-white font-bold disabled:opacity-40"
          />
        </div>

        <div>
          <label className="block text-[10px] text-sky-400 mb-0.5">QM Fee Mode</label>
          <select
            value={localFees.qmFeeMode}
            onChange={e => {
              const mode = e.target.value;
              setLocalFees({ ...localFees, qmFeeMode: mode, qmFeeAmount: mode === "none" ? 0 : localFees.qmFeeAmount });
            }}
            className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2 py-1.5 text-white"
          >
            <option value="none">None</option>
            <option value="one_time">One-Time</option>
            <option value="per_game">Per Game</option>
          </select>
        </div>
        <div>
          <label className="block text-[10px] text-sky-400 mb-0.5">QM Fee (₱)</label>
          <input
            type="number"
            min="0"
            disabled={localFees.qmFeeMode === "none"}
            value={localFees.qmFeeAmount}
            onChange={e => setLocalFees({ ...localFees, qmFeeAmount: Number(e.target.value) || 0 })}
            className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2 py-1.5 text-white font-bold disabled:opacity-40"
          />
        </div>
      </div>

      <div>
        <label className="block text-[10px] text-slate-400 mb-0.5">Default Per-Game Fee (₱ / Player)</label>
        <input
          type="number"
          min="0"
          value={localFees.perGameFeeAmount}
          onChange={e => setLocalFees({ ...localFees, perGameFeeAmount: Number(e.target.value) || 0 })}
          className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-white font-bold"
        />
      </div>

      <button
        type="button"
        onClick={() => onSaveFees(localFees)}
        className="w-full py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-[11px]"
      >
        Update Fee Rules
      </button>
    </div>
  );
}

// ============================================================================
// SUB-COMPONENT: SAVED CLUB ROSTER MANAGER (Compact)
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
    <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 space-y-2 text-[11px]">
      <h2 className="text-[10px] font-black uppercase tracking-wider text-slate-400">
        Saved Club Roster ({roster.length})
      </h2>

      <form onSubmit={handleAddRegular} className="flex gap-1">
        <input
          type="text"
          value={newNick}
          onChange={e => setNewNick(e.target.value)}
          placeholder="Regular's nickname..."
          className="flex-1 bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 text-white"
        />
        <select
          value={newRating}
          onChange={e => setNewRating(e.target.value)}
          className="bg-slate-950 border border-slate-800 rounded-lg px-1.5 py-1 text-white"
        >
          {window.SKILL_TIERS.map(t => (
            <option key={t.id} value={t.id}>{t.short}</option>
          ))}
        </select>
        <button type="submit" className="bg-emerald-600 text-white font-black px-2.5 rounded-lg text-[10px]">
          Save
        </button>
      </form>

      <div className="space-y-1 max-h-56 overflow-y-auto">
        {roster.map(r => {
          const alreadyIn = sessionPlayerNicks.has(r.nickname.trim().toLowerCase());
          return (
            <div key={r.id} className="bg-slate-950 border border-slate-800 px-2.5 py-1.5 rounded-lg flex items-center justify-between">
              <div>
                <span className="font-bold text-white">{r.nickname}</span>
                <span className="ml-1.5 text-[9px] text-slate-400">{window.getSkillInfo(r.rating).short}</span>
              </div>
              <div className="flex items-center gap-1.5">
                {alreadyIn ? (
                  <span className="text-[9px] text-emerald-400 font-bold">In Session</span>
                ) : (
                  <button
                    onClick={() => onQuickAddToSession(r)}
                    className="bg-slate-800 hover:bg-emerald-600 text-slate-200 hover:text-white px-2 py-0.5 rounded text-[9px] font-bold"
                  >
                    + Queue
                  </button>
                )}
                <button
                  onClick={() => setRoster(prev => prev.filter(x => x.id !== r.id))}
                  className="text-slate-600 hover:text-rose-400 text-[10px]"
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
// HELPER: BRANDED MIDNIGHT COURT QR PASS PNG GENERATOR
// ============================================================================
function downloadBrandedQRPng({ url, title, subtitle, filename }) {
  if (!window.QRCode) return;
  const tempDiv = document.createElement("div");
  tempDiv.style.position = "fixed";
  tempDiv.style.left = "-9999px";
  document.body.appendChild(tempDiv);
  try {
    new window.QRCode(tempDiv, {
      text: url,
      width: 260,
      height: 260,
      colorDark: "#061813",
      colorLight: "#ffffff"
    });
    setTimeout(() => {
      const qrCanvas = tempDiv.querySelector("canvas");
      const qrImg = tempDiv.querySelector("img");
      const drawPass = (source) => {
        const c = document.createElement("canvas");
        c.width = 420;
        c.height = 520;
        const ctx = c.getContext("2d");

        // Deep pine background
        ctx.fillStyle = "#061813";
        ctx.fillRect(0, 0, c.width, c.height);

        // Brushed-brass border frame
        ctx.strokeStyle = "rgba(212,175,55,0.65)";
        ctx.lineWidth = 3;
        ctx.strokeRect(16, 16, c.width - 32, c.height - 32);
        ctx.strokeStyle = "rgba(212,175,55,0.2)";
        ctx.lineWidth = 1;
        ctx.strokeRect(22, 22, c.width - 44, c.height - 44);

        // Header label
        ctx.fillStyle = "#d4af37";
        ctx.font = "800 13px -apple-system, BlinkMacSystemFont, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText("COURTSIDE QM", c.width / 2, 58);

        // White QR container
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(68, 82, 284, 284, 18);
        else ctx.rect(68, 82, 284, 284);
        ctx.fill();
        ctx.drawImage(source, 80, 94, 260, 260);

        // Title & Subtitle
        ctx.fillStyle = "#f5f1e8";
        ctx.font = "900 24px -apple-system, BlinkMacSystemFont, sans-serif";
        ctx.fillText((title || "Session").slice(0, 24), c.width / 2, 412);

        ctx.fillStyle = "#8fb3a5";
        ctx.font = "600 13px -apple-system, BlinkMacSystemFont, sans-serif";
        ctx.fillText((subtitle || "Scan for live court calls").slice(0, 42), c.width / 2, 442);

        ctx.fillStyle = "#d4af37";
        ctx.font = "700 11px -apple-system, BlinkMacSystemFont, sans-serif";
        ctx.fillText("Keep the live page open to hear calls", c.width / 2, 474);

        const link = document.createElement("a");
        link.download = filename || "courtside-qr.png";
        link.href = c.toDataURL("image/png");
        link.click();
        document.body.removeChild(tempDiv);
      };

      if (qrCanvas) {
        drawPass(qrCanvas);
      } else if (qrImg && qrImg.complete) {
        drawPass(qrImg);
      } else if (qrImg) {
        qrImg.onload = () => drawPass(qrImg);
      } else {
        document.body.removeChild(tempDiv);
      }
    }, 80);
  } catch {
    if (tempDiv.parentNode) document.body.removeChild(tempDiv);
  }
}

function playCourtChime(spokenText) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx) {
      const ctx = new AudioCtx();
      const notes = [523.25, 659.25, 783.99];
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.001, ctx.currentTime + i * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.18, ctx.currentTime + i * 0.14 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.14 + 0.35);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + i * 0.14);
        osc.stop(ctx.currentTime + i * 0.14 + 0.36);
      });
    }
  } catch {}
  try {
    if (navigator.vibrate) navigator.vibrate([180, 100, 220]);
  } catch {}
  try {
    if (spokenText && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(spokenText);
      u.rate = 0.96;
      window.speechSynthesis.speak(u);
    }
  } catch {}
}

// ============================================================================
// SUB-COMPONENT: QR CODE HUB MODAL (Session QR + Per-Player QR Passes)
// ============================================================================
function QRCodeModal({ session, isOnline, onClose }) {
  const [hubTab, setHubTab] = useState("session"); // "session" | "players"
  const [playerSearch, setPlayerSearch] = useState("");
  const [focusedPlayer, setFocusedPlayer] = useState(null);
  const qrRef = useRef(null);
  const playerQrRef = useRef(null);

  const basePublicUrl = `${window.location.origin}${window.location.pathname}?view=public&session=${session.id}`;
  const getPlayerUrl = (playerId) => `${basePublicUrl}&player=${encodeURIComponent(playerId)}`;
  const players = session.players || [];
  const filteredPlayers = playerSearch.trim()
    ? players.filter(p => (p.nickname || "").toLowerCase().includes(playerSearch.trim().toLowerCase()))
    : players;

  useEffect(() => {
    if (hubTab !== "session" || focusedPlayer) return;
    if (qrRef.current && window.QRCode) {
      qrRef.current.innerHTML = "";
      new window.QRCode(qrRef.current, {
        text: basePublicUrl,
        width: 190,
        height: 190,
        colorDark: "#061813",
        colorLight: "#ffffff"
      });
    }
  }, [basePublicUrl, hubTab, focusedPlayer]);

  useEffect(() => {
    if (!focusedPlayer) return;
    if (playerQrRef.current && window.QRCode) {
      playerQrRef.current.innerHTML = "";
      new window.QRCode(playerQrRef.current, {
        text: getPlayerUrl(focusedPlayer.id),
        width: 184,
        height: 184,
        colorDark: "#061813",
        colorLight: "#ffffff"
      });
    }
  }, [focusedPlayer, basePublicUrl]);

  const safeSlug = (str) => String(str || "qr").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "qr";

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-3">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-sm p-4 space-y-3 max-h-[88vh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <div className="text-left">
            <h3 className="font-black text-sm text-white">Live Board & Player QRs</h3>
            <p className="text-[10px] text-slate-400">{session.name} · View & download passes</p>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-white font-bold px-2 py-1 rounded-lg bg-slate-950 border border-slate-800 text-[11px]">
            ✕
          </button>
        </div>

        <div className="grid grid-cols-2 gap-1 bg-slate-950 p-0.5 rounded-xl border border-slate-800 text-[10px] font-black">
          <button
            type="button"
            onClick={() => { setFocusedPlayer(null); setHubTab("session"); }}
            className={`py-1.5 rounded-lg transition ${hubTab === "session" && !focusedPlayer ? "bg-amber-500 text-slate-950" : "text-slate-400"}`}
          >
            Session QR
          </button>
          <button
            type="button"
            onClick={() => { setFocusedPlayer(null); setHubTab("players"); }}
            className={`py-1.5 rounded-lg transition ${hubTab === "players" || focusedPlayer ? "bg-amber-500 text-slate-950" : "text-slate-400"}`}
          >
            Player QRs ({players.length})
          </button>
        </div>

        {focusedPlayer ? (
          <div className="text-center space-y-2.5">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => setFocusedPlayer(null)}
                className="text-[10px] font-bold text-amber-400 hover:underline"
              >
                ← Back to Player List
              </button>
              <span className="text-[10px] text-slate-400">{focusedPlayer.rating || "Player"}</span>
            </div>
            <div className="bg-white p-3 rounded-xl w-fit mx-auto">
              <div ref={playerQrRef}></div>
            </div>
            <div>
              <div className="font-black text-sm text-white">{focusedPlayer.nickname}</div>
              <div className="text-[10px] text-slate-400">Personal live queue & court call pass</div>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() =>
                  downloadBrandedQRPng({
                    url: getPlayerUrl(focusedPlayer.id),
                    title: focusedPlayer.nickname,
                    subtitle: `${session.name} · Personal Call Pass`,
                    filename: `${safeSlug(session.name)}-${safeSlug(focusedPlayer.nickname)}-qr.png`
                  })
                }
                className="py-2 rounded-xl bg-amber-500 text-slate-950 font-black text-[11px]"
              >
                ↓ Download PNG
              </button>
              <a
                href={getPlayerUrl(focusedPlayer.id)}
                target="_blank"
                rel="noreferrer"
                className="py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 font-bold text-[11px]"
              >
                Open View ↗
              </a>
            </div>
          </div>
        ) : hubTab === "session" ? (
          <div className="text-center space-y-3">
            <p className="text-[11px] text-slate-400">
              Players scan to view live courts, join the queue, and check standings—no account needed.
            </p>
            <div className="bg-white p-3 rounded-xl w-fit mx-auto">
              <div ref={qrRef}></div>
            </div>
            {!isOnline && (
              <div className="bg-amber-950/70 border border-amber-700/60 text-amber-300 text-[10px] p-2 rounded-lg">
                Connect online with Firebase keys in <code>config.js</code> for cross-device live QR syncing.
              </div>
            )}
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() =>
                  downloadBrandedQRPng({
                    url: basePublicUrl,
                    title: session.name,
                    subtitle: "Scan to view live courts & join queue",
                    filename: `${safeSlug(session.name)}-board-qr.png`
                  })
                }
                className="py-2 rounded-xl bg-amber-500 text-slate-950 font-black text-[11px]"
              >
                ↓ Download PNG
              </button>
              <a
                href={basePublicUrl}
                target="_blank"
                rel="noreferrer"
                className="py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 font-bold text-[11px]"
              >
                Preview Board ↗
              </a>
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <input
              type="text"
              value={playerSearch}
              onChange={e => setPlayerSearch(e.target.value)}
              placeholder="Search player name..."
              className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-[11px] text-white focus:outline-none focus:border-amber-500"
            />
            {filteredPlayers.length === 0 ? (
              <p className="text-[11px] text-slate-500 text-center py-4">No matching players.</p>
            ) : (
              <div className="space-y-1.5 max-h-60 overflow-y-auto">
                {filteredPlayers.map(p => (
                  <div key={p.id} className="bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0 truncate">
                      <div className="font-bold text-xs text-white truncate">{p.nickname}</div>
                      <div className="text-[9px] text-slate-400">{p.rating || "Intermediate"}</div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => setFocusedPlayer(p)}
                        className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-bold text-[10px]"
                      >
                        View
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          downloadBrandedQRPng({
                            url: getPlayerUrl(p.id),
                            title: p.nickname,
                            subtitle: `${session.name} · Personal Call Pass`,
                            filename: `${safeSlug(session.name)}-${safeSlug(p.nickname)}-qr.png`
                          })
                        }
                        className="px-2 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-[10px]"
                      >
                        ↓ PNG
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ============================================================================
// SUB-COMPONENT: READ-ONLY PUBLIC QR BOARD + PERSONAL CALL VIEW + SELF-JOIN
// ============================================================================
function PublicLiveBoard({ session, now, initialPlayerId }) {
  const [search, setSearch] = useState("");
  const [publicTab, setPublicTab] = useState("board"); // "board" | "leaderboard"
  const [activePlayerId, setActivePlayerId] = useState(initialPlayerId || "");
  const [showJoinModal, setShowJoinModal] = useState(false);
  const [showMyQR, setShowMyQR] = useState(false);
  const [showPlayerPicker, setShowPlayerPicker] = useState(false);
  const [joinNick, setJoinNick] = useState("");
  const [joinRating, setJoinRating] = useState("Intermediate");
  const [joinError, setJoinError] = useState("");
  const [joinSubmitting, setJoinSubmitting] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [dismissedKey, setDismissedKey] = useState("");
  const lastAlertKeyRef = useRef("");
  const myQrRef = useRef(null);

  const publicLeaderboard = useMemo(() => computeSessionLeaderboard(session), [session]);

  const basePublicUrl = session
    ? `${window.location.origin}${window.location.pathname}?view=public&session=${session.id}`
    : "";
  const personalUrl = activePlayerId ? `${basePublicUrl}&player=${encodeURIComponent(activePlayerId)}` : basePublicUrl;

  const activePlayer = (session?.players || []).find(p => p.id === activePlayerId) || null;
  const isPendingSelfJoin = !!activePlayerId && !activePlayer;

  // Determine personal call state
  let personalState = null;
  if (session && activePlayer) {
    const calledCourt = (session.courts || []).find(
      c => c.currentMatch && [...(c.currentMatch.teamA || []), ...(c.currentMatch.teamB || [])].some(mp => mp.id === activePlayer.id)
    );
    if (calledCourt) {
      const isCalled = calledCourt.status === "called";
      personalState = {
        kind: isCalled ? "called" : "playing",
        courtName: calledCourt.name,
        match: calledCourt.currentMatch,
        alertKey: `${calledCourt.id}_${calledCourt.status}_${calledCourt.currentMatch.id || ""}`
      };
    } else {
      const qIdx = (session.matchQueue || []).findIndex(
        m => [...(m.teamA || []), ...(m.teamB || [])].some(mp => mp.id === activePlayer.id)
      );
      if (qIdx >= 0) {
        personalState = {
          kind: qIdx === 0 ? "next" : "queued",
          queuePosition: qIdx + 1,
          match: session.matchQueue[qIdx],
          alertKey: `q_${qIdx}_${session.matchQueue[qIdx].id || ""}`
        };
      } else {
        personalState = {
          kind: activePlayer.status === "stopped" ? "stopped" : "available",
          alertKey: ""
        };
      }
    }
  }

  // Trigger chime + spoken alert + vibration when transitioning into "called" or "#1 next"
  useEffect(() => {
    if (!soundEnabled || !personalState || !activePlayer) return;
    if (personalState.kind !== "called" && personalState.kind !== "next") return;
    if (lastAlertKeyRef.current === personalState.alertKey) return;
    lastAlertKeyRef.current = personalState.alertKey;
    const spoken =
      personalState.kind === "called"
        ? `${activePlayer.nickname}, please go to ${personalState.courtName}.`
        : `${activePlayer.nickname}, you are next in queue.`;
    playCourtChime(spoken);
  }, [soundEnabled, personalState?.alertKey, personalState?.kind, activePlayer?.nickname]);

  // Keep screen awake on supported phones while sound alerts are enabled
  useEffect(() => {
    if (!soundEnabled || !navigator.wakeLock) return;
    let lock = null;
    navigator.wakeLock.request("screen").then(l => { lock = l; }).catch(() => {});
    return () => {
      if (lock && lock.release) lock.release().catch(() => {});
    };
  }, [soundEnabled]);

  useEffect(() => {
    if (!showMyQR || !activePlayerId || !myQrRef.current || !window.QRCode) return;
    myQrRef.current.innerHTML = "";
    new window.QRCode(myQrRef.current, {
      text: personalUrl,
      width: 190,
      height: 190,
      colorDark: "#061813",
      colorLight: "#ffffff"
    });
  }, [showMyQR, personalUrl, activePlayerId]);

  const handleEnableAlerts = () => {
    setSoundEnabled(true);
    playCourtChime(activePlayer ? `Alerts enabled for ${activePlayer.nickname}` : "Sound alerts enabled");
  };

  const handleSelectIdentity = (playerId) => {
    setActivePlayerId(playerId);
    setShowPlayerPicker(false);
    setDismissedKey("");
    lastAlertKeyRef.current = "";
    const nextUrl = playerId
      ? `${window.location.pathname}?view=public&session=${session.id}&player=${encodeURIComponent(playerId)}`
      : `${window.location.pathname}?view=public&session=${session.id}`;
    try { window.history.replaceState({}, "", nextUrl); } catch {}
  };

  const handleSelfJoinSubmit = async (e) => {
    e.preventDefault();
    const clean = joinNick.trim();
    if (!clean) {
      setJoinError("Please enter your nickname.");
      return;
    }
    const exists = (session.players || []).some(p => (p.nickname || "").trim().toLowerCase() === clean.toLowerCase());
    if (exists) {
      setJoinError("That nickname is already in this session. Try adding an initial.");
      return;
    }
    setJoinError("");
    setJoinSubmitting(true);
    const newId = `p_join_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    try {
      if (!window.db) throw new Error("Offline");
      await window.db
        .collection("qm_public_boards")
        .doc(session.id)
        .collection("join_requests")
        .doc(newId)
        .set({
          playerId: newId,
          nickname: clean,
          rating: joinRating,
          status: "pending",
          requestedAt: Date.now()
        });
      setShowJoinModal(false);
      setJoinNick("");
      handleSelectIdentity(newId);
    } catch {
      setJoinError("Could not send request right now. Please check your connection or ask the Queue Master.");
    } finally {
      setJoinSubmitting(false);
    }
  };

  if (!session) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6 text-center text-slate-400 text-xs">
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
  const safeSlug = (str) => String(str || "qr").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "qr";

  const showAlertBanner =
    personalState &&
    (personalState.kind === "called" || personalState.kind === "next") &&
    dismissedKey !== personalState.alertKey;

  return (
    <div className="max-w-lg mx-auto min-h-screen p-3 pb-10 space-y-3 bg-slate-950/70 text-xs">
      <header className="border-b border-amber-500/20 pb-2.5 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="text-base">🏸</span>
            <h1 className="font-black text-sm text-white truncate">{session.name}</h1>
          </div>
          <p className="text-[10px] text-emerald-400 font-semibold">● Live Public Board</p>
        </div>

        <div className="inline-flex bg-slate-900 p-0.5 rounded-lg border border-slate-800 text-[10px] font-bold shrink-0">
          <button
            onClick={() => setPublicTab("board")}
            className={`px-2.5 py-1 rounded-md transition ${publicTab === "board" ? "bg-amber-500 text-slate-950 font-black" : "text-slate-400"}`}
          >
            🏟️ Queue
          </button>
          <button
            onClick={() => setPublicTab("leaderboard")}
            className={`px-2.5 py-1 rounded-md transition ${publicTab === "leaderboard" ? "bg-amber-500 text-slate-950 font-black" : "text-slate-400"}`}
          >
            🏆 Ranks
          </button>
        </div>
      </header>

      {/* Personal Identity / Join Actions Bar */}
      <div className="flex items-center gap-1.5 flex-wrap">
        {activePlayer || isPendingSelfJoin ? (
          <div className="flex-1 min-w-0 bg-slate-900 border border-amber-500/30 rounded-xl px-2.5 py-1.5 flex items-center justify-between gap-2">
            <span className="text-[10px] text-slate-300 truncate">
              Viewing as <strong className="text-white">{activePlayer ? activePlayer.nickname : "Pending Player"}</strong>
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setShowMyQR(true)}
                className="text-[10px] font-black text-amber-400 hover:underline"
              >
                My QR
              </button>
              <button
                type="button"
                onClick={() => setShowPlayerPicker(true)}
                className="text-[10px] font-bold text-slate-400 hover:text-white"
              >
                Switch ▾
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setShowPlayerPicker(true)}
            className="flex-1 py-2 px-3 rounded-xl bg-slate-900 border border-slate-800 text-slate-200 font-bold text-[11px] hover:border-amber-500/40"
          >
            I am… Pick Your Name
          </button>
        )}

        {session.allowSelfJoin !== false && (
          <button
            type="button"
            onClick={() => setShowJoinModal(true)}
            className="py-2 px-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-[11px] shrink-0"
          >
            + Join Session
          </button>
        )}
      </div>

      {/* Personal Live Status / Call Alert Card */}
      {isPendingSelfJoin && (
        <div className="bg-amber-950/50 border border-amber-500/50 rounded-2xl p-3.5 text-center space-y-2">
          <div className="text-[10px] font-black uppercase tracking-wider text-amber-300">Request Sent</div>
          <div className="text-sm font-black text-white">Waiting for Queue Master Approval</div>
          <p className="text-[10px] text-slate-300">
            Stay on this page—once approved, your personal queue position and call alerts activate automatically.
          </p>
          <button
            type="button"
            onClick={() => setShowMyQR(true)}
            className="px-3 py-1.5 rounded-full bg-slate-900 border border-amber-500/40 text-amber-300 text-[10px] font-bold"
          >
            Save My Personal QR
          </button>
        </div>
      )}

      {showAlertBanner && (
        <div className="bg-gradient-to-br from-amber-500/25 via-slate-900 to-emerald-500/20 border-2 border-amber-500 rounded-2xl p-4 text-center space-y-2.5 shadow-lg">
          <div className="text-[10px] font-black uppercase tracking-widest text-amber-300">
            {personalState.kind === "called" ? `${activePlayer.nickname}, You're Called!` : `${activePlayer.nickname}, You're Up Next!`}
          </div>
          <div className="text-xl font-black text-white">
            {personalState.kind === "called" ? `Go to ${personalState.courtName}` : "Match #1 in Queue"}
          </div>
          <div className="bg-slate-950/80 border border-amber-500/25 rounded-xl p-2 text-[11px] font-bold text-slate-100">
            {(personalState.match.teamA || []).map(p => p.nickname).join(" & ")}
            <span className="mx-1.5 text-amber-400">VS</span>
            {(personalState.match.teamB || []).map(p => p.nickname).join(" & ")}
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => playCourtChime(personalState.kind === "called" ? `Go to ${personalState.courtName}` : "You are next in queue")}
              className="py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-200 font-bold text-[11px]"
            >
              🔔 Replay Chime
            </button>
            <button
              type="button"
              onClick={() => setDismissedKey(personalState.alertKey)}
              className="py-2 rounded-xl bg-amber-500 text-slate-950 font-black text-[11px]"
            >
              ✓ Got It
            </button>
          </div>
        </div>
      )}

      {activePlayer && personalState && !showAlertBanner && (
        <div className="bg-slate-900 border border-amber-500/25 rounded-2xl p-3 text-center space-y-2">
          <div className="inline-block text-[9px] font-black uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-slate-950 border border-slate-800 text-amber-300">
            {personalState.kind === "playing"
              ? `Playing · ${personalState.courtName}`
              : personalState.kind === "queued"
              ? `In Queue · Match #${personalState.queuePosition}`
              : personalState.kind === "stopped"
              ? "Resting / Done"
              : "Available in Pool"}
          </div>
          <div className="text-sm font-black text-white">
            {personalState.kind === "playing"
              ? `On ${personalState.courtName} Now`
              : personalState.kind === "queued"
              ? `${personalState.queuePosition - 1} match(es) ahead of you`
              : personalState.kind === "stopped"
              ? "You're currently paused"
              : "Waiting to be matched"}
          </div>
          <button
            type="button"
            onClick={handleEnableAlerts}
            className={`px-3 py-1.5 rounded-full border text-[10px] font-black transition ${
              soundEnabled
                ? "bg-emerald-950 border-emerald-700 text-emerald-300"
                : "bg-amber-500/15 border-amber-500/50 text-amber-300"
            }`}
          >
            {soundEnabled ? "🔊 Sound Alerts Active (keep page open)" : "🔔 Tap to Enable Sound Alerts"}
          </button>
        </div>
      )}

      <input
        type="text"
        value={search}
        onChange={e => setSearch(e.target.value)}
        placeholder="🔍 Highlight your name..."
        className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-1.5 text-[11px] text-white focus:outline-none focus:border-amber-500"
      />

      {publicTab === "board" ? (
        <>
          <section className="space-y-2">
            <h2 className="text-[10px] font-black uppercase tracking-wider text-slate-400">Courts Status</h2>
            {(session.courts || []).map(court => {
              const m = court.currentMatch;
              const isCalled = m && court.status === "called";
              return (
                <div key={court.id} className="bg-slate-900 border border-slate-800 rounded-xl p-2.5">
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="font-black text-xs text-white">{court.name}</span>
                    {isCalled ? (
                      <span className="text-[9px] font-black text-amber-300 bg-amber-950 px-2 py-0.5 rounded-full border border-amber-700 animate-pulse">
                        CALLED
                      </span>
                    ) : m ? (
                      <span className="text-[9px] font-black text-emerald-400 bg-emerald-950 px-2 py-0.5 rounded-full border border-emerald-800">
                        {formatDuration(now - (m.startedAt || now))}
                      </span>
                    ) : (
                      <span className="text-[9px] font-bold text-slate-500 bg-slate-800 px-2 py-0.5 rounded-full">OPEN</span>
                    )}
                  </div>
                  {m ? (
                    <div className="bg-slate-950 px-2.5 py-1.5 rounded-lg grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-center text-[11px]">
                      <div className="font-semibold text-white">
                        {m.teamA.map(p => (
                          <span key={p.id} className={`block ${highlight(p.nickname) ? "text-amber-400 font-black" : ""}`}>
                            {p.nickname}
                          </span>
                        ))}
                      </div>
                      <span className="text-[9px] font-black text-amber-400">VS</span>
                      <div className="font-semibold text-white">
                        {m.teamB.map(p => (
                          <span key={p.id} className={`block ${highlight(p.nickname) ? "text-amber-400 font-black" : ""}`}>
                            {p.nickname}
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <p className="text-[10px] text-slate-500 italic">Court is available</p>
                  )}
                </div>
              );
            })}
          </section>

          <section className="space-y-1.5">
            <h2 className="text-[10px] font-black uppercase tracking-wider text-amber-400">
              Up Next Queue ({(session.matchQueue || []).length})
            </h2>
            {(session.matchQueue || []).length === 0 ? (
              <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 text-center text-[10px] text-slate-500">
                No matches queued yet.
              </div>
            ) : (
              (session.matchQueue || []).map((m, idx) => (
                <div key={m.id} className="bg-slate-900 border border-slate-800 rounded-xl px-2.5 py-2 flex items-center gap-2 text-[11px]">
                  <span className="bg-amber-500/20 text-amber-400 font-black px-1.5 py-0.5 rounded text-[10px]">
                    #{idx + 1}
                  </span>
                  <span className="font-semibold text-slate-100 truncate">
                    {m.teamA.map(p => p.nickname).join(" & ")}
                    <span className="text-amber-400 mx-1.5">vs</span>
                    {m.teamB.map(p => p.nickname).join(" & ")}
                  </span>
                </div>
              ))
            )}
          </section>

          <section className="space-y-1.5">
            <h2 className="text-[10px] font-black uppercase tracking-wider text-emerald-400">
              Available Players ({availPlayers.length})
            </h2>
            <div className="flex flex-wrap gap-1.5">
              {availPlayers.map(p => (
                <span
                  key={p.id}
                  onClick={() => handleSelectIdentity(p.id)}
                  className={`px-2 py-1 rounded-lg border text-[10px] font-bold cursor-pointer ${
                    highlight(p.nickname) || p.id === activePlayerId
                      ? "bg-amber-500/20 border-amber-500 text-amber-300"
                      : "bg-slate-900 border-slate-800 text-slate-200"
                  }`}
                >
                  {p.nickname}
                </span>
              ))}
            </div>
          </section>
        </>
      ) : (
        <section className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
          <table className="w-full text-left text-[11px]">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400 text-[10px] uppercase">
                <th className="py-2 px-2.5 font-black">Rank</th>
                <th className="py-2 px-2 font-black">Player</th>
                <th className="py-2 px-2 font-black text-center">W-L</th>
                <th className="py-2 px-2 font-black text-center">Win%</th>
                <th className="py-2 px-2.5 font-black text-right">Streak</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {publicLeaderboard.map((p, idx) => {
                const winRateColor =
                  p.games === 0
                    ? "text-slate-500 bg-slate-950 border-slate-800"
                    : p.winPct >= 70
                    ? "text-emerald-400 bg-emerald-500/10 border-emerald-500/30"
                    : p.winPct >= 50
                    ? "text-indigo-400 bg-indigo-500/10 border-indigo-500/30"
                    : p.winPct >= 35
                    ? "text-amber-400 bg-amber-500/10 border-amber-500/30"
                    : "text-rose-400 bg-rose-500/10 border-rose-500/30";

                return (
                  <tr key={p.id} className={highlight(p.nickname) || p.id === activePlayerId ? "bg-amber-500/15" : ""}>
                    <td className="py-2 px-2.5 font-black text-amber-400">#{idx + 1}</td>
                    <td className="py-2 px-2 font-bold text-white">
                      {p.nickname} <span className="text-[9px] text-slate-500 font-normal">({p.games}G)</span>
                    </td>
                    <td className="py-2 px-2 text-center font-mono font-bold text-slate-200">{p.wins}-{p.losses}</td>
                    <td className="py-2 px-2 text-center">
                      <span className={`inline-block font-mono font-bold text-[10px] px-1.5 py-0.5 rounded border ${winRateColor}`}>
                        {p.winPctStr}
                      </span>
                    </td>
                    <td className="py-2 px-2.5 text-right font-black text-amber-400 text-[10px]">
                      {p.streak >= 2 ? `🔥${p.streak}` : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      )}

      {/* Self-Join Modal */}
      {showJoinModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-end sm:items-center justify-center p-2.5">
          <form onSubmit={handleSelfJoinSubmit} className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-sm p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-black text-xs uppercase text-white">Join {session.name}</h3>
              <button type="button" onClick={() => setShowJoinModal(false)} className="text-slate-400 hover:text-white font-bold px-1.5">✕</button>
            </div>
            <p className="text-[11px] text-slate-400">
              Enter your name to join the queue and receive your own personal QR call pass.
            </p>
            <div className="space-y-2 text-[11px]">
              <div>
                <label className="block text-slate-400 font-bold mb-0.5">Nickname</label>
                <input
                  type="text"
                  value={joinNick}
                  onChange={e => setJoinNick(e.target.value)}
                  placeholder="e.g. Marco"
                  autoFocus
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-white focus:outline-none focus:border-amber-500"
                />
              </div>
              <div>
                <label className="block text-slate-400 font-bold mb-0.5">Skill Level</label>
                <select
                  value={joinRating}
                  onChange={e => setJoinRating(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-white"
                >
                  {["Beginner", "Low Intermediate", "Intermediate", "Upper Intermediate", "Advanced"].map(r => (
                    <option key={r} value={r}>{r}</option>
                  ))}
                </select>
              </div>
              {joinError && <p className="text-[10px] text-rose-400 font-semibold">{joinError}</p>}
            </div>
            <div className="flex gap-1.5">
              <button type="button" onClick={() => setShowJoinModal(false)} className="w-1/3 py-2 rounded-xl bg-slate-800 text-slate-300 font-bold text-[11px]">
                Cancel
              </button>
              <button
                type="submit"
                disabled={joinSubmitting}
                className="w-2/3 py-2 rounded-xl bg-amber-500 text-slate-950 font-black text-[11px] disabled:opacity-50"
              >
                {joinSubmitting ? "Joining..." : "Join & Get My QR"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Pick Your Name Modal */}
      {showPlayerPicker && (
        <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-end sm:items-center justify-center p-2.5">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-sm p-4 space-y-2.5 max-h-[80vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="font-black text-xs uppercase text-white">Who Are You?</h3>
              <button type="button" onClick={() => setShowPlayerPicker(false)} className="text-slate-400 hover:text-white font-bold px-1.5">✕</button>
            </div>
            <div className="space-y-1">
              {(session.players || []).map(p => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => handleSelectIdentity(p.id)}
                  className={`w-full text-left px-3 py-2 rounded-xl border text-[11px] font-bold flex items-center justify-between ${
                    p.id === activePlayerId
                      ? "bg-amber-500/20 border-amber-500 text-amber-300"
                      : "bg-slate-950 border-slate-800 text-white hover:border-amber-500/40"
                  }`}
                >
                  <span>{p.nickname}</span>
                  <span className="text-[9px] text-slate-400">{p.rating || "Player"}</span>
                </button>
              ))}
            </div>
            {activePlayerId && (
              <button
                type="button"
                onClick={() => handleSelectIdentity("")}
                className="w-full py-1.5 text-[10px] text-slate-400 hover:text-white underline"
              >
                Clear selection (view general board)
              </button>
            )}
          </div>
        </div>
      )}

      {/* Personal QR Pass Modal */}
      {showMyQR && activePlayerId && (
        <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-3">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-sm p-4 text-center space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-black text-sm text-white">My Personal QR Pass</h3>
              <button type="button" onClick={() => setShowMyQR(false)} className="text-slate-400 hover:text-white font-bold px-1.5">✕</button>
            </div>
            <div className="bg-white p-3 rounded-xl w-fit mx-auto">
              <div ref={myQrRef}></div>
            </div>
            <div>
              <div className="font-black text-sm text-white">{activePlayer ? activePlayer.nickname : "Pending Player"}</div>
              <div className="text-[10px] text-slate-400">Bookmark or save this QR to jump straight back to your call alerts</div>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() =>
                  downloadBrandedQRPng({
                    url: personalUrl,
                    title: activePlayer ? activePlayer.nickname : "Player Pass",
                    subtitle: `${session.name} · Personal Call Pass`,
                    filename: `${safeSlug(session.name)}-${safeSlug(activePlayer?.nickname || "player")}-qr.png`
                  })
                }
                className="py-2 rounded-xl bg-amber-500 text-slate-950 font-black text-[11px]"
              >
                ↓ Download PNG
              </button>
              <button
                type="button"
                onClick={() => setShowMyQR(false)}
                className="py-2 rounded-xl bg-slate-800 text-slate-300 font-bold text-[11px]"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(<App />);
