'use strict';

const { FileServerConfigurationError } = require('./fileServerConfig');
const { normalizeManagedPrefix } = require('../services/fileStorageValidation');

const DEFAULT_PREFIX = 'education/';
const DEFAULT_LINK_TTL_SECONDS = 4 * 60 * 60;

// The education area shares the File Server bucket and credentials, but has its
// own prefix so File Sharing (open to moderators) can never reach it.
const createEducationConfig = (fileServerConfig, environment = process.env) => {
  let prefix;
  try {
    prefix = normalizeManagedPrefix((environment.EDUCATION_S3_PREFIX || DEFAULT_PREFIX).trim());
  } catch {
    throw new FileServerConfigurationError('EDUCATION_S3_PREFIX must contain safe path segments.');
  }

  const otherPrefixes = [
    fileServerConfig.prefix,
    fileServerConfig.shareArchivePrefix,
    ...(fileServerConfig.shareablePrefixes || []),
  ].filter(Boolean);
  if (otherPrefixes.some((other) => prefix.startsWith(other) || other.startsWith(prefix))) {
    throw new FileServerConfigurationError('EDUCATION_S3_PREFIX must not overlap a File Server prefix.');
  }

  const downloadUrlTtlSeconds = Number(environment.EDUCATION_LINK_TTL_SECONDS || DEFAULT_LINK_TTL_SECONDS);
  if (!Number.isSafeInteger(downloadUrlTtlSeconds) || downloadUrlTtlSeconds < 60 || downloadUrlTtlSeconds > 7 * 24 * 60 * 60) {
    throw new FileServerConfigurationError('EDUCATION_LINK_TTL_SECONDS must be an integer between 60 and 604800.');
  }

  return Object.freeze({
    ...fileServerConfig,
    prefix,
    shareablePrefixes: Object.freeze([prefix]),
    downloadUrlTtlSeconds,
  });
};

// Where signed links point, for the content security policy.
const getBucketOrigin = ({ bucketName, region }) => (
  bucketName.includes('.')
    ? `https://s3.${region}.amazonaws.com`
    : `https://${bucketName}.s3.${region}.amazonaws.com`
);

module.exports = { createEducationConfig, getBucketOrigin };
