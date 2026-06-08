// Manager Goals + Reminders Module
// Goals and per-period completions are stored in Supabase (tables: goals, goal_completions).
// Reminders are in-app only: urgency badges, an alert banner, and (optionally) a browser
// desktop notification while this page is open.

// ---- Config -------------------------------------------------------------
const NOTIFY_DAYS_AHEAD = 7;                 // a goal is "due soon" within this many days of its trigger date
const NOTIFIED_KEY = 'mgrGoalLastNotified';  // localStorage throttle so desktop alerts fire once per day
const OUTCOMES = [
    { value: 'reached',      label: 'Reached / Completed' },
    { value: 'overachieved', label: 'Overachieved' },
    { value: 'not-reached',  label: 'Not Reached' }
];
const REPEAT_LABELS = {
    none: 'One-time', weekly: 'Weekly', biweekly: 'Every 2 weeks',
    monthly: 'Monthly', quarterly: 'Quarterly', yearly: 'Yearly'
};

// ---- State --------------------------------------------------------------
let currentUser = null;
let allGoals = [];
let allManagers = [];
let completionsByKey = {};   // "<goalId>::<period>" -> completion row

// ---- Boot ---------------------------------------------------------------
document.addEventListener('DOMContentLoaded', async function () {
    currentUser = getCurrentUser();
    if (!currentUser) return;   // auth.js handles the redirect to login

    const isManager = currentUser.role === 'manager';
    const addBtn = document.getElementById('addGoalBtn');
    if (addBtn) {
        addBtn.style.display = isManager ? '' : 'none';
        addBtn.addEventListener('click', () => openGoalModal());
    }

    setupGoalModal();
    setupNotifyButton();

    if (isManager) await loadManagers();
    await loadGoalsAndCompletions();
});

// ---- Data loading -------------------------------------------------------
async function loadManagers() {
    try {
        const { data, error } = await supabaseClient
            .from('users')
            .select('id, name')
            .eq('role', 'manager')
            .order('name');
        if (error) throw error;
        allManagers = data || [];
    } catch (err) {
        console.error('Error loading managers:', err);
    }
}

async function loadGoalsAndCompletions() {
    const tbody = document.getElementById('goalsTbody');
    tbody.innerHTML = '<tr><td colspan="6" class="no-data"><i class="fas fa-spinner fa-spin"></i> Loading goals...</td></tr>';

    try {
        // Goals assigned to me, plus shared goals (assigned_to is null)
        const { data: goals, error: gErr } = await supabaseClient
            .from('goals')
            .select('*')
            .or(`assigned_to.eq.${currentUser.id},assigned_to.is.null`)
            .order('next_trigger_date', { ascending: true });
        if (gErr) throw gErr;
        allGoals = goals || [];

        // My completions across all those goals
        const { data: comps, error: cErr } = await supabaseClient
            .from('goal_completions')
            .select('*')
            .eq('user_id', currentUser.id);
        if (cErr) throw cErr;

        completionsByKey = {};
        (comps || []).forEach(c => { completionsByKey[c.goal_id + '::' + c.period] = c; });

        renderGoals();
    } catch (err) {
        console.error('Error loading goals:', err);
        tbody.innerHTML = '<tr><td colspan="6" class="no-data">Error loading goals. Check the console / Supabase setup.</td></tr>';
    }
}

// ---- Status logic -------------------------------------------------------
function statusInfo(goal) {
    const period = goal.next_trigger_date;
    const completion = period ? completionsByKey[goal.id + '::' + period] : null;
    if (completion) return { kind: 'completed', outcome: completion.status };
    if (!period) return { kind: 'upcoming', days: null };
    const d = diffDays(parseDate(period), today0());
    if (d < 0)   return { kind: 'overdue',   days: -d };
    if (d === 0) return { kind: 'due-today', days: 0 };
    if (d <= NOTIFY_DAYS_AHEAD) return { kind: 'due-soon', days: d };
    return { kind: 'upcoming', days: d };
}

// Most recent completion for a goal (used to show "Last:" and to support undo)
function lastCompletion(goal) {
    let latest = null;
    for (const k in completionsByKey) {
        const c = completionsByKey[k];
        if (c.goal_id === goal.id && (!latest || c.period > latest.period)) latest = c;
    }
    return latest;
}

// ---- Rendering ----------------------------------------------------------
function renderGoals() {
    const tbody = document.getElementById('goalsTbody');
    const isManager = currentUser.role === 'manager';

    if (!allGoals.length) {
        tbody.innerHTML = `<tr><td colspan="6" class="no-data">No goals assigned to you yet.${isManager ? ' Click “Add Goal” to create one.' : ''}</td></tr>`;
        renderAlertBar({ overdue: 0, dueToday: 0, dueSoon: 0 });
        return;
    }

    const counts = { overdue: 0, dueToday: 0, dueSoon: 0 };

    tbody.innerHTML = allGoals.map(goal => {
        const s = statusInfo(goal);
        if (s.kind === 'overdue') counts.overdue++;
        else if (s.kind === 'due-today') counts.dueToday++;
        else if (s.kind === 'due-soon') counts.dueSoon++;

        const rowClass =
            s.kind === 'completed' ? 'gas-row-completed' :
            s.kind === 'overdue'   ? 'gas-row-overdue'   :
            s.kind === 'due-today' ? 'gas-row-due-today' :
            s.kind === 'due-soon'  ? 'gas-row-due-soon'  : '';

        const mgrTools = isManager ? `
            <div class="gas-mgr">
                <a href="#" onclick="editGoal(${goal.id});return false;" title="Edit goal"><i class="fas fa-edit"></i></a>
                <a href="#" onclick="deleteGoal(${goal.id});return false;" title="Delete goal" class="danger"><i class="fas fa-trash"></i></a>
            </div>` : '';

        return `<tr class="${rowClass}">
            <td class="goal_targe"><div class="gtext">${escapeHtml(goal.title)}</div>${mgrTools}</td>
            <td class="verify_goal_targe"><div class="gtext">${escapeHtml(goal.guidelines) || '<span class="muted">—</span>'}</div></td>
            <td class="question_please"><div class="gtext">${escapeHtml(goal.question) || '<span class="muted">—</span>'}</div></td>
            <td class="repats_frequency">${REPEAT_LABELS[goal.repeat_interval] || goal.repeat_interval || '—'}</td>
            <td class="effective_date">${goal.next_trigger_date ? formatDate(goal.next_trigger_date) : '<span class="muted">Not set</span>'}</td>
            <td class="gas-cell">${actionCellHtml(goal)}</td>
        </tr>`;
    }).join('');

    renderAlertBar(counts);
    maybeDesktopNotify(counts);
}

function badgeHtml(s) {
    switch (s.kind) {
        case 'completed': {
            const nr = s.outcome === 'not-reached';
            return `<span class="gas-badge ${nr ? 'not-reached' : 'completed'}">${nr ? '✗' : '✓'} ${outcomeLabel(s.outcome)} (this period)</span>`;
        }
        case 'overdue':   return `<span class="gas-badge overdue">⚠ Overdue by ${s.days} day${s.days === 1 ? '' : 's'}</span>`;
        case 'due-today': return `<span class="gas-badge due-today">● Due today</span>`;
        case 'due-soon':  return `<span class="gas-badge due-soon">⏰ Due in ${s.days} day${s.days === 1 ? '' : 's'}</span>`;
        default:          return `<span class="gas-badge upcoming">${s.days == null ? 'No trigger date' : 'Due in ' + s.days + ' days'}</span>`;
    }
}

function actionCellHtml(goal) {
    const s = statusInfo(goal);
    let html = badgeHtml(s);

    if (s.kind === 'completed') {
        html += `<div class="gas-done"><button class="gas-btn undo" onclick="undoGoal(${goal.id})">Undo / reopen</button></div>`;
        return html;
    }

    const opts = OUTCOMES.map(o => `<option value="${o.value}">${o.label}</option>`).join('');
    html += `<div class="gas-controls">
        <select class="gas-select" id="gstatus-${goal.id}">${opts}</select>
        <button class="gas-btn" onclick="markGoalComplete(${goal.id})" ${goal.next_trigger_date ? '' : 'disabled'}>Mark complete</button>
    </div>`;

    // If this goal has already been completed in a previous period, show it (and allow undo of that)
    const last = lastCompletion(goal);
    if (last) {
        const nr = last.status === 'not-reached';
        html += `<div class="gas-last">Last: ${nr ? '✗' : '✓'} ${outcomeLabel(last.status)}
            <span class="gas-last-date">(${formatDate(last.period)})</span>
            · <a href="#" onclick="undoGoal(${goal.id});return false;">undo</a></div>`;
    }
    return html;
}

// ---- Actions ------------------------------------------------------------
async function markGoalComplete(goalId) {
    const goal = allGoals.find(g => g.id === goalId);
    if (!goal || !goal.next_trigger_date) return;

    const sel = document.getElementById('gstatus-' + goalId);
    const status = sel ? sel.value : 'reached';
    const period = goal.next_trigger_date;

    try {
        const { data, error } = await supabaseClient
            .from('goal_completions')
            .upsert({ goal_id: goalId, user_id: currentUser.id, period, status },
                    { onConflict: 'goal_id,user_id,period' })
            .select()
            .single();
        if (error) throw error;
        completionsByKey[goalId + '::' + period] = data;

        // Advance the trigger date to the next period for repeating goals so it
        // automatically becomes "due" again next cycle. Only do this for goals
        // assigned to ME — a shared goal (assigned_to null) is one row seen by
        // every manager, so its date must not move when one manager completes it
        // (completions are tracked per-manager via user_id instead).
        const personal = goal.assigned_to != null && Number(goal.assigned_to) === Number(currentUser.id);
        const next = personal ? advanceDate(period, goal.repeat_interval) : null;
        if (next) {
            const { error: upErr } = await supabaseClient
                .from('goals').update({ next_trigger_date: next }).eq('id', goalId);
            if (!upErr) goal.next_trigger_date = next;
        }
        renderGoals();
    } catch (err) {
        console.error('Error marking goal complete:', err);
        alert('Could not save the completion. Please try again.');
    }
}

async function undoGoal(goalId) {
    const goal = allGoals.find(g => g.id === goalId);
    if (!goal) return;
    const last = lastCompletion(goal);
    if (!last) return;

    if (!confirm('Reopen this goal for ' + formatDate(last.period) + '?')) return;

    try {
        const { error } = await supabaseClient
            .from('goal_completions').delete().eq('id', last.id);
        if (error) throw error;
        delete completionsByKey[goalId + '::' + last.period];

        // Roll the trigger date back to the reopened period
        if (goal.next_trigger_date !== last.period) {
            const { error: upErr } = await supabaseClient
                .from('goals').update({ next_trigger_date: last.period }).eq('id', goalId);
            if (!upErr) goal.next_trigger_date = last.period;
        }
        renderGoals();
    } catch (err) {
        console.error('Error reopening goal:', err);
        alert('Could not reopen the goal. Please try again.');
    }
}

// ---- Goal add / edit / delete (managers) --------------------------------
function setupGoalModal() {
    const modal = document.getElementById('goalModal');
    if (!modal) return;
    modal.querySelector('.close').addEventListener('click', closeGoalModal);
    document.getElementById('cancelGoalBtn').addEventListener('click', closeGoalModal);
    document.getElementById('goalForm').addEventListener('submit', handleGoalSubmit);
    window.addEventListener('click', (e) => { if (e.target === modal) closeGoalModal(); });
}

function openGoalModal(goal = null) {
    if (currentUser.role !== 'manager') return;
    const modal = document.getElementById('goalModal');
    const form = document.getElementById('goalForm');
    form.reset();

    // Assignee dropdown: shared (null) + each manager
    const assignee = document.getElementById('goalAssignee');
    assignee.innerHTML = '<option value="">All managers (shared)</option>' +
        allManagers.map(m => `<option value="${m.id}">${escapeHtml(m.name)}</option>`).join('');

    document.getElementById('goalModalTitle').innerHTML = goal
        ? '<i class="fas fa-edit"></i> Edit Goal'
        : '<i class="fas fa-plus"></i> Add Goal';
    document.getElementById('goalId').value = goal ? goal.id : '';
    document.getElementById('goalTitle').value = goal ? (goal.title || '') : '';
    document.getElementById('goalGuidelines').value = goal ? (goal.guidelines || '') : '';
    document.getElementById('goalQuestion').value = goal ? (goal.question || '') : '';
    document.getElementById('goalRepeat').value = goal ? (goal.repeat_interval || 'monthly') : 'monthly';
    document.getElementById('goalDate').value = goal ? (goal.next_trigger_date || '') : '';
    assignee.value = goal && goal.assigned_to != null ? String(goal.assigned_to) : String(currentUser.id);

    modal.style.display = 'block';
    document.body.style.overflow = 'hidden';
}

function closeGoalModal() {
    document.getElementById('goalModal').style.display = 'none';
    document.body.style.overflow = '';
}

async function handleGoalSubmit(event) {
    event.preventDefault();
    const goalId = document.getElementById('goalId').value;
    const assigneeVal = document.getElementById('goalAssignee').value;

    const goalData = {
        title: document.getElementById('goalTitle').value.trim(),
        guidelines: document.getElementById('goalGuidelines').value.trim() || null,
        question: document.getElementById('goalQuestion').value.trim() || null,
        repeat_interval: document.getElementById('goalRepeat').value,
        next_trigger_date: document.getElementById('goalDate').value || null,
        assigned_to: assigneeVal ? parseInt(assigneeVal, 10) : null
    };

    try {
        let error;
        if (goalId) {
            ({ error } = await supabaseClient.from('goals').update(goalData).eq('id', goalId));
        } else {
            ({ error } = await supabaseClient.from('goals').insert([goalData]));
        }
        if (error) throw error;

        closeGoalModal();
        await loadGoalsAndCompletions();
    } catch (err) {
        console.error('Error saving goal:', err);
        alert('Error saving goal. Please try again.');
    }
}

function editGoal(goalId) {
    const goal = allGoals.find(g => g.id === goalId);
    if (goal) openGoalModal(goal);
}

async function deleteGoal(goalId) {
    const goal = allGoals.find(g => g.id === goalId);
    if (!goal) return;
    if (!confirm('Delete this goal? Its completion history will also be removed.')) return;
    try {
        const { error } = await supabaseClient.from('goals').delete().eq('id', goalId);
        if (error) throw error;
        await loadGoalsAndCompletions();
    } catch (err) {
        console.error('Error deleting goal:', err);
        alert('Error deleting goal. Please try again.');
    }
}

// ---- Alert banner -------------------------------------------------------
function renderAlertBar(counts) {
    const bar = document.getElementById('goalAlertBar');
    if (!bar || bar.dataset.dismissed === '1') return;
    const msg = bar.querySelector('.gab-msg');
    const total = counts.overdue + counts.dueToday + counts.dueSoon;

    if (total === 0) {
        bar.className = 'goal-alert-bar gab-ok';
        msg.innerHTML = '✓ All goals are on track — nothing due in the next ' + NOTIFY_DAYS_AHEAD + ' days.';
    } else {
        bar.className = 'goal-alert-bar ' + (counts.overdue ? 'gab-danger' : 'gab-warn');
        const parts = [];
        if (counts.overdue)  parts.push('<b>' + counts.overdue + '</b> overdue');
        if (counts.dueToday) parts.push('<b>' + counts.dueToday + '</b> due today');
        if (counts.dueSoon)  parts.push('<b>' + counts.dueSoon + '</b> due soon');
        msg.innerHTML = '🔔 You have ' + parts.join(', ') + '. Review each one and click “Mark complete” when it has been reached.';
    }
    bar.style.display = '';
}

// ---- Desktop notifications (while the page is open) ----------------------
function setupNotifyButton() {
    const btn = document.getElementById('enableAlertsBtn');
    const dismiss = document.getElementById('dismissAlertBtn');
    if (dismiss) {
        dismiss.addEventListener('click', () => {
            const bar = document.getElementById('goalAlertBar');
            bar.dataset.dismissed = '1';
            bar.style.display = 'none';
        });
    }
    if (!btn) return;
    if (!('Notification' in window)) { btn.style.display = 'none'; return; }
    updateNotifyButton();
    btn.addEventListener('click', () => {
        Notification.requestPermission().then(p => {
            updateNotifyButton();
            if (p === 'granted') { localStorage.removeItem(NOTIFIED_KEY); renderGoals(); }
        });
    });
}

function updateNotifyButton() {
    const btn = document.getElementById('enableAlertsBtn');
    if (!btn || !('Notification' in window)) return;
    if (Notification.permission === 'granted') { btn.innerHTML = '<i class="fas fa-bell"></i> Alerts on'; btn.disabled = true; }
    else if (Notification.permission === 'denied') { btn.innerHTML = '<i class="fas fa-bell-slash"></i> Alerts blocked'; btn.disabled = true; }
    else { btn.innerHTML = '<i class="fas fa-bell"></i> Enable desktop alerts'; btn.disabled = false; }
}

function maybeDesktopNotify(counts) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const total = counts.overdue + counts.dueToday + counts.dueSoon;
    if (!total) return;
    const todayStr = ymd(today0());
    if (localStorage.getItem(NOTIFIED_KEY) === todayStr) return;   // once per day
    localStorage.setItem(NOTIFIED_KEY, todayStr);
    const parts = [];
    if (counts.overdue)  parts.push(counts.overdue + ' overdue');
    if (counts.dueToday) parts.push(counts.dueToday + ' due today');
    if (counts.dueSoon)  parts.push(counts.dueSoon + ' due soon');
    try {
        new Notification('Manager goals need attention', {
            body: parts.join(', ') + '. Review them and mark complete when reached.',
            tag: 'mgr-goals'
        });
    } catch (e) { /* no-op */ }
}

// ---- Helpers ------------------------------------------------------------
function outcomeLabel(v) {
    const o = OUTCOMES.find(x => x.value === v);
    return o ? o.label : 'Completed';
}
function today0() { const d = new Date(); d.setHours(0, 0, 0, 0); return d; }
function parseDate(s) {
    const m = s && /(\d{4})-(\d{2})-(\d{2})/.exec(s);
    if (!m) return null;
    const d = new Date(+m[1], +m[2] - 1, +m[3]); d.setHours(0, 0, 0, 0); return d;
}
function pad(n) { return n < 10 ? '0' + n : '' + n; }
function ymd(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function diffDays(a, b) { return Math.round((a - b) / 86400000); }
function advanceDate(period, interval) {
    const d = parseDate(period);
    if (!d) return null;
    switch (interval) {
        case 'weekly':    d.setDate(d.getDate() + 7); break;
        case 'biweekly':  d.setDate(d.getDate() + 14); break;
        case 'monthly':   d.setMonth(d.getMonth() + 1); break;
        case 'quarterly': d.setMonth(d.getMonth() + 3); break;
        case 'yearly':    d.setFullYear(d.getFullYear() + 1); break;
        default: return null;   // 'none' or unknown -> one-time
    }
    return ymd(d);
}
function formatDate(dateStr) {
    if (!dateStr) return '';
    const d = parseDate(dateStr) || new Date(dateStr);
    return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}
function escapeHtml(text) {
    if (text == null || text === '') return '';
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}
