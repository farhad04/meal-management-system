// ==============================
// CONSTANTS & STATE
// ==============================

const BREAKFAST_RATE = 20;
const LUNCH_RATE = 50;
const DINNER_RATE = 50;

const defaultMembers = {
  Farhad: "1234",
  Rakim: "1234",
  HadiandBatman: "1234",
  Rizvi: "1234",
  Rabby: "1234",
  Jahid: "1234"
};

// অটো-ক্লিয়ার শুরু হওয়ার প্রথম মাস (জানুয়ারি ২০২৭ থেকে প্রতি মাসের শেষ দিন রাত ৮টায়)
const AUTO_CLEAR_START_MONTH = "2027-01";
const AUTO_CLEAR_HOUR = 20;      // রাত ৮:০০ টা (মাস ক্লিয়ার)
const NEW_MONTH_OPEN_HOUR = 21;  // রাত ৯:০০ টা (নতুন মাসের মিল শুরু)

let currentUser = "";
let clearIntervalId = null;
let noticeIntervalId = null;
let scheduleIntervalId = null;
let lastSchedulePhase = "";
let isAutoClearRunningLocally = false;

// Real-time Firestore state cache (prevents race conditions & wrong balances)
const appState = {
  members: {},      // { name: { name, password, openingBalance, openingBalanceMonth, ... } }
  meals: [],        // [{ id, user, date, breakfast, lunch, dinner, totalMeal, totalCost, ... }]
  payments: [],     // [{ id, user, date, amount, status }]
  mamaPayments: [], // [{ id, date, amount }]
  autoClear: null   // { lastClearedMonth, status, completedAt, triggeredBy }
};

let unsubMeals = null;
let unsubPayments = null;
let unsubMamaPayments = null;
let unsubMembers = null;
let unsubAutoClear = null;

// ==============================
// LOCAL DATE HELPERS (NO UTC SHIFT)
// ==============================

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function normalizeNumberInput(val) {
  const bn = "০১২৩৪৫৬৭৮৯";
  return String(val ?? "")
    .trim()
    .replace(/[০-৯]/g, (d) => String(bn.indexOf(d)))
    .replace(/−/g, "-");
}

function togglePaymentMinusSign() {
  const input = document.getElementById("paymentAmount");
  if (!input) return;
  const raw = normalizeNumberInput(input.value);
  if (raw === "") {
    input.value = "-";
  } else if (raw.startsWith("-")) {
    input.value = raw.slice(1);
  } else {
    input.value = "-" + raw;
  }
  input.focus();
}

function formatLocalDate(dateObj) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, "0");
  const d = String(dateObj.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getTodayStr() {
  return formatLocalDate(new Date());
}

function getCurrentMonthKey(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

function getAdjacentMonthKey(monthKey, offsetMonths) {
  const [y, m] = monthKey.split("-").map(Number);
  const d = new Date(y, m - 1 + offsetMonths, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function getFirstDayOfMonthStr(monthKey) {
  return `${monthKey}-01`;
}

function getLastDayOfMonthStr(monthKey) {
  const [y, m] = monthKey.split("-").map(Number);
  const lastDay = new Date(y, m, 0);
  return formatLocalDate(lastDay);
}

function getLastDayOfCurrentMonthStr(now = new Date()) {
  return getLastDayOfMonthStr(getCurrentMonthKey(now));
}

function getLocalMealDate() {
  return getTodayStr();
}

function getMonthScheduleState(now = new Date()) {
  const currentMonthKey = getCurrentMonthKey(now);
  const nextMonthKey = getAdjacentMonthKey(currentMonthKey, 1);
  const prevMonthKey = getAdjacentMonthKey(currentMonthKey, -1);
  const lastDayNum = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const isLastDay = now.getDate() === lastDayNum;
  const hour = now.getHours();

  let phase = "normal";
  if (isLastDay) {
    if (hour >= NEW_MONTH_OPEN_HOUR) {
      phase = "nextMonthOpen";     // রাত ৯:০০ টা থেকে নতুন মাসের মিল দেওয়া যাবে
    } else if (hour >= AUTO_CLEAR_HOUR) {
      phase = "postClearWait";     // রাত ৮:০০ - ৮:৫৯: মাস ক্লিয়ার সম্পন্ন, ৯টার অপেক্ষা
    } else {
      phase = "lastDayBefore8PM";  // মাসের শেষ দিন রাত ৮টার আগে
    }
  }

  const allowedMaxMonthKey =
    phase === "nextMonthOpen" ? nextMonthKey : currentMonthKey;

  const displayMonthKey =
    isLastDay && hour >= AUTO_CLEAR_HOUR ? nextMonthKey : currentMonthKey;

  return {
    currentMonthKey,
    nextMonthKey,
    prevMonthKey,
    isLastDay,
    hour,
    phase,
    allowedMaxMonthKey,
    displayMonthKey
  };
}

function isFutureMonthDate(dateStr) {
  if (!dateStr || typeof dateStr !== "string") return false;
  const schedule = getMonthScheduleState();
  return dateStr.slice(0, 7) > schedule.allowedMaxMonthKey;
}

function getAdminTargetDate() {
  const now = new Date();
  const target = new Date(now);
  // দুপুর ১টার পর পরের দিনের মিল দেখাবে, এর আগে আজকের মিল দেখাবে
  if (now.getHours() >= 13) {
    target.setDate(target.getDate() + 1);
  }
  const targetDate = formatLocalDate(target);
  localStorage.setItem("adminMealTargetDate", targetDate);
  return targetDate;
}

// ==============================
// SLIDE-OUT MENU DRAWER CONTROLS
// ==============================

function openMenu() {
  const drawer = document.getElementById("sideDrawer");
  const overlay = document.getElementById("drawerOverlay");
  if (drawer) drawer.classList.add("open");
  if (overlay) overlay.classList.add("open");
  document.body.style.overflow = "hidden";
}

function closeMenu() {
  const drawer = document.getElementById("sideDrawer");
  const overlay = document.getElementById("drawerOverlay");
  if (drawer) drawer.classList.remove("open");
  if (overlay) overlay.classList.remove("open");
  document.body.style.overflow = "";
}

function navigateTo(elementId) {
  closeMenu();
  const el = document.getElementById(elementId);
  if (el) {
    el.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

function openMemberCostsFromMenu() {
  closeMenu();
  const list = document.getElementById("memberCostList");
  const card = document.getElementById("memberCostCard");
  if (list) list.classList.remove("hidden");
  if (card) card.scrollIntoView({ behavior: "smooth", block: "start" });
}

function openAdminTool(sectionId, shouldOpenCollapsible = false) {
  closeMenu();
  if (currentUser !== "Admin") return;

  const panel = document.getElementById("adminPanelTools");
  if (panel) panel.style.display = "block";

  if (shouldOpenCollapsible) {
    const box = document.getElementById(sectionId);
    if (box && box.style.display === "none") {
      if (sectionId === "adminMealEditor") toggleAdminMealEditor();
      else if (sectionId === "memberManagementBox") toggleMemberManagement();
      else if (sectionId === "monthlyArchiveBox") toggleMonthlyArchives();
      else if (sectionId === "popupImageManagerBox") togglePopupImageManager();
    }
  }

  const target = document.getElementById(sectionId);
  if (target) {
    setTimeout(() => {
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 80);
  }
}

// ==============================
// MEMBER MANAGEMENT SYSTEM
// ==============================

async function initializeMembers() {
  const snap = await db.collection("members").limit(1).get();
  if (!snap.empty) return;

  for (const name in defaultMembers) {
    await db.collection("members").doc(name).set({
      name: name,
      password: defaultMembers[name],
      openingBalance: 0,
      createdAt: Date.now()
    });
  }
}

async function loadMembers() {
  await initializeMembers();
  const snap = await db.collection("members").get();

  appState.members = {};
  const memberNames = [];

  snap.forEach((doc) => {
    const data = doc.data();
    const name = data.name || doc.id;
    appState.members[name] = { ...data, name };
    memberNames.push(name);
  });

  memberNames.sort((a, b) => a.localeCompare(b));

  populateMemberDropdowns(memberNames);
  renderMemberManagementList();
}

function populateMemberDropdowns(memberNames) {
  const loginSelect = document.getElementById("username");
  if (loginSelect) {
    const prevVal = loginSelect.value;
    loginSelect.innerHTML =
      `<option value="">Select Account</option>
       <option value="Admin">Admin</option>`;
    memberNames.forEach((name) => {
      loginSelect.innerHTML += `<option value="${name}">${name}</option>`;
    });
    if (prevVal) loginSelect.value = prevVal;
  }

  const paymentSelect = document.getElementById("paymentMember");
  if (paymentSelect) {
    const prevPay = paymentSelect.value;
    paymentSelect.innerHTML = "";

    if (currentUser === "Admin") {
      memberNames.forEach((name) => {
        paymentSelect.innerHTML += `<option value="${name}">${name}</option>`;
      });
      if (prevPay && memberNames.includes(prevPay)) {
        paymentSelect.value = prevPay;
      }
    } else if (currentUser !== "") {
      paymentSelect.innerHTML = `<option value="${currentUser}">${currentUser}</option>`;
    }
  }

  const adminMealMemberSelect = document.getElementById("adminEditMealMember");
  if (adminMealMemberSelect && currentUser === "Admin") {
    const prevEdit = adminMealMemberSelect.value;
    adminMealMemberSelect.innerHTML = `<option value="">সদস্য নির্বাচন করুন</option>`;
    memberNames.forEach((name) => {
      adminMealMemberSelect.innerHTML += `<option value="${name}">${name}</option>`;
    });
    if (prevEdit && memberNames.includes(prevEdit)) {
      adminMealMemberSelect.value = prevEdit;
    }
  }
}

function renderMemberManagementList() {
  const box = document.getElementById("memberManagementList");
  if (!box) return;

  if (currentUser !== "Admin") {
    box.innerHTML = "";
    return;
  }

  const names = Object.keys(appState.members).sort((a, b) => a.localeCompare(b));
  if (names.length === 0) {
    box.innerHTML = `<div class="mgmt-row">কোনো মেম্বার নেই</div>`;
    return;
  }

  box.innerHTML = "";
  names.forEach((name) => {
    const data = appState.members[name];
    const opening = Number(data.openingBalance || 0);
    box.innerHTML += `
      <div class="mgmt-row">
        <div>
          👤 <strong>${name}</strong>
          <div class="subtle-hint">পূর্বের ব্যালেন্স: ৳ ${opening}</div>
        </div>
        <div class="table-action-group">
          <button onclick="editMemberOpeningBalance('${name}')" class="edit-btn">
            ✏️ ব্যালেন্স
          </button>
          <button onclick="deleteMember('${name}')" class="delete-btn">
            🗑 Delete
          </button>
        </div>
      </div>
    `;
  });
}

async function addMember() {
  if (currentUser !== "Admin") {
    alert("শুধু Admin Member Add করতে পারবে!");
    return;
  }

  const name = document.getElementById("newMemberName").value.trim();
  const password = document.getElementById("newMemberPassword").value.trim();

  if (name === "" || password === "") {
    alert("Member name এবং password দিন!");
    return;
  }

  if (name === "Admin") {
    alert("Admin নামে Member তৈরি করা যাবে না!");
    return;
  }

  const existing = await db.collection("members").doc(name).get();
  if (existing.exists) {
    alert("এই Member আগে থেকেই আছে!");
    return;
  }

  await db.collection("members").doc(name).set({
    name: name,
    password: password,
    openingBalance: 0,
    createdAt: Date.now()
  });

  alert(name + " সফলভাবে Add হয়েছে!");
  document.getElementById("newMemberName").value = "";
  document.getElementById("newMemberPassword").value = "";
  await loadMembers();
}

async function deleteMember(id) {
  if (currentUser !== "Admin") {
    alert("শুধু Admin Member Delete করতে পারবে!");
    return;
  }

  const docRef = await db.collection("members").doc(id).get();
  if (!docRef.exists) return;

  const data = docRef.data();
  const confirmDelete = confirm(data.name + " Member-কে Delete করবেন?");
  if (!confirmDelete) return;

  await db.collection("members").doc(id).delete();
  alert(data.name + " Member Delete হয়েছে!");
  await loadMembers();
}

async function editMemberOpeningBalance(id) {
  if (currentUser !== "Admin") {
    alert("শুধু Admin পূর্বের ব্যালেন্স পরিবর্তন করতে পারবে!");
    return;
  }

  const currentOpening = Number(appState.members[id]?.openingBalance || 0);
  const input = prompt(
    `${id}-এর পূর্বের ব্যালেন্স (Previous Balance) লিখুন (মাইনাস হলে - দিন):`,
    String(currentOpening)
  );
  if (input === null) return;

  const parsed = Number(normalizeNumberInput(input));
  if (!Number.isFinite(parsed)) {
    alert("সঠিক সংখ্যা লিখুন!");
    return;
  }

  await db.collection("members").doc(id).set(
    {
      name: id,
      openingBalance: parsed
    },
    { merge: true }
  );

  alert(`✅ ${id}-এর পূর্বের ব্যালেন্স ৳ ${parsed} সেভ হয়েছে!`);
}

function toggleMemberManagement() {
  const box = document.getElementById("memberManagementBox");
  if (!box) return;

  if (box.style.display === "none") {
    box.style.display = "block";
    renderMemberManagementList();
  } else {
    box.style.display = "none";
  }
}

// ==============================
// INITIALIZATION & LOGIN
// ==============================

function setupDefaultDates(forceUpdateMealDates = true) {
  const now = new Date();
  const todayStr = formatLocalDate(now);
  const schedule = getMonthScheduleState(now);
  const maxMonthDate = getLastDayOfMonthStr(schedule.allowedMaxMonthKey);

  const tomorrowObj = new Date(now);
  tomorrowObj.setDate(tomorrowObj.getDate() + 1);
  const tomorrowStr = formatLocalDate(tomorrowObj);

  let defaultMealDate = todayStr;
  let minMealDate = "";

  if (schedule.phase === "nextMonthOpen") {
    // মাসের শেষ দিন রাত ৯টা থেকে নতুন মাসের ১ তারিখ ডিফল্ট ও মিনিমাম হবে
    defaultMealDate = getFirstDayOfMonthStr(schedule.nextMonthKey);
    minMealDate = defaultMealDate;
  } else {
    // সাধারণ দিনে আগামীকাল একই মাসে পড়লে আগামীকাল, নইলে আজ
    defaultMealDate =
      tomorrowStr.slice(0, 7) === schedule.currentMonthKey ? tomorrowStr : todayStr;
    minMealDate = currentUser !== "Admin" ? todayStr : "";
  }

  const fromDateEl = document.getElementById("fromDate");
  const toDateEl = document.getElementById("toDate");
  const adminDateEl = document.getElementById("adminEditMealDate");
  const paymentDateEl = document.getElementById("paymentDate");
  const aliVaiDateEl = document.getElementById("AliVaiDate");
  const monthBadge = document.getElementById("runningMonthBadge");

  if (monthBadge) {
    if (schedule.phase === "nextMonthOpen") {
      monthBadge.innerText = "✨ নতুন মাস: " + schedule.nextMonthKey;
    } else if (schedule.phase === "postClearWait") {
      monthBadge.innerText = "⏳ রাত ৯টায় খুলবে";
    } else {
      monthBadge.innerText = "📅 " + schedule.currentMonthKey;
    }
  }

  if (fromDateEl) {
    fromDateEl.max = maxMonthDate;
    if (minMealDate) fromDateEl.min = minMealDate;
    else fromDateEl.removeAttribute("min");
    if (forceUpdateMealDates || !fromDateEl.value) {
      fromDateEl.value = defaultMealDate;
    }
  }

  if (toDateEl) {
    toDateEl.max = maxMonthDate;
    if (minMealDate) toDateEl.min = minMealDate;
    else toDateEl.removeAttribute("min");
    if (forceUpdateMealDates || !toDateEl.value) {
      toDateEl.value = defaultMealDate;
    }
  }

  if (adminDateEl) {
    adminDateEl.max = maxMonthDate;
    if (forceUpdateMealDates || !adminDateEl.value) {
      adminDateEl.value =
        schedule.phase === "nextMonthOpen"
          ? getFirstDayOfMonthStr(schedule.nextMonthKey)
          : todayStr;
    }
  }

  if (paymentDateEl && !paymentDateEl.value) {
    paymentDateEl.value = todayStr;
  }
  if (aliVaiDateEl && !aliVaiDateEl.value) {
    aliVaiDateEl.value = todayStr;
  }

  lastSchedulePhase = schedule.phase;
  updateMonthTransitionUI();
}

function updateMonthTransitionUI() {
  const schedule = getMonthScheduleState();
  const banner = document.getElementById("monthTransitionBanner");
  const statusBox = document.getElementById("autoClearStatusBox");
  const lastCleared = appState.autoClear?.lastClearedMonth || "";

  if (banner) {
    banner.classList.remove("hidden", "info", "waiting", "ready");

    if (schedule.phase === "lastDayBefore8PM") {
      banner.classList.add("info");
      banner.innerText =
        "🔔 আজ মাসের শেষ দিন — রাত ৮:০০ টায় অটোমেটিক মাস ক্লিয়ার হবে এবং রাত ৯:০০ টা থেকে নতুন মাসের মিল দেওয়া যাবে।";
    } else if (schedule.phase === "postClearWait") {
      banner.classList.add("waiting");
      banner.innerText =
        "⏳ মাসের হিসাব অটোমেটিক ক্লিয়ার হয়েছে! রাত ৯:০০ টা থেকে নতুন মাসের (" +
        schedule.nextMonthKey +
        ") মিল এন্ট্রি শুরু হবে।";
    } else if (schedule.phase === "nextMonthOpen") {
      banner.classList.add("ready");
      banner.innerText =
        "🎉 নতুন মাস (" +
        schedule.nextMonthKey +
        ") চালু হয়েছে! এখন থেকে নতুন মাসের মিল দিতে পারবেন।";
    } else {
      banner.classList.add("hidden");
      banner.innerText = "";
    }
  }

  if (statusBox) {
    const lastClearedText = lastCleared
      ? `<br><strong>সর্বশেষ ক্লিয়ারকৃত মাস:</strong> ${lastCleared}`
      : "";
    statusBox.innerHTML =
      `🤖 <strong>অটো-ক্লিয়ার চালু আছে:</strong> প্রতি মাসের শেষ দিন <strong>রাত ৮:০০ টায়</strong> অটোমেটিক হিসাব ক্লিয়ার হয়ে সবার অবশিষ্ট ব্যালেন্স পরের মাসের Previous Balance-এ যোগ হবে এবং <strong>রাত ৯:০০ টা</strong> থেকে মেম্বাররা নতুন মাসের মিল দিতে পারবে।${lastClearedText}`;
  }
}

window.onload = async function () {
  await loadMembers();
  setupDefaultDates(true);
  // মাসের শেষ দিন রাত ৮টার পর কেউ ওয়েবসাইটে ঢুকলেই অটো-ক্লিয়ার চেক করবে
  await checkAndRunAutoMonthClear();

  const savedUser = localStorage.getItem("loggedUser");
  if (savedUser) {
    currentUser = savedUser;
    initDashboardForUser();
  }
};

async function login() {
  const username = document.getElementById("username").value;
  const password = document.getElementById("password").value;

  if (username === "") {
    alert("Account নির্বাচন করুন");
    return;
  }

  if (username === "Admin" && password === "admin123") {
    currentUser = "Admin";
  } else {
    const memberRef = await db.collection("members").doc(username).get();
    if (!memberRef.exists || memberRef.data().password !== password) {
      alert("ভুল পাসওয়ার্ড");
      return;
    }
    currentUser = username;
  }

  localStorage.setItem("loggedUser", currentUser);
  initDashboardForUser();
}

function initDashboardForUser() {
  const isAdmin = currentUser === "Admin";

  document.getElementById("loginPage").classList.add("hidden");
  document.getElementById("dashboard").classList.remove("hidden");

  document.getElementById("welcome").innerText = "Welcome, " + currentUser;

  const drawerName = document.getElementById("drawerUserName");
  const drawerRole = document.getElementById("drawerUserRole");
  if (drawerName) drawerName.innerText = currentUser;
  if (drawerRole) drawerRole.innerText = isAdmin ? "অ্যাডমিন" : "সদস্য";

  // Role-based Menu Items
  document.querySelectorAll(".admin-only-item").forEach((el) => {
    el.classList.toggle("hidden", !isAdmin);
  });
  document.querySelectorAll(".member-only-item").forEach((el) => {
    el.classList.toggle("hidden", isAdmin);
  });

  // Main layout & panels
  const mealBox = document.getElementById("mealBox");
  const mainGrid = document.getElementById("mainGrid");
  const paymentBalanceBox = document.getElementById("paymentBalanceBox");
  const mamaPaymentBox = document.getElementById("mamaPaymentBox");
  const adminDepositPanel = document.getElementById("adminDepositPanel");
  const adminPanelTools = document.getElementById("adminPanelTools");
  const adminMealDateBar = document.getElementById("adminMealDateBar");
  const memberCostCard = document.getElementById("memberCostCard");
  const memberCostList = document.getElementById("memberCostList");
  const tableTitle = document.getElementById("tableTitle");

  if (mealBox) mealBox.style.display = isAdmin ? "none" : "block";
  if (mainGrid) mainGrid.classList.toggle("single-col", isAdmin);
  if (paymentBalanceBox) paymentBalanceBox.style.display = isAdmin ? "none" : "flex";
  if (mamaPaymentBox) mamaPaymentBox.style.display = isAdmin ? "block" : "none";
  if (adminDepositPanel) adminDepositPanel.style.display = isAdmin ? "block" : "none";
  if (adminPanelTools) adminPanelTools.style.display = isAdmin ? "block" : "none";
  if (adminMealDateBar) adminMealDateBar.classList.toggle("hidden", !isAdmin);

  if (memberCostCard) memberCostCard.style.display = isAdmin ? "block" : "none";
  if (memberCostList) {
    if (isAdmin) {
      memberCostList.style.display = "";
      memberCostList.classList.remove("hidden");
    } else {
      memberCostList.classList.add("hidden");
    }
  }

  if (tableTitle) {
    tableTitle.innerText = isAdmin ? "All Member মিলের হিসাব" : "Your মিলের হিসাব";
  }

  const paymentAmountInput = document.getElementById("paymentAmount");
  const savePaymentBtn = document.getElementById("savePaymentBtn");
  if (paymentAmountInput) {
    paymentAmountInput.placeholder = isAdmin
      ? "টাকার পরিমাণ (কাটতে মাইনাস দিন, যেমন: -50)"
      : "টাকার পরিমাণ লিখুন";
  }
  if (savePaymentBtn) {
    savePaymentBtn.innerText = isAdmin ? "জমা / চার্জ সংরক্ষণ করুন" : "টাকা জমা দিন";
  }

  setupDefaultDates();
  populateMemberDropdowns(Object.keys(appState.members).sort((a, b) => a.localeCompare(b)));

  // Start real-time listeners cleanly
  startRealtimeListeners();

  // Notice polling (clear previous if any)
  loadNotice();
  if (noticeIntervalId) clearInterval(noticeIntervalId);
  noticeIntervalId = setInterval(() => {
    loadNotice();
  }, 5000);

  // অটো-ক্লিয়ার ও রাত ৯টায় নতুন মাস খোলার রিয়েলটাইম ঘড়ি চেক (প্রতি ৩০ সেকেন্ডে)
  checkAndRunAutoMonthClear();
  if (scheduleIntervalId) clearInterval(scheduleIntervalId);
  scheduleIntervalId = setInterval(() => {
    const sch = getMonthScheduleState();
    if (sch.phase !== lastSchedulePhase) {
      setupDefaultDates(true);
    } else {
      updateMonthTransitionUI();
    }
    checkAndRunAutoMonthClear();
  }, 30000);

  // Safe FCM Notification setup after login
  enableNotification();

  // Member login হলে Admin-এর সেট করা পপআপ ইমেজ দেখানো
  if (!isAdmin) {
    checkAndShowMemberPopupImage();
  } else {
    loadAdminPopupImageState();
  }
}

function startRealtimeListeners() {
  if (unsubMembers) unsubMembers();
  if (unsubMeals) unsubMeals();
  if (unsubPayments) unsubPayments();
  if (unsubMamaPayments) unsubMamaPayments();
  if (unsubAutoClear) unsubAutoClear();

  // 0. Auto-clear state listener
  unsubAutoClear = db.collection("system").doc("autoClearState").onSnapshot((doc) => {
    appState.autoClear = doc.exists ? doc.data() : null;
    updateMonthTransitionUI();
  });

  // 1. Members listener (keeps openingBalance always live)
  unsubMembers = db.collection("members").onSnapshot((snap) => {
    appState.members = {};
    const names = [];
    snap.forEach((doc) => {
      const data = doc.data();
      const name = data.name || doc.id;
      appState.members[name] = { ...data, name };
      names.push(name);
    });
    names.sort((a, b) => a.localeCompare(b));
    populateMemberDropdowns(names);
    renderMemberManagementList();
    renderAllCalculatedViews();
  });

  // 2. Meals listener
  unsubMeals = db.collection("meals").onSnapshot((snap) => {
    appState.meals = [];
    snap.forEach((doc) => {
      appState.meals.push({ id: doc.id, ...doc.data() });
    });
    // Sort newest date first, then name
    appState.meals.sort((a, b) => {
      const dateCmp = String(b.date || "").localeCompare(String(a.date || ""));
      if (dateCmp !== 0) return dateCmp;
      return String(a.user || "").localeCompare(String(b.user || ""));
    });
    renderAllCalculatedViews();
  });

  // 3. Payments listener
  unsubPayments = db.collection("payments").onSnapshot((snap) => {
    appState.payments = [];
    snap.forEach((doc) => {
      appState.payments.push({ id: doc.id, ...doc.data() });
    });
    // Pending first, then newest date
    appState.payments.sort((a, b) => {
      if (a.status !== b.status) {
        return a.status === "pending" ? -1 : 1;
      }
      return String(b.date || "").localeCompare(String(a.date || ""));
    });
    renderAllCalculatedViews();
  });

  // 4. AliVai Payments listener
  unsubMamaPayments = db.collection("mamaPayments").onSnapshot((snap) => {
    appState.mamaPayments = [];
    snap.forEach((doc) => {
      appState.mamaPayments.push({ id: doc.id, ...doc.data() });
    });
    appState.mamaPayments.sort((a, b) =>
      String(b.date || "").localeCompare(String(a.date || ""))
    );
    renderAllCalculatedViews();
  });
}

function renderAllCalculatedViews() {
  if (!currentUser) return;
  renderMealsAndStats();
  renderMemberBalanceBox();
  renderDepositRequests();
  renderMamaPayments();
  renderMamaPaymentHistory();
  renderFinancialSummary();
}

// ==============================
// RENDERING FUNCTIONS (SYNCHRONIZED)
// ==============================

function renderMealsAndStats() {
  const table = document.getElementById("tableBody");
  if (!table) return;

  let totalBreakfast = 0;
  let totalLunch = 0;
  let totalDinner = 0;
  let totalMeals = 0;
  let totalCost = 0;

  let rowsHtml = "";

  appState.meals.forEach((item) => {
    if (currentUser !== "Admin" && item.user !== currentUser) return;

    const b = Number(item.breakfast || 0);
    const l = Number(item.lunch || 0);
    const d = Number(item.dinner || 0);
    const tm = Number(item.totalMeal ?? (b + l + d));
    const tc = Number(item.totalCost ?? (b * BREAKFAST_RATE + l * LUNCH_RATE + d * DINNER_RATE));

    totalBreakfast += b;
    totalLunch += l;
    totalDinner += d;
    totalMeals += tm;
    totalCost += tc;

    rowsHtml += `
      <tr>
        <td>${item.date || "-"}</td>
        <td><strong>${item.user || "-"}</strong></td>
        <td>${b}</td>
        <td>${l}</td>
        <td>${d}</td>
        <td><strong>${tm}</strong></td>
        <td>৳ ${tc}</td>
        <td>
          ${currentUser === "Admin" ? `
            <div class="table-action-group">
              <button onclick="editMeal('${item.id}')" class="edit-btn">এডিট</button>
              <button onclick="deleteMeal('${item.id}')" class="delete-btn">মুছুন</button>
            </div>
          ` : "-"}
        </td>
      </tr>
    `;
  });

  table.innerHTML =
    rowsHtml ||
    `<tr><td colspan="8" style="padding:20px;color:#94a3b8;">কোনো মিল এন্ট্রি নেই</td></tr>`;

  if (currentUser === "Admin") {
    const targetDate = getAdminTargetDate();
    const parts = targetDate.split("-");
    const displayDate = `${parts[2]}-${parts[1]}-${parts[0]}`;

    const adminMealDateEl = document.getElementById("adminMealDate");
    if (adminMealDateEl) {
      adminMealDateEl.innerText = "📅 Meal Date: " + displayDate;
    }

    let nextB = 0;
    let nextL = 0;
    let nextD = 0;

    appState.meals.forEach((item) => {
      if (item.date === targetDate) {
        nextB += Number(item.breakfast || 0);
        nextL += Number(item.lunch || 0);
        nextD += Number(item.dinner || 0);
      }
    });

    document.getElementById("totalBreakfast").innerText = nextB;
    document.getElementById("totalLunch").innerText = nextL;
    document.getElementById("totalDinner").innerText = nextD;
    document.getElementById("totalMeals").innerText = totalMeals;
    document.getElementById("totalCost").innerText = totalCost;
    document.getElementById("grandTotalCost").innerText = totalCost;
  } else {
    document.getElementById("totalBreakfast").innerText = totalBreakfast;
    document.getElementById("totalLunch").innerText = totalLunch;
    document.getElementById("totalDinner").innerText = totalDinner;
    document.getElementById("totalMeals").innerText = totalMeals;
    document.getElementById("totalCost").innerText = totalCost;
  }
}

function renderMemberBalanceBox() {
  if (currentUser === "Admin") return;

  let totalDeposit = 0;
  let usedCost = 0;
  const myPayments = [];

  appState.payments.forEach((item) => {
    if (item.user === currentUser) {
      myPayments.push(item);
      if (item.status === "accepted") {
        totalDeposit += Number(item.amount || 0);
      }
    }
  });

  appState.meals.forEach((item) => {
    if (item.user === currentUser) {
      usedCost += Number(item.totalCost || 0);
    }
  });

  const openingBalance = Number(appState.members[currentUser]?.openingBalance || 0);
  const currentBalance = openingBalance + totalDeposit - usedCost;

  const openingEl = document.getElementById("openingBalanceDisplay");
  const depEl = document.getElementById("totalDeposit");
  const costEl = document.getElementById("usedCost");
  const balEl = document.getElementById("currentBalance");

  if (openingEl) {
    openingEl.innerText = openingBalance;
    openingEl.parentElement.className = openingBalance < 0 ? "text-red" : "text-green";
  }
  if (depEl) {
    depEl.innerText = totalDeposit;
    depEl.parentElement.className = totalDeposit < 0 ? "text-red" : "text-green";
  }
  if (costEl) costEl.innerText = usedCost;
  if (balEl) {
    balEl.innerText = currentBalance;
    balEl.parentElement.className = currentBalance < 0 ? "text-red" : "text-green";
  }

  const listWrap = document.getElementById("memberDepositHistoryList");
  if (listWrap) {
    if (myPayments.length === 0) {
      listWrap.innerHTML = `<div class="subtle-hint">এই মাসে কোনো টাকা জমা বা চার্জ এন্ট্রি নেই</div>`;
    } else {
      listWrap.innerHTML = myPayments
        .slice(0, 8)
        .map((p) => {
          const amt = Number(p.amount || 0);
          const isCharge = amt < 0;
          const noteHtml = p.note
            ? `<span class="payment-note-sub">📝 ${escapeHtml(p.note)}</span>`
            : "";
          const badgeClass = isCharge
            ? "deducted"
            : p.status === "accepted"
              ? "accepted"
              : "pending";
          const badgeText = isCharge
            ? "চার্জ কর্তন"
            : p.status === "accepted"
              ? "গ্রহণ হয়েছে"
              : "অপেক্ষমাণ";

          return `
            <div class="mini-deposit-item">
              <div>
                <span>📅 ${p.date || "-"} — <strong class="${isCharge ? "text-red" : ""}">${isCharge ? "-৳ " + Math.abs(amt) : "৳ " + amt}</strong></span>
                ${noteHtml}
              </div>
              <span class="status-badge ${badgeClass}">
                ${badgeText}
              </span>
            </div>
          `;
        })
        .join("");
    }
  }
}

function renderMamaPayments() {
  if (currentUser !== "Admin") return;

  let totalMama = 0;
  appState.mamaPayments.forEach((item) => {
    totalMama += Number(item.amount || 0);
  });

  let totalMealCost = 0;
  appState.meals.forEach((item) => {
    totalMealCost += Number(item.totalCost || 0);
  });

  const totalEl = document.getElementById("totalAliVaiPayment");
  const costEl = document.getElementById("AliVaiMealCost");
  const remEl = document.getElementById("remainingAliVaiBalance");

  if (totalEl) totalEl.innerText = totalMama;
  if (costEl) costEl.innerText = totalMealCost;
  if (remEl) {
    const rem = totalMama - totalMealCost;
    remEl.innerText = rem;
    remEl.parentElement.className = rem < 0 ? "text-red" : "text-green";
  }
}

function renderMamaPaymentHistory() {
  const box = document.getElementById("AliVaiHistoryBox");
  if (!box) return;

  if (appState.mamaPayments.length === 0) {
    box.innerHTML = `<div class="subtle-hint">এই মাসে আলী ভাইকে এখনো কোনো পেমেন্ট করা হয়নি।</div>`;
    return;
  }

  box.innerHTML = appState.mamaPayments
    .map(
      (data) => `
      <div class="mama-history-item">
        <div class="mama-item-top">
          <span>📅 ${data.date || "N/A"}</span>
          ${currentUser === "Admin" ? `
            <div class="table-action-group">
              <button class="mini-icon-btn" onclick="editAliVaiPayment('${data.id}')">✏️</button>
              <button class="mini-icon-btn del" onclick="deleteAliVaiPayment('${data.id}')">🗑️</button>
            </div>
          ` : ""}
        </div>
        <div class="mama-item-amount">💰 ৳ ${Number(data.amount || 0)}</div>
      </div>
    `
    )
    .join("");
}

function renderDepositRequests() {
  const badge = document.getElementById("pendingDepositBadge");
  const pendingCount = appState.payments.filter((p) => p.status !== "accepted").length;

  if (badge) {
    badge.innerText = pendingCount;
    badge.classList.toggle("hidden", pendingCount === 0);
  }

  if (currentUser !== "Admin") return;

  const table = document.getElementById("depositTableBody");
  if (!table) return;

  if (appState.payments.length === 0) {
    table.innerHTML = `<tr><td colspan="5" style="padding:18px;color:#94a3b8;">কোনো ডিপোজিট রিকোয়েস্ট নেই</td></tr>`;
    return;
  }

  table.innerHTML = appState.payments
    .map((item) => {
      const amt = Number(item.amount || 0);
      const isCharge = amt < 0;
      const adminTag = item.addedBy === "Admin"
        ? `<span class="payment-note-sub">⚡ অ্যাডমিন এন্ট্রি</span>`
        : "";
      const noteHtml =
        adminTag +
        (item.note
          ? `<span class="payment-note-sub">📝 ${escapeHtml(item.note)}</span>`
          : "");
      const badgeClass =
        isCharge && item.status === "accepted"
          ? "deducted"
          : item.status === "accepted"
            ? "accepted"
            : "pending";
      const statusLabel =
        isCharge && item.status === "accepted" ? "চার্জ কর্তন" : item.status;

      return `
        <tr>
          <td>
            <strong>${item.user || "-"}</strong>
            ${noteHtml}
          </td>
          <td>${item.date || "-"}</td>
          <td>
            <strong class="${isCharge ? "text-red" : ""}">
              ${isCharge ? "-৳ " + Math.abs(amt) : "৳ " + amt}
            </strong>
          </td>
          <td>
            <span class="status-badge ${badgeClass}">
              ${statusLabel}
            </span>
          </td>
          <td>
            ${item.status !== "accepted"
              ? `<div class="table-action-group">
                   <button onclick="acceptDeposit('${item.id}')" class="accept-btn">গ্রহণ</button>
                   <button onclick="declineDeposit('${item.id}')" class="decline-btn">বাতিল</button>
                 </div>`
              : `<div class="table-action-group" style="align-items:center;">
                   <button onclick="deletePaymentRecord('${item.id}')" class="delete-btn" title="এই রেকর্ড ডিলিট করুন">🗑️ ডিলিট</button>
                 </div>`}
          </td>
        </tr>
      `;
    })
    .join("");
}

function renderFinancialSummary() {
  if (currentUser !== "Admin") return;

  const memberCostList = document.getElementById("memberCostList");
  if (!memberCostList) return;

  const deposits = {};
  const costs = {};
  const openingBalances = {};

  Object.keys(appState.members).forEach((name) => {
    openingBalances[name] = Number(appState.members[name]?.openingBalance || 0);
  });

  appState.payments.forEach((item) => {
    if (item.status === "accepted" && item.user) {
      deposits[item.user] = (deposits[item.user] || 0) + Number(item.amount || 0);
    }
  });

  appState.meals.forEach((item) => {
    if (item.user) {
      costs[item.user] = (costs[item.user] || 0) + Number(item.totalCost || 0);
    }
  });

  const userSet = new Set([
    ...Object.keys(openingBalances),
    ...Object.keys(deposits),
    ...Object.keys(costs)
  ]);

  const sortedUsers = Array.from(userSet).sort((a, b) => a.localeCompare(b));

  if (sortedUsers.length === 0) {
    memberCostList.innerHTML = `<div class="subtle-hint">কোনো সদস্যের হিসাব পাওয়া যায়নি</div>`;
    return;
  }

  memberCostList.innerHTML = sortedUsers
    .map((user) => {
      const opening = openingBalances[user] || 0;
      const deposit = deposits[user] || 0;
      const cost = costs[user] || 0;
      const balance = opening + deposit - cost;
      const balClass = balance < 0 ? "text-red" : "text-green";

      return `
        <div class="member-item-card">
          <div class="member-item-head">
            <strong>👤 ${user}</strong>
            <span class="${balClass}" style="font-weight:700;">৳ ${balance}</span>
          </div>
          <div class="member-stat-line">
            <span>Previous Balance</span>
            <span>৳ ${opening}</span>
          </div>
          <div class="member-stat-line">
            <span>Deposit (Net)</span>
            <span class="${deposit < 0 ? "text-red" : "text-green"}">৳ ${deposit}</span>
          </div>
          <div class="member-stat-line">
            <span>Meal Cost</span>
            <span class="text-amber">৳ ${cost}</span>
          </div>
          <div class="member-stat-line balance-line">
            <span>Current Balance</span>
            <span class="${balClass}">৳ ${balance}</span>
          </div>
        </div>
      `;
    })
    .join("");
}

// ==============================
// MEAL ENTRY (TIME LIMIT UNCHANGED + NEXT MONTH BLOCKED)
// ==============================

async function saveMeal() {
  const fromDate = document.getElementById("fromDate").value;
  const toDate = document.getElementById("toDate").value;

  if (fromDate === "" || toDate === "") {
    alert("তারিখ নির্বাচন করুন");
    return;
  }

  if (fromDate > toDate) {
    alert("শুরু তারিখ শেষ তারিখের চেয়ে বড় হতে পারবে না!");
    return;
  }

  const schedule = getMonthScheduleState();

  // রাত ৮টার পর মাসের শেষ দিন হলে আগে অটো-ক্লিয়ার সম্পন্ন আছে কি না নিশ্চিত করা
  if (schedule.isLastDay && schedule.hour >= AUTO_CLEAR_HOUR) {
    await checkAndRunAutoMonthClear();
  }

  // মাসের শেষ দিন রাত ৮:০০ - ৮:৫৯ এর মধ্যে নতুন মাসের মিল ব্লক (রাত ৯টায় খুলবে)
  if (schedule.phase === "postClearWait") {
    alert("⏳ মাসের হিসাব ক্লিয়ার হয়েছে! নতুন মাসের মিল আজ রাত ৯:০০ টা থেকে দেওয়া যাবে।");
    return;
  }

  const fromMonth = fromDate.slice(0, 7);
  const toMonth = toDate.slice(0, 7);
  const lastClearedMonth = appState.autoClear?.lastClearedMonth || "";

  // ইতিমধ্যেই ক্লিয়ার হয়ে যাওয়া মাসে মেম্বাররা নতুন করে মিল দিতে পারবে না
  if (
    currentUser !== "Admin" &&
    lastClearedMonth &&
    (fromMonth <= lastClearedMonth || toMonth <= lastClearedMonth)
  ) {
    alert("এই মাসের হিসাব ইতিমধ্যেই ক্লিয়ার হয়ে গেছে! নতুন মাসের তারিখ নির্বাচন করুন।");
    return;
  }

  // চলতি মাস থেকে আগামী মাসের মিল বন্ধ (শুধু মাসের শেষ দিন রাত ৯টা থেকে আগামী মাস খোলা)
  if (fromMonth > schedule.allowedMaxMonthKey || toMonth > schedule.allowedMaxMonthKey) {
    if (
      schedule.isLastDay &&
      schedule.hour < NEW_MONTH_OPEN_HOUR &&
      (fromMonth === schedule.nextMonthKey || toMonth === schedule.nextMonthKey)
    ) {
      alert("নতুন মাসের মিল আজ রাত ৯:০০ টা থেকে দেওয়া যাবে!");
    } else {
      alert("চলতি মাস থেকে আগামী মাসের মিল দেওয়া যাবে না! মাসের শেষ দিন রাত ৯টা থেকে নতুন মাসের মিল দিতে পারবেন।");
    }
    return;
  }

  const todayStr = getTodayStr();

  // Member হলে আগের দিনের meal দেওয়া/পরিবর্তন করা যাবে না (আগের নিয়ম অপরিবর্তিত)
  if (currentUser !== "Admin") {
    if (fromDate < todayStr || toDate < todayStr) {
      alert("Previous day meal cannot be changed!");
      return;
    }
  }

  const breakfast = parseInt(document.getElementById("breakfast").value, 10) || 0;
  const lunch = parseInt(document.getElementById("lunch").value, 10) || 0;
  const dinner = parseInt(document.getElementById("dinner").value, 10) || 0;

  const totalMeal = breakfast + lunch + dinner;
  const totalCost =
    breakfast * BREAKFAST_RATE +
    lunch * LUNCH_RATE +
    dinner * DINNER_RATE;

  const start = new Date(fromDate + "T00:00:00");
  const end = new Date(toDate + "T00:00:00");

  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const date = formatLocalDate(d);

    // আগামী মাসের তারিখ চেক
    if (isFutureMonthDate(date)) {
      alert("চলতি মাস থেকে আগামী মাসের মিল দেওয়া যাবে না! মাসের শেষ দিন রাত ৯টা থেকে নতুন মাসের মিল দিতে পারবেন।");
      return;
    }

    // MEMBER MEAL TIME LIMIT (আগের নিয়ম হুবহু রাখা হয়েছে)
    if (currentUser !== "Admin") {
      if (date < todayStr) {
        alert(date + " তারিখের meal পরিবর্তনের সময় শেষ!");
        return;
      }

      if (date === todayStr) {
        const now = new Date();
        const lockTime = new Date(date + "T12:00:00");
        if (now >= lockTime) {
          alert(date + " তারিখের meal পরিবর্তনের সময় সকাল ৯টায় শেষ হয়েছে!");
          return;
        }
      }
    }

    const mealRef = db.collection("meals").doc(currentUser + "_" + date);
    const existingMeal = await mealRef.get();

    let createdTime = Date.now();
    if (existingMeal.exists && existingMeal.data().createdAt) {
      createdTime = Number(existingMeal.data().createdAt);
    }

    await mealRef.set({
      user: currentUser,
      date: date,
      breakfast: breakfast,
      lunch: lunch,
      dinner: dinner,
      totalMeal: totalMeal,
      totalCost: totalCost,
      createdAt: createdTime,
      updatedAt: Date.now()
    });
  }

  alert("✅ Meal Saved!");
}

async function deleteMeal(id) {
  if (currentUser !== "Admin") return;
  const ok = confirm("এই মিলটি মুছে ফেলবেন?");
  if (!ok) return;

  await db.collection("meals").doc(id).delete();
  alert("মিল মুছে ফেলা হয়েছে।");
}

function editMeal(id) {
  if (currentUser !== "Admin") return;
  const item = appState.meals.find((m) => m.id === id);
  if (!item) return;

  document.getElementById("editMealDocId").value = id;
  document.getElementById("editMealMeta").innerText = `👤 ${item.user} | 📅 ${item.date}`;
  document.getElementById("modalEditB").value = Number(item.breakfast || 0);
  document.getElementById("modalEditL").value = Number(item.lunch || 0);
  document.getElementById("modalEditD").value = Number(item.dinner || 0);

  document.getElementById("editMealModal").style.display = "flex";
}

function closeEditMealModal() {
  document.getElementById("editMealModal").style.display = "none";
}

async function confirmEditMealModal() {
  if (currentUser !== "Admin") return;

  const id = document.getElementById("editMealDocId").value;
  const breakfast = Math.max(0, Number(document.getElementById("modalEditB").value || 0));
  const lunch = Math.max(0, Number(document.getElementById("modalEditL").value || 0));
  const dinner = Math.max(0, Number(document.getElementById("modalEditD").value || 0));

  await db.collection("meals").doc(id).update({
    breakfast: breakfast,
    lunch: lunch,
    dinner: dinner,
    totalMeal: breakfast + lunch + dinner,
    totalCost: breakfast * BREAKFAST_RATE + lunch * LUNCH_RATE + dinner * DINNER_RATE,
    updatedAt: Date.now()
  });

  closeEditMealModal();
  alert("✅ মিল আপডেট হয়েছে!");
}

function toggleMemberCosts() {
  const box = document.getElementById("memberCostList");
  if (box) box.classList.toggle("hidden");
}

function logout() {
  localStorage.removeItem("loggedUser");
  location.reload();
}

// ==============================
// PAYMENTS & DEPOSITS
// ==============================

async function savePayment() {
  const paymentDate = document.getElementById("paymentDate").value;
  const rawAmount = normalizeNumberInput(document.getElementById("paymentAmount").value);
  const paymentAmount = Number(rawAmount);
  const noteEl = document.getElementById("paymentNote");
  const paymentNote = noteEl ? noteEl.value.trim() : "";

  if (paymentDate === "" || rawAmount === "" || !Number.isFinite(paymentAmount) || paymentAmount === 0) {
    alert("সঠিকভাবে তারিখ ও টাকার পরিমাণ দিন!");
    return;
  }

  // শুধু Admin মাইনাস সংখ্যা (চার্জ কর্তন) দিতে পারবে
  if (currentUser !== "Admin" && paymentAmount < 0) {
    alert("শুধুমাত্র অ্যাডমিন মাইনাস টাকা (চার্জ কর্তন) এন্ট্রি দিতে পারবেন!");
    return;
  }

  const selectedMember =
    currentUser === "Admin"
      ? document.getElementById("paymentMember").value
      : currentUser;

  if (!selectedMember) {
    alert("সদস্য নির্বাচন করুন!");
    return;
  }

  const isAdminEntry = currentUser === "Admin";
  const isChargeDeduction = isAdminEntry && paymentAmount < 0;

  // অ্যাডমিন প্যানেল থেকে টাকা (জমা বা চার্জ) এন্ট্রি করলে সাথে সাথে accepted হয়ে যাবে
  // শুধু মেম্বাররা টাকা জমা দিলে pending হিসেবে Member Deposit Requests-এ রিকোয়েস্ট যাবে
  const paymentPayload = {
    user: selectedMember,
    date: paymentDate,
    amount: paymentAmount,
    status: isAdminEntry ? "accepted" : "pending",
    type: isChargeDeduction ? "charge" : "deposit",
    addedBy: isAdminEntry ? "Admin" : currentUser,
    createdAt: Date.now()
  };

  if (paymentNote) {
    paymentPayload.note = paymentNote;
  }

  await db.collection("payments").add(paymentPayload);

  document.getElementById("paymentAmount").value = "";
  if (noteEl) noteEl.value = "";

  if (isChargeDeduction) {
    alert(`✅ ${selectedMember}-এর ব্যালেন্স থেকে ৳ ${Math.abs(paymentAmount)} চার্জ কেটে নেওয়া হয়েছে!`);
  } else if (isAdminEntry) {
    alert(`✅ ${selectedMember}-এর অ্যাকাউন্টে ৳ ${paymentAmount} সরাসরি জমা (Accepted) হয়েছে!`);
  } else {
    alert("✅ টাকা জমার রিকোয়েস্ট পাঠানো হয়েছে! অ্যাডমিন গ্রহণ করলে ব্যালেন্সে যোগ হবে।");
  }
}

async function deletePaymentRecord(id) {
  if (currentUser !== "Admin") return;

  const rec = appState.payments.find((p) => p.id === id);
  const detailsText = rec
    ? `${rec.user}-এর ${Number(rec.amount) < 0 ? "-৳ " + Math.abs(Number(rec.amount)) : "৳ " + Number(rec.amount)} (${rec.date || ""})`
    : "এই পেমেন্ট রেকর্ডটি";

  const ok = confirm(
    `আপনি কি নিশ্চিতভাবে ${detailsText} ডিলিট করবেন?

ডিলিট করলে ওই ইউজারের ব্যালেন্স স্বয়ংক্রিয়ভাবে আপডেট হয়ে যাবে।`
  );
  if (!ok) return;

  await db.collection("payments").doc(id).delete();
  alert("🗑️ রেকর্ড সফলভাবে ডিলিট হয়েছে এবং ব্যালেন্স আপডেট হয়েছে!");
}

async function acceptDeposit(id) {
  if (currentUser !== "Admin") return;
  await db.collection("payments").doc(id).update({ status: "accepted" });
  alert("✅ Deposit গ্রহণ করা হয়েছে!");
}

async function declineDeposit(id) {
  if (currentUser !== "Admin") return;
  const ok = confirm("এই ডিপোজিট রিকোয়েস্ট বাতিল করবেন?");
  if (!ok) return;

  await db.collection("payments").doc(id).delete();
  alert("ডিপোজিট রিকোয়েস্ট বাতিল হয়েছে।");
}

async function saveMamaPayment() {
  if (currentUser !== "Admin") return;

  const mamaDate = document.getElementById("AliVaiDate").value;
  const mamaAmount = parseInt(document.getElementById("AliVaiAmount").value, 10);

  if (mamaDate === "" || !mamaAmount || mamaAmount <= 0) {
    alert("সঠিকভাবে তারিখ ও টাকার পরিমাণ দিন!");
    return;
  }

  await db.collection("mamaPayments").add({
    date: mamaDate,
    amount: mamaAmount,
    createdAt: Date.now()
  });

  document.getElementById("AliVaiAmount").value = "";
  alert("✅ AliVai Payment Saved!");
}

async function editAliVaiPayment(id) {
  if (currentUser !== "Admin") return;
  const docRef = await db.collection("mamaPayments").doc(id).get();
  if (!docRef.exists) return;

  const data = docRef.data();
  const newDate = prompt("নতুন তারিখ (YYYY-MM-DD)", data.date || "");
  if (newDate === null) return;

  const newAmount = prompt("নতুন টাকার পরিমাণ", data.amount || 0);
  if (newAmount === null) return;

  const parsedAmount = Number(newAmount);
  if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
    alert("সঠিক টাকার পরিমাণ দিন!");
    return;
  }

  await db.collection("mamaPayments").doc(id).update({
    date: newDate.trim(),
    amount: parsedAmount
  });

  alert("✅ পেমেন্ট আপডেট হয়েছে");
}

async function deleteAliVaiPayment(id) {
  if (currentUser !== "Admin") return;
  const ok = confirm("এই পেমেন্ট মুছে ফেলবেন?");
  if (!ok) return;

  await db.collection("mamaPayments").doc(id).delete();
  alert("পেমেন্ট মুছে ফেলা হয়েছে");
}

// ==============================
// NOTICE BOARD
// ==============================

function toggleNotice() {
  const p = document.getElementById("noticePopup");
  if (!p) return;

  if (p.style.display === "flex") {
    p.style.display = "none";
  } else {
    p.style.display = "flex";
    loadNotice();
  }
}

async function saveNotice() {
  if (currentUser !== "Admin") return;
  const txt = document.getElementById("noticeInput").value;
  await db.collection("system").doc("notice").set({
    text: txt,
    updatedAt: Date.now()
  });
  alert("✅ নোটিশ সেভ হয়েছে");
}

async function loadNotice() {
  try {
    const doc = await db.collection("system").doc("notice").get();
    if (doc.exists) {
      const txt = doc.data().text || "কোনো নোটিশ নেই";
      const noticeText = document.getElementById("noticeText");
      if (noticeText) noticeText.innerText = txt;

      const noticeInput = document.getElementById("noticeInput");
      if (noticeInput && document.activeElement !== noticeInput && !noticeInput.value) {
        noticeInput.value = doc.data().text || "";
      }
    }
  } catch (e) {
    // ignore transient offline errors
  }
}

// ==============================
// NEXT DAY MEALS POPUP
// ==============================

function toggleNextMeals() {
  const popup = document.getElementById("nextMealPopup");
  if (!popup) return;

  if (popup.style.display === "flex") {
    popup.style.display = "none";
  } else {
    popup.style.display = "flex";
    loadNextDayMeals();
  }
}

async function loadNextDayMeals() {
  const list = document.getElementById("nextMealList");
  if (!list) return;

  list.innerHTML = `<div class="nextMealItem">লোড হচ্ছে...</div>`;

  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const nextDate = formatLocalDate(tomorrow);

  const snap = await db.collection("meals").where("date", "==", nextDate).get();

  if (snap.empty) {
    list.innerHTML = `<div class="nextMealItem">📅 ${nextDate} — কোনো মিল এন্ট্রি নেই</div>`;
    return;
  }

  let html = "";
  snap.forEach((doc) => {
    const data = doc.data();
    html += `
      <div class="nextMealItem">
        <strong>👤 ${data.user}</strong> <span style="float:right;color:#94a3b8;font-size:12px;">📅 ${data.date}</span><br>
        🌅 সকাল: <strong>${data.breakfast || 0}</strong> &nbsp;|&nbsp;
        ☀️ দুপুর: <strong>${data.lunch || 0}</strong> &nbsp;|&nbsp;
        🌙 রাত: <strong>${data.dinner || 0}</strong>
      </div>
    `;
  });

  list.innerHTML = html;
}

// ==============================
// CLEAR MONTH & CARRY FORWARD PREVIOUS BALANCE
// ==============================

function startClear() {
  if (currentUser !== "Admin") {
    alert("শুধু Admin মাসের হিসাব ক্লিয়ার করতে পারবে!");
    return;
  }

  // পেন্ডিং ডিপোজিট রিকোয়েস্ট থাকলে আগেই জানিয়ে দেওয়া
  const pendingCount = appState.payments.filter((p) => p.status !== "accepted").length;
  if (pendingCount > 0) {
    const proceedWithPending = confirm(
      `⚠️ এখনো ${pendingCount}টি মেম্বার ডিপোজিট রিকোয়েস্ট Pending আছে!\n\n` +
      `Pending টাকাগুলো ব্যালেন্সে যোগ হবে না। আগে সেগুলো গ্রহণ করতে চাইলে Cancel চাপুন, আর বাদ দিয়েই ক্লিয়ার করতে চাইলে OK চাপুন।`
    );
    if (!proceedWithPending) return;
  }

  if (clearIntervalId) clearInterval(clearIntervalId);

  let time = 10;
  const cancelBtn = document.getElementById("cancelClearBtn");
  const box = document.getElementById("countdownBox");

  if (cancelBtn) cancelBtn.style.display = "block";
  if (box) box.innerText = `${time} সেকেন্ড পরে Confirm আসবে`;

  clearIntervalId = setInterval(() => {
    time--;
    if (box) box.innerText = `${time} সেকেন্ড পরে Confirm আসবে`;

    if (time <= 0) {
      clearInterval(clearIntervalId);
      clearIntervalId = null;
      if (cancelBtn) cancelBtn.style.display = "none";

      const suggestedMonth = detectActiveMonthToClear();
      const chosenMonth = prompt(
        `কোন মাসের নামে হিসাব Archive করে ক্লিয়ার করবেন? (ফরম্যাট: YYYY-MM)\n\n` +
        `• বর্তমান ড্যাশবোর্ডে আছে: ${appState.meals.length}টি মিল, ${appState.payments.length}টি জমা/চার্জ, ${appState.mamaPayments.length}টি আলী ভাই পেমেন্ট\n` +
        `• সব হিসাব ক্লিয়ার হয়ে সবার অবশিষ্ট টাকা Previous Balance-এ চলে যাবে।`,
        suggestedMonth
      );

      if (chosenMonth === null) {
        if (box) box.innerText = "মাস ক্লিয়ার বাতিল হয়েছে";
        return;
      }

      const monthKey = chosenMonth.trim();
      if (!/^\d{4}-\d{2}$/.test(monthKey)) {
        alert("মাসের ফরম্যাট সঠিক নয়! যেমন: 2026-12 এভাবে লিখুন।");
        if (box) box.innerText = "ভুল ফরম্যাটের কারণে ক্লিয়ার বাতিল হয়েছে";
        return;
      }

      const finalConfirm = confirm(
        `আপনি কি নিশ্চিতভাবে ${monthKey} মাসের হিসাব ক্লিয়ার করবেন?\n\n` +
        `• আলী ভাইকে দেওয়া সব টাকা ও মেম্বারদের সব জমা ক্লিয়ার হয়ে ${monthKey} আর্কাইভে সংরক্ষিত থাকবে।\n` +
        `• প্রত্যেকের অবশিষ্ট টাকা (পূর্বের ব্যালেন্স + জমা - মিল খরচ) নতুন মাসের Previous Balance হিসেবে সেভ হয়ে যাবে।`
      );

      if (finalConfirm) {
        clearAllMonthlyData(monthKey);
      } else if (box) {
        box.innerText = "মাস ক্লিয়ার বাতিল হয়েছে";
      }
    }
  }, 1000);
}

function cancelClear() {
  if (clearIntervalId) {
    clearInterval(clearIntervalId);
    clearIntervalId = null;
  }
  const box = document.getElementById("countdownBox");
  const cancelBtn = document.getElementById("cancelClearBtn");
  if (box) box.innerText = "ক্লিয়ার বাতিল করা হয়েছে";
  if (cancelBtn) cancelBtn.style.display = "none";
}

function extractMonthKeyFromDate(dateStr) {
  if (!dateStr || typeof dateStr !== "string") return "";
  const clean = dateStr.trim();
  // YYYY-MM-DD
  if (/^\d{4}-\d{2}/.test(clean)) {
    return clean.slice(0, 7);
  }
  // DD-MM-YYYY বা DD/MM/YYYY
  const dmy = clean.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
  if (dmy) {
    return `${dmy[3]}-${dmy[2]}`;
  }
  return "";
}

function detectActiveMonthToClear() {
  // যে মাসে সবচেয়ে বেশি লাইভ মিল আছে সেটাই মূল মাস (নতুন মাসের ১ তারিখেও সঠিকভাবে আগের মাস ধরবে)
  const countByMonth = (items) => {
    const counts = {};
    items.forEach((x) => {
      const mk = extractMonthKeyFromDate(x.date);
      if (mk) counts[mk] = (counts[mk] || 0) + 1;
    });
    return counts;
  };

  let counts = countByMonth(appState.meals);
  if (Object.keys(counts).length === 0) {
    counts = countByMonth([...appState.payments, ...appState.mamaPayments]);
  }

  const months = Object.keys(counts);
  if (months.length > 0) {
    months.sort((a, b) => {
      if (counts[b] !== counts[a]) return counts[b] - counts[a];
      return a.localeCompare(b);
    });
    return months[0];
  }

  // কোনো ডেটা না থাকলে যদি মাসের প্রথম ৩ দিনের মধ্যে হয় তবে আগের মাস, নইলে চলতি মাস
  const now = new Date();
  if (now.getDate() <= 3) {
    const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    return `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, "0")}`;
  }
  return getCurrentMonthKey();
}

async function clearAllMonthlyData(monthKeyParam, options = {}) {
  const isAutoClear = Boolean(options.isAutoClear);

  if (!isAutoClear && currentUser !== "Admin") {
    alert("শুধু Admin মাসের হিসাব ক্লিয়ার করতে পারবে!");
    return false;
  }

  const monthKey = monthKeyParam || detectActiveMonthToClear();
  const box = document.getElementById("countdownBox");
  if (!isAutoClear && box) {
    box.innerText = `⏳ ${monthKey} মাসের হিসাব আর্কাইভ ও ক্লিয়ার হচ্ছে...`;
  }

  try {
    // ১. লাইভ ডেটা একবারে Firestore থেকে লোড করা
    const [membersSnap, mealsSnap, paymentsSnap, mamaSnap, existingArchiveSnap] =
      await Promise.all([
        db.collection("members").get(),
        db.collection("meals").get(),
        db.collection("payments").get(),
        db.collection("mamaPayments").get(),
        db.collection("monthlyArchives").doc(monthKey).get()
      ]);

    const prevOpeningMap = {};
    const memberDocIdByName = {};

    membersSnap.forEach((doc) => {
      const data = doc.data();
      const name = data.name || doc.id;
      prevOpeningMap[name] = Number(data.openingBalance || 0);
      memberDocIdByName[name] = doc.id;
    });

    const archiveRef = db.collection("monthlyArchives").doc(monthKey);
    const existingArchiveData = existingArchiveSnap.exists
      ? existingArchiveSnap.data()
      : null;

    // আগের থেকে এই মাসের আর্কাইভে openingBalances সেভ করা থাকলে সেটিই মূল ভিত্তি হবে (রি-রান সেফ)
    const baseOpeningMap =
      existingArchiveData && existingArchiveData.openingBalances
        ? existingArchiveData.openingBalances
        : prevOpeningMap;

    // ২. Archive ডকুমেন্ট তৈরি/আপডেট করা
    const archiveMetaPayload = {
      month: monthKey,
      updatedAt: new Date().toISOString()
    };
    if (!existingArchiveData || !existingArchiveData.openingBalances) {
      archiveMetaPayload.openingBalances = baseOpeningMap;
      archiveMetaPayload.createdAt = new Date().toISOString();
    }
    await archiveRef.set(archiveMetaPayload, { merge: true });

    // ৩ক. মিল (meals): শুধু পরের মাসের নতুন মিল রেখে বাকি সব আর্কাইভ ও ক্লিয়ার করা
    for (const docItem of mealsSnap.docs) {
      const data = docItem.data();
      const itemMonth = extractMonthKeyFromDate(data.date);
      if (itemMonth && itemMonth > monthKey) {
        continue;
      }

      await archiveRef.collection("meals").doc(docItem.id).set(data);
      await db.collection("meals").doc(docItem.id).delete();
    }

    // ৩খ. মেম্বারদের জমা/চার্জ (payments) আর্কাইভ ও ক্লিয়ার করা
    // অটো-ক্লিয়ারে: পেন্ডিং রিকোয়েস্ট ও পরের মাসের পেমেন্ট রেখে বাকি সব ক্লিয়ার হবে
    // ম্যানুয়াল ক্লিয়ারে: ড্যাশবোর্ডের সব লাইভ পেমেন্ট (পরের মাসেরগুলো ছাড়া) আর্কাইভ ও ক্লিয়ার হবে
    for (const docItem of paymentsSnap.docs) {
      const data = docItem.data();
      const itemMonth = extractMonthKeyFromDate(data.date);

      if (isAutoClear) {
        if (itemMonth && itemMonth > monthKey) continue;
        if (data.status !== "accepted") continue;
      }

      await archiveRef.collection("payments").doc(docItem.id).set(data);
      await db.collection("payments").doc(docItem.id).delete();
    }

    // ৩গ. আলী ভাইকে দেওয়া টাকা (mamaPayments) আর্কাইভ ও ক্লিয়ার করা
    for (const docItem of mamaSnap.docs) {
      const data = docItem.data();
      const itemMonth = extractMonthKeyFromDate(data.date);

      if (isAutoClear && itemMonth && itemMonth > monthKey) {
        continue;
      }

      await archiveRef.collection("mamaPayments").doc(docItem.id).set(data);
      await db.collection("mamaPayments").doc(docItem.id).delete();
    }

    // ৪. আর্কাইভ করা সম্পূর্ণ মাসের মিল ও গৃহীত জমা পড়ে নিখুঁত অবশিষ্ট ব্যালেন্স বের করা
    const [archiveMealSnap, archivePaymentSnap] = await Promise.all([
      archiveRef.collection("meals").get(),
      archiveRef.collection("payments").get()
    ]);

    const memberData = {};
    const allMemberNames = new Set([
      ...Object.keys(prevOpeningMap),
      ...Object.keys(baseOpeningMap)
    ]);

    allMemberNames.forEach((name) => {
      memberData[name] = { deposit: 0, mealCost: 0 };
    });

    archiveMealSnap.forEach((doc) => {
      const data = doc.data();
      if (!data.user) return;
      if (!memberData[data.user]) {
        memberData[data.user] = { deposit: 0, mealCost: 0 };
      }
      memberData[data.user].mealCost += Number(data.totalCost || 0);
    });

    archivePaymentSnap.forEach((doc) => {
      const data = doc.data();
      if (data.user && data.status === "accepted") {
        if (!memberData[data.user]) {
          memberData[data.user] = { deposit: 0, mealCost: 0 };
        }
        memberData[data.user].deposit += Number(data.amount || 0);
      }
    });

    // ৫. অবশিষ্ট ব্যালেন্স = ওই মাসের পূর্বের ব্যালেন্স + ওই মাসের গৃহীত জমা - ওই মাসের মিল খরচ
    const closingBalances = {};

    for (const user in memberData) {
      const prevOpening = Number(baseOpeningMap[user] ?? prevOpeningMap[user] ?? 0);
      const deposit = Number(memberData[user].deposit || 0);
      const mealCost = Number(memberData[user].mealCost || 0);
      const remainingBalance = prevOpening + deposit - mealCost;

      closingBalances[user] = remainingBalance;

      const docId = memberDocIdByName[user] || user;
      await db.collection("members").doc(docId).set(
        {
          name: user,
          openingBalance: remainingBalance,
          openingBalanceMonth: monthKey
        },
        { merge: true }
      );
    }

    const nowIso = new Date().toISOString();

    await archiveRef.set(
      {
        closingBalances: closingBalances,
        clearedAt: nowIso,
        clearType: isAutoClear ? "auto" : "manual"
      },
      { merge: true }
    );

    // ৬. অটো-ক্লিয়ার স্টেট আপডেট (যাতে একই মাস আর দ্বিতীয়বার ক্লিয়ার না হয়)
    await db.collection("system").doc("autoClearState").set(
      {
        lastClearedMonth: monthKey,
        targetMonth: monthKey,
        status: "completed",
        completedAt: Date.now(),
        triggeredBy: currentUser || "auto"
      },
      { merge: true }
    );

    if (!isAutoClear) {
      if (box) box.innerText = `✅ ${monthKey} মাসের হিসাব সফলভাবে ক্লিয়ার হয়েছে!`;
      alert(
        `✅ ${monthKey} মাসের সব হিসাব (মিল, মেম্বারদের জমা ও আলী ভাইয়ের পেমেন্ট) সফলভাবে Archive ও ক্লিয়ার হয়েছে!\n\n` +
        `সবার অবশিষ্ট টাকা এখন নতুন মাসের পূর্বের ব্যালেন্স (Previous Balance) হিসেবে শো করবে।`
      );
      location.reload();
    } else {
      setupDefaultDates(true);
      updateMonthTransitionUI();
    }

    return true;
  } catch (err) {
    console.error("Clear month error:", err);
    if (!isAutoClear) {
      if (box) box.innerText = "❌ মাস ক্লিয়ার করার সময় সমস্যা হয়েছে।";
      alert("মাস ক্লিয়ার করার সময় সমস্যা হয়েছে: " + (err.message || err));
    }
    throw err;
  }
}

// ==============================
// AUTOMATIC MONTH CLEAR (LAST DAY AT 8:00 PM)
// ==============================

async function checkAndRunAutoMonthClear() {
  if (isAutoClearRunningLocally) return;

  const schedule = getMonthScheduleState();
  let candidateMonth = "";
  let isCatchUpMode = false;

  if (schedule.isLastDay && schedule.hour >= AUTO_CLEAR_HOUR) {
    // মাসের শেষ দিন রাত ৮:০০ টা বা তার পর
    candidateMonth = schedule.currentMonthKey;
  } else if (schedule.prevMonthKey >= AUTO_CLEAR_START_MONTH) {
    // যদি মাসের শেষ দিন রাত ৮টা-১২টার মধ্যে কেউ ওয়েবসাইটে না ঢোকে, তবে নতুন মাসে প্রথমবার ঢুকলেই অটো-ক্লিয়ার হবে
    candidateMonth = schedule.prevMonthKey;
    isCatchUpMode = true;
  } else {
    return;
  }

  // নির্ধারিত শুরুর মাসের আগের কোনো মাসে অটো-ক্লিয়ার চলবে না
  if (candidateMonth < AUTO_CLEAR_START_MONTH) {
    return;
  }

  // লোকাল ক্যাশে আগেই ক্লিয়ার করা থাকলে সাথে সাথে বের হয়ে যাবে
  if (
    appState.autoClear &&
    appState.autoClear.lastClearedMonth &&
    appState.autoClear.lastClearedMonth >= candidateMonth
  ) {
    return;
  }

  isAutoClearRunningLocally = true;
  const stateRef = db.collection("system").doc("autoClearState");

  try {
    // প্রথমবার সার্ভার থেকে চেক করে নেওয়া
    const [stateSnap, archiveSnap] = await Promise.all([
      stateRef.get(),
      db.collection("monthlyArchives").doc(candidateMonth).get()
    ]);

    const stateData = stateSnap.exists ? stateSnap.data() : {};
    if (stateData.lastClearedMonth && stateData.lastClearedMonth >= candidateMonth) {
      appState.autoClear = stateData;
      updateMonthTransitionUI();
      return;
    }

    // যদি ওই মাস আগে থেকেই ম্যানুয়ালি ক্লিয়ার হয়ে থাকে
    if (archiveSnap.exists && archiveSnap.data().clearedAt) {
      await stateRef.set(
        {
          lastClearedMonth: candidateMonth,
          targetMonth: candidateMonth,
          status: "completed",
          completedAt: Date.now()
        },
        { merge: true }
      );
      return;
    }

    // ক্যাচ-আপ মোডে (পরের মাসে) শুধু তখনই ক্লিয়ার করবে যদি আগের মাসের ডেটা সত্যিই বাকি থাকে
    if (isCatchUpMode) {
      const [mSnap, pSnap, mamaSnap] = await Promise.all([
        db.collection("meals").get(),
        db.collection("payments").get(),
        db.collection("mamaPayments").get()
      ]);

      const hasUnclearData =
        mSnap.docs.some((d) => {
          const mk = extractMonthKeyFromDate(d.data().date);
          return !mk || mk <= candidateMonth;
        }) ||
        pSnap.docs.some((d) => {
          const item = d.data();
          const mk = extractMonthKeyFromDate(item.date);
          return item.status === "accepted" && (!mk || mk <= candidateMonth);
        }) ||
        mamaSnap.docs.some((d) => {
          const mk = extractMonthKeyFromDate(d.data().date);
          return !mk || mk <= candidateMonth;
        });

      if (!hasUnclearData) {
        await stateRef.set(
          {
            lastClearedMonth: candidateMonth,
            targetMonth: candidateMonth,
            status: "completed",
            completedAt: Date.now()
          },
          { merge: true }
        );
        return;
      }
    }

    // Firestore Transaction দিয়ে লক নেওয়া (যাতে একসাথে একাধিক ইউজার ঢুকলেও ২ বার ক্লিয়ার না হয়)
    const acquiredLock = await db.runTransaction(async (tx) => {
      const freshDoc = await tx.get(stateRef);
      const data = freshDoc.exists ? freshDoc.data() : {};
      const nowMs = Date.now();

      if (data.lastClearedMonth && data.lastClearedMonth >= candidateMonth) {
        return false;
      }

      if (
        data.status === "clearing" &&
        data.targetMonth === candidateMonth &&
        nowMs - Number(data.startedAt || 0) < 90000
      ) {
        return false;
      }

      tx.set(
        stateRef,
        {
          status: "clearing",
          targetMonth: candidateMonth,
          startedAt: nowMs,
          triggeredBy: currentUser || "auto"
        },
        { merge: true }
      );
      return true;
    });

    if (!acquiredLock) {
      return;
    }

    await clearAllMonthlyData(candidateMonth, { isAutoClear: true });
  } catch (err) {
    console.warn("Auto month clear check skipped/error:", err);
    try {
      await stateRef.set(
        {
          status: "failed",
          lastErrorAt: Date.now()
        },
        { merge: true }
      );
    } catch (e) {
      // ignore lock release failure
    }
  } finally {
    isAutoClearRunningLocally = false;
  }
}

// ==============================
// MONTHLY ARCHIVES
// ==============================

function toggleMonthlyArchives() {
  const box = document.getElementById("monthlyArchiveBox");
  if (!box) return;

  if (box.style.display === "none") {
    box.style.display = "block";
    loadMonthlyArchives();
  } else {
    box.style.display = "none";
  }
}

async function loadMonthlyArchives() {
  const box = document.getElementById("monthlyArchiveList");
  if (!box) return;

  box.innerHTML = `<div class="mgmt-row">লোড হচ্ছে...</div>`;

  const snap = await db
    .collection("monthlyArchives")
    .orderBy("month", "desc")
    .get();

  if (snap.empty) {
    box.innerHTML = `<div class="mgmt-row">কোনো পুরোনো মাসের হিসাব নেই</div>`;
    return;
  }

  box.innerHTML = "";
  snap.forEach((doc) => {
    const data = doc.data();
    const month = data.month || doc.id;

    box.innerHTML += `
      <div class="mgmt-row">
        <strong>📅 ${month}</strong>
        <button onclick="openArchivedMonth('${month}')" class="btn-soft accent-soft">
          📊 Full Screen
        </button>
      </div>
    `;
  });
}

// ==============================
// FULL SCREEN CURRENT MONTH SHEET
// ==============================

async function openMealFullscreen() {
  const modal = document.getElementById("mealFullscreenModal");
  const content = document.getElementById("mealFullscreenContent");
  if (!modal || !content) return;

  content.innerHTML = `<div style="padding:30px;text-align:center;">লোড হচ্ছে...</div>`;
  modal.style.display = "flex";

  const [mealSnap, paymentSnap, memberSnap] = await Promise.all([
    db.collection("meals").get(),
    db.collection("payments").get(),
    db.collection("members").get()
  ]);

  const usersSet = new Set();
  const mealMap = {};
  const deposits = {};
  const openingBalances = {};

  memberSnap.forEach((doc) => {
    const item = doc.data();
    const name = item.name || doc.id;
    openingBalances[name] = Number(item.openingBalance || 0);
  });

  mealSnap.forEach((doc) => {
    const item = doc.data();
    if (!item.user || !item.date) return;

    usersSet.add(item.user);
    const day = item.date.split("-")[2];
    if (!mealMap[day]) mealMap[day] = {};

    mealMap[day][item.user] = {
      b: Number(item.breakfast || 0),
      l: Number(item.lunch || 0),
      d: Number(item.dinner || 0)
    };
  });

  paymentSnap.forEach((doc) => {
    const pay = doc.data();
    if (pay.user && pay.status === "accepted") {
      usersSet.add(pay.user);
      deposits[pay.user] = (deposits[pay.user] || 0) + Number(pay.amount || 0);
    }
  });

  // যাদের আগের মাসের ব্যালেন্স আছে তাদেরও শিটে রাখা
  Object.keys(openingBalances).forEach((name) => {
    if (openingBalances[name] !== 0) {
      usersSet.add(name);
    }
  });

  const users = Array.from(usersSet).sort((a, b) => a.localeCompare(b));
  const schedule = getMonthScheduleState();
  const monthLabel = schedule.displayMonthKey;
  const [sheetY, sheetM] = monthLabel.split("-").map(Number);
  const daysInMonth = new Date(sheetY, sheetM, 0).getDate();

  let html = `
    <h2 style="text-align:center;margin:0 0 12px;">📊 চলতি মাসের মিল শিট (${monthLabel})</h2>
    <table class="sheet-table">
      <thead>
        <tr>
          <th rowspan="2">তারিখ</th>
          ${users.map((u) => `<th colspan="3">${u}</th>`).join("")}
          <th colspan="3">মোট</th>
        </tr>
        <tr>
          ${users.map(() => `<th>🌅</th><th>☀️</th><th>🌙</th>`).join("")}
          <th>🌅</th><th>☀️</th><th>🌙</th>
        </tr>
      </thead>
      <tbody>
  `;

  for (let d = 1; d <= daysInMonth; d++) {
    const day = String(d).padStart(2, "0");
    let dayB = 0;
    let dayL = 0;
    let dayD = 0;

    html += `<tr><td><b>${day}</b></td>`;

    users.forEach((user) => {
      const meal = mealMap[day]?.[user];
      if (meal) {
        dayB += meal.b;
        dayL += meal.l;
        dayD += meal.d;
      }
      html += `
        <td>${meal ? meal.b : ""}</td>
        <td>${meal ? meal.l : ""}</td>
        <td>${meal ? meal.d : ""}</td>
      `;
    });

    html += `<td><b>${dayB}</b></td><td><b>${dayL}</b></td><td><b>${dayD}</b></td></tr>`;
  }

  // Total Meals Row
  let grandB = 0;
  let grandL = 0;
  let grandD = 0;
  const userCosts = {};

  html += `<tr class="row-total"><td>মোট</td>`;
  users.forEach((user) => {
    let tb = 0, tl = 0, td = 0;
    for (let d = 1; d <= daysInMonth; d++) {
      const meal = mealMap[String(d).padStart(2, "0")]?.[user];
      if (meal) {
        tb += meal.b;
        tl += meal.l;
        td += meal.d;
      }
    }
    grandB += tb;
    grandL += tl;
    grandD += td;
    userCosts[user] = tb * BREAKFAST_RATE + tl * LUNCH_RATE + td * DINNER_RATE;
    html += `<td>${tb}</td><td>${tl}</td><td>${td}</td>`;
  });
  html += `<td><b>${grandB}</b></td><td><b>${grandL}</b></td><td><b>${grandD}</b></td></tr>`;

  // Total Cost Row
  const grandCost = Object.values(userCosts).reduce((a, b) => a + b, 0);
  html += `<tr class="row-cost"><td>খরচ</td>`;
  users.forEach((u) => {
    html += `<td colspan="3">৳ ${userCosts[u] || 0}</td>`;
  });
  html += `<td colspan="3"><b>৳ ${grandCost}</b></td></tr>`;

  // Previous Balance Row
  const grandOpening = users.reduce((sum, u) => sum + (openingBalances[u] || 0), 0);
  html += `<tr class="row-prev"><td>পূর্বের</td>`;
  users.forEach((u) => {
    html += `<td colspan="3">৳ ${openingBalances[u] || 0}</td>`;
  });
  html += `<td colspan="3">৳ ${grandOpening}</td></tr>`;

  // Deposit Row
  const grandDeposit = users.reduce((sum, u) => sum + (deposits[u] || 0), 0);
  html += `<tr class="row-deposit"><td>জমা</td>`;
  users.forEach((u) => {
    html += `<td colspan="3">৳ ${deposits[u] || 0}</td>`;
  });
  html += `<td colspan="3">৳ ${grandDeposit}</td></tr>`;

  // Balance Row
  const grandBalance = grandOpening + grandDeposit - grandCost;
  html += `<tr class="row-balance"><td>ব্যালেন্স</td>`;
  users.forEach((u) => {
    const bal = (openingBalances[u] || 0) + (deposits[u] || 0) - (userCosts[u] || 0);
    html += `<td colspan="3">৳ ${bal}</td>`;
  });
  html += `<td colspan="3"><b>৳ ${grandBalance}</b></td></tr>`;

  html += `</tbody></table>`;
  content.innerHTML = html;
}

// ==============================
// FULL SCREEN ARCHIVED MONTH SHEET
// ==============================

async function openArchivedMonth(monthKey) {
  const modal = document.getElementById("mealFullscreenModal");
  const content = document.getElementById("mealFullscreenContent");
  if (!modal || !content) return;

  content.innerHTML = `<div style="padding:30px;text-align:center;">লোড হচ্ছে...</div>`;
  modal.style.display = "flex";

  const archiveDocRef = db.collection("monthlyArchives").doc(monthKey);
  const [archiveMetaDoc, mealSnap, paymentSnap, mamaSnap] = await Promise.all([
    archiveDocRef.get(),
    archiveDocRef.collection("meals").get(),
    archiveDocRef.collection("payments").get(),
    archiveDocRef.collection("mamaPayments").get()
  ]);

  const archiveMeta = archiveMetaDoc.exists ? archiveMetaDoc.data() : {};
  const savedOpeningBalances = archiveMeta.openingBalances || null;

  const meals = {};
  const users = new Set();

  mealSnap.forEach((doc) => {
    const item = doc.data();
    if (!item.date || !item.user) return;
    const day = parseInt(item.date.split("-")[2], 10);
    if (!meals[day]) meals[day] = {};
    meals[day][item.user] = {
      b: Number(item.breakfast || 0),
      l: Number(item.lunch || 0),
      d: Number(item.dinner || 0)
    };
    users.add(item.user);
  });

  const deposits = {};
  paymentSnap.forEach((doc) => {
    const item = doc.data();
    if (item.status === "accepted" && item.user) {
      deposits[item.user] = (deposits[item.user] || 0) + Number(item.amount || 0);
      users.add(item.user);
    }
  });

  if (savedOpeningBalances) {
    Object.keys(savedOpeningBalances).forEach((u) => {
      if (Number(savedOpeningBalances[u] || 0) !== 0) {
        users.add(u);
      }
    });
  }

  const mamaPayments = [];
  let totalMamaPayment = 0;
  mamaSnap.forEach((doc) => {
    const item = doc.data();
    const amount = Number(item.amount || 0);
    totalMamaPayment += amount;
    mamaPayments.push({ date: item.date || "N/A", amount });
  });
  mamaPayments.sort((a, b) => String(a.date).localeCompare(String(b.date)));

  const userList = Array.from(users).sort((a, b) => a.localeCompare(b));
  const year = parseInt(monthKey.split("-")[0], 10);
  const month = parseInt(monthKey.split("-")[1], 10);
  const daysInMonth = new Date(year, month, 0).getDate();

  let html = `
    <h2 style="text-align:center;margin:0 0 12px;">📊 ${monthKey} Meal Sheet</h2>
    <table class="sheet-table">
      <thead>
        <tr>
          <th rowspan="2">তারিখ</th>
          ${userList.map((u) => `<th colspan="3">${u}</th>`).join("")}
          <th colspan="3">মোট</th>
        </tr>
        <tr>
          ${userList.map(() => `<th>🌅</th><th>☀️</th><th>🌙</th>`).join("")}
          <th>🌅</th><th>☀️</th><th>🌙</th>
        </tr>
      </thead>
      <tbody>
  `;

  for (let d = 1; d <= daysInMonth; d++) {
    const day = String(d).padStart(2, "0");
    let dayB = 0, dayL = 0, dayD = 0;
    html += `<tr><td><b>${day}</b></td>`;
    userList.forEach((u) => {
      const meal = meals[d]?.[u];
      if (meal) {
        dayB += meal.b;
        dayL += meal.l;
        dayD += meal.d;
      }
      html += `
        <td>${meal ? meal.b : ""}</td>
        <td>${meal ? meal.l : ""}</td>
        <td>${meal ? meal.d : ""}</td>
      `;
    });
    html += `<td><b>${dayB}</b></td><td><b>${dayL}</b></td><td><b>${dayD}</b></td></tr>`;
  }

  // Total Meals
  let grandB = 0, grandL = 0, grandD = 0;
  const userCosts = {};

  html += `<tr class="row-total"><td>মোট</td>`;
  userList.forEach((u) => {
    let tb = 0, tl = 0, td = 0;
    for (let d = 1; d <= daysInMonth; d++) {
      const meal = meals[d]?.[u];
      if (meal) {
        tb += meal.b;
        tl += meal.l;
        td += meal.d;
      }
    }
    grandB += tb;
    grandL += tl;
    grandD += td;
    userCosts[u] = tb * BREAKFAST_RATE + tl * LUNCH_RATE + td * DINNER_RATE;
    html += `<td>${tb}</td><td>${tl}</td><td>${td}</td>`;
  });
  html += `<td><b>${grandB}</b></td><td><b>${grandL}</b></td><td><b>${grandD}</b></td></tr>`;

  // Cost
  const grandCost = Object.values(userCosts).reduce((a, b) => a + b, 0);
  html += `<tr class="row-cost"><td>খরচ</td>`;
  userList.forEach((u) => {
    html += `<td colspan="3">৳ ${userCosts[u] || 0}</td>`;
  });
  html += `<td colspan="3"><b>৳ ${grandCost}</b></td></tr>`;

  // Optional Previous Balance row (if saved for this archived month)
  let grandOpening = 0;
  if (savedOpeningBalances) {
    html += `<tr class="row-prev"><td>পূর্বের</td>`;
    userList.forEach((u) => {
      const op = Number(savedOpeningBalances[u] || 0);
      grandOpening += op;
      html += `<td colspan="3">৳ ${op}</td>`;
    });
    html += `<td colspan="3">৳ ${grandOpening}</td></tr>`;
  }

  // Deposit
  let grandDeposit = 0;
  html += `<tr class="row-deposit"><td>জমা</td>`;
  userList.forEach((u) => {
    const dep = deposits[u] || 0;
    grandDeposit += dep;
    html += `<td colspan="3">৳ ${dep}</td>`;
  });
  html += `<td colspan="3">৳ ${grandDeposit}</td></tr>`;

  // Balance
  html += `<tr class="row-balance"><td>ব্যালেন্স</td>`;
  userList.forEach((u) => {
    const op = savedOpeningBalances ? Number(savedOpeningBalances[u] || 0) : 0;
    const dep = deposits[u] || 0;
    const cost = userCosts[u] || 0;
    html += `<td colspan="3">৳ ${op + dep - cost}</td>`;
  });
  html += `<td colspan="3"><b>৳ ${grandOpening + grandDeposit - grandCost}</b></td></tr>`;

  html += `</tbody></table>`;

  // AliVai Payment History inside Archive
  html += `
    <div class="archive-mama-box">
      <h3 style="margin-bottom:12px;text-align:center;">🤝 আলী ভাইকে দেওয়া টাকা</h3>
  `;

  if (mamaPayments.length === 0) {
    html += `<div style="text-align:center;padding:10px;color:#64748b;">এই মাসে কোনো টাকা দেওয়া হয়নি।</div>`;
  } else {
    mamaPayments.forEach((item) => {
      html += `
        <div class="archive-mama-row">
          <span>📅 ${item.date}</span>
          <strong>৳ ${item.amount}</strong>
        </div>
      `;
    });
    html += `
      <div class="archive-mama-total">
        <span>🤝 মোট আলী ভাইকে দেওয়া</span>
        <span>৳ ${totalMamaPayment}</span>
      </div>
    `;
  }

  html += `</div>`;
  content.innerHTML = html;
}

function closeMealFullscreen() {
  const modal = document.getElementById("mealFullscreenModal");
  if (modal) modal.style.display = "none";
}

async function downloadMealSheetImage() {
  const target = document.getElementById("mealFullscreenContent");
  if (!target || typeof html2canvas !== "function") {
    alert("ইমেজ ডাউনলোড টুল লোড হয়নি।");
    return;
  }

  const canvas = await html2canvas(target, { scale: 2, backgroundColor: "#ffffff" });
  const link = document.createElement("a");
  link.download = "Meal-Sheet.png";
  link.href = canvas.toDataURL("image/png");
  link.click();
}

function printMealSheet() {
  const content = document.getElementById("mealFullscreenContent").innerHTML;
  const printWindow = window.open("", "", "width=1200,height=800");
  if (!printWindow) {
    window.print();
    return;
  }

  printWindow.document.write(`
    <html>
      <head>
        <title>Meal Sheet</title>
        <style>
          body { font-family: Arial, sans-serif; color: #000; padding: 12px; }
          table { border-collapse: collapse; width: 100%; }
          th, td { border: 1px solid #333; padding: 5px; text-align: center; font-size: 12px; }
          thead th { background: #1e293b; color: #fff; }
          .archive-mama-box { margin-top: 16px; border: 1px solid #ccc; padding: 10px; }
          .archive-mama-row, .archive-mama-total { display: flex; justify-content: space-between; padding: 6px 0; border-bottom: 1px solid #eee; }
        </style>
      </head>
      <body>${content}</body>
    </html>
  `);
  printWindow.document.close();
  printWindow.print();
}

// ==============================
// COPY TOMORROW MEAL (ADMIN)
// ==============================

async function copyTomorrowMeal() {
  if (currentUser !== "Admin") {
    alert("শুধু Admin কপি করতে পারবে!");
    return;
  }

  const targetDate = getAdminTargetDate();
  const snap = await db.collection("meals").where("date", "==", targetDate).get();

  let breakfast = 0;
  let lunch = 0;
  let dinner = 0;

  snap.forEach((doc) => {
    const data = doc.data();
    breakfast += Number(data.breakfast || 0);
    lunch += Number(data.lunch || 0);
    dinner += Number(data.dinner || 0);
  });

  const parts = targetDate.split("-");
  const displayDate = `${parts[2]}-${parts[1]}-${String(parts[0]).slice(-2)}`;

  const text = `তারিখ : ${displayDate}\nসকাল : ${breakfast} টা\nদুপুর : ${lunch} টা\nরাত : ${dinner} টা`;

  try {
    await navigator.clipboard.writeText(text);
    alert("📋 Meal কপি হয়েছে!\n\n" + text);
  } catch (error) {
    alert("কপি করা যায়নি। নিচ থেকে কপি করুন:\n\n" + text);
  }
}

// ==============================
// ADMIN MEAL MANAGEMENT
// ==============================

async function toggleAdminMealEditor() {
  if (currentUser !== "Admin") {
    alert("শুধু Admin এই সুবিধা ব্যবহার করতে পারবেন!");
    return;
  }

  const box = document.getElementById("adminMealEditor");
  if (!box) return;

  if (box.style.display !== "none") {
    box.style.display = "none";
    return;
  }

  box.style.display = "block";

  const dateInput = document.getElementById("adminEditMealDate");
  if (dateInput) {
    const sch = getMonthScheduleState();
    if (!dateInput.value) {
      dateInput.value =
        sch.phase === "nextMonthOpen"
          ? getFirstDayOfMonthStr(sch.nextMonthKey)
          : getLocalMealDate();
    }
    dateInput.max = getLastDayOfMonthStr(sch.allowedMaxMonthKey);
  }

  populateMemberDropdowns(Object.keys(appState.members).sort((a, b) => a.localeCompare(b)));

  const statusEl = document.getElementById("adminMealEditorStatus");
  if (statusEl) statusEl.textContent = "সদস্য ও তারিখ নির্বাচন করুন।";
}

const adminMemberEl = document.getElementById("adminEditMealMember");
const adminDateInputEl = document.getElementById("adminEditMealDate");

if (adminMemberEl) adminMemberEl.addEventListener("change", loadAdminMealForEdit);
if (adminDateInputEl) adminDateInputEl.addEventListener("change", loadAdminMealForEdit);

async function loadAdminMealForEdit() {
  if (currentUser !== "Admin") return;

  const member = document.getElementById("adminEditMealMember").value;
  const date = document.getElementById("adminEditMealDate").value;
  if (!member || !date) return;

  try {
    const doc = await db.collection("meals").doc(member + "_" + date).get();

    const breakfast = document.getElementById("adminEditBreakfast");
    const lunch = document.getElementById("adminEditLunch");
    const dinner = document.getElementById("adminEditDinner");
    const status = document.getElementById("adminMealEditorStatus");

    if (doc.exists) {
      const meal = doc.data();
      breakfast.value = String(meal.breakfast ?? 0);
      lunch.value = String(meal.lunch ?? 0);
      dinner.value = String(meal.dinner ?? 0);
      status.textContent = "আগের মিল পাওয়া গেছে। পরিবর্তন করে সেভ করতে পারবেন।";
    } else {
      breakfast.value = "0";
      lunch.value = "0";
      dinner.value = "0";
      status.textContent = "এই তারিখে মিল নেই। নতুন মিল দিতে পারবেন।";
    }
  } catch (error) {
    console.error("Meal loading error:", error);
    alert("মিলের তথ্য লোড করা যায়নি।");
  }
}

async function saveAdminMeal() {
  if (currentUser !== "Admin") {
    alert("শুধু Admin মিল পরিবর্তন করতে পারবেন!");
    return;
  }

  const member = document.getElementById("adminEditMealMember").value;
  const date = document.getElementById("adminEditMealDate").value;

  if (!member || !date) {
    alert("সদস্য ও তারিখ নির্বাচন করুন।");
    return;
  }

  // নতুন নিয়ম: চলতি মাস থেকে আগামী মাসের মিল দেওয়া যাবে না
  if (isFutureMonthDate(date)) {
    alert("চলতি মাস থেকে আগামী মাসের মিল দেওয়া যাবে না!");
    return;
  }

  const breakfast = Number(document.getElementById("adminEditBreakfast").value);
  const lunch = Number(document.getElementById("adminEditLunch").value);
  const dinner = Number(document.getElementById("adminEditDinner").value);

  if (![breakfast, lunch, dinner].every((v) => Number.isFinite(v) && v >= 0)) {
    alert("মিলের সংখ্যা সঠিকভাবে দিন।");
    return;
  }

  const totalMeal = breakfast + lunch + dinner;
  const totalCost =
    breakfast * BREAKFAST_RATE +
    lunch * LUNCH_RATE +
    dinner * DINNER_RATE;

  const mealRef = db.collection("meals").doc(member + "_" + date);

  try {
    const oldDoc = await mealRef.get();
    const oldData = oldDoc.exists ? oldDoc.data() : {};

    await mealRef.set({
      user: member,
      date: date,
      breakfast: breakfast,
      lunch: lunch,
      dinner: dinner,
      totalMeal: totalMeal,
      totalCost: totalCost,
      createdAt: oldData.createdAt || Date.now(),
      updatedAt: Date.now()
    });

    document.getElementById("adminMealEditorStatus").textContent =
      "মিল সফলভাবে সংরক্ষণ হয়েছে!";
    alert("✅ " + member + "-এর " + date + " তারিখের মিল সেভ হয়েছে।");
  } catch (error) {
    console.error("Admin meal save error:", error);
    alert("মিল সেভ হয়নি। Firebase সংযোগ ও Firestore Rules পরীক্ষা করুন।");
  }
}

// ==============================
// FCM PUSH NOTIFICATIONS (SAFE)
// ==============================

async function enableNotification() {
  try {
    if (!currentUser) return;
    if (!("Notification" in window)) return;
    if (!firebase.messaging || (firebase.messaging.isSupported && !firebase.messaging.isSupported())) {
      return;
    }

    const messaging = firebase.messaging();
    const permission = await Notification.requestPermission();
    if (permission !== "granted") return;

    const token = await messaging.getToken({
      vapidKey: "BJD_AlGwhbfdqfgMJAi1wtETt5XAC_ab5Pz2cMx1Y8Y0tAPuN-pgW0250ab4xjMkGrEFlfHpazgZLxWEw4sURLw"
    });

    if (token) {
      await db.collection("fcmTokens").doc(currentUser).set({
        token: token,
        user: currentUser,
        updatedAt: new Date().toISOString()
      });
    }
  } catch (err) {
    console.warn("FCM notification skipped:", err.message || err);
  }
}
// ==============================
// MEMBER LOGIN POPUP IMAGE SYSTEM
// ==============================

let pendingPopupImageData = "";
let currentActivePopupData = null;

function togglePopupImageManager() {
  if (currentUser !== "Admin") {
    alert("শুধু Admin পপআপ ইমেজ ম্যানেজ করতে পারবে!");
    return;
  }

  const box = document.getElementById("popupImageManagerBox");
  if (!box) return;

  if (box.style.display === "none") {
    box.style.display = "block";
    loadAdminPopupImageState();
  } else {
    box.style.display = "none";
  }
}

async function loadAdminPopupImageState() {
  if (currentUser !== "Admin") return;

  const statusEl = document.getElementById("popupImageStatus");
  const previewWrap = document.getElementById("adminPopupPreviewWrap");
  const previewImg = document.getElementById("adminPopupPreviewImg");
  const urlInput = document.getElementById("popupImageUrlInput");
  const captionInput = document.getElementById("popupImageCaptionInput");
  const removeBtn = document.getElementById("removePopupImageBtn");

  try {
    const doc = await db.collection("system").doc("popupImage").get();

    if (doc.exists && doc.data().imageUrl && doc.data().active !== false) {
      const data = doc.data();
      currentActivePopupData = data;
      pendingPopupImageData = data.imageUrl;

      if (previewImg) previewImg.src = data.imageUrl;
      if (previewWrap) previewWrap.classList.remove("hidden");
      if (captionInput) captionInput.value = data.caption || "";
      if (urlInput) {
        urlInput.value = data.imageUrl.startsWith("http") ? data.imageUrl : "";
      }
      if (removeBtn) removeBtn.style.display = "block";
      if (statusEl) {
        statusEl.textContent = "✅ বর্তমানে একটি পপআপ ইমেজ চালু আছে (মেম্বাররা লগইন করলে এটি দেখবে)।";
      }
    } else {
      currentActivePopupData = null;
      pendingPopupImageData = "";

      if (previewWrap) previewWrap.classList.add("hidden");
      if (previewImg) previewImg.src = "";
      if (urlInput) urlInput.value = "";
      if (captionInput) captionInput.value = "";
      if (removeBtn) removeBtn.style.display = "none";
      if (statusEl) {
        statusEl.textContent = "বর্তমানে কোনো পপআপ ইমেজ সেট করা নেই।";
      }
    }
  } catch (err) {
    console.error("Popup image load error:", err);
    if (statusEl) statusEl.textContent = "পপআপ ইমেজ লোড করা যায়নি।";
  }
}

function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function compressImageToDataUrl(file, maxWidth = 960, maxChars = 750000) {
  return new Promise(async (resolve, reject) => {
    try {
      const rawDataUrl = await readFileAsDataURL(file);

      // ছবি যদি আগে থেকেই ছোট হয় (< 420KB), সরাসরি মূল ফরম্যাটেই রাখা হবে
      if (rawDataUrl.length <= 420000) {
        resolve(rawDataUrl);
        return;
      }

      const img = new Image();
      img.onload = () => {
        let width = img.width;
        let height = img.height;

        if (width > maxWidth) {
          height = Math.round((height * maxWidth) / width);
          width = maxWidth;
        }

        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;

        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);

        let quality = 0.84;
        let output = canvas.toDataURL("image/jpeg", quality);

        while (output.length > maxChars && quality > 0.35) {
          quality -= 0.1;
          output = canvas.toDataURL("image/jpeg", quality);
        }

        // তবুও বড় হলে ডাইমেনশন আরও কমানো হবে
        if (output.length > maxChars) {
          const scale = 0.72;
          canvas.width = Math.max(320, Math.round(width * scale));
          canvas.height = Math.max(240, Math.round(height * scale));
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          output = canvas.toDataURL("image/jpeg", 0.65);
        }

        resolve(output);
      };
      img.onerror = () => reject(new Error("ছবিটি পড়া যায়নি।"));
      img.src = rawDataUrl;
    } catch (err) {
      reject(err);
    }
  });
}

async function handlePopupImageFileSelect(event) {
  const file = event.target.files && event.target.files[0];
  if (!file) return;

  if (!file.type.startsWith("image/")) {
    alert("দয়া করে শুধুমাত্র ছবি (JPG, PNG, WebP) নির্বাচন করুন!");
    event.target.value = "";
    return;
  }

  const statusEl = document.getElementById("popupImageStatus");
  const previewWrap = document.getElementById("adminPopupPreviewWrap");
  const previewImg = document.getElementById("adminPopupPreviewImg");
  const urlInput = document.getElementById("popupImageUrlInput");

  if (statusEl) statusEl.textContent = "ছবি প্রসেস হচ্ছে...";

  try {
    const processedDataUrl = await compressImageToDataUrl(file);
    if (processedDataUrl.length > 900000) {
      alert("ছবিটি অনেক বড়! দয়া করে তুলনামূলক ছোট ছবি দিন অথবা ইমেজ লিংক (URL) ব্যবহার করুন।");
      event.target.value = "";
      if (statusEl) statusEl.textContent = "ছবির সাইজ বেশি হওয়ায় আপলোড বাতিল হয়েছে।";
      return;
    }

    pendingPopupImageData = processedDataUrl;
    if (urlInput) urlInput.value = "";
    if (previewImg) previewImg.src = processedDataUrl;
    if (previewWrap) previewWrap.classList.remove("hidden");
    if (statusEl) {
      statusEl.textContent = "ছবি প্রস্তুত হয়েছে। চালু করতে '💾 ইমেজ সেভ করুন' বাটনে চাপুন।";
    }
  } catch (err) {
    console.error("Image processing error:", err);
    alert("ছবি প্রসেস করা যায়নি। অন্য একটি ছবি দিয়ে চেষ্টা করুন।");
    if (statusEl) statusEl.textContent = "ছবি প্রসেস করতে সমস্যা হয়েছে।";
  }
}

function handlePopupImageUrlInput() {
  const urlInput = document.getElementById("popupImageUrlInput");
  const fileInput = document.getElementById("popupImageFile");
  const previewWrap = document.getElementById("adminPopupPreviewWrap");
  const previewImg = document.getElementById("adminPopupPreviewImg");
  const statusEl = document.getElementById("popupImageStatus");

  const url = (urlInput ? urlInput.value : "").trim();
  if (fileInput) fileInput.value = "";

  if (url) {
    pendingPopupImageData = url;
    if (previewImg) previewImg.src = url;
    if (previewWrap) previewWrap.classList.remove("hidden");
    if (statusEl) statusEl.textContent = "ইমেজ লিংক যুক্ত হয়েছে। সেভ করতে '💾 ইমেজ সেভ করুন' চাপুন।";
  } else if (currentActivePopupData && currentActivePopupData.imageUrl) {
    pendingPopupImageData = currentActivePopupData.imageUrl;
    if (previewImg) previewImg.src = currentActivePopupData.imageUrl;
    if (previewWrap) previewWrap.classList.remove("hidden");
  } else {
    pendingPopupImageData = "";
    if (previewWrap) previewWrap.classList.add("hidden");
  }
}

async function savePopupImage() {
  if (currentUser !== "Admin") {
    alert("শুধু Admin পপআপ ইমেজ সেভ করতে পারবে!");
    return;
  }

  const urlInputVal = (document.getElementById("popupImageUrlInput")?.value || "").trim();
  const caption = (document.getElementById("popupImageCaptionInput")?.value || "").trim();
  const finalImageUrl = pendingPopupImageData || urlInputVal;

  if (!finalImageUrl) {
    alert("দয়া করে আগে একটি ছবি সিলেক্ট করুন অথবা ইমেজ লিংক (URL) দিন!");
    return;
  }

  const statusEl = document.getElementById("popupImageStatus");
  if (statusEl) statusEl.textContent = "সেভ হচ্ছে...";

  try {
    const payload = {
      imageUrl: finalImageUrl,
      caption: caption,
      active: true,
      updatedAt: Date.now()
    };

    await db.collection("system").doc("popupImage").set(payload);

    currentActivePopupData = payload;
    const fileInput = document.getElementById("popupImageFile");
    if (fileInput) fileInput.value = "";

    const removeBtn = document.getElementById("removePopupImageBtn");
    if (removeBtn) removeBtn.style.display = "block";

    if (statusEl) {
      statusEl.textContent = "✅ পপআপ ইমেজ সফলভাবে সেভ ও চালু হয়েছে!";
    }
    alert("✅ পপআপ ইমেজ সেভ হয়েছে! এখন থেকে মেম্বাররা লগইন করলেই এই ছবিটি দেখতে পাবে।");
  } catch (err) {
    console.error("Save popup image error:", err);
    alert("ইমেজ সেভ করা যায়নি! ছবিটি বেশি বড় হলে একটু ছোট ছবি বা সরাসরি URL ব্যবহার করুন।");
    if (statusEl) statusEl.textContent = "সেভ করতে সমস্যা হয়েছে।";
  }
}

async function removePopupImage() {
  if (currentUser !== "Admin") {
    alert("শুধু Admin পপআপ ইমেজ রিমুভ করতে পারবে!");
    return;
  }

  const ok = confirm("আপনি কি মেম্বারদের লগইন পপআপ ইমেজটি রিমুভ করবেন?");
  if (!ok) return;

  try {
    await db.collection("system").doc("popupImage").delete();

    currentActivePopupData = null;
    pendingPopupImageData = "";

    const fileInput = document.getElementById("popupImageFile");
    const urlInput = document.getElementById("popupImageUrlInput");
    const captionInput = document.getElementById("popupImageCaptionInput");
    const previewWrap = document.getElementById("adminPopupPreviewWrap");
    const previewImg = document.getElementById("adminPopupPreviewImg");
    const removeBtn = document.getElementById("removePopupImageBtn");
    const statusEl = document.getElementById("popupImageStatus");

    if (fileInput) fileInput.value = "";
    if (urlInput) urlInput.value = "";
    if (captionInput) captionInput.value = "";
    if (previewWrap) previewWrap.classList.add("hidden");
    if (previewImg) previewImg.src = "";
    if (removeBtn) removeBtn.style.display = "none";
    if (statusEl) statusEl.textContent = "পপআপ ইমেজ রিমুভ করা হয়েছে।";

    alert("🗑️ পপআপ ইমেজ সফলভাবে রিমুভ হয়েছে!");
  } catch (err) {
    console.error("Remove popup image error:", err);
    alert("পপআপ ইমেজ রিমুভ করতে সমস্যা হয়েছে।");
  }
}

function previewMemberPopupImage() {
  const caption = (document.getElementById("popupImageCaptionInput")?.value || "").trim();
  const imgUrl = pendingPopupImageData || (currentActivePopupData && currentActivePopupData.imageUrl) || "";

  if (!imgUrl) {
    alert("প্রিভিউ দেখার জন্য আগে একটি ছবি নির্বাচন বা সেভ করুন!");
    return;
  }

  showMemberImagePopup(imgUrl, caption);
}

async function checkAndShowMemberPopupImage() {
  if (!currentUser || currentUser === "Admin") return;

  try {
    const doc = await db.collection("system").doc("popupImage").get();
    if (doc.exists) {
      const data = doc.data();
      if (data.imageUrl && data.active !== false) {
        showMemberImagePopup(data.imageUrl, data.caption || "");
      }
    }
  } catch (err) {
    console.warn("Popup image fetch skipped:", err.message || err);
  }
}

function showMemberImagePopup(imageUrl, caption) {
  const modal = document.getElementById("memberImagePopupModal");
  const imgEl = document.getElementById("memberPopupImg");
  const captionEl = document.getElementById("memberPopupCaption");

  if (!modal || !imgEl) return;

  imgEl.src = imageUrl;

  if (captionEl) {
    if (caption && caption.trim() !== "") {
      captionEl.textContent = caption.trim();
      captionEl.classList.remove("hidden");
    } else {
      captionEl.textContent = "";
      captionEl.classList.add("hidden");
    }
  }

  modal.style.display = "flex";
}

function closeMemberImagePopup() {
  const modal = document.getElementById("memberImagePopupModal");
  if (modal) modal.style.display = "none";
}

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closeMemberImagePopup();
    closeEditMealModal();
    closeMenu();
  }
});
