'use strict';

const mongoose = require('mongoose');

// `position` and `total` are seconds for videos and pages for books.
const educationProgressSchema = new mongoose.Schema({
  uid: { type: String, required: true },
  itemId: { type: mongoose.Schema.Types.ObjectId, required: true },
  position: { type: Number, default: 0 },
  total: { type: Number, default: 0 },
  finishedAt: { type: Date, default: null },
}, { timestamps: true });

educationProgressSchema.index({ uid: 1, itemId: 1 }, { unique: true });

module.exports = mongoose.models.EducationProgress
  || mongoose.model('EducationProgress', educationProgressSchema, 'education_progress');
