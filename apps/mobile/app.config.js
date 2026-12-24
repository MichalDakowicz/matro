const fs = require('node:fs');
const path = require('node:path');
const { version } = require('../../package.json');
const versionCode = require('./version-code.cjs');

module.exports = ({ config }) => {
  const android = { ...config.android, versionCode: versionCode(version) };
  const googleServicesFile = './google-services.json';
  if (fs.existsSync(path.join(__dirname, googleServicesFile))) android.googleServicesFile = googleServicesFile;
  return { ...config, version, android };
};
