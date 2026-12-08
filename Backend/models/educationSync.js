'use strict';

const mongoose = require('mongoose');

const educationSyncSchema = new mongoose.Schema({
  status: { type: String, enum: ['running', 'completed', 'failed'], default: 'running', index: true },
  startedBy: { type: String, default: '' },
  finishedAt: { type: Date, default: null },
  step: { type: String, default: '' },
  error: { type: String, default: '' },
  added: [String],
  changed: [String],
  removed: [String],
  problems: [{ _id: false, path: String, message: String }],
}, { timestamps: true });

module.exports = mongoose.models.EducationSync
  || mongoose.model('EducationSync', educationSyncSchema, 'education_syncs');
