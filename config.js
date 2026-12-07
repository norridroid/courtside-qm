// ============================================================================
// CONFIGURATION: Optional Firebase Sync (for Live Public QR Board) & Helpers
// ============================================================================
// The app works 100% OFFLINE out-of-the-box using LocalStorage.
// To let players scan the QR code from their own phones and see live courts/queue,
// paste your free Firebase project credentials below (leave as-is for offline-only).
window.APP_CONFIG = {
  firebaseConfig: {
    apiKey: "YOUR_API_KEY",
    authDomain: "YOUR_PROJECT.firebaseapp.com",
    projectId: "YOUR_PROJECT_ID",
    storageBucket: "YOUR_PROJECT.appspot.com",
    messagingSenderId: "YOUR_SENDER_ID",
    appId: "YOUR_APP_ID"
  }
};

window.SKILL_TIERS = [
  { id: "Beginner", short: "BEG", weight: 1, color: "bg-slate-800 text-slate-300 border-slate-700" },
  { id: "Low Intermediate", short: "L-INT", weight: 2, color: "bg-sky-950 text-sky-300 border-sky-800" },
  { id: "Intermediate", short: "INT", weight: 3, color: "bg-emerald-950 text-emerald-300 border-emerald-800" },
  { id: "Upper Intermediate", short: "U-INT", weight: 4, color: "bg-amber-950 text-amber-300 border-amber-800" },
  { id: "Advanced", short: "ADV", weight: 5, color: "bg-orange-950 text-orange-300 border-orange-800" },
  { id: "Expert", short: "EXP", weight: 6, color: "bg-rose-950 text-rose-300 border-rose-800" }
];

window.getSkillInfo = (rating) => {
  return window.SKILL_TIERS.find(t => t.id === rating) || window.SKILL_TIERS[2];
};

// Initialize Firebase only if valid config is provided
window.db = null;
try {
  const cfg = window.APP_CONFIG.firebaseConfig;
  if (cfg && cfg.apiKey && cfg.apiKey !== "YOUR_API_KEY" && window.firebase) {
    if (!firebase.apps.length) {
      firebase.initializeApp(cfg);
    }
    window.db = firebase.firestore();
    window.db.enablePersistence({ synchronizeTabs: true }).catch(() => {});
  }
} catch (err) {
  console.warn("Running in offline-only mode:", err);
}

// Voice Court Announcer (Web Speech API)
window.announceCourtMatch = (courtName, teamA, teamB) => {
  if (!("speechSynthesis" in window)) return;
  try {
    window.speechSynthesis.cancel();
    const pA1 = teamA[0]?.nickname || "Player 1";
    const pA2 = teamA[1]?.nickname || "Player 2";
    const pB1 = teamB[0]?.nickname || "Player 3";
    const pB2 = teamB[1]?.nickname || "Player 4";
    const text = `${courtName}. ${pA1} and ${pA2}, versus, ${pB1} and ${pB2}. Please proceed to ${courtName}.`;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = 0.95;
    utterance.pitch = 1.0;
    window.speechSynthesis.speak(utterance);
  } catch (e) {
    console.warn("Speech synthesis unavailable:", e);
  }
};
