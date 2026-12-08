/* eslint-disable react/prop-types */
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { continueItem, courseItems, courseLastOpenedAt, courseProgress, educationApi } from '../utils/education';
import '../CSS/Education.css';

const lower = (value) => value.toLocaleLowerCase();
const uniqueSorted = (values) => [...new Map(values.filter(Boolean).map((value) => [lower(value), value])).values()]
  .sort((left, right) => left.localeCompare(right));

function CourseCard({ course, matches }) {
  const { total, finished } = courseProgress(course);
  const isBook = course.type === 'book';
  return (
    <article className="education-card">
      <Link to={`/education/courses/${course.id}`} className="education-card-main">
        <div className="education-cover">
          {course.coverUrl
            ? <img src={course.coverUrl} alt="" loading="lazy" />
            : <span aria-hidden="true">{course.displayName.slice(0, 1)}</span>}
          <span className="education-badge">{isBook ? 'Book' : 'Video'}</span>
        </div>
        <div className="education-card-text">
          <h3>{course.displayName}</h3>
          <p>{course.topic}</p>
          <progress value={finished} max={total} aria-hidden="true" />
          <small>{finished} of {total} {isBook ? 'read' : 'watched'}</small>
        </div>
      </Link>
      {matches.length > 0 && (
        <ul className="education-matches">
          {matches.slice(0, 4).map((item) => (
            <li key={item.id}><Link to={`/education/courses/${course.id}?item=${item.id}`}>{item.title}</Link></li>
          ))}
          {matches.length > 4 && <li>and {matches.length - 4} more</li>}
        </ul>
      )}
    </article>
  );
}

function Education() {
  const { role } = useAuth();
  const [courses, setCourses] = useState(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [type, setType] = useState('');
  const [topic, setTopic] = useState('');
  const [tag, setTag] = useState('');

  useEffect(() => {
    let cancelled = false;
    educationApi('/courses')
      .then((result) => { if (!cancelled) setCourses(result); })
      .catch((loadError) => { if (!cancelled) setError(loadError.message); });
    return () => { cancelled = true; };
  }, []);

  const topics = useMemo(() => uniqueSorted((courses || []).map((course) => course.topic)), [courses]);
  const tags = useMemo(() => uniqueSorted((courses || []).flatMap((course) => course.tags)), [courses]);
  const isFiltering = Boolean(query.trim() || type || topic || tag);

  const results = useMemo(() => {
    const words = lower(query).split(/\s+/).filter(Boolean);
    const hasAllWords = (text) => words.every((word) => lower(text).includes(word));
    return (courses || [])
      .filter((course) => (!type || course.type === type)
        && (!topic || lower(course.topic) === lower(topic))
        && (!tag || course.tags.some((value) => lower(value) === lower(tag))))
      .filter((course) => hasAllWords([
        course.displayName,
        course.topic,
        course.description,
        ...course.tags,
        ...course.sections.map((section) => section.title),
        ...courseItems(course).map((item) => item.title),
        ...[course, ...course.sections].flatMap((entry) => entry.assets.map((asset) => asset.name)),
      ].join('\n')))
      .map((course) => ({
        course,
        matches: words.length ? courseItems(course).filter((item) => hasAllWords(item.title)) : [],
      }));
  }, [courses, query, tag, topic, type]);

  const inProgress = useMemo(() => (courses || [])
    .filter((course) => courseLastOpenedAt(course) && courseProgress(course).finished < courseProgress(course).total)
    .sort((left, right) => new Date(courseLastOpenedAt(right)) - new Date(courseLastOpenedAt(left)))
    .slice(0, 3), [courses]);

  const clearFilters = () => {
    setQuery('');
    setType('');
    setTopic('');
    setTag('');
  };

  return (
    <main className="education">
      <header className="education-header">
        <div>
          <h1>Education</h1>
          <p>Courses and books for the team.</p>
        </div>
        {role === 'admin' && <Link className="education-button" to="/education/manage">Manage</Link>}
      </header>

      {error && <p className="education-message error" role="alert">{error}</p>}
      {!courses && !error && <p className="education-message">Loading courses…</p>}
      {courses?.length === 0 && (
        <p className="education-message">
          There are no courses yet.{role === 'admin' && ' Open Manage to upload the first one.'}
        </p>
      )}

      {courses?.length > 0 && (
        <>
          {inProgress.length > 0 && !isFiltering && (
            <section aria-labelledby="education-continue">
              <h2 id="education-continue">Continue</h2>
              <div className="education-continue">
                {inProgress.map((course) => {
                  const item = continueItem(course);
                  return (
                    <Link key={course.id} to={`/education/courses/${course.id}?item=${item.id}`}>
                      <strong>{item.title}</strong>
                      <span>{course.displayName}</span>
                    </Link>
                  );
                })}
              </div>
            </section>
          )}

          <section aria-labelledby="education-all">
            <h2 id="education-all">{isFiltering ? `${results.length} found` : 'All courses and books'}</h2>
            <div className="education-filters" role="search">
              <input type="search" aria-label="Search" placeholder="Search courses, lessons, books and materials" value={query} onChange={(event) => setQuery(event.target.value)} />
              <select aria-label="Type" value={type} onChange={(event) => setType(event.target.value)}>
                <option value="">Videos and books</option>
                <option value="video">Videos</option>
                <option value="book">Books</option>
              </select>
              <select aria-label="Topic" value={topic} onChange={(event) => setTopic(event.target.value)}>
                <option value="">All topics</option>
                {topics.map((value) => <option key={value}>{value}</option>)}
              </select>
              {tags.length > 0 && (
                <select aria-label="Tag" value={tag} onChange={(event) => setTag(event.target.value)}>
                  <option value="">All tags</option>
                  {tags.map((value) => <option key={value}>{value}</option>)}
                </select>
              )}
              {isFiltering && <button type="button" className="education-button" onClick={clearFilters}>Clear</button>}
            </div>
            {results.length === 0 && <p className="education-message">Nothing matches your search.</p>}
            <div className="education-grid">
              {results.map(({ course, matches }) => <CourseCard key={course.id} course={course} matches={matches} />)}
            </div>
          </section>
        </>
      )}
      <p className="education-note">Admins can see what you watch, read and download here.</p>
    </main>
  );
}

export default Education;
