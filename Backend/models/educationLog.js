'use strict';

const mongoose = require('mongoose');

// One row per sitting, download or manual mark. Names are copied in so the log
// stays readable after content is renamed or removed.
const educationLogSchema = new mongoose.Schema({
  action: { type: String, enum: ['view', 'download', 'marked_finished', 'marked_unfinished'], required: true },
  uid: { type: String, required: true },
  person: { type: String, required: true, index: true },
  course: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  courseTitle: { type: String, required: true },
  itemId: { type: mongoose.Schema.Types.ObjectId, default: null },
  itemTitle: { type: String, required: true },
  kind: { type: String, enum: ['video', 'book', 'asset'], required: true },
  startedAt: { type: Date, required: true },
  lastAt: { type: Date, required: true, index: true },
  position: { type: Number, default: 0 },
  total: { type: Number, default: 0 },
  finished: { type: Boolean, default: false },
});

educationLogSchema.index({ uid: 1, itemId: 1, lastAt: -1 });

module.exports = mongoose.models.EducationLog
  || mongoose.model('EducationLog', educationLogSchema, 'education_log');
