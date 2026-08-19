import { supabase } from './supabaseClient.js';

const MUSCLES = ['chest', 'back', 'shoulders', 'legs', 'arms', 'rest'];
const MUSCLE_LABEL = { chest: 'Chest', back: 'Back', shoulders: 'Shoulders', legs: 'Legs', arms: 'Arms', rest: 'Rest' };
const MUSCLE_ABBR = { chest: 'CH', back: 'BK', shoulders: 'SH', legs: 'LG', arms: 'AR', rest: '—' };
const DAY_ABBR = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const DEFAULT_TEMPLATES = {
  chest: [
    { id: 'c1', name: 'Barbell Bench Press' },
    { id: 'c2', name: 'Incline Dumbbell Press' },
    { id: 'c3', name: 'Cable Fly' },
    { id: 'c4', name: 'Dips' }
  ],
  back: [
    { id: 'b1', name: 'Deadlift' },
    { id: 'b2', name: 'Pull-ups' },
    { id: 'b3', name: 'Barbell Row' },
    { id: 'b4', name: 'Lat Pulldown' }
  ],
  shoulders: [
    { id: 's1', name: 'Overhead Press' },
    { id: 's2', name: 'Lateral Raise' },
    { id: 's3', name: 'Rear Delt Fly' },
    { id: 's4', name: 'Shrugs' }
  ],
  legs: [
    { id: 'l1', name: 'Squat' },
    { id: 'l2', name: 'Leg Press' },
    { id: 'l3', name: 'Romanian Deadlift' },
    { id: 'l4', name: 'Calf Raise' }
  ],
  arms: [
    { id: 'a1', name: 'Barbell Curl' },
    { id: 'a2', name: 'Skull Crushers' },
    { id: 'a3', name: 'Hammer Curl' },
    { id: 'a4', name: 'Tricep Pushdown' }
  ]
};
const DEFAULT_SCHEDULE = { 0: 'chest', 1: 'back', 2: 'shoulders', 3: 'legs', 4: 'arms', 5: 'rest', 6: 'rest' };

let session = null;
let state = null; // { schedule, templates, pr, logs: {dateKey: log} }
let selectedDate = new Date();
let idCounter = 0;
let saveSettingsTimer = null;
const saveLogTimers = {};
let authMode = 'signIn'; // or 'signUp'
let authError = '';
let authBusy = false;
let profile = null; // { display_name }
let profileNameDraft = '';
let currentView = 'log'; // 'log' | 'leaderboard'
let leaderboard = null; // array of { display_name, sessions_completed, weekly_volume }
let leaderboardLoading = false;

function uid() { idCounter++; return 'x' + Date.now().toString(36) + idCounter; }
function pad(n) { return n < 10 ? '0' + n : '' + n; }
function dateKey(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function dayIndexOf(d) { return (d.getDay() + 6) % 7; } // Mon=0..Sun=6
function isSameDay(a, b) { return dateKey(a) === dateKey(b); }
function getMonday(d) {
  const copy = new Date(d);
  copy.setHours(0, 0, 0, 0);
  copy.setDate(copy.getDate() - dayIndexOf(copy));
  return copy;
}
function getWeekDates(anchor) {
  const mon = getMonday(anchor);
  const arr = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(mon);
    d.setDate(mon.getDate() + i);
    arr.push(d);
  }
  return arr;
}

function defaultState() {
  return {
    schedule: Object.assign({}, DEFAULT_SCHEDULE),
    templates: JSON.parse(JSON.stringify(DEFAULT_TEMPLATES)),
    pr: {},
    logs: {}
  };
}

function cloneExercisesFromTemplate(muscle) {
  const tpl = (state.templates[muscle]) || [];
  return tpl.map(ex => ({
    id: ex.id,
    name: ex.name,
    sets: [
      { weight: '', reps: '', done: false },
      { weight: '', reps: '', done: false },
      { weight: '', reps: '', done: false },
      { weight: '', reps: '', done: false }
    ]
  }));
}

function getOrCreateLog(date) {
  const key = dateKey(date);
  const dIdx = dayIndexOf(date);
  const muscle = state.schedule[dIdx];
  if (!state.logs[key]) {
    state.logs[key] = {
      muscle,
      completed: false,
      exercises: muscle === 'rest' ? [] : cloneExercisesFromTemplate(muscle)
    };
  }
  return state.logs[key];
}

// ---------- Supabase persistence ----------

async function loadUserData() {
  const userId = session.user.id;

  let { data: settingsRow } = await supabase
    .from('user_settings')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle();

  if (!settingsRow) {
    const fresh = defaultState();
    await supabase.from('user_settings').insert({
      user_id: userId,
      schedule: fresh.schedule,
      templates: fresh.templates,
      pr: fresh.pr
    });
    settingsRow = { schedule: fresh.schedule, templates: fresh.templates, pr: fresh.pr };
  }

  const { data: logRows } = await supabase
    .from('logs')
    .select('log_date, muscle, completed, exercises')
    .eq('user_id', userId)
    .order('log_date', { ascending: false })
    .limit(400);

  const logs = {};
  (logRows || []).forEach(row => {
    logs[row.log_date] = {
      muscle: row.muscle,
      completed: row.completed,
      exercises: row.exercises || []
    };
  });

  state = {
    schedule: Object.assign({}, DEFAULT_SCHEDULE, settingsRow.schedule || {}),
    templates: Object.assign(JSON.parse(JSON.stringify(DEFAULT_TEMPLATES)), settingsRow.templates || {}),
    pr: settingsRow.pr || {},
    logs
  };

  const { data: profileRow } = await supabase
    .from('profiles')
    .select('display_name')
    .eq('user_id', userId)
    .maybeSingle();
  profile = profileRow || null;
}

async function saveProfileName(name) {
  const trimmed = name.trim();
  if (!trimmed || !session) return false;
  try {
    await supabase.from('profiles').upsert({
      user_id: session.user.id,
      display_name: trimmed
    });
    profile = { display_name: trimmed };
    return true;
  } catch (e) {
    console.error('Profile save failed', e);
    return false;
  }
}

async function loadLeaderboard() {
  leaderboardLoading = true;
  render();
  try {
    const { data, error } = await supabase.rpc('leaderboard_this_week');
    if (error) throw error;
    leaderboard = data || [];
  } catch (e) {
    console.error('Leaderboard load failed', e);
    leaderboard = [];
  } finally {
    leaderboardLoading = false;
    render();
  }
}

function scheduleSaveSettings() {
  if (saveSettingsTimer) clearTimeout(saveSettingsTimer);
  saveSettingsTimer = setTimeout(persistSettings, 400);
}

async function persistSettings() {
  if (!session) return;
  try {
    await supabase.from('user_settings').upsert({
      user_id: session.user.id,
      schedule: state.schedule,
      templates: state.templates,
      pr: state.pr,
      updated_at: new Date().toISOString()
    });
  } catch (e) {
    console.error('Settings save failed', e);
  }
}

function scheduleSaveLog(key) {
  if (saveLogTimers[key]) clearTimeout(saveLogTimers[key]);
  saveLogTimers[key] = setTimeout(() => persistLog(key), 400);
}

async function persistLog(key) {
  if (!session) return;
  const log = state.logs[key];
  if (!log) return;
  try {
    await supabase.from('logs').upsert({
      user_id: session.user.id,
      log_date: key,
      muscle: log.muscle,
      completed: log.completed,
      exercises: log.exercises,
      updated_at: new Date().toISOString()
    }, { onConflict: 'user_id,log_date' });
  } catch (e) {
    console.error('Log save failed', e);
  }
}

// ---------- computations ----------

function sessionVolume(log) {
  let vol = 0;
  log.exercises.forEach(ex => ex.sets.forEach(s => {
    if (s.done && s.weight && s.reps) vol += (parseFloat(s.weight) || 0) * (parseFloat(s.reps) || 0);
  }));
  return vol;
}

function weekStats(anchor) {
  const dates = getWeekDates(anchor);
  let sessions = 0, volume = 0, scheduledTraining = 0;
  dates.forEach(d => {
    const dIdx = dayIndexOf(d);
    if (state.schedule[dIdx] !== 'rest') scheduledTraining++;
    const log = state.logs[dateKey(d)];
    if (log) {
      volume += sessionVolume(log);
      if (log.completed) sessions++;
    }
  });
  return { sessions, volume, scheduledTraining };
}

function computeStreak() {
  let streak = 0;
  let cursor = new Date();
  cursor.setHours(0, 0, 0, 0);
  const today = dateKey(cursor);
  const todaysLog = state.logs[today];
  const todaysIdx = dayIndexOf(cursor);
  const todayScheduled = state.schedule[todaysIdx] !== 'rest';
  if (todayScheduled && !(todaysLog && todaysLog.completed)) {
    cursor.setDate(cursor.getDate() - 1);
  }
  for (let i = 0; i < 400; i++) {
    const dIdx = dayIndexOf(cursor);
    const muscle = state.schedule[dIdx];
    if (muscle === 'rest') {
      cursor.setDate(cursor.getDate() - 1);
      continue;
    }
    const log = state.logs[dateKey(cursor)];
    if (log && log.completed) {
      streak++;
      cursor.setDate(cursor.getDate() - 1);
    } else {
      break;
    }
  }
  return streak;
}

function checkPR(exName, sets) {
  let maxW = 0;
  sets.forEach(s => { if (s.done && s.weight) maxW = Math.max(maxW, parseFloat(s.weight) || 0); });
  if (maxW <= 0) return false;
  const prev = state.pr[exName] || 0;
  if (maxW > prev) {
    state.pr[exName] = maxW;
    return true;
  }
  return false;
}

// ---------- DOM helpers ----------

function el(tag, cls, html) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html !== undefined) e.innerHTML = html;
  return e;
}

// ---------- Auth screen ----------

function renderAuth() {
  const app = document.getElementById('app');
  app.innerHTML = '';
  const screen = el('div', 'auth-screen');
  screen.appendChild(el('div', 'auth-wordmark', 'IRON <span>LOG</span>'));
  screen.appendChild(el('div', 'auth-tagline', authMode === 'signIn' ? 'Sign in to your log' : 'Create your log'));

  const errorEl = el('div', 'auth-error', authError || '');

  let nameInput = null;
  if (authMode === 'signUp') {
    nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.placeholder = 'Display name (shown on the leaderboard)';
    nameInput.className = 'auth-field';
    nameInput.maxLength = 30;
  }

  const emailInput = document.createElement('input');
  emailInput.type = 'email';
  emailInput.placeholder = 'Email';
  emailInput.className = 'auth-field';
  emailInput.autocomplete = 'email';

  const pwInput = document.createElement('input');
  pwInput.type = 'password';
  pwInput.placeholder = 'Password';
  pwInput.className = 'auth-field';
  pwInput.autocomplete = authMode === 'signIn' ? 'current-password' : 'new-password';

  const submitBtn = el('button', 'auth-btn', authBusy ? 'Working…' : (authMode === 'signIn' ? 'Sign In' : 'Sign Up'));
  submitBtn.disabled = authBusy;

  async function submit() {
    authError = '';
    const email = emailInput.value.trim();
    const password = pwInput.value;
    const displayName = nameInput ? nameInput.value.trim() : '';
    if (!email || !password) {
      authError = 'Enter both an email and a password.';
      renderAuth();
      return;
    }
    if (authMode === 'signUp' && !displayName) {
      authError = 'Pick a display name — it\'s what your brothers and cousins will see.';
      renderAuth();
      return;
    }
    authBusy = true;
    renderAuth();
    try {
      if (authMode === 'signIn') {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
      } else {
        const { data, error } = await supabase.auth.signUp({ email, password });
        if (error) throw error;
        if (data.session) {
          // Email confirmation is off — we're already signed in, save the name now.
          session = data.session;
          await saveProfileName(displayName);
        } else {
          // Email confirmation required — stash the name for after they confirm + sign in.
          profileNameDraft = displayName;
          authError = 'Check your email to confirm your account, then sign in.';
          authMode = 'signIn';
        }
      }
    } catch (e) {
      authError = e.message || 'Something went wrong.';
    } finally {
      authBusy = false;
      renderAuth();
    }
  }

  submitBtn.addEventListener('click', submit);
  pwInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });

  screen.appendChild(errorEl);
  if (nameInput) screen.appendChild(nameInput);
  screen.appendChild(emailInput);
  screen.appendChild(pwInput);
  screen.appendChild(submitBtn);

  const toggle = el('div', 'auth-toggle');
  const toggleBtn = document.createElement('button');
  toggleBtn.textContent = authMode === 'signIn' ? "New here? Create an account" : 'Already have an account? Sign in';
  toggleBtn.addEventListener('click', () => {
    authMode = authMode === 'signIn' ? 'signUp' : 'signIn';
    authError = '';
    renderAuth();
  });
  toggle.appendChild(toggleBtn);
  screen.appendChild(toggle);
  screen.appendChild(el('div', 'auth-note', 'Your training log is private to your account.'));

  app.appendChild(screen);
}

// ---------- App rendering ----------

function renderProfilePrompt() {
  const app = document.getElementById('app');
  app.innerHTML = '';
  const screen = el('div', 'auth-screen');
  screen.appendChild(el('div', 'auth-wordmark', 'IRON <span>LOG</span>'));
  screen.appendChild(el('div', 'auth-tagline', 'One last thing'));
  screen.appendChild(el('div', 'auth-note', 'Pick a display name — this is what shows up on the leaderboard.'));

  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.placeholder = 'Display name';
  nameInput.className = 'auth-field';
  nameInput.maxLength = 30;
  nameInput.style.marginTop = '18px';

  const btn = el('button', 'auth-btn', 'Save');
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.textContent = 'Saving…';
    const ok = await saveProfileName(nameInput.value);
    if (ok) {
      render();
    } else {
      btn.disabled = false;
      btn.textContent = 'Save';
    }
  });
  nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') btn.click(); });

  screen.appendChild(nameInput);
  screen.appendChild(btn);
  app.appendChild(screen);
}

function renderNav() {
  const nav = el('div', 'view-nav');
  const logBtn = el('button', 'nav-btn' + (currentView === 'log' ? ' is-active' : ''), 'Log');
  logBtn.addEventListener('click', () => { currentView = 'log'; render(); });
  const boardBtn = el('button', 'nav-btn' + (currentView === 'leaderboard' ? ' is-active' : ''), 'Leaderboard');
  boardBtn.addEventListener('click', () => {
    currentView = 'leaderboard';
    render();
    loadLeaderboard();
  });
  nav.appendChild(logBtn);
  nav.appendChild(boardBtn);
  return nav;
}

function renderLeaderboardView() {
  const wrap = el('div', 'day-panel');
  wrap.appendChild(el('div', 'day-title', 'This Week'));
  wrap.appendChild(el('div', 'day-date', 'Ranked by sessions completed'));

  if (leaderboardLoading || leaderboard === null) {
    wrap.appendChild(el('div', 'rest-msg', 'Loading the board…'));
    return wrap;
  }
  if (leaderboard.length === 0) {
    wrap.appendChild(el('div', 'rest-msg', 'No one on the board yet.'));
    return wrap;
  }

  const list = el('div', 'board-list');
  leaderboard.forEach((row, i) => {
    const isMe = profile && row.display_name === profile.display_name;
    const item = el('div', 'board-row' + (isMe ? ' is-me' : ''));
    item.appendChild(el('div', 'board-rank', '#' + (i + 1)));
    const nameCol = el('div', 'board-name-col');
    nameCol.appendChild(el('div', 'board-name', row.display_name + (isMe ? ' (you)' : '')));
    nameCol.appendChild(el('div', 'board-sub', Math.round(row.weekly_volume).toLocaleString() + ' kg this week'));
    item.appendChild(nameCol);
    item.appendChild(el('div', 'board-sessions', row.sessions_completed));
    list.appendChild(item);
  });
  wrap.appendChild(list);
  return wrap;
}

function render() {
  if (!session) { renderAuth(); return; }
  if (!state) { return; }
  if (!profile) { renderProfilePrompt(); return; }

  const app = document.getElementById('app');
  app.innerHTML = '';

  const header = el('div', 'header');
  const left = el('div');
  left.appendChild(el('div', 'wordmark', 'IRON <span>LOG</span>'));
  left.appendChild(el('div', 'tagline', 'Bro Split · Build Journal'));
  header.appendChild(left);

  const streak = computeStreak();
  const right = el('div', 'header-right');
  const streakBadge = el('div', 'streak-badge');
  streakBadge.appendChild(el('div', 'streak-num', (streak > 0 ? '🔥 ' : '') + streak));
  streakBadge.appendChild(el('div', 'streak-label', 'day streak'));
  right.appendChild(streakBadge);
  const signOutBtn = el('button', 'signout-btn', 'Sign out');
  signOutBtn.addEventListener('click', async () => { await supabase.auth.signOut(); });
  right.appendChild(signOutBtn);
  header.appendChild(right);
  app.appendChild(header);
  app.appendChild(renderNav());

  if (currentView === 'leaderboard') {
    app.appendChild(renderLeaderboardView());
    return;
  }

  const weekDates = getWeekDates(selectedDate);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const rack = el('div', 'rack');
  weekDates.forEach(d => {
    const dIdx = dayIndexOf(d);
    const muscle = state.schedule[dIdx];
    const log = state.logs[dateKey(d)];
    const col = el('button', 'plate-col' + (isSameDay(d, selectedDate) ? ' is-selected' : ''));
    col.appendChild(el('div', 'day-abbr', DAY_ABBR[dIdx]));
    let plateCls = 'plate';
    if (muscle === 'rest') plateCls += ' is-rest';
    else if (log && log.completed) plateCls += ' is-done';
    else if (isSameDay(d, today)) plateCls += ' is-today';
    else if (d < today) plateCls += ' is-missed';
    col.appendChild(el('div', plateCls, MUSCLE_ABBR[muscle]));
    col.addEventListener('click', () => { selectedDate = new Date(d); render(); });
    rack.appendChild(col);
  });
  app.appendChild(rack);

  const dIdx = dayIndexOf(selectedDate);
  const log = getOrCreateLog(selectedDate);
  const muscle = log.muscle;
  const panel = el('div', 'day-panel');
  const panelHead = el('div', 'day-panel-head');
  const titleWrap = el('div');
  titleWrap.appendChild(el('div', 'day-title', MUSCLE_LABEL[muscle]));
  titleWrap.appendChild(el('div', 'day-date', selectedDate.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })));
  panelHead.appendChild(titleWrap);

  const rightWrap = el('div');
  rightWrap.style.textAlign = 'right';
  const select = document.createElement('select');
  select.className = 'muscle-select';
  MUSCLES.forEach(m => {
    const opt = document.createElement('option');
    opt.value = m; opt.textContent = MUSCLE_LABEL[m];
    if (m === state.schedule[dIdx]) opt.selected = true;
    select.appendChild(opt);
  });
  select.addEventListener('change', (e) => {
    state.schedule[dIdx] = e.target.value;
    delete state.logs[dateKey(selectedDate)];
    scheduleSaveSettings();
    render();
  });
  rightWrap.appendChild(select);
  if (muscle !== 'rest') {
    const vol = sessionVolume(log);
    const volEl = el('div', 'session-vol', vol > 0 ? Math.round(vol).toLocaleString() + ' kg vol' : '');
    volEl.style.marginTop = '6px';
    rightWrap.appendChild(volEl);
  }
  panelHead.appendChild(rightWrap);
  panel.appendChild(panelHead);

  if (muscle === 'rest') {
    const rest = el('div', 'rest-msg');
    rest.innerHTML = '<strong>Rest Day</strong>Recovery is part of the program. Sleep, protein, and no plates today.';
    panel.appendChild(rest);
  } else {
    log.exercises.forEach((ex, exIdx) => {
      panel.appendChild(renderExercise(ex, log, exIdx));
    });

    const addRow = el('div', 'add-ex-row');
    const input = document.createElement('input');
    input.className = 'add-ex-input';
    input.placeholder = 'Add exercise to your ' + MUSCLE_LABEL[muscle] + ' routine…';
    const addBtn = el('button', 'add-ex-btn', 'Add');
    function doAdd() {
      const name = input.value.trim();
      if (!name) return;
      const newId = uid();
      log.exercises.push({ id: newId, name, sets: [{ weight: '', reps: '', done: false }, { weight: '', reps: '', done: false }, { weight: '', reps: '', done: false }] });
      if (!state.templates[muscle]) state.templates[muscle] = [];
      state.templates[muscle].push({ id: newId, name });
      scheduleSaveSettings();
      scheduleSaveLog(dateKey(selectedDate));
      render();
    }
    addBtn.addEventListener('click', doAdd);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') doAdd(); });
    addRow.appendChild(input);
    addRow.appendChild(addBtn);
    panel.appendChild(addRow);

    const completeBtn = el('button', 'complete-btn' + (log.completed ? ' is-done' : ''), log.completed ? '✓ Workout Complete — tap to undo' : 'Complete Workout');
    completeBtn.addEventListener('click', () => {
      log.completed = !log.completed;
      scheduleSaveLog(dateKey(selectedDate));
      render();
    });
    panel.appendChild(completeBtn);
  }

  app.appendChild(panel);

  const stats = weekStats(selectedDate);
  const summary = el('div', 'week-summary');
  summary.appendChild(statCard(stats.sessions + '/' + stats.scheduledTraining, 'Sessions'));
  summary.appendChild(statCard(Math.round(stats.volume).toLocaleString(), 'Week Volume (kg)'));
  summary.appendChild(statCard(streak, 'Day Streak'));
  app.appendChild(summary);

  app.appendChild(el('div', 'sync-note', 'Synced to your account'));
}

function statCard(val, label) {
  const c = el('div', 'stat-card');
  c.appendChild(el('div', 'stat-val', val));
  c.appendChild(el('div', 'stat-label', label));
  return c;
}

function renderExercise(ex, log, exIdx) {
  const wrap = el('div', 'exercise');
  const head = el('div', 'exercise-head');
  const nameWrap = el('div', 'exercise-name');
  nameWrap.appendChild(document.createTextNode(ex.name));
  if (checkPR(ex.name, ex.sets)) {
    nameWrap.appendChild(el('span', 'pr-badge', 'NEW PR'));
  }
  head.appendChild(nameWrap);
  const removeBtn = el('button', 'ex-remove', '✕');
  removeBtn.title = 'Remove for today';
  removeBtn.addEventListener('click', () => {
    log.exercises.splice(exIdx, 1);
    scheduleSaveLog(dateKey(selectedDate));
    render();
  });
  head.appendChild(removeBtn);
  wrap.appendChild(head);

  const table = document.createElement('table');
  table.className = 'sets-table';
  const thead = document.createElement('thead');
  thead.innerHTML = '<tr><th></th><th>Weight (kg)</th><th>Reps</th><th class="done-cell">Done</th><th></th></tr>';
  table.appendChild(thead);
  const tbody = document.createElement('tbody');
  ex.sets.forEach((s, sIdx) => {
    const tr = document.createElement('tr');

    const tdNum = document.createElement('td');
    tdNum.className = 'set-num';
    tdNum.textContent = sIdx + 1;
    tr.appendChild(tdNum);

    const tdW = document.createElement('td');
    const wInput = document.createElement('input');
    wInput.type = 'number';
    wInput.className = 'num-input';
    wInput.placeholder = '0';
    wInput.value = s.weight;
    wInput.min = 0;
    wInput.addEventListener('input', (e) => { s.weight = e.target.value; scheduleSaveLog(dateKey(selectedDate)); });
    wInput.addEventListener('change', render);
    tdW.appendChild(wInput);
    tr.appendChild(tdW);

    const tdR = document.createElement('td');
    const rInput = document.createElement('input');
    rInput.type = 'number';
    rInput.className = 'num-input';
    rInput.placeholder = '0';
    rInput.value = s.reps;
    rInput.min = 0;
    rInput.addEventListener('input', (e) => { s.reps = e.target.value; scheduleSaveLog(dateKey(selectedDate)); });
    rInput.addEventListener('change', render);
    tdR.appendChild(rInput);
    tr.appendChild(tdR);

    const tdDone = document.createElement('td');
    tdDone.className = 'done-cell';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'done-check';
    cb.checked = s.done;
    cb.addEventListener('change', (e) => { s.done = e.target.checked; scheduleSaveLog(dateKey(selectedDate)); render(); });
    tdDone.appendChild(cb);
    tr.appendChild(tdDone);

    const tdRemove = document.createElement('td');
    if (ex.sets.length > 1) {
      const rmBtn = el('button', 'set-remove', '✕');
      rmBtn.addEventListener('click', () => { ex.sets.splice(sIdx, 1); scheduleSaveLog(dateKey(selectedDate)); render(); });
      tdRemove.appendChild(rmBtn);
    }
    tr.appendChild(tdRemove);

    tbody.appendChild(tr);
  });
  table.appendChild(tbody);
  wrap.appendChild(table);

  const addSetBtn = el('button', 'add-set-btn', '+ Add Set');
  addSetBtn.addEventListener('click', () => {
    const last = ex.sets[ex.sets.length - 1];
    ex.sets.push({ weight: last ? last.weight : '', reps: last ? last.reps : '', done: false });
    scheduleSaveLog(dateKey(selectedDate));
    render();
  });
  wrap.appendChild(addSetBtn);

  return wrap;
}

// ---------- init ----------

async function init() {
  const { data: { session: initialSession } } = await supabase.auth.getSession();
  session = initialSession;

  if (session) {
    await loadUserData();
    if (!profile && profileNameDraft) {
      await saveProfileName(profileNameDraft);
      profileNameDraft = '';
    }
  }
  render();

  supabase.auth.onAuthStateChange(async (_event, newSession) => {
    const hadSession = !!session;
    session = newSession;
    if (session && !hadSession) {
      state = null;
      profile = null;
      const app = document.getElementById('app');
      app.innerHTML = '<div class="load-state">Loading the log…</div>';
      await loadUserData();
      if (!profile && profileNameDraft) {
        await saveProfileName(profileNameDraft);
        profileNameDraft = '';
      }
      render();
    } else if (!session) {
      state = null;
      profile = null;
      currentView = 'log';
      render();
    }
  });
}

init();
