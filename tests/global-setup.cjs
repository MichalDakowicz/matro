const { fixtures, longMp4 } = require('./fixtures.cjs');

// Generate shared media fixtures once before parallel Playwright workers start.
module.exports = async function globalSetup() {
  await Promise.all([fixtures(), longMp4()]);
};
