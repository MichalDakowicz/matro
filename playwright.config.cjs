process.env.MATRO_TEST_WINDOW ??= '1';

module.exports = {
  testDir: './tests',
  testMatch: /(?:^|\/)(?:desktop|ssh-desktop|downloads|upgrades|series|web|mnemo|web-network|buffering|source-switch|receiver-window|open-with|library|near-end-watched|save-offline|player-panels|skip-pill|editions)\.spec\.cjs$/,
  timeout: 90000,
  workers: 1,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { trace: 'retain-on-failure' }
};
