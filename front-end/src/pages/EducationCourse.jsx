import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import Materials from '../components/education/Materials';
import VideoPlayer from '../components/education/VideoPlayer';
import { continueItem, courseItems, courseProgress, educationApi, formatDuration } from '../utils/education';
import '../CSS/Education.css';

// PDF.js is large, so it only loads when a book is opened.
const BookReader = lazy(() => import('../components/education/BookReader'));

const itemDetail = (item) => {
  if (item.kind === 'video') return formatDuration(item.durationSeconds);
  return item.total ? `Page ${Math.max(1, item.position)} of ${item.total}` : '';
};

function EducationCourse() {
  const { id } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const [course, setCourse] = useState(null);
  const [startItemId, setStartItemId] = useState(null);
  const [endedItemId, setEndedItemId] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let cancelled = false;
    setCourse(null);
    setError('');
    educationApi(`/courses/${id}`)
      .then((result) => {
        if (cancelled) return;
        setStartItemId(continueItem(result).id);
        setCourse(result);
      })
      .catch((loadError) => { if (!cancelled) setError(loadError.message); });
    return () => { cancelled = true; };
  }, [id]);

  const updateItem = useCallback((itemId, changes) => {
    setCourse((current) => current && ({
      ...current,
      sections: current.sections.map((section) => ({
        ...section,
        items: section.items.map((item) => (item.id === itemId ? { ...item, ...changes } : item)),
      })),
    }));
  }, []);

  if (!course) {
    return (
      <main className="education">
        <Link className="education-back" to="/education">← Education</Link>
        {error
          ? <p className="education-message error" role="alert">{error}</p>
          : <p className="education-message">Loading…</p>}
      </main>
    );
  }

  const items = courseItems(course);
  const selected = items.find((item) => item.id === searchParams.get('item'))
    || items.find((item) => item.id === startItemId)
    || items[0];
  const selectedSection = course.sections.find((section) => section.items.includes(selected));
  const nextItem = items[items.indexOf(selected) + 1];
  const isBook = course.type === 'book';
  const doneLabel = isBook ? 'read' : 'watched';
  const { total, finished } = courseProgress(course);

  const openItem = (itemId) => {
    setNotice('');
    setEndedItemId(null);
    setSearchParams({ item: itemId });
  };

  const toggleFinished = async () => {
    setNotice('');
    try {
      const result = await educationApi(`/items/${selected.id}/progress`, { method: 'PUT', body: { finished: !selected.finished } });
      updateItem(selected.id, { finished: result.finished });
    } catch (saveError) {
      setNotice(saveError.message);
    }
  };

  const download = async (asset) => {
    setNotice('');
    try {
      const { url } = await educationApi(`/assets/${asset.id}/download`);
      window.location.assign(url);
    } catch (downloadError) {
      setNotice(downloadError.message);
    }
  };

  return (
    <main className="education">
      <Link className="education-back" to="/education">← Education</Link>
      <header className="education-header">
        <div>
          <h1>{course.displayName}</h1>
          <p>{[course.topic, ...course.tags].filter(Boolean).join(' · ')}</p>
        </div>
      </header>

      <div className="education-layout">
        <section aria-label={selected.title}>
          {isBook ? (
            <Suspense fallback={<div className="education-reader"><p className="education-reader-message">Opening book…</p></div>}>
              <BookReader key={selected.id} item={selected} onSaved={updateItem} />
            </Suspense>
          ) : (
            <VideoPlayer key={selected.id} item={selected} onSaved={updateItem} onEnded={() => setEndedItemId(selected.id)} />
          )}
          <div className="education-item-bar">
            <div>
              <h2>{selected.title}</h2>
              {selectedSection?.title && <p>{selectedSection.title}</p>}
            </div>
            <div className="education-actions">
              <button type="button" className="education-button" onClick={() => void toggleFinished()}>
                {selected.finished ? `Mark as not ${doneLabel}` : `Mark as ${doneLabel}`}
              </button>
              {nextItem && (
                <button type="button" className={`education-button${endedItemId === selected.id ? ' primary' : ''}`} onClick={() => openItem(nextItem.id)}>
                  Next: {nextItem.title}
                </button>
              )}
            </div>
          </div>
          {notice && <p className="education-message error" role="alert">{notice}</p>}
          {course.description && <p className="education-description">{course.description}</p>}
          {selectedSection && (
            <Materials key={selectedSection.title} title={`Materials for ${selectedSection.title}`} assets={selectedSection.assets} onDownload={(asset) => void download(asset)} />
          )}
          <Materials title={isBook ? 'Additional materials' : 'Course materials'} assets={course.assets} onDownload={(asset) => void download(asset)} />
        </section>

        <nav className="education-contents" aria-label={isBook ? 'Books' : 'Lessons'}>
          <div className="education-contents-progress">
            <progress value={finished} max={total} aria-hidden="true" />
            <span>{finished} of {total} {doneLabel}</span>
          </div>
          {course.sections.map((section) => (
            <div key={section.items[0].id}>
              {section.title && <h3>{section.title}</h3>}
              <ol>
                {section.items.map((item) => (
                  <li key={item.id}>
                    <button type="button" aria-current={item === selected ? 'true' : undefined} onClick={() => openItem(item.id)}>
                      <span className={`education-check${item.finished ? ' done' : ''}`} role="img" aria-label={item.finished ? `Already ${doneLabel}` : `Not ${doneLabel}`}>
                        {item.finished ? '✓' : ''}
                      </span>
                      <span>{item.title}</span>
                      <small>{itemDetail(item)}</small>
                    </button>
                  </li>
                ))}
              </ol>
            </div>
          ))}
        </nav>
      </div>
    </main>
  );
}

export default EducationCourse;
