'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');

const { createEducationConfig, getBucketOrigin } = require('../config/educationConfig');
const { createFileRoutes } = require('../routes/fileRoutes');
const { createEducationRoutes } = require('../routes/educationRoutes');
const { parseCourseMetadata, parseEducationTree, titleFromName, validateCourseMetadata } = require('../services/educationCatalog');
const { matchItems, mediaWarnings } = require('../services/educationSyncService');
const { Mp4FormatError, inspectMp4 } = require('../services/mp4Inspector');

const tree = (...paths) => parseEducationTree(
  paths.map((path, index) => ({ key: `education/${path}`, size: index + 1, eTag: `"${index}"` })),
  'education/',
);

const box = (type, ...content) => {
  const body = Buffer.concat(content);
  const header = Buffer.alloc(8);
  header.writeUInt32BE(body.length + 8, 0);
  header.write(type, 4, 'latin1');
  return Buffer.concat([header, body]);
};
const track = (handler, codec) => box('trak', box('mdia',
  box('hdlr', Buffer.alloc(8), Buffer.from(handler), Buffer.alloc(12)),
  box('minf', box('stbl', box('stsd', Buffer.from([0, 0, 0, 0, 0, 0, 0, 1]), box(codec, Buffer.alloc(16)))))));
const movie = (videoCodec, seconds) => {
  const mvhd = Buffer.alloc(100);
  mvhd.writeUInt32BE(1000, 12);
  mvhd.writeUInt32BE(seconds * 1000, 16);
  return box('moov', box('mvhd', mvhd), track('soun', 'mp4a'), track('vide', videoCodec));
};
const inspect = (file) => inspectMp4({ size: file.length, readRange: async (start, end) => file.subarray(start, end + 1) });

const withServer = async (path, router, run) => {
  const app = express();
  app.use(express.json());
  app.use(path, router);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, () => resolve(listening));
  });
  try {
    await run(`http://127.0.0.1:${server.address().port}${path}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
};

test('titles drop ordering numbers but keep numbers that belong to the name', () => {
  const titles = {
    '02 - Walls': 'Walls', '2. Walls': 'Walls', '3.1 Walls': 'Walls', '002 Walls': 'Walls', '10 Walls': 'Walls',
    '2019 Update': '2019 Update', '3D Modelling': '3D Modelling', '2.5D Drawing': '2.5D Drawing', '3 Ways to Work': '3 Ways to Work', '07': '07',
  };
  Object.entries(titles).forEach(([name, title]) => assert.equal(titleFromName(name), title));
  assert.equal(titleFromName('01 - Version 2.1.mp4', { isFile: true }), 'Version 2.1');
});

test('a video course keeps chapters in number order and only offers downloads from Assets', () => {
  const { courses: [course], problems } = tree(
    'Revit/course.json', 'Revit/cover.JPG', 'Revit/Exercises.zip', 'Revit/Guide.pdf', 'Revit/assets/Deep/Handbook.pdf',
    'Revit/10 - Roofs/1.mp4', 'Revit/2 - Walls/10 - B.mp4', 'Revit/2 - Walls/9 - A.mp4', 'Revit/2 - Walls/9 - A.srt',
    'Revit/2 - Walls/Assets/Wall.rvt', 'Revit/2 - Walls/.keep', 'Revit/2 - Walls/old.mov', 'Revit/2 - Walls/Sub/lost.mp4', 'stray.mp4',
  );
  assert.equal(course.type, 'video');
  assert.deepEqual(course.sections.map((section) => [section.title, section.items.map((item) => item.title)]), [['Walls', ['A', 'B']], ['Roofs', ['1']]]);
  assert.deepEqual(course.sections[0].assets.map((asset) => asset.name), ['Wall.rvt']);
  assert.deepEqual(course.assets.map((asset) => asset.name), ['Deep/Handbook.pdf']);
  assert.equal(course.coverKey, 'education/Revit/cover.JPG');
  assert.deepEqual(course.problems.map((problem) => problem.path), [
    'Revit/Exercises.zip', 'Revit/2 - Walls/old.mov', 'Revit/2 - Walls/Sub/lost.mp4', 'Revit/Guide.pdf',
  ]);
  assert.deepEqual(problems.map((problem) => problem.path), ['stray.mp4']);
});

test('a course is a book only when no video exists anywhere outside Assets', () => {
  assert.equal(tree('A/Book.pdf', 'A/Assets/clip.mp4').courses[0].type, 'book');
  assert.equal(tree('A/Book.pdf', 'A/Chapter/clip.mp4').courses[0].type, 'video');
  assert.equal(tree('A/notes.txt').courses[0].type, null);
});

test('course.json is validated and accepts a byte-order mark', () => {
  const metadata = parseCourseMetadata(Buffer.from('﻿{"displayName":" Revit ","topic":"BIM","tags":["a","A",""]}'));
  assert.equal(metadata.displayName, 'Revit');
  assert.equal(metadata.tags.length, 1);
  assert.throws(() => parseCourseMetadata(Buffer.from('{ nope')), /not valid JSON/);
  assert.throws(() => validateCourseMetadata({ displayName: 'Revit' }), /"topic" is required/);
  assert.throws(() => validateCourseMetadata({ displayName: 'Revit', topic: 'BIM', tags: 'a' }), /"tags"/);
});

test('the MP4 check reads duration, codecs and fast start', async () => {
  const good = await inspect(Buffer.concat([box('ftyp', Buffer.alloc(8)), movie('avc1', 60), box('mdat', Buffer.alloc(200_000))]));
  assert.deepEqual(good, { fastStart: true, durationSeconds: 60, videoCodec: 'avc1', audioCodec: 'mp4a' });
  assert.deepEqual(mediaWarnings({ media: good, size: 1_000_000 }), []);

  const slow = await inspect(Buffer.concat([box('ftyp', Buffer.alloc(8)), box('mdat', Buffer.alloc(200_000)), movie('hvc1', 10)]));
  assert.equal(slow.fastStart, false);
  assert.equal(mediaWarnings({ media: slow, size: 20_000_000 }).length, 3);

  await assert.rejects(inspect(Buffer.from('this is not a video file')), Mp4FormatError);
  await assert.rejects(inspect(Buffer.concat([box('ftyp', Buffer.alloc(8)), box('mdat', Buffer.alloc(50))])), Mp4FormatError);
});

test('renamed files keep their progress only when the match is certain', () => {
  const old = (key, size) => ({ key, size, kind: 'video' });
  const existing = { sections: [{ items: [old('a', 1), old('b', 2), old('c', 3), old('d', 3)] }], removedItems: [] };
  const { matched, removed } = matchItems([old('a', 9), old('b2', 2), old('c2', 3)], existing);
  assert.equal(matched.get('a').key, 'a');
  assert.equal(matched.get('b2').key, 'b');
  assert.equal(matched.has('c2'), false);
  assert.deepEqual(removed.map((item) => item.key), ['c', 'd']);
});

test('the education area cannot overlap File Sharing', () => {
  const fileServer = { prefix: 'files/', shareArchivePrefix: 'archives/', shareablePrefixes: ['files/', 'files-sync/'], downloadUrlTtlSeconds: 300 };
  const config = createEducationConfig(fileServer, {});
  assert.equal(config.prefix, 'education/');
  assert.equal(config.downloadUrlTtlSeconds, 14_400);
  for (const prefix of ['files/education', 'files', 'files-sync/x', 'archives']) {
    assert.throws(() => createEducationConfig(fileServer, { EDUCATION_S3_PREFIX: prefix }), /must not overlap/);
  }
  assert.equal(getBucketOrigin({ bucketName: 'my-bucket', region: 'eu-west-1' }), 'https://my-bucket.s3.eu-west-1.amazonaws.com');
});

test('regular users cannot view courses and moderators cannot manage them', async () => {
  const router = createEducationRoutes({
    config: { prefix: 'education/' },
    storage: {},
    syncService: { latest: async () => null },
    authenticateMiddleware: (req, res, next) => {
      req.user = { uid: 'user', role: req.header('x-role') };
      next();
    },
  });
  await withServer('/api/education', router, async (url) => {
    const status = async (role, path, method = 'GET') => (await fetch(`${url}${path}`, { method, headers: { 'x-role': role } })).status;
    assert.equal(await status('regular', '/courses'), 403);
    assert.equal(await status('moderator', '/items/not-an-id/open'), 404);
    for (const [method, path] of [['GET', '/sync'], ['POST', '/sync'], ['GET', '/log'], ['GET', '/manage/folders'], ['GET', '/manage/details'], ['PUT', '/manage/details']]) {
      assert.equal(await status('moderator', path, method), 403, `${method} ${path}`);
    }
    assert.equal(await status('admin', '/sync'), 200);
  });
});

test('abandoned uploads can be replaced, active ones from other people cannot', async () => {
  let pending;
  const aborted = [];
  const router = createFileRoutes({
    config: { prefix: 'education/', multipartPartSizeBytes: 5 * 1024 * 1024 },
    storage: {
      headFile: async () => null,
      abortMultipartUpload: async ({ uploadId }) => aborted.push(uploadId),
      createMultipartUpload: async () => ({ key: 'education/a.mp4', uploadId: 'new' }),
    },
    FileOperationModel: {
      findOne: async () => pending,
      create: async (operation) => ({ ...operation, save: async () => {} }),
    },
    FileAuditEventModel: { create: async () => ({}) },
    authenticateMiddleware: (req, res, next) => {
      req.user = { uid: 'me' };
      next();
    },
    authorizeMiddleware: (req, res, next) => next(),
    allowSharing: false,
  });
  const operation = (actorUid, ageMinutes, uploadId) => ({
    type: 'upload', status: 'pending', actorUid, destinationKey: 'education/a.mp4', context: { uploadId },
    updatedAt: new Date(Date.now() - ageMinutes * 60_000), save: async () => {},
  });
  await withServer('/files', router, async (url) => {
    const upload = async () => (await fetch(`${url}/uploads`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fileName: 'a.mp4', size: 10 }),
    })).status;

    pending = operation('someone-else', 5, 'active');
    assert.equal(await upload(), 409);
    pending = operation('someone-else', 90, 'stale');
    assert.equal(await upload(), 201);
    assert.equal(pending.status, 'aborted');
    pending = operation('me', 1, 'mine');
    assert.equal(await upload(), 201);
    assert.deepEqual(aborted, ['stale', 'mine']);
    assert.equal((await fetch(`${url}/shares`, { method: 'POST' })).status, 404);
  });
});
