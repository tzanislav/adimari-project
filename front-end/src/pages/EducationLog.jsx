import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { educationApi, formatDuration } from '../utils/education';
import '../CSS/Education.css';

const formatWhen = ({ startedAt, lastAt }) => {
  const start = new Date(startedAt);
  const time = (value) => new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return `${start.toLocaleDateString()}, ${time(startedAt)}${time(startedAt) === time(lastAt) ? '' : `–${time(lastAt)}`}`;
};

const formatResult = (entry) => {
  const done = entry.kind === 'book' ? 'read' : 'watched';
  if (entry.action === 'download') return 'Downloaded';
  if (entry.action === 'marked_finished') return `Marked as ${done} by user`;
  if (entry.action === 'marked_unfinished') return `Marked as not ${done} by user`;
  if (entry.finished) return 'Finished';
  if (entry.kind === 'book') return `Page ${entry.position} of ${entry.total}`;
  return `Stopped at ${formatDuration(entry.position) || '0:00'} of ${formatDuration(entry.total)}`;
};

// Date inputs are local days; the server compares exact times.
const dayStart = (value, addDays = 0) => {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day + addDays).toISOString();
};

function EducationLog() {
  const [filters, setFilters] = useState({ person: '', course: '', from: '', to: '' });
  const [page, setPage] = useState(0);
  const [log, setLog] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    const query = new URLSearchParams({ page: String(page) });
    if (filters.person) query.set('person', filters.person);
    if (filters.course) query.set('course', filters.course);
    if (filters.from) query.set('from', dayStart(filters.from));
    if (filters.to) query.set('to', dayStart(filters.to, 1));
    educationApi(`/log?${query}`)
      .then((result) => {
        if (cancelled) return;
        setLog(result);
        setError('');
      })
      .catch((loadError) => { if (!cancelled) setError(loadError.message); });
    return () => { cancelled = true; };
  }, [filters, page]);

  const setFilter = (name) => (event) => {
    const { value } = event.target;
    setPage(0);
    setFilters((current) => ({ ...current, [name]: value }));
  };

  return (
    <main className="education">
      <Link className="education-back" to="/education/manage">← Manage courses</Link>
      <header className="education-header">
        <div>
          <h1>Viewing log</h1>
          <p>What people watched, read and downloaded, newest first.</p>
        </div>
      </header>
      {error && <p className="education-message error" role="alert">{error}</p>}
      {!log && !error && <p className="education-message">Loading log…</p>}
      {log && (
        <>
          <div className="education-filters">
            <select aria-label="Person" value={filters.person} onChange={setFilter('person')}>
              <option value="">Everyone</option>
              {log.people.map((person) => <option key={person}>{person}</option>)}
            </select>
            <select aria-label="Course" value={filters.course} onChange={setFilter('course')}>
              <option value="">All courses</option>
              {log.courses.map((course) => <option key={course.id} value={course.id}>{course.title}</option>)}
            </select>
            <label>From <input type="date" value={filters.from} onChange={setFilter('from')} /></label>
            <label>To <input type="date" value={filters.to} onChange={setFilter('to')} /></label>
          </div>
          {log.entries.length === 0 ? <p className="education-message">No activity found.</p> : (
            <div className="education-panel education-table-scroll">
              <table className="education-table">
                <thead><tr><th>When</th><th>Who</th><th>What</th><th>Result</th></tr></thead>
                <tbody>
                  {log.entries.map((entry) => (
                    <tr key={entry.id}>
                      <td>{formatWhen(entry)}</td>
                      <td>{entry.person}</td>
                      <td><strong>{entry.itemTitle}</strong><small>{entry.courseTitle}</small></td>
                      <td>{formatResult(entry)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {(page > 0 || log.hasMore) && (
            <div className="education-actions education-pager">
              <button type="button" className="education-button" disabled={page === 0} onClick={() => setPage(page - 1)}>Newer</button>
              <button type="button" className="education-button" disabled={!log.hasMore} onClick={() => setPage(page + 1)}>Older</button>
            </div>
          )}
        </>
      )}
    </main>
  );
}

export default EducationLog;
