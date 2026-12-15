const day = (iso) => String(iso).slice(0, 10);

/** Local-calendar date key, so a commit at 01:00 lands on the day it felt like. */
function addDays(date, count) {
  const next = new Date(date);
  next.setDate(next.getDate() + count);
  return next;
}

const key = (date) => date.toISOString().slice(0, 10);

/**
 * The contribution graph the sync exists to fill, computed from the source repo
 * rather than from GitHub — so it shows what *should* be on the profile.
 *
 * Each cell also carries how many of that day's commits are already mirrored,
 * which turns the heatmap into a drift map: a dark cell with a light ring is a
 * day of work GitHub has never heard about.
 */
export function buildCalendar(mine, syncedShas, weeks = 53) {
  const counts = new Map();
  for (const commit of mine) {
    const date = day(commit.date);
    const cell = counts.get(date) || { total: 0, synced: 0 };
    cell.total += 1;
    if (syncedShas.has(commit.sha)) cell.synced += 1;
    counts.set(date, cell);
  }

  const today = new Date();
  today.setHours(12, 0, 0, 0);
  // Walk back to the Sunday that starts the earliest column.
  const end = addDays(today, 6 - today.getDay());
  const start = addDays(end, -(weeks * 7 - 1));

  const columns = [];
  const monthLabels = [];
  let seenMonth = null;

  for (let w = 0; w < weeks; w += 1) {
    const column = [];
    for (let d = 0; d < 7; d += 1) {
      const date = addDays(start, w * 7 + d);
      const id = key(date);
      const cell = counts.get(id) || { total: 0, synced: 0 };
      column.push({
        date: id,
        future: date > today,
        total: cell.total,
        synced: cell.synced,
        pending: cell.total - cell.synced,
      });
      if (d === 0) {
        const month = date.getMonth();
        if (month !== seenMonth) {
          monthLabels.push({ week: w, label: date.toLocaleString('en', { month: 'short' }) });
          seenMonth = month;
        }
      }
    }
    columns.push(column);
  }

  return { columns, monthLabels, counts };
}

/** Longest and current run of consecutive days with at least one commit. */
export function streaks(mine) {
  const days = [...new Set(mine.map((c) => day(c.date)))].sort();
  if (!days.length) return { longest: 0, current: 0, activeDays: 0, busiest: null };

  let longest = 1;
  let run = 1;
  for (let i = 1; i < days.length; i += 1) {
    const gap = (new Date(days[i]) - new Date(days[i - 1])) / 86400000;
    run = gap === 1 ? run + 1 : 1;
    if (run > longest) longest = run;
  }

  const today = key(new Date());
  const yesterday = key(addDays(new Date(), -1));
  const last = days[days.length - 1];
  let current = 0;
  if (last === today || last === yesterday) {
    current = 1;
    for (let i = days.length - 1; i > 0; i -= 1) {
      const gap = (new Date(days[i]) - new Date(days[i - 1])) / 86400000;
      if (gap !== 1) break;
      current += 1;
    }
  }

  const perDay = new Map();
  for (const commit of mine) perDay.set(day(commit.date), (perDay.get(day(commit.date)) || 0) + 1);
  const busiest = [...perDay.entries()].sort((a, b) => b[1] - a[1])[0];

  return {
    longest,
    current,
    activeDays: days.length,
    busiest: busiest ? { date: busiest[0], commits: busiest[1] } : null,
  };
}

/** Commits and PRs per calendar month, newest first. */
export function byMonth(mine, prs, syncedShas, limit = 18) {
  const months = new Map();
  const touch = (iso) => {
    const id = String(iso).slice(0, 7);
    if (!months.has(id)) months.set(id, { month: id, commits: 0, pending: 0, prs: 0 });
    return months.get(id);
  };
  for (const commit of mine) {
    const entry = touch(commit.date);
    entry.commits += 1;
    if (!syncedShas.has(commit.sha)) entry.pending += 1;
  }
  for (const pr of prs) touch(pr.date).prs += 1;

  return [...months.values()].sort((a, b) => b.month.localeCompare(a.month)).slice(0, limit);
}
