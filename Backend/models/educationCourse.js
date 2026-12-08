'use strict';

const mongoose = require('mongoose');

const itemSchema = new mongoose.Schema({
  key: { type: String, required: true },
  kind: { type: String, enum: ['video', 'book'], required: true },
  title: { type: String, required: true },
  size: { type: Number, default: 0 },
  eTag: { type: String, default: '' },
  // Result of the MP4 check for this exact eTag. Null for books.
  media: { type: mongoose.Schema.Types.Mixed, default: null },
});

const assetSchema = new mongoose.Schema({
  key: { type: String, required: true },
  name: { type: String, required: true },
  size: { type: Number, default: 0 },
});

const sectionSchema = new mongoose.Schema({
  folder: { type: String, default: '' },
  title: { type: String, default: '' },
  items: [itemSchema],
  assets: [assetSchema],
}, { _id: false });

// A catalogue entry built by Update from the files in S3. Item _ids are kept
// between updates because watch progress refers to them.
const educationCourseSchema = new mongoose.Schema({
  courseId: { type: String, required: true, unique: true },
  folder: { type: String, required: true, index: true },
  hidden: { type: Boolean, default: false, index: true },
  type: { type: String, enum: ['video', 'book'], required: true },
  displayName: { type: String, required: true },
  topic: { type: String, default: '' },
  tags: [String],
  description: { type: String, default: '' },
  coverKey: { type: String, default: null },
  sections: [sectionSchema],
  assets: [assetSchema],
  // Items whose files are gone. Kept so progress returns if the files do.
  removedItems: [itemSchema],
  signature: { type: String, default: '' },
}, { timestamps: true });

educationCourseSchema.index({ 'sections.items._id': 1 });

module.exports = mongoose.models.EducationCourse
  || mongoose.model('EducationCourse', educationCourseSchema, 'education_courses');
