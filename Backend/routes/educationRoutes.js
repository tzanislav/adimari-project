'use strict';

const { randomUUID } = require('node:crypto');
const express = require('express');
const mongoose = require('mongoose');
const { authenticate, authorizeRole } = require('../auth/authMiddleware');
const EducationCourse = require('../models/educationCourse');
const EducationLog = require('../models/educationLog');
const EducationProgress = require('../models/educationProgress');
const { FileStorageError } = require('../services/fileStorageService');
const { FileStorageValidationError, normalizeFolderPath } = require('../services/fileStorageValidation');
const { METADATA_FILE, parseEducationTree, titleFromName, validateCourseMetadata } = require('../services/educationCatalog');
const { EducationSyncRunningError } = require('../services/educationSyncService');

const SITTING_BREAK_MS = 30 * 60 * 1000;
const VIDEO_FINISHED_AT = 0.9;
const LOG_PAGE_SIZE = 100;

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const handle = (action) => async (req, res) => {
  try {
    await action(req, res);
  } catch (error) {
    if (error instanceof RequestError || error instanceof FileStorageError) {
      const accessDenied = error.code === 'FILE_STORAGE_ACCESS_DENIED';
      res.status(error.status).json({
        error: accessDenied ? 'Amazon S3 denied access to the education folder. Check the AWS permissions.' : error.message,
      });
    } else if (error instanceof FileStorageValidationError) {
      res.status(400).json({ error: error.message });
    } else if (error instanceof EducationSyncRunningError) {
      res.status(409).json({ error: error.message });
    } else {
      console.error('Education request failed:', error);
      res.status(500).json({ error: 'The request failed. Try again.' });
    }
  }
};

const requireId = (value) => {
  if (!mongoose.isObjectIdOrHexString(value)) throw new RequestError(404, 'Not found.');
  return String(value);
};

const fileNameOf = (key) => key.slice(key.lastIndexOf('/') + 1);

const createEducationRoutes = ({
  config,
  storage,
  syncService,
  authenticateMiddleware = authenticate,
  authorize = authorizeRole,
} = {}) => {
  const router = express.Router();
  const adminOnly = authorize('admin');
  const personOf = (user) => user.email || user.name || user.uid;

  const serializeCourse = async (course, progressByItem) => ({
    id: String(course._id),
    type: course.type,
    displayName: course.displayName,
    topic: course.topic,
    tags: course.tags,
    description: course.description,
    coverUrl: course.coverKey
      ? await storage.getDownloadUrl({ key: course.coverKey, fileName: fileNameOf(course.coverKey), disposition: 'inline' })
      : null,
    assets: course.assets.map(({ _id, name, size }) => ({ id: String(_id), name, size })),
    sections: course.sections.map((section) => ({
      title: section.title,
      assets: section.assets.map(({ _id, name, size }) => ({ id: String(_id), name, size })),
      items: section.items.map((item) => {
        const progress = progressByItem.get(String(item._id));
        return {
          id: String(item._id),
          title: item.title,
          kind: item.kind,
          durationSeconds: item.media?.durationSeconds || null,
          position: progress?.position || 0,
          total: progress?.total || 0,
          finished: Boolean(progress?.finishedAt),
          lastOpenedAt: progress?.updatedAt || null,
        };
      }),
    })),
  });

  const loadProgress = async (uid, courses) => {
    const itemIds = courses.flatMap((course) => course.sections.flatMap((section) => section.items.map((item) => item._id)));
    const progress = await EducationProgress.find({ uid, itemId: { $in: itemIds } }).lean();
    return new Map(progress.map((entry) => [String(entry.itemId), entry]));
  };

  const findItem = async (value) => {
    const id = requireId(value);
    const course = await EducationCourse.findOne({ hidden: false, 'sections.items._id': id }).lean();
    const item = course?.sections.flatMap((section) => section.items).find((entry) => String(entry._id) === id);
    if (!item) throw new RequestError(404, 'This item is no longer available.');
    return { course, item };
  };

  const logBase = (req, course, item, kind) => {
    const now = new Date();
    return {
      uid: req.user.uid,
      person: personOf(req.user),
      course: course._id,
      courseTitle: course.displayName,
      itemId: item._id,
      itemTitle: item.title || item.name,
      kind,
      startedAt: now,
      lastAt: now,
    };
  };

  router.use(authenticateMiddleware, authorize(['admin', 'moderator']));
  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get('/courses', handle(async (req, res) => {
    const courses = await EducationCourse.find({ hidden: false })
      .collation({ locale: 'en', numericOrdering: true })
      .sort({ displayName: 1 })
      .lean();
    const progress = await loadProgress(req.user.uid, courses);
    res.json(await Promise.all(courses.map((course) => serializeCourse(course, progress))));
  }));

  router.get('/courses/:id', handle(async (req, res) => {
    const course = await EducationCourse.findOne({ _id: requireId(req.params.id), hidden: false }).lean();
    if (!course) throw new RequestError(404, 'This course is no longer available.');
    res.json(await serializeCourse(course, await loadProgress(req.user.uid, [course])));
  }));

  router.get('/items/:id/open', handle(async (req, res) => {
    const { item } = await findItem(req.params.id);
    const object = await storage.headFile({ key: item.key });
    const url = await storage.getDownloadUrl({
      key: item.key,
      fileName: fileNameOf(item.key),
      disposition: 'inline',
      contentType: item.kind === 'video' ? 'video/mp4' : 'application/pdf',
    });
    res.json({ url, size: object.ContentLength });
  }));

  // Saves where the user is. `finished` is sent only when the user marks the
  // item themselves; otherwise the server decides.
  router.put('/items/:id/progress', handle(async (req, res) => {
    const { course, item } = await findItem(req.params.id);
    const filter = { uid: req.user.uid, itemId: item._id };
    const now = new Date();

    if (req.body?.finished !== undefined) {
      if (typeof req.body.finished !== 'boolean') throw new RequestError(400, 'Finished must be true or false.');
      const { finished } = req.body;
      await EducationProgress.updateOne(
        filter,
        { $set: finished ? { finishedAt: now } : { finishedAt: null, position: 0 } },
        { upsert: true },
      );
      await EducationLog.create({
        ...logBase(req, course, item, item.kind),
        action: finished ? 'marked_finished' : 'marked_unfinished',
        finished,
      });
      return res.json({ finished });
    }

    const total = Number(req.body?.total);
    const position = Number(req.body?.position);
    if (!Number.isFinite(total) || !Number.isFinite(position) || total <= 0 || position < 0) {
      throw new RequestError(400, 'Position and total must be numbers.');
    }
    const reached = Math.min(position, total);
    const isAtEnd = item.kind === 'video' ? reached / total >= VIDEO_FINISHED_AT : reached >= total;

    const progress = await EducationProgress.findOneAndUpdate(
      filter,
      { $set: { position: reached, total } },
      { upsert: true, new: true },
    );
    if (isAtEnd && !progress.finishedAt) {
      progress.finishedAt = now;
      await progress.save();
    }

    const sitting = await EducationLog.findOneAndUpdate(
      { uid: req.user.uid, itemId: item._id, action: 'view', lastAt: { $gt: new Date(now - SITTING_BREAK_MS) } },
      { $set: { lastAt: now, position: reached, total, ...(isAtEnd ? { finished: true } : {}) } },
      { sort: { lastAt: -1 } },
    );
    if (!sitting) {
      await EducationLog.create({
        ...logBase(req, course, item, item.kind), action: 'view', position: reached, total, finished: isAtEnd,
      });
    }
    return res.json({ finished: Boolean(progress.finishedAt) });
  }));

  router.get('/assets/:id/download', handle(async (req, res) => {
    const id = requireId(req.params.id);
    const course = await EducationCourse.findOne({
      hidden: false,
      $or: [{ 'assets._id': id }, { 'sections.assets._id': id }],
    }).lean();
    const asset = course && [...course.assets, ...course.sections.flatMap((section) => section.assets)]
      .find((entry) => String(entry._id) === id);
    if (!asset) throw new RequestError(404, 'This file is no longer available.');
    await storage.headFile({ key: asset.key });
    const url = await storage.getDownloadUrl({ key: asset.key, fileName: fileNameOf(asset.key) });
    await EducationLog.create({ ...logBase(req, course, asset, 'asset'), action: 'download' });
    res.json({ url });
  }));

  // Everything below is for admins.
  router.get('/sync', adminOnly, handle(async (req, res) => {
    res.json(await syncService.latest());
  }));

  router.post('/sync', adminOnly, handle(async (req, res) => {
    await syncService.start({ startedBy: personOf(req.user) });
    res.status(202).json(await syncService.latest());
  }));

  // The course folders as they are in S3 right now, compared with the catalogue.
  router.get('/manage/folders', adminOnly, handle(async (req, res) => {
    const [objects, catalogue] = await Promise.all([
      storage.listAllObjects(),
      EducationCourse.find({ hidden: false }).select('folder displayName signature').lean(),
    ]);
    const published = new Map(catalogue.map((course) => [course.folder, course]));
    res.json(parseEducationTree(objects, config.prefix).courses.map((course) => {
      const entry = published.get(course.folder);
      let status = 'new';
      if (!course.type) status = 'empty';
      else if (!course.metadataFile) status = 'needs_details';
      else if (entry) status = entry.signature === course.signature ? 'published' : 'changed';
      return {
        folder: course.folder,
        displayName: entry?.displayName || titleFromName(course.folder),
        type: course.type,
        itemCount: course.sections.reduce((count, section) => count + section.items.length, 0),
        status,
      };
    }));
  }));

  const readCurrentMetadata = async (folder) => {
    const key = `${config.prefix}${folder}/${METADATA_FILE}`;
    try {
      const { ContentLength } = await storage.headFile({ key });
      return { exists: true, metadata: await syncService.readMetadata({ key, size: ContentLength }) };
    } catch (error) {
      if (error.code === 'FILE_NOT_FOUND') return { exists: false, metadata: null };
      if (error instanceof FileStorageError) throw error;
      return { exists: true, metadata: null, problem: error.message };
    }
  };

  const requireCourseFolder = (value) => {
    const folder = normalizeFolderPath(value);
    if (!folder || folder.includes('/')) throw new RequestError(400, 'Choose a course folder.');
    return folder;
  };

  router.get('/manage/details', adminOnly, handle(async (req, res) => {
    const folder = requireCourseFolder(req.query.folder);
    const { metadata, problem } = await readCurrentMetadata(folder);
    res.json({
      problem: problem || '',
      details: metadata || { displayName: titleFromName(folder), topic: '', tags: [], description: '' },
    });
  }));

  // Creates or replaces course.json. The id is managed here: it keeps progress
  // attached when the folder is renamed, so it must exist and be unique.
  router.put('/manage/details', adminOnly, handle(async (req, res) => {
    const folder = requireCourseFolder(req.body?.folder);
    let details;
    try {
      details = validateCourseMetadata({ ...req.body?.details, id: undefined });
    } catch (error) {
      throw new RequestError(400, error.message);
    }
    const folderExists = (await storage.listFolder({ folder, maxKeys: 1 }));
    if (!folderExists.files.length && !folderExists.folders.length) throw new RequestError(404, 'This folder no longer exists.');

    let id = (await readCurrentMetadata(folder)).metadata?.id || '';
    if (id) {
      const owner = await EducationCourse.findOne({ courseId: id, folder: { $ne: folder }, hidden: false }).lean();
      // A copied folder carries the original's id. A renamed one leaves nothing behind.
      if (owner && (await readCurrentMetadata(owner.folder)).metadata?.id === id) id = '';
    }
    const { displayName, topic, tags, description } = details;
    await storage.putTextFile({
      key: `${config.prefix}${folder}/${METADATA_FILE}`,
      text: `${JSON.stringify({ displayName, topic, tags, description, id: id || randomUUID() }, null, 2)}\n`,
      contentType: 'application/json',
    });
    res.status(204).end();
  }));

  router.get('/log', adminOnly, handle(async (req, res) => {
    const filter = {};
    if (req.query.person) filter.person = String(req.query.person);
    if (req.query.course) filter.course = requireId(req.query.course);
    for (const [name, operator] of [['from', '$gte'], ['to', '$lt']]) {
      if (req.query[name]) {
        const date = new Date(String(req.query[name]));
        if (Number.isNaN(date.getTime())) throw new RequestError(400, 'The date is invalid.');
        filter.lastAt = { ...filter.lastAt, [operator]: date };
      }
    }
    const page = Math.max(0, Math.min(10_000, Number.parseInt(req.query.page, 10) || 0));
    const [entries, people, courses] = await Promise.all([
      EducationLog.find(filter).sort({ lastAt: -1, _id: -1 }).skip(page * LOG_PAGE_SIZE).limit(LOG_PAGE_SIZE + 1).lean(),
      EducationLog.distinct('person'),
      EducationLog.aggregate([
        { $sort: { lastAt: 1 } },
        { $group: { _id: '$course', title: { $last: '$courseTitle' } } },
        { $sort: { title: 1 } },
      ]),
    ]);
    res.json({
      hasMore: entries.length > LOG_PAGE_SIZE,
      entries: entries.slice(0, LOG_PAGE_SIZE).map(({ _id, uid, __v, course, itemId, ...entry }) => ({ id: String(_id), ...entry })),
      people: people.sort(),
      courses: courses.map(({ _id, title }) => ({ id: String(_id), title })),
    });
  }));

  return router;
};

module.exports = { createEducationRoutes };
