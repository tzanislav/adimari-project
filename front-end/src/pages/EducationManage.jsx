/* eslint-disable react/prop-types */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { educationApi } from '../utils/education';
import '../CSS/Education.css';

const POLL_MS = 2_000;
const STATUS_LABELS = {
  published: 'Published',
  changed: 'Changed, run Update',
  new: 'New, run Update',
  needs_details: 'Needs details',
  empty: 'No videos or PDFs',
};

function DetailsDialog({ folder, onClose, onSaved }) {
  const dialog = useRef(null);
  const [form, setForm] = useState(null);
  const [problem, setProblem] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    let cancelled = false;
    element.showModal();
    educationApi(`/manage/details?folder=${encodeURIComponent(folder)}`)
      .then(({ details, problem: fileProblem }) => {
        if (cancelled) return;
        setProblem(fileProblem);
        setForm({ ...details, tags: details.tags.join(', ') });
      })
      .catch((loadError) => { if (!cancelled) setError(loadError.message); });
    return () => {
      cancelled = true;
      element.close();
    };
  }, [folder]);

  const setField = (name) => (event) => {
    const { value } = event.target;
    setForm((current) => ({ ...current, [name]: value }));
  };

  const save = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      const { displayName, topic, description, tags } = form;
      await educationApi('/manage/details', {
        method: 'PUT',
        body: {
          folder,
          details: { displayName, topic, description, tags: tags.split(',').map((tag) => tag.trim()).filter(Boolean) },
        },
      });
      onSaved(displayName);
    } catch (saveError) {
      setError(saveError.message);
      setSaving(false);
    }
  };

  return (
    <dialog
      ref={dialog}
      className="education-dialog"
      aria-labelledby="education-details-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!saving) onClose();
      }}
    >
      <h2 id="education-details-title">Course details</h2>
      <p>Saved as course.json in “{folder}”.</p>
      {problem && <p className="education-message error">The current file has a problem: {problem} Saving replaces it.</p>}
      {!form && !error && <p>Loading…</p>}
      <form onSubmit={save}>
        {form && (
          <>
            <label>Display name<input required maxLength="200" value={form.displayName} onChange={setField('displayName')} /></label>
            <label>Topic<input required maxLength="100" placeholder="Revit" value={form.topic} onChange={setField('topic')} /></label>
            <label>Tags, separated by commas<input placeholder="bim, beginner" value={form.tags} onChange={setField('tags')} /></label>
            <label>Description<textarea rows="4" maxLength="5000" value={form.description} onChange={setField('description')} /></label>
          </>
        )}
        {error && <p className="education-message error" role="alert">{error}</p>}
        <div className="education-actions">
          <button type="button" className="education-button" disabled={saving} onClick={onClose}>Cancel</button>
          <button type="submit" className="education-button primary" disabled={!form || saving}>{saving ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </dialog>
  );
}

function ReportNames({ title, names }) {
  return names.length > 0 && <p><strong>{title}:</strong> {names.join(', ')}</p>;
}

function UpdateReport({ sync }) {
  if (!sync) return <p className="education-message">Update has not been run yet.</p>;
  if (sync.status === 'running') return <p className="education-message" role="status">Updating… {sync.step}</p>;
  const hasChanges = sync.added.length || sync.changed.length || sync.removed.length;
  return (
    <section className="education-panel education-report" aria-label="Last update">
      <p className="education-muted">Last update: {new Date(sync.finishedAt).toLocaleString()} by {sync.startedBy}</p>
      {sync.status === 'failed' && <p className="education-message error" role="alert">Update failed. {sync.error}</p>}
      {sync.status === 'completed' && !hasChanges && <p>No changes.</p>}
      <ReportNames title="Added" names={sync.added} />
      <ReportNames title="Changed" names={sync.changed} />
      <ReportNames title="Removed" names={sync.removed} />
      {sync.problems.length > 0 && (
        <details open={sync.problems.length <= 10}>
          <summary>{sync.problems.length} {sync.problems.length === 1 ? 'thing' : 'things'} to check</summary>
          <ul>
            {sync.problems.map((problem, index) => (
              <li key={`${index}-${problem.path}`}><code>{problem.path}</code><span>{problem.message}</span></li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function EducationManage() {
  const [sync, setSync] = useState(undefined);
  const [folders, setFolders] = useState(null);
  const [editing, setEditing] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const isRunning = sync?.status === 'running';

  const load = useCallback(async () => {
    try {
      setSync(await educationApi('/sync'));
      setFolders(await educationApi('/manage/folders'));
      setError('');
    } catch (loadError) {
      setError(loadError.message);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!isRunning) return undefined;
    const timer = setInterval(async () => {
      try {
        const latest = await educationApi('/sync');
        if (latest.status === 'running') setSync(latest);
        else void load();
      } catch {
        // Keep checking; the update continues on the server.
      }
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [isRunning, load]);

  const startUpdate = async () => {
    setNotice('');
    setError('');
    try {
      const latest = await educationApi('/sync', { method: 'POST' });
      setSync(latest);
      if (latest.status !== 'running') void load();
    } catch (startError) {
      setError(startError.message);
    }
  };

  const editDetails = (folder) => {
    setNotice('');
    setEditing(folder);
  };

  const handleSaved = (name) => {
    setEditing(null);
    setNotice(`Saved “${name}”. Run Update to publish it.`);
    void load();
  };

  return (
    <main className="education">
      <Link className="education-back" to="/education">← Education</Link>
      <header className="education-header">
        <div>
          <h1>Manage courses</h1>
          <p>Upload files, fill in the details, then run Update to publish.</p>
        </div>
        <div className="education-actions">
          <Link className="education-button" to="/education/manage/log">Viewing log</Link>
          <Link className="education-button" to="/education/manage/files">Course files</Link>
          <button type="button" className="education-button primary" disabled={isRunning || sync === undefined} onClick={() => void startUpdate()}>
            {isRunning ? 'Updating…' : 'Update'}
          </button>
        </div>
      </header>

      {error && <p className="education-message error" role="alert">{error}</p>}
      {notice && <p className="education-message" role="status">{notice}</p>}
      {sync !== undefined && <UpdateReport sync={sync} />}

      <h2>Course folders</h2>
      {!folders && !error && <p className="education-message">Loading folders…</p>}
      {folders?.length === 0 && <p className="education-message">No course folders yet. Upload one in Course files.</p>}
      {folders?.length > 0 && (
        <div className="education-panel education-table-scroll">
          <table className="education-table">
            <thead><tr><th>Name</th><th>Type</th><th>Status</th><th aria-label="Actions" /></tr></thead>
            <tbody>
              {folders.map((course) => (
                <tr key={course.folder}>
                  <td><strong>{course.displayName}</strong>{course.displayName !== course.folder && <small>{course.folder}</small>}</td>
                  <td>{course.type ? `${course.type === 'book' ? 'Book' : 'Video'} (${course.itemCount})` : '—'}</td>
                  <td><span className={`education-status ${course.status}`}>{STATUS_LABELS[course.status]}</span></td>
                  <td>
                    <button type="button" className="education-button" onClick={() => editDetails(course.folder)}>
                      {course.status === 'needs_details' ? 'Add details' : 'Edit details'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && <DetailsDialog folder={editing} onClose={() => setEditing(null)} onSaved={handleSaved} />}
    </main>
  );
}

export default EducationManage;
