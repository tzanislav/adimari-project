'use strict';

const mongoose = require('mongoose');
const EducationCourse = require('../models/educationCourse');
const EducationSync = require('../models/educationSync');
const { FileStorageError } = require('./fileStorageService');
const { Mp4FormatError, inspectMp4 } = require('./mp4Inspector');
const { MAX_METADATA_BYTES, METADATA_FILE, parseCourseMetadata, parseEducationTree } = require('./educationCatalog');

const STALE_RUN_MS = 2 * 60 * 1000;
const HEARTBEAT_MS = 10 * 1000;
const INSPECT_CONCURRENCY = 5;
const HIGH_BITRATE = 8_000_000;
const WEB_VIDEO_CODECS = new Set(['avc1', 'avc3']);
const CODEC_NAMES = { hvc1: 'H.265', hev1: 'H.265', av01: 'AV1', vp09: 'VP9', mp4v: 'MPEG-4 Part 2' };

class EducationSyncRunningError extends Error {
  constructor() {
    super('An update is already running.');
    this.name = 'EducationSyncRunningError';
  }
}

const runWithConcurrency = async (items, limit, task) => {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      await task(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
};

const mediaWarnings = ({ media, size }) => {
  if (media.error) return [`May not play: ${media.error}`];
  const warnings = [];
  if (!media.videoCodec) warnings.push('May not play: no video track was found.');
  else if (!WEB_VIDEO_CODECS.has(media.videoCodec)) {
    warnings.push(`May not play in every browser: uses ${CODEC_NAMES[media.videoCodec] || media.videoCodec} instead of H.264.`);
  }
  if (media.audioCodec && media.audioCodec !== 'mp4a') {
    warnings.push(`May have no sound: uses ${media.audioCodec} audio instead of AAC.`);
  }
  if (!media.fastStart) warnings.push('Starts slowly: export it with "Web Optimized" (fast start) on.');
  const bitrate = media.durationSeconds ? (size * 8) / media.durationSeconds : 0;
  if (bitrate > HIGH_BITRATE) warnings.push(`May pause to load: needs a ${Math.ceil(bitrate / 1_000_000)} Mbps connection.`);
  return warnings;
};

const courseItems = (course) => course.sections.flatMap((section) => section.items);

// Gives scanned items the _id they had before: same path first, then a single
// missing file of exactly the same size (a rename or move).
const matchItems = (scannedItems, existing) => {
  const previous = existing ? [...courseItems(existing), ...existing.removedItems] : [];
  const unclaimed = new Map(previous.map((item) => [item.key, item]));
  const matched = new Map();
  const claim = (item, old) => {
    matched.set(item.key, old);
    unclaimed.delete(old.key);
  };

  scannedItems.forEach((item) => {
    const old = unclaimed.get(item.key);
    if (old && old.kind === item.kind) claim(item, old);
  });
  const fresh = scannedItems.filter((item) => !matched.has(item.key));
  fresh.forEach((item) => {
    const sameSize = (other) => other.kind === item.kind && other.size === item.size;
    const candidates = [...unclaimed.values()].filter(sameSize);
    if (candidates.length === 1 && fresh.filter(sameSize).length === 1) claim(item, candidates[0]);
  });
  return { matched, removed: [...unclaimed.values()] };
};

const createEducationSyncService = ({
  config,
  storage,
  CourseModel = EducationCourse,
  SyncModel = EducationSync,
} = {}) => {
  let current = null;

  const readMetadata = async (file) => {
    if (!file.size || file.size > MAX_METADATA_BYTES) throw new Error('The file is empty or too large.');
    return parseCourseMetadata(await storage.readFileRange({ key: file.key, start: 0, end: file.size - 1 }));
  };

  const inspect = async (item) => {
    try {
      return await inspectMp4({
        size: item.size,
        readRange: (start, end) => storage.readFileRange({ key: item.key, start, end }),
      });
    } catch (error) {
      if (error instanceof Mp4FormatError) return { error: error.message };
      throw error;
    }
  };

  // Phase 1 only reads. Any S3 failure rejects before the catalogue is touched.
  const buildPlan = async (report, setStep) => {
    await setStep('Reading the folder list');
    const tree = parseEducationTree(await storage.listAllObjects(), config.prefix);
    report.problems.push(...tree.problems);
    const existingCourses = await CourseModel.find();
    if (!tree.courses.length && existingCourses.some((course) => !course.hidden)) {
      throw new Error('No course folders were found, so nothing was changed. Check the storage settings.');
    }

    await setStep('Reading course details');
    const usable = [];
    const keptFolders = new Set();
    for (const course of tree.courses) {
      report.problems.push(...course.problems);
      const metadataPath = `${course.folder}/${METADATA_FILE}`;
      if (!course.type) {
        report.problems.push({ path: course.folder, message: 'Not shown: no MP4 videos or PDFs were found.' });
      } else if (!course.metadataFile) {
        keptFolders.add(course.folder);
        report.problems.push({ path: metadataPath, message: 'Missing. Use "Add details" to create it.' });
      } else {
        try {
          usable.push({ course, metadata: await readMetadata(course.metadataFile) });
        } catch (error) {
          if (error instanceof FileStorageError) throw error;
          keptFolders.add(course.folder);
          report.problems.push({ path: metadataPath, message: error.message });
        }
      }
    }

    // A course whose folder is already in the catalogue wins over a copy of it.
    const courseIdOf = ({ course, metadata }) => metadata.id || course.folder;
    const isKnown = (entry) => existingCourses.some((old) => old.courseId === courseIdOf(entry) && old.folder === entry.course.folder);
    const byId = new Map();
    [...usable].sort((left, right) => Number(isKnown(right)) - Number(isKnown(left))).forEach((entry) => {
      const id = courseIdOf(entry);
      if (!byId.has(id)) {
        byId.set(id, entry);
        return;
      }
      keptFolders.add(entry.course.folder);
      report.problems.push({
        path: `${entry.course.folder}/${METADATA_FILE}`,
        message: `Not shown: has the same "id" as "${byId.get(id).course.folder}". Use "Edit details" and save to give it a new one.`,
      });
    });

    const claimed = new Set();
    const plan = [...byId.entries()].map(([courseId, entry]) => {
      const existing = existingCourses.find((old) => old.courseId === courseId) || null;
      if (existing) claimed.add(existing);
      return { courseId, ...entry, existing };
    });
    plan.filter((entry) => !entry.existing).forEach((entry) => {
      const sameFolder = existingCourses.filter((old) => old.folder === entry.course.folder && !claimed.has(old));
      entry.existing = sameFolder.find((old) => !old.hidden) || sameFolder[0] || null;
      if (entry.existing) claimed.add(entry.existing);
    });

    const toInspect = [];
    plan.forEach((entry) => {
      entry.items = courseItems(entry.course);
      Object.assign(entry, matchItems(entry.items, entry.existing));
      entry.items.filter((item) => item.kind === 'video').forEach((item) => {
        const old = entry.matched.get(item.key);
        if (old?.media && old.eTag === item.eTag) item.media = old.media;
        else toInspect.push(item);
      });
    });
    let inspected = 0;
    await runWithConcurrency(toInspect, INSPECT_CONCURRENCY, async (item) => {
      item.media = await inspect(item);
      inspected += 1;
      await setStep(`Checking new videos: ${inspected} of ${toInspect.length}`, { throttle: true });
    });

    const missing = existingCourses.filter((old) => !old.hidden && !claimed.has(old) && !keptFolders.has(old.folder));
    return { plan, missing };
  };

  const applyPlan = async ({ plan, missing }, report) => {
    for (const { courseId, course, metadata, existing, items, matched, removed } of plan) {
      items.forEach((item) => {
        if (item.kind === 'video') {
          mediaWarnings(item).forEach((message) => report.problems.push({ path: item.key.slice(config.prefix.length), message }));
        }
      });
      const oldAssetIds = new Map((existing ? [...existing.assets, ...existing.sections.flatMap((section) => section.assets)] : [])
        .map((asset) => [asset.key, asset._id]));
      const withAssetIds = (assets) => assets.map((asset) => ({ ...asset, _id: oldAssetIds.get(asset.key) || new mongoose.Types.ObjectId() }));
      const isChanged = existing && existing.signature !== course.signature;
      if (existing && !existing.hidden && existing.type !== course.type) {
        report.problems.push({
          path: course.folder,
          message: course.type === 'book'
            ? 'Changed from a video course to a book, because it no longer has videos.'
            : 'Changed from a book to a video course, because a video was added.',
        });
      }

      const document = existing || new CourseModel();
      const wasHidden = !existing || existing.hidden;
      document.set({
        courseId,
        folder: course.folder,
        hidden: false,
        type: course.type,
        displayName: metadata.displayName,
        topic: metadata.topic,
        tags: metadata.tags,
        description: metadata.description,
        coverKey: course.coverKey,
        signature: course.signature,
        removedItems: removed.map((item) => (typeof item.toObject === 'function' ? item.toObject() : item)),
        assets: withAssetIds(course.assets),
        sections: course.sections.map((section) => ({
          folder: section.folder,
          title: section.title,
          assets: withAssetIds(section.assets),
          items: section.items.map((item) => ({
            ...item,
            media: item.media || null,
            _id: matched.get(item.key)?._id || new mongoose.Types.ObjectId(),
          })),
        })),
      });
      await document.save();
      if (wasHidden) report.added.push(metadata.displayName);
      else if (isChanged) report.changed.push(metadata.displayName);
    }

    for (const course of missing) {
      course.hidden = true;
      await course.save();
      report.removed.push(course.displayName);
    }
  };

  const run = async (sync) => {
    const report = { added: [], changed: [], removed: [], problems: [] };
    let lastSave = 0;
    let step = '';
    const setStep = async (nextStep, { throttle = false } = {}) => {
      step = nextStep;
      if (throttle && Date.now() - lastSave < 1_000) return;
      lastSave = Date.now();
      await SyncModel.updateOne({ _id: sync._id }, { $set: { step } });
    };
    const heartbeat = setInterval(() => {
      SyncModel.updateOne({ _id: sync._id }, { $set: { step } }).catch(() => {});
    }, HEARTBEAT_MS);
    heartbeat.unref?.();

    let outcome;
    try {
      const plan = await buildPlan(report, setStep);
      await setStep('Saving the catalogue');
      await applyPlan(plan, report);
      outcome = { status: 'completed' };
    } catch (error) {
      console.error('Education update failed:', error.code || error.name, error.message);
      const accessDenied = error.code === 'FILE_STORAGE_ACCESS_DENIED';
      outcome = {
        status: 'failed',
        error: accessDenied ? 'Amazon S3 denied access to the education folder. Check the AWS permissions.' : error.message,
      };
    } finally {
      clearInterval(heartbeat);
    }
    await SyncModel.updateOne({ _id: sync._id }, { $set: { ...report, ...outcome, step: '', finishedAt: new Date() } });
  };

  const failStaleRuns = () => SyncModel.updateMany(
    { status: 'running', updatedAt: { $lt: new Date(Date.now() - STALE_RUN_MS) } },
    { $set: { status: 'failed', step: '', error: 'The server stopped during this update. Run it again.', finishedAt: new Date() } },
  );

  return {
    async start({ startedBy = '' } = {}) {
      if (current) throw new EducationSyncRunningError();
      // Claimed before the first await, so two quick clicks cannot both start.
      let release;
      current = new Promise((resolve) => { release = resolve; });
      const finish = () => { current = null; release(); };
      try {
        await failStaleRuns();
        if (await SyncModel.exists({ status: 'running' })) throw new EducationSyncRunningError();
        const sync = await SyncModel.create({ startedBy });
        run(sync)
          .catch((error) => console.error('Education update could not be recorded:', error.message))
          .finally(finish);
        return sync;
      } catch (error) {
        finish();
        throw error;
      }
    },

    async latest() {
      await failStaleRuns();
      return SyncModel.findOne().sort({ createdAt: -1 }).lean();
    },

    whenIdle: () => current || Promise.resolve(),
    readMetadata,
  };
};

module.exports = { EducationSyncRunningError, createEducationSyncService, matchItems, mediaWarnings };
