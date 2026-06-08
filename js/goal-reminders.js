// Goal Reminders banner
// Shows the logged-in user's goals that are nearing their trigger date (overdue /
// due today / due soon) at the very top of the page, linking through to the goals
// page to act on them. Reusable: just include this script after auth.js.
// Depends on: supabaseClient (supabase-config.js) and getCurrentUser() (auth.js).

(function () {
    const NOTIFY_DAYS_AHEAD = 7;   // "due soon" window
    const MAX_LISTED = 5;          // how many individual goals to list
    const GOALS_PAGE = 'manager-goals-html.html';
    const DISMISS_KEY = 'grbDismissed';   // sessionStorage: hidden until tab is closed

    document.addEventListener('DOMContentLoaded', init);

    async function init() {
        const user = typeof getCurrentUser === 'function' ? getCurrentUser() : null;
        if (!user || typeof supabaseClient === 'undefined') return;
        if (sessionStorage.getItem(DISMISS_KEY) === todayStr()) return;

        try {
            const { data: goals, error: gErr } = await supabaseClient
                .from('goals')
                .select('id, title, next_trigger_date, assigned_to')
                .or(`assigned_to.eq.${user.id},assigned_to.is.null`);
            if (gErr) throw gErr;

            const { data: comps, error: cErr } = await supabaseClient
                .from('goal_completions')
                .select('goal_id, period')
                .eq('user_id', user.id);
            if (cErr) throw cErr;

            const done = {};
            (comps || []).forEach(c => { done[c.goal_id + '::' + c.period] = true; });

            renderBanner(buildList(goals || [], done));
        } catch (err) {
            console.error('Goal reminders:', err);   // fail quietly; never block the dashboard
        }
    }

    // Returns goals that are nearing & not yet completed for their current period,
    // ordered by urgency (most overdue first, then soonest).
    function buildList(goals, done) {
        const today = today0();
        const items = [];
        goals.forEach(g => {
            if (!g.next_trigger_date) return;
            if (done[g.id + '::' + g.next_trigger_date]) return;   // already done this period
            const d = diffDays(parseDate(g.next_trigger_date), today);  // <0 overdue, 0 today, >0 future
            let kind = null;
            if (d < 0) kind = 'overdue';
            else if (d === 0) kind = 'today';
            else if (d <= NOTIFY_DAYS_AHEAD) kind = 'soon';
            if (kind) items.push({ goal: g, days: d, kind });
        });
        // overdue (kind weight) first, then by date ascending
        const weight = { overdue: 0, today: 1, soon: 2 };
        items.sort((a, b) => (weight[a.kind] - weight[b.kind]) || (a.days - b.days));
        return items;
    }

    function renderBanner(items) {
        if (!items.length) return;   // nothing nearing -> no banner

        const counts = { overdue: 0, today: 0, soon: 0 };
        items.forEach(i => counts[i.kind]++);

        const pills = [];
        if (counts.overdue) pills.push(`<span class="grb-pill overdue">${counts.overdue} overdue</span>`);
        if (counts.today)   pills.push(`<span class="grb-pill today">${counts.today} due today</span>`);
        if (counts.soon)    pills.push(`<span class="grb-pill soon">${counts.soon} due soon</span>`);

        const listItems = items.slice(0, MAX_LISTED).map(i => `
            <li>
                <span class="grb-badge ${i.kind}">${badgeText(i)}</span>
                <a class="grb-goal-link" href="${GOALS_PAGE}" title="${escapeHtml(i.goal.title)}">${escapeHtml(i.goal.title)}</a>
            </li>`).join('');

        const extra = items.length > MAX_LISTED
            ? `<div class="grb-more">+ ${items.length - MAX_LISTED} more goal(s) nearing</div>` : '';

        const banner = document.createElement('div');
        banner.className = 'goal-reminder-banner' + (counts.overdue ? ' has-overdue' : '');
        banner.innerHTML = `
            <div class="grb-icon"><i class="fas fa-bell"></i></div>
            <div class="grb-body">
                <div class="grb-title">Goals need your attention</div>
                <div class="grb-pills">${pills.join('')}</div>
                <ul class="grb-list">${listItems}</ul>
                ${extra}
            </div>
            <div class="grb-actions">
                <button class="grb-dismiss" title="Hide until next visit" aria-label="Dismiss">&times;</button>
                <a class="btn btn-sm btn-primary" href="${GOALS_PAGE}"><i class="fas fa-arrow-right"></i> Review goals</a>
            </div>`;

        banner.querySelector('.grb-dismiss').addEventListener('click', () => {
            sessionStorage.setItem(DISMISS_KEY, todayStr());
            banner.remove();
        });

        const container = document.querySelector('.container') || document.body;
        const header = container.querySelector('.page-header');
        container.insertBefore(banner, header || container.firstChild);
    }

    // ---- helpers ----
    function badgeText(i) {
        if (i.kind === 'overdue') return `Overdue ${-i.days}d`;
        if (i.kind === 'today') return 'Due today';
        return `Due in ${i.days}d`;
    }
    function today0() { const d = new Date(); d.setHours(0, 0, 0, 0); return d; }
    function todayStr() {
        const d = today0();
        return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
    }
    function parseDate(s) {
        const m = s && /(\d{4})-(\d{2})-(\d{2})/.exec(s);
        if (!m) return null;
        const d = new Date(+m[1], +m[2] - 1, +m[3]); d.setHours(0, 0, 0, 0); return d;
    }
    function diffDays(a, b) { return Math.round((a - b) / 86400000); }
    function escapeHtml(text) {
        if (text == null) return '';
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }
})();
