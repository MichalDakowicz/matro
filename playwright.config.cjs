const os = require('node:os');

process.env.MATRO_TEST_WINDOW ??= '1';

module.exports = {
  testDir: './tests',
  testMatch: /(?:^|\/)(?:desktop|ssh-desktop|downloads|web|mnemo|web-network|buffering|source-switch|receiver-window|open-with|library|near-end-watched|save-offline|skip-pill|editions)\.spec\.cjs$/,
  globalSetup: './tests/global-setup.cjs',
  fullyParallel: true,
  timeout: 90000,
  workers: process.env.CI ? 3 : Math.min(4, Math.max(2, Math.floor(os.cpus().length / 2))),
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { trace: 'retain-on-failure' }
};
