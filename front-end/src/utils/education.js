import { fetchWithAuth } from './authHeaders';

const baseUrl = `${import.meta.env.VITE_SERVER_URL || ''}/api/education`;

export async function educationApi(path, { method = 'GET', body, keepalive } = {}) {
  const response = await fetchWithAuth(`${baseUrl}${path}`, {
    method,
    keepalive,
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(data?.error || data?.message || `The request failed (${response.status}).`);
  }
  return response.status === 204 ? null : response.json();
}

export const courseItems = (course) => course.sections.flatMap((section) => section.items);

export const courseProgress = (course) => {
  const items = courseItems(course);
  return { total: items.length, finished: items.filter((item) => item.finished).length };
};

const lastOpened = (items) => items
  .filter((item) => item.lastOpenedAt)
  .sort((left, right) => new Date(right.lastOpenedAt) - new Date(left.lastOpenedAt))[0];

export const courseLastOpenedAt = (course) => lastOpened(courseItems(course))?.lastOpenedAt || null;

// Where "Continue" goes: the last opened item, or the next unfinished one.
export const continueItem = (course) => {
  const items = courseItems(course);
  const last = lastOpened(items);
  if (!last) return items[0];
  if (!last.finished) return last;
  return items.slice(items.indexOf(last) + 1).find((item) => !item.finished)
    || items.find((item) => !item.finished)
    || items[0];
};

export const formatDuration = (seconds) => {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const rounded = Math.round(seconds);
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const rest = String(rounded % 60).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
};

export const formatSize = (bytes) => {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
};
