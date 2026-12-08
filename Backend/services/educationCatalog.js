'use strict';

const { createHash } = require('node:crypto');

const METADATA_FILE = 'course.json';
const MAX_METADATA_BYTES = 64 * 1024;
const VIDEO_EXTENSION = 'mp4';
const UNSUPPORTED_VIDEO_EXTENSIONS = new Set(['mov', 'mkv', 'avi', 'wmv', 'webm', 'm4v', 'mpg', 'mpeg', 'flv', 'ts']);
const IGNORED_EXTENSIONS = new Set(['srt', 'vtt']);
const IGNORED_FILES = new Set(['.keep', '.ds_store', 'thumbs.db', 'desktop.ini']);
const COVER_FILE = /^cover\.(jpe?g|png|webp)$/i;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const naturalCompare = (left, right) => collator.compare(left, right);

const extensionOf = (name) => (name.includes('.') ? name.split('.').pop().toLowerCase() : '');

const LEADING_NUMBER = new RegExp([
  '^\\d{1,3}(?:\\.\\d{1,3})*(?!\\.?\\d)\\s*[-–—._)]+\\s*(?=\\S)', // number, then punctuation
  '^(?:\\d{2,3}|\\d{1,3}(?:\\.\\d{1,3})+)\\s+(?=[^\\s\\-–—._)])', // longer number, then a space
].join('|'));

// "02 - Walls", "2. Walls", "3.1 Walls" and "002 Walls" all become "Walls".
// "2019 Update", "3D Modelling" and "3 Ways to Work" are left alone.
const titleFromName = (name, { isFile = false } = {}) => {
  const base = (isFile ? name.replace(/\.[^.]+$/, '') : name).trim();
  const title = base
    .replace(LEADING_NUMBER, '')
    .trim();
  return title || base || name;
};

const validateCourseMetadata = (input) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('The file must contain a JSON object.');
  }
  const text = (field, { required = false, max }) => {
    const value = input[field];
    if (value !== undefined && value !== null && typeof value !== 'string') throw new Error(`"${field}" must be text.`);
    const trimmed = (value || '').trim();
    if (required && !trimmed) throw new Error(`"${field}" is required.`);
    if (trimmed.length > max) throw new Error(`"${field}" must be at most ${max} characters.`);
    return trimmed;
  };
  const tags = input.tags ?? [];
  if (!Array.isArray(tags) || tags.some((tag) => typeof tag !== 'string')) {
    throw new Error('"tags" must be a list of words.');
  }
  const cleanTags = [...new Map(tags.map((tag) => tag.trim()).filter(Boolean).map((tag) => [tag.toLowerCase(), tag])).values()];
  if (cleanTags.length > 50 || cleanTags.some((tag) => tag.length > 60)) {
    throw new Error('Use at most 50 tags of up to 60 characters each.');
  }
  return {
    id: text('id', { max: 200 }),
    displayName: text('displayName', { required: true, max: 200 }),
    topic: text('topic', { required: true, max: 100 }),
    tags: cleanTags,
    description: text('description', { max: 5000 }),
  };
};

const parseCourseMetadata = (buffer) => {
  let parsed;
  try {
    parsed = JSON.parse(buffer.toString('utf8').replace(/^﻿/, ''));
  } catch {
    throw new Error('The file is not valid JSON.');
  }
  return validateCourseMetadata(parsed);
};

const buildCourse = (folder, files) => {
  const problems = [];
  const course = { folder, type: null, metadataFile: null, coverKey: null, sections: [], assets: [], problems };
  const sections = new Map();
  const sectionFor = (name) => {
    if (!sections.has(name)) {
      sections.set(name, { folder: name, title: name ? titleFromName(name) : '', videos: [], pdfs: [], assets: [] });
    }
    return sections.get(name);
  };

  // Only files inside an Assets folder are offered as downloads.
  const reportLooseFile = (folders, name) => problems.push({
    path: [folder, ...folders, name].join('/'),
    message: 'Not shown: move it into an Assets folder to offer it as a download.',
  });

  for (const file of files) {
    const segments = file.path.split('/');
    const name = segments.at(-1);
    const folders = segments.slice(0, -1);
    const extension = extensionOf(name);
    const assetsIndex = folders.slice(0, 2).findIndex((part) => part.toLowerCase() === 'assets');
    if (IGNORED_FILES.has(name.toLowerCase())) continue;

    if (assetsIndex !== -1) {
      const asset = { key: file.key, size: file.size, name: segments.slice(assetsIndex + 1).join('/') };
      if (assetsIndex === 0) course.assets.push(asset);
      else sectionFor(folders[0]).assets.push(asset);
    } else if (!folders.length && name.toLowerCase() === METADATA_FILE) {
      course.metadataFile = file;
    } else if (!folders.length && COVER_FILE.test(name)) {
      course.coverKey = course.coverKey || file.key;
    } else if (folders.length > 1) {
      problems.push({ path: `${folder}/${file.path}`, message: 'Not shown: chapters cannot contain folders other than Assets.' });
    } else if (UNSUPPORTED_VIDEO_EXTENSIONS.has(extension)) {
      problems.push({ path: `${folder}/${file.path}`, message: 'Not shown: convert this video to MP4.' });
    } else if (extension === VIDEO_EXTENSION || extension === 'pdf') {
      const section = sectionFor(folders[0] || '');
      const entry = { key: file.key, size: file.size, eTag: file.eTag, name };
      if (extension === VIDEO_EXTENSION) section.videos.push(entry);
      else section.pdfs.push(entry);
    } else if (!IGNORED_EXTENSIONS.has(extension)) {
      reportLooseFile(folders, name);
    }
  }

  const all = [...sections.values()];
  if (all.some((section) => section.videos.length)) course.type = 'video';
  else if (all.some((section) => section.pdfs.length)) course.type = 'book';

  for (const section of all.sort((left, right) => naturalCompare(left.folder, right.folder))) {
    const items = (course.type === 'book' ? section.pdfs : section.videos)
      .sort((left, right) => naturalCompare(left.name, right.name))
      .map(({ name, ...item }) => ({ ...item, kind: course.type, title: titleFromName(name, { isFile: true }) }));
    const assets = section.assets.sort((left, right) => naturalCompare(left.name, right.name));
    if (course.type === 'video') section.pdfs.forEach(({ name }) => reportLooseFile(section.folder ? [section.folder] : [], name));

    if (items.length) course.sections.push({ folder: section.folder, title: section.title, items, assets });
    // The Assets of a chapter without lessons still belong to the course.
    else course.assets.push(...assets.map((asset) => ({ ...asset, name: `${section.folder}/${asset.name}` })));
  }
  course.assets.sort((left, right) => naturalCompare(left.name, right.name));
  course.signature = createHash('sha256')
    .update(JSON.stringify(files.map(({ path, size, eTag }) => [path, size, eTag]).sort()))
    .digest('hex');
  return course;
};

// Turns a flat S3 listing into courses. Pure: no S3 or database access.
const parseEducationTree = (objects, prefix) => {
  const folders = new Map();
  const problems = [];
  for (const object of objects) {
    const relative = object.key.slice(prefix.length);
    const separator = relative.indexOf('/');
    if (separator === -1) {
      if (relative && !IGNORED_FILES.has(relative.toLowerCase())) {
        problems.push({ path: relative, message: 'Not shown: files must be inside a course folder.' });
      }
      continue;
    }
    const folder = relative.slice(0, separator);
    const path = relative.slice(separator + 1);
    if (!folders.has(folder)) folders.set(folder, []);
    // Some S3 tools create empty "folder/" objects.
    if (path && !path.endsWith('/')) folders.get(folder).push({ ...object, path });
  }
  return {
    courses: [...folders.entries()]
      .sort(([left], [right]) => naturalCompare(left, right))
      .map(([folder, files]) => buildCourse(folder, files)),
    problems,
  };
};

module.exports = {
  MAX_METADATA_BYTES,
  METADATA_FILE,
  parseCourseMetadata,
  parseEducationTree,
  titleFromName,
  validateCourseMetadata,
};
